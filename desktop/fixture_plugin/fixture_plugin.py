import fcntl
import hashlib
import json
import os
import re
import signal
import socket
import sys
import threading
import time
import uuid
from decimal import Decimal
from email import message_from_bytes
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SOURCE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,254}")


def decimal_string(value: float) -> str:
    return format(Decimal(repr(value)), "f")


def _reject_constant(value: str) -> None:
    raise ValueError(value)


class Fixture:
    def __init__(self, plugin: dict, handshake: dict, faults: dict) -> None:
        self.plugin = plugin
        self.handshake = handshake
        self.faults = faults
        self.cache = Path(handshake["grants"]["plugin_cache"])
        self.lock = threading.Lock()
        self.active = 0
        self.peak = 0

    def manifest(self) -> dict:
        manifest = {
            "id": self.plugin["id"],
            "family": self.plugin["family"],
            "version": self.plugin["version"],
            "contract_version": self.plugin["contract_version"],
            "contract_revision": self.plugin["contract_revision"],
            "capabilities": {
                "operations": self.faults.get("operations", self.supported()),
                "max_concurrency": self.faults.get("max_concurrency", 4),
            },
        }
        if self.faults.get("start") == "wrong_revision":
            manifest["contract_revision"] = "fixture-wrong-revision"
        if self.faults.get("start") == "wrong_version":
            manifest["version"] = "9.9.9"
        if self.faults.get("start") == "bad_capabilities":
            manifest["capabilities"]["max_concurrency"] = 0
        return manifest

    def supported(self) -> list[str]:
        if self.plugin["family"] == "tax":
            return ["analysisForm", "computeChain", "putSource", "getSourceContent"]
        return ["prices", "info"]

    def enter(self) -> None:
        with self.lock:
            self.active += 1
            self.peak = max(self.peak, self.active)
            (self.cache / "peak").write_text(str(self.peak), encoding="utf-8")

    def leave(self) -> None:
        with self.lock:
            self.active -= 1

    def source(self, name: object) -> Path | None:
        if not isinstance(name, str) or SOURCE_NAME.fullmatch(name) is None:
            return None
        return self.cache / "sources" / name

    def put_source(self, content_type: str, data: bytes) -> tuple[int, dict]:
        upload = message_from_bytes(
            b"Content-Type: " + content_type.encode("latin-1") + b"\r\n\r\n" + data, policy=HTTP
        )
        if upload.get_content_type() != "multipart/form-data" or not upload.is_multipart():
            return 415, problem("unsupported_media_type", 415)
        if upload.defects or any(part.defects for part in upload.iter_parts()):
            return 400, problem("invalid_multipart", 400)
        results = []
        for part in upload.iter_parts():
            if part.get_param("name", header="content-disposition") != "files":
                continue
            name = part.get_param("filename", header="content-disposition")
            target = None if part["content-disposition"].defects else self.source(name)
            if target is None:
                results.append({"name": "rejected", "status": "rejected", "code": "invalid_name", "warnings": []})
                continue
            target.parent.mkdir(mode=0o700, exist_ok=True)
            staged = target.with_name(f".staged-{uuid.uuid4().hex}")
            try:
                staged.write_bytes(part.get_payload(decode=True))
                os.replace(staged, target)
            finally:
                staged.unlink(missing_ok=True)
            results.append({"name": name, "status": "stored", "code": None, "warnings": []})
        return 200, {"results": results}

    def source_content(self, name: object) -> tuple[int, dict | bytes]:
        source = self.source(name)
        if source is None or not source.is_file():
            return 404, problem("source_not_found", 404)
        return 200, source.read_bytes()

    def operation(self, name: str, body: dict, content_type: str, data: bytes) -> tuple[int, dict | bytes]:
        if name not in self.supported():
            return 404, problem("unsupported_operation", 404)
        if name == "putSource":
            return self.put_source(content_type, data)
        if name == "getSourceContent":
            return self.source_content(body.get("name"))
        if name == "analysisForm":
            return 200, {
                "fields": [
                    {
                        "id": "rate",
                        "label": "Synthetic rate",
                        "help": "A synthetic input of the fixture.",
                        "kind": "decimal",
                        "stored_type": "number",
                        "scope": "analysis",
                    }
                ],
                "defaults": {"rate": 0.25},
                "years": [2024, 2025],
                "normalized_fields": [],
            }
        if name == "computeChain":
            example = Path("contracts/tax/v1/examples/presentation.json")
            return 200, json.loads(example.read_text(encoding="utf-8"))
        if name == "prices":
            return 200, self.envelope(
                body,
                {
                    "price_currency": "USD",
                    "table": {
                        "columns": [
                            {"name": "Date", "type": "date", "unit": None, "nullable": False},
                            {"name": "Open", "type": "decimal", "unit": "USD", "nullable": True},
                            {"name": "High", "type": "decimal", "unit": "USD", "nullable": True},
                            {"name": "Low", "type": "decimal", "unit": "USD", "nullable": True},
                            {"name": "Close", "type": "decimal", "unit": "USD", "nullable": False},
                            {"name": "Adj Close", "type": "decimal", "unit": "USD", "nullable": False},
                            {"name": "Volume", "type": "decimal", "unit": None, "nullable": True},
                        ],
                        "rows": [
                            [
                                "2025-01-02",
                                decimal_string(1e-05),
                                decimal_string(1e16),
                                None,
                                decimal_string(101.5),
                                decimal_string(101.5),
                                None,
                            ]
                        ],
                    },
                },
            )
        return 200, self.envelope(
            body,
            {"info": {"shortName": "Fixture", "currency": "USD", "is_etf": False, "beta": None}},
        )

    def envelope(self, body: dict, data: dict) -> dict:
        canonical = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
        provenance = {
            "provider_plugin": {
                key: self.plugin[key] for key in ("id", "version", "contract_version", "contract_revision")
            },
            "source": "fixture",
            "identity": str(body.get("ticker", "")),
            "source_fetched_at": None,
            "retrieved_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "sha256": hashlib.sha256(canonical).hexdigest(),
        }
        return {**data, "provenance": provenance, "observations": []}


