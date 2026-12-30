import json
import secrets
import subprocess
from pathlib import Path

import httpx
import pytest

MARKET = "meridian-fixture-market"


def _launch(installed, plugin_id: str = MARKET):
    entry = installed.entries[plugin_id]
    token = secrets.token_hex(32)
    process = subprocess.Popen(
        entry["command"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        cwd=installed.version_dir(plugin_id),
    )
    handshake = {
        "protocol_version": 1,
        "token": token,
        "grants": {"plugin_cache": str(installed.cache_dir(plugin_id))},
        "secrets": {},
        "locale": "en",
        "lock_path": str(installed.home / plugin_id / "plugin.lock"),
    }
    process.stdin.write(json.dumps(handshake).encode() + b"\n")
    process.stdin.flush()
    ready = json.loads(process.stdout.readline())
    return process, token, ready


@pytest.fixture
def running(installed):
    process, token, ready = _launch(installed)
    yield installed, process, token, ready["port"]
    process.kill()
    process.wait()


def test_ready_line_is_the_only_stdout_and_eof_stops_the_plugin(running):
    _, process, _, port = running
    assert 1 <= port <= 65535
    process.stdin.close()
    process.wait(timeout=10)
    assert process.stdout.read() == b""


def test_requests_without_the_token_with_an_origin_or_with_a_foreign_host_are_rejected(running):
    _, _, token, port = running
    base = f"http://127.0.0.1:{port}"
    auth = {"Authorization": f"Bearer {token}"}
    assert httpx.get(f"{base}/v1/manifest", trust_env=False).status_code == 401
    wrong = {"Authorization": "Bearer " + "0" * 64}
    assert httpx.get(f"{base}/v1/manifest", headers=wrong, trust_env=False).status_code == 401
    with_origin = {**auth, "Origin": "http://127.0.0.1:5173"}
    response = httpx.get(f"{base}/v1/manifest", headers=with_origin, trust_env=False)
    assert response.status_code == 403
    foreign = {**auth, "Host": "evil.example"}
    assert httpx.get(f"{base}/v1/manifest", headers=foreign, trust_env=False).status_code == 421
    allowed = httpx.get(f"{base}/v1/manifest", headers=auth, trust_env=False)
    assert allowed.status_code == 200
    assert not any(name.lower().startswith("access-control-") for name in allowed.headers)


def test_prices_encode_decimals_as_plain_strings_and_missing_values_as_null(running):
    _, _, token, port = running
    response = httpx.post(
        f"http://127.0.0.1:{port}/v1/prices",
        json={"ticker": "SYN", "start": None, "force_refresh": False, "max_age_hours": 168},
        headers={"Authorization": f"Bearer {token}"},
        trust_env=False,
    )
    payload = response.json()
    assert set(payload) == {"price_currency", "table", "provenance", "observations"}
    assert [column["name"] for column in payload["table"]["columns"]] == [
        "Date",
        "Open",
        "High",
        "Low",
        "Close",
        "Adj Close",
        "Volume",
    ]
    assert payload["table"]["rows"][0] == ["2025-01-02", "0.00001", "10000000000000000", None, "101.5", "101.5", None]
    assert set(payload["provenance"]) == {
        "provider_plugin",
        "source",
        "identity",
        "source_fetched_at",
        "retrieved_at",
        "sha256",
    }


def test_a_non_finite_request_body_is_rejected(running):
    _, _, token, port = running
    response = httpx.post(
        f"http://127.0.0.1:{port}/v1/info",
        content=b'{"ticker": "SYN", "beta": NaN}',
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        trust_env=False,
    )
    assert response.status_code == 400
    assert response.headers["content-type"] == "application/problem+json"


def test_a_second_process_reports_lock_held_and_exits(running):
    installed, _, _, _ = running
    second, _, ready = _launch(installed)
    assert ready == {"error": "lock_held"}
    assert second.wait(timeout=10) == 0


def test_the_archive_lists_every_file_in_its_inventory(installed):
    root = installed.version_dir(MARKET)
    listed = {line.split("  ", 1)[1] for line in (root / "SHA256SUMS").read_text(encoding="utf-8").splitlines()}
    on_disk = {path.relative_to(root).as_posix() for path in root.rglob("*") if not path.is_dir()}
    assert listed == on_disk - {"SHA256SUMS"}
    assert Path(installed.entries[MARKET]["command"][0]).is_relative_to(root)