def problem(code: str, status: int, problem_type: str = "about:blank") -> dict:
    return {"type": problem_type, "title": code, "status": status, "code": code}


def make_handler(fixture: Fixture, port_holder: dict):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args) -> None:
            sys.stderr.write("fixture: " + format % args + "\n")

        def _send(
            self,
            status: int,
            payload: object,
            raw: bytes | None = None,
            headers: dict | None = None,
            media_type: str | None = None,
        ) -> None:
            body = raw if raw is not None else json.dumps(payload, allow_nan=False).encode("utf-8")
            if media_type is None:
                media_type = "application/problem+json" if status >= 400 else "application/json"
            self.send_response(status)
            self.send_header("Content-Type", media_type)
            self.send_header("Content-Length", str(len(body)))
            for key, value in (headers or {}).items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(body)

        def _authorized(self) -> bool:
            if self.headers.get("Origin") is not None:
                self._send(403, problem("origin_rejected", 403))
                return False
            host = self.headers.get("Host", "")
            if host not in {f"127.0.0.1:{port_holder['port']}", f"localhost:{port_holder['port']}"}:
                self._send(421, problem("host_rejected", 421))
                return False
            if self.headers.get("Authorization") != f"Bearer {fixture.handshake['token']}":
                self._send(401, problem("token_rejected", 401))
                return False
            return True

        def do_GET(self) -> None:
            if not self._authorized():
                return
            start_fault = fixture.faults.get("start")
            if self.path == "/v1/manifest" and start_fault == "manifest_error":
                self._send(500, problem("manifest_failed", 500))
            elif self.path == "/v1/manifest":
                self._send(200, fixture.manifest())
            elif self.path == "/v1/health" and start_fault == "health_list":
                self._send(200, {"status": [], "tools": []})
            elif self.path == "/v1/health" and start_fault == "health_error":
                self._send(503, problem("health_failed", 503))
            elif self.path == "/v1/health":
                with (fixture.cache / "health_calls").open("a", encoding="utf-8") as calls:
                    calls.write("1\n")
                self._send(200, {"status": "ok", "tools": []})
            else:
                self._send(404, problem("not_found", 404))

        def do_POST(self) -> None:
            if not self._authorized():
                return
            length = int(self.headers.get("Content-Length") or 0)
            data = self.rfile.read(length)
            try:
                body = (
                    {} if self.path == "/v1/putSource" else json.loads(data or b"{}", parse_constant=_reject_constant)
                )
            except ValueError:
                self._send(400, problem("invalid_json", 400))
                return
            if not isinstance(body, dict) or not self.path.startswith("/v1/"):
                self._send(400, problem("invalid_request", 400))
                return
            fixture.enter()
            left = False
            try:
                fault = body.get("fault")
                if fault == "slow":
                    time.sleep(float(body.get("seconds", 1)))
                if fault == "crash":
                    self.connection.shutdown(socket.SHUT_RDWR)
                    time.sleep(float(body.get("seconds", 0.1)))
                    os._exit(3)
                if fault == "nan":
                    self._send(200, None, raw=b'{"value": NaN}')
                elif fault == "redirect":
                    self._send(302, problem("redirect", 302), headers={"Location": "http://example.invalid/"})
                elif fault == "refused":
                    self._send(
                        400,
                        {
                            **problem("synthetic_refusal", 400),
                            "detail": "Synthetic refusal of account U0000001 for owner Synthetic Person",
                        },
                    )
                elif fault == "source_unavailable":
                    self._send(503, problem("source_unavailable", 503, "source_unavailable"))
                elif fault == "free_text_code":
                    self._send(502, {**problem("x", 502), "code": "Upstream failed at https://example.invalid/?k=1"})
                elif fault == "text":
                    self.send_response(200)
                    self.send_header("Content-Type", "text/plain")
                    self.send_header("Content-Length", "2")
                    self.end_headers()
                    self.wfile.write(b"ok")
                elif fault in {"drip", "drip_close"}:
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", "20")
                    if fault == "drip_close":
                        self.send_header("Connection", "close")
                    self.end_headers()
                    for _ in range(20):
                        self.wfile.write(b" ")
                        self.wfile.flush()
                        time.sleep(0.1)
                elif fault == "overflow":
                    self._send(200, None, raw=b'{"value": {"nested": [1e999]}}')
                elif fault == "large":
                    self._send(200, {"blob": "x" * int(body.get("bytes", 1024))})
                else:
                    status, payload = fixture.operation(
                        self.path[len("/v1/") :], body, self.headers.get("Content-Type", ""), data
                    )
                    fixture.leave()
                    left = True
                    if isinstance(payload, bytes):
                        self._send(status, None, raw=payload, media_type="application/pdf")
                    else:
                        self._send(status, payload)
            finally:
                if not left:
                    fixture.leave()

    return Handler


def main() -> int:
    plugin = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    handshake = json.loads(sys.stdin.buffer.readline())
    cache = Path(handshake["grants"]["plugin_cache"])
    faults_file = cache / "fault.json"
    faults = json.loads(faults_file.read_text(encoding="utf-8")) if faults_file.exists() else {}
    with (cache / "pids").open("a", encoding="utf-8") as pids:
        pids.write(f"{os.getpid()}\n")
    received = {
        "handshake": {key: value for key, value in handshake.items() if key != "token"},
        "argv": sys.argv,
        "environment": dict(os.environ),
    }
    (cache / "received.json").write_text(json.dumps(received), encoding="utf-8")
    lock = os.open(handshake["lock_path"], os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print(json.dumps({"error": "lock_held"}), flush=True)
        return 0
    start_fault = faults.get("start")
    if start_fault == "exit_before_ready":
        return 4
    if start_fault == "no_ready":
        time.sleep(3600)
    if start_fault == "slow_ready":
        time.sleep(1.0)
    if start_fault == "deep_ready":
        print("[" * 60000 + "]" * 60000, flush=True)
        time.sleep(3600)
    if start_fault == "extra_stdout":
        print("fixture noise", flush=True)
    if start_fault == "ignore_eof":
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    fixture = Fixture(plugin, handshake, faults)
    port_holder: dict = {}
    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(fixture, port_holder))
    server.daemon_threads = True
    port_holder["port"] = server.server_address[1]
    print(json.dumps({"port": port_holder["port"]}), flush=True)
    if start_fault == "extra_stdout_after":
        print("fixture noise after ready", flush=True)

    def stop_on_eof() -> None:
        sys.stdin.buffer.read()
        if start_fault != "ignore_eof":
            server.shutdown()

    threading.Thread(target=stop_on_eof, daemon=True).start()
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
