import json
import os
import stat
import subprocess
import sys
import textwrap
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from server.plugins import client, contract, launcher
from server.plugins.client import PluginProblem
from server.plugins.errors import PluginCrashed, PluginError, PluginProtocolError, PluginTimeout, UnsupportedOperation
from server.plugins.host import HostLimits, PluginHost
from tests.plugins.support import alive, wait_dead
from tests.plugins.test_conformance import _launch

TAX = "meridian-fixture-tax"
MARKET = "meridian-fixture-market"
PRICES = {"ticker": "SYN", "start": None, "force_refresh": False, "max_age_hours": 168}
FAST = HostLimits(ready_seconds=5.0, stop_grace_seconds=0.5, idle_seconds=600.0)


@pytest.fixture
def host(installed):
    plugin_host = PluginHost(data_dir=lambda: str(installed.data_dir), limits=FAST)
    yield plugin_host
    plugin_host.stop_all()


def _states(plugin_host) -> dict[str, str]:
    return {item["id"]: item["state"] for item in plugin_host.status()}


def test_a_confirmed_plugin_starts_lazily_and_answers_both_families(installed, host):
    assert _states(host) == {TAX: "confirmed", MARKET: "confirmed"}
    assert installed.pids(MARKET) == []
    table = host.call(MARKET, "prices", PRICES)["table"]
    assert table["rows"][0][2] == "10000000000000000"
    presentation = host.call(TAX, "computeChain", {"analysis": {}, "locale": "en", "cache_only": False})
    assert presentation["format_locale"] == "de-DE"
    assert _states(host) == {TAX: "ready", MARKET: "ready"}


def test_an_unsupported_operation_is_refused_before_a_request(installed, host):
    host.call(MARKET, "prices", PRICES)
    installed.set_fault(MARKET)
    with pytest.raises(UnsupportedOperation) as raised:
        host.call(MARKET, "dividends", {"ticker": "SYN", "max_age_hours": 168})
    assert raised.value.code == "unsupported_operation"
    assert (installed.cache_dir(MARKET) / "peak").read_text(encoding="utf-8") == "1"


def test_a_wrong_contract_revision_in_the_entry_is_never_started(installed, host):
    installed.update(MARKET, contract_revision="draft-from-elsewhere")
    assert _states(host)[MARKET] == "incompatible_contract"
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == "incompatible_contract"
    assert installed.pids(MARKET) == []


@pytest.mark.parametrize(
    ("contract_version", "contract_revision", "state"),
    [
        ("1.0.1", "172718857d1cefa4f74970482d8675c67271328f985fc38ddf3ac913ef2731a5", "incompatible_contract"),
        ("1.0.1", contract.FAMILY_CONTRACTS["market-data"].revision, "confirmed"),
        ("1.1.0", "a-later-minor-text", "confirmed"),
        ("2.0.0", contract.FAMILY_CONTRACTS["market-data"].revision, "incompatible_contract"),
    ],
)
def test_the_frozen_rule_refuses_a_release_on_an_earlier_draft_text(
    installed, host, contract_version, contract_revision, state
):
    installed.update(MARKET, contract_version=contract_version, contract_revision=contract_revision)
    assert _states(host)[MARKET] == state


@pytest.mark.parametrize(
    ("fault", "state"),
    [("wrong_revision", "incompatible_contract"), ("wrong_version", "identity_mismatch")],
)
def test_a_manifest_that_differs_from_the_entry_stops_the_plugin(installed, host, fault, state):
    installed.set_fault(MARKET, start=fault)
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == state
    assert all(wait_dead(pid) for pid in installed.pids(MARKET))
    assert _states(host)[MARKET] == state


def test_an_unconfirmed_entry_is_not_started(installed, host):
    installed.update(MARKET, confirm=False)
    assert _states(host)[MARKET] == "unconfirmed"
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == "unconfirmed"
    assert installed.pids(MARKET) == []


def test_a_running_plugin_whose_entry_loses_confirmation_is_listed_unconfirmed(installed, host):
    host.call(MARKET, "prices", PRICES)
    installed.update(MARKET, confirm=False)
    assert _states(host)[MARKET] == "unconfirmed"


@pytest.mark.parametrize("change", ["byte", "missing", "extra", "link", "sums"])
def test_installed_files_that_differ_from_the_inventory_block_the_start(installed, host, change):
    root = installed.version_dir(MARKET)
    plugin_json = root / "plugin.json"
    if change == "byte":
        plugin_json.write_bytes(plugin_json.read_bytes() + b" ")
    elif change == "missing":
        (root / "contracts/market-data/v1/openapi.json").unlink()
    elif change == "extra":
        (root / ".DS_Store").write_bytes(b"\0")
    elif change == "link":
        os.symlink("plugin.json", root / "contracts" / "alias")
    else:
        (root / "SHA256SUMS").write_text("", encoding="utf-8")
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == "inventory_mismatch"
    assert installed.pids(MARKET) == []


def test_extra_stdout_before_the_ready_line_fails_after_one_new_start(installed, host):
    installed.set_fault(MARKET, start="extra_stdout")
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == "crashed"
    assert len(installed.pids(MARKET)) == 2
    assert all(wait_dead(pid) for pid in installed.pids(MARKET))


def test_the_stop_sequence_kills_a_plugin_that_ignores_eof_and_sigterm(installed, host):
    installed.set_fault(MARKET, start="ignore_eof")
    host.call(MARKET, "prices", PRICES)
    (pid,) = installed.pids(MARKET)
    started = time.monotonic()
    host.stop_all()
    assert not alive(pid)
    assert time.monotonic() - started >= 2 * FAST.stop_grace_seconds


def test_stdin_eof_stops_the_plugin_when_the_host_process_dies(installed, tmp_path):
    script = tmp_path / "host_then_die.py"
    script.write_text(
        textwrap.dedent(
            f"""
            import os, sys
            from server.plugins.host import PluginHost
            host = PluginHost(data_dir=lambda: {str(installed.data_dir)!r})
            host.call({MARKET!r}, "prices", {PRICES!r})
            sys.stdout.write("called\\n")
            sys.stdout.flush()
            os._exit(0)
            """
        ),
        encoding="utf-8",
    )
    result = subprocess.run(
        [sys.executable, str(script)],
        capture_output=True,
        text=True,
        timeout=60,
        env={**os.environ, "PYTHONPATH": os.getcwd()},
    )
    assert result.stdout == "called\n", result.stderr
    (pid,) = installed.pids(MARKET)
    assert wait_dead(pid)


def test_a_second_host_process_gets_busy_and_leaves_no_extra_process(installed, host, tmp_path):
    host.call(MARKET, "prices", PRICES)
    script = tmp_path / "second_host.py"
    script.write_text(
        textwrap.dedent(
            f"""
            from server.plugins.host import PluginHost
            host = PluginHost(data_dir=lambda: {str(installed.data_dir)!r})
            print(host.ensure_started({MARKET!r}))
            """
        ),
        encoding="utf-8",
    )
    result = subprocess.run(
        [sys.executable, str(script)],
        capture_output=True,
        text=True,
        timeout=60,
        env={**os.environ, "PYTHONPATH": os.getcwd()},
    )
    assert result.stdout.strip() == "busy", result.stderr
    first, second = installed.pids(MARKET)
    assert alive(first)
    assert wait_dead(second)


def test_parallel_calls_start_one_process_and_respect_the_concurrency_limit(installed, host):
    installed.set_fault(MARKET, max_concurrency=2, operations=["prices", "info"])
    slow = {**PRICES, "fault": "slow", "seconds": 0.3}
    with ThreadPoolExecutor(max_workers=16) as pool:
        results = list(pool.map(lambda _: host.call(MARKET, "prices", slow), range(16)))
    assert len(results) == 16
    assert len(installed.pids(MARKET)) == 1
    assert (installed.cache_dir(MARKET) / "peak").read_text(encoding="utf-8") == "2"


def test_the_host_caps_concurrency_at_eight(installed, host):
    installed.set_fault(MARKET, max_concurrency=64, operations=["prices"])
    slow = {**PRICES, "fault": "slow", "seconds": 0.5}
    with ThreadPoolExecutor(max_workers=20) as pool:
        list(pool.map(lambda _: host.call(MARKET, "prices", slow), range(20)))
    assert int((installed.cache_dir(MARKET) / "peak").read_text(encoding="utf-8")) == 8


def test_the_idle_stop_waits_for_requests_in_flight(installed):
    plugin_host = PluginHost(
        data_dir=lambda: str(installed.data_dir),
        limits=HostLimits(ready_seconds=5.0, stop_grace_seconds=0.5, idle_seconds=0.3),
    )
    try:
        plugin_host.call(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 1.0})
        (pid,) = installed.pids(MARKET)
        assert alive(pid)
        assert wait_dead(pid, seconds=5)
        assert _states(plugin_host)[MARKET] == "confirmed"
        plugin_host.call(MARKET, "prices", PRICES)
        assert len(installed.pids(MARKET)) == 2
    finally:
        plugin_host.stop_all()


def test_a_changed_entry_restarts_only_that_plugin_after_its_requests(installed, host):
    host.call(MARKET, "prices", PRICES)
    host.call(TAX, "analysisForm", {"analysis": {}, "locale": "en"})
    (market_pid,) = installed.pids(MARKET)
    (tax_pid,) = installed.pids(TAX)
    finished = threading.Event()

    def slow_call():
        host.call(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 1.0})
        finished.set()

    worker = threading.Thread(target=slow_call)
    worker.start()
    time.sleep(0.3)
    installed.update(MARKET, command=[*installed.entries[MARKET]["command"], "--changed"])
    host.call(MARKET, "prices", PRICES)
    worker.join()
    assert finished.is_set()
    assert installed.pids(TAX) == [tax_pid]
    assert alive(tax_pid)
    assert wait_dead(market_pid)
    assert len(installed.pids(MARKET)) == 2


def test_a_change_of_another_entry_keeps_the_plugin_running(installed, host):
    host.call(MARKET, "prices", PRICES)
    (pid,) = installed.pids(MARKET)
    installed.update(TAX, confirm=False)
    host.call(MARKET, "prices", PRICES)
    assert installed.pids(MARKET) == [pid]


@pytest.mark.parametrize("content", [b"{not json", json.dumps({"schema_version": 2, "plugins": []}).encode()])
def test_an_unreadable_registry_stops_all_plugins(installed, host, content):
    host.call(MARKET, "prices", PRICES)
    (pid,) = installed.pids(MARKET)
    installed.registry_path.write_bytes(content)
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == "unavailable"
    assert wait_dead(pid)
    assert set(_states(host).values()) == {"unavailable"}


def test_the_host_runs_with_a_read_only_registry_and_version_directory(installed, host):
    paths = [installed.registry_path]
    for root, directories, files in os.walk(installed.version_dir(MARKET)):
        paths += [os.path.join(root, name) for name in [*directories, *files]]
    paths.append(installed.version_dir(MARKET))
    modes = {path: os.lstat(path).st_mode for path in paths}
    try:
        for path, mode in modes.items():
            if not stat.S_ISLNK(mode):
                os.chmod(path, stat.S_IMODE(mode) & ~0o222)
        before = sorted(p.name for p in installed.home.iterdir())
        assert host.call(MARKET, "prices", PRICES)["price_currency"] == "USD"
        assert sorted(p.name for p in installed.home.iterdir()) == before
        assert {p.name for p in (installed.home / MARKET).iterdir()} == {"1.0.0", "cache", "plugin.lock"}
    finally:
        for path, mode in modes.items():
            if not stat.S_ISLNK(mode):
                os.chmod(path, stat.S_IMODE(mode))


def test_a_request_timeout_keeps_the_plugin_running(installed, host, monkeypatch):
    host.call(MARKET, "prices", PRICES)
    monkeypatch.setitem(contract.OPERATIONS["market-data"], "prices", 0.2)
    with pytest.raises(PluginTimeout):
        host.call(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 1.0})
    (pid,) = installed.pids(MARKET)
    assert alive(pid)


def test_a_crash_during_a_request_gives_crashed_and_no_retry(installed, host):
    host.call(MARKET, "prices", PRICES)
    with pytest.raises(PluginCrashed):
        host.call(MARKET, "prices", {**PRICES, "fault": "crash"})
    assert _states(host)[MARKET] == "crashed"
    assert len(installed.pids(MARKET)) == 1
    host.call(MARKET, "prices", PRICES)
    assert len(installed.pids(MARKET)) == 2


def test_a_cancel_ends_the_wait_for_the_exit_of_a_crashed_plugin(installed):
    plugin_host = PluginHost(
        data_dir=lambda: str(installed.data_dir),
        limits=HostLimits(ready_seconds=5.0, stop_grace_seconds=5.0, idle_seconds=600.0),
    )
    try:
        plugin_host.call(MARKET, "prices", PRICES)
        cancel = threading.Event()
        threading.Timer(0.3, cancel.set).start()
        started = time.monotonic()
        with pytest.raises(PluginError) as raised:
            plugin_host.call(MARKET, "prices", {**PRICES, "fault": "crash", "seconds": 3.0}, cancel=cancel)
        assert raised.value.code == "request_cancelled"
        assert time.monotonic() - started < 1.5
    finally:
        plugin_host.stop_all()


@pytest.mark.parametrize(
    ("fault", "error", "code"),
    [
        ("nan", PluginProtocolError, "invalid_json"),
        ("overflow", PluginProtocolError, "invalid_json"),
        ("redirect", PluginProtocolError, "redirect_rejected"),
        ("source_unavailable", PluginProblem, "source_unavailable"),
    ],
)
def test_faulty_responses_are_rejected(installed, host, fault, error, code):
    with pytest.raises(error) as raised:
        host.call(MARKET, "prices", {**PRICES, "fault": fault})
    assert raised.value.code == code


def test_a_response_over_the_limit_is_rejected(installed):
    process, token, ready = _launch(installed)
    try:
        endpoint = client.Endpoint(base_url=f"http://127.0.0.1:{ready['port']}", token=token)
        with pytest.raises(PluginProtocolError) as raised:
            client.request_json(
                endpoint, "POST", "/v1/prices", {**PRICES, "fault": "large", "bytes": 4096}, timeout=5, max_bytes=1024
            )
        assert raised.value.code == "response_too_large"
    finally:
        process.kill()
        process.wait()


def test_a_non_finite_request_body_is_refused_by_the_host(installed, host):
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", {**PRICES, "max_age_hours": float("nan")})
    assert raised.value.code == "invalid_request"


def test_an_abandoned_request_closes_its_connection(installed, host):
    host.call(MARKET, "prices", PRICES)
    cancel = threading.Event()
    threading.Timer(0.2, cancel.set).start()
    started = time.monotonic()
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 5}, cancel=cancel)
    assert raised.value.code == "request_cancelled"
    assert time.monotonic() - started < 3


def test_a_url_entry_uses_its_token_file_and_is_never_stopped(installed, host, tmp_path):
    process = subprocess.Popen(
        installed.entries[MARKET]["command"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        cwd=installed.version_dir(MARKET),
    )
    token = "a" * 64
    handshake = {
        "protocol_version": 1,
        "token": token,
        "grants": {"plugin_cache": str(installed.cache_dir(MARKET))},
        "secrets": {},
        "locale": "en",
        "lock_path": str(installed.home / MARKET / "plugin.lock"),
    }
    process.stdin.write(json.dumps(handshake).encode() + b"\n")
    process.stdin.flush()
    port = json.loads(process.stdout.readline())["port"]
    token_file = tmp_path / "token"
    token_file.write_text(token + "\n", encoding="utf-8")
    try:
        installed.update(
            MARKET, command=None, url=f"http://127.0.0.1:{port}", token_file=str(token_file), inventory_sha256=None
        )
        assert host.call(MARKET, "prices", PRICES)["price_currency"] == "USD"
        host.stop_all()
        assert process.poll() is None
    finally:
        process.kill()
        process.wait()


def test_the_handshake_carries_the_grants_the_confirmed_secrets_and_the_locale(installed, host, monkeypatch):
    credentials = {
        "api_key": {"secret": "fixture_api_key", "env": "FIXTURE_API_KEY"},
        "other": {"secret": "fixture_other", "env": None},
        "absent": {"secret": "fixture_absent", "env": "FIXTURE_ABSENT"},
    }
    installed.update(MARKET, credentials=credentials)
    monkeypatch.setenv("FIXTURE_API_KEY", "from-environment")
    monkeypatch.delenv("FIXTURE_ABSENT", raising=False)
    (installed.data_dir / ".secrets.json").write_text(
        json.dumps({"fixture_api_key": "from-file", "fixture_other": "other-from-file"}), encoding="utf-8"
    )
    host.call(MARKET, "prices", PRICES)
    host.call(TAX, "analysisForm", {"analysis": {}, "locale": "en"})
    market = json.loads((installed.cache_dir(MARKET) / "received.json").read_text(encoding="utf-8"))
    assert market["handshake"] == {
        "protocol_version": 1,
        "grants": {"plugin_cache": str(installed.cache_dir(MARKET))},
        "secrets": {"api_key": "from-environment", "other": "other-from-file"},
        "locale": "en",
        "lock_path": str(installed.home / MARKET / "plugin.lock"),
    }
    exposed = " ".join(market["argv"]) + " ".join(f"{k}={v}" for k, v in market["environment"].items())
    assert "from-environment" not in exposed and "other-from-file" not in exposed
    assert set(market["environment"]) <= {*launcher.ENVIRONMENT_ALLOWLIST, *launcher.MARKET_DATA_ENVIRONMENT}
    tax = json.loads((installed.cache_dir(TAX) / "received.json").read_text(encoding="utf-8"))
    assert tax["handshake"]["grants"] == {
        "tax_dir": str(installed.data_dir / "tax" / "ZZ"),
        "plugin_cache": str(installed.cache_dir(TAX)),
    }


@pytest.mark.parametrize("fault", ["no_ready", "exit_before_ready"])
def test_a_start_without_a_ready_line_is_crashed_after_one_new_start(installed, fault):
    plugin_host = PluginHost(
        data_dir=lambda: str(installed.data_dir),
        limits=HostLimits(ready_seconds=1.0, stop_grace_seconds=0.5),
    )
    installed.set_fault(MARKET, start=fault)
    try:
        with pytest.raises(PluginError) as raised:
            plugin_host.call(MARKET, "prices", PRICES)
        assert raised.value.code == "crashed"
        assert len(installed.pids(MARKET)) == 2
        assert all(wait_dead(pid) for pid in installed.pids(MARKET))
        installed.set_fault(MARKET)
        assert plugin_host.ensure_started(MARKET) == "ready"
    finally:
        plugin_host.stop_all()


def test_info_with_beta_uses_the_longer_timeout_class():
    assert contract.operation_timeout("market-data", "info", {"beta": True}) == contract.MEDIUM_SECONDS
    assert contract.operation_timeout("market-data", "info", {"beta": False}) == contract.SHORT_SECONDS
    assert contract.operation_timeout("tax", "computeBatch", {}) == contract.LONG_SECONDS


def test_busy_clears_after_the_first_host_stops_the_plugin(installed, host, tmp_path):
    host.call(MARKET, "prices", PRICES)
    script = tmp_path / "second_host.py"
    script.write_text(
        textwrap.dedent(
            f"""
            import sys
            from server.plugins.host import PluginHost
            host = PluginHost(data_dir=lambda: {str(installed.data_dir)!r})
            print(host.ensure_started({MARKET!r}), flush=True)
            sys.stdin.readline()
            print(host.ensure_started({MARKET!r}), flush=True)
            host.stop_all()
            """
        ),
        encoding="utf-8",
    )
    second = subprocess.Popen(
        [sys.executable, str(script)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env={**os.environ, "PYTHONPATH": os.getcwd()},
    )
    try:
        assert second.stdout.readline().strip() == "busy"
        host.stop_all()
        second.stdin.write("\n")
        second.stdin.flush()
        assert second.stdout.readline().strip() == "ready"
        assert second.wait(timeout=30) == 0
    finally:
        second.kill()
        second.wait()


def test_a_url_entry_with_a_wrong_revision_is_not_used_and_not_stopped(installed, host, tmp_path):
    installed.set_fault(MARKET, start="wrong_revision")
    process = subprocess.Popen(
        installed.entries[MARKET]["command"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        cwd=installed.version_dir(MARKET),
    )
    handshake = {
        "protocol_version": 1,
        "token": "b" * 64,
        "grants": {"plugin_cache": str(installed.cache_dir(MARKET))},
        "secrets": {},
        "locale": "en",
        "lock_path": str(installed.home / MARKET / "plugin.lock"),
    }
    process.stdin.write(json.dumps(handshake).encode() + b"\n")
    process.stdin.flush()
    port = json.loads(process.stdout.readline())["port"]
    token_file = tmp_path / "token"
    token_file.write_text("b" * 64, encoding="utf-8")
    try:
        installed.update(
            MARKET, command=None, url=f"http://127.0.0.1:{port}", token_file=str(token_file), inventory_sha256=None
        )
        with pytest.raises(PluginError) as raised:
            host.call(MARKET, "prices", PRICES)
        assert raised.value.code == "incompatible_contract"
        assert process.poll() is None
    finally:
        process.kill()
        process.wait()


def test_the_status_list_does_not_wait_for_a_request_in_flight(installed, host):
    host.call(MARKET, "prices", PRICES)
    worker = threading.Thread(target=host.call, args=(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 2.0}))
    worker.start()
    time.sleep(0.3)
    installed.registry_path.write_bytes(b"{not json")
    started = time.monotonic()
    states = _states(host)
    assert time.monotonic() - started < 0.5
    assert set(states.values()) == {"unavailable"}
    worker.join()
    (pid,) = installed.pids(MARKET)
    assert wait_dead(pid)


@pytest.mark.parametrize(
    ("fault", "code", "starts"),
    [
        ("bad_capabilities", "incompatible_contract", 1),
        ("manifest_error", "crashed", 2),
        ("health_error", "crashed", 2),
    ],
)
def test_a_failed_or_invalid_manifest_or_health_response_stops_the_plugin(installed, host, fault, code, starts):
    installed.set_fault(MARKET, start=fault)
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == code
    assert len(installed.pids(MARKET)) == starts
    assert all(wait_dead(pid) for pid in installed.pids(MARKET))


def test_a_response_that_is_not_json_is_rejected(installed, host):
    with pytest.raises(PluginProtocolError) as raised:
        host.call(MARKET, "prices", {**PRICES, "fault": "text"})
    assert raised.value.code == "invalid_content_type"


def test_an_executable_without_the_execute_bit_is_a_missing_executable(installed, host):
    (installed.version_dir(MARKET) / "bin" / "fixture-plugin").chmod(0o644)
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == "missing_executable"
    assert _states(host)[MARKET] == "missing_executable"


def test_an_entry_change_during_a_start_restarts_the_plugin_on_the_next_call(installed, host):
    installed.set_fault(MARKET, start="slow_ready")
    worker = threading.Thread(target=host.ensure_started, args=(MARKET,))
    worker.start()
    time.sleep(0.3)
    installed.set_fault(MARKET)
    installed.update(MARKET, command=[*installed.entries[MARKET]["command"], "--changed"])
    assert host.refresh().entries[MARKET].command[-1] == "--changed"
    worker.join()
    (first,) = installed.pids(MARKET)
    host.call(MARKET, "prices", PRICES)
    assert wait_dead(first)
    assert len(installed.pids(MARKET)) == 2


def test_a_drain_of_one_plugin_does_not_block_another_plugin(installed, host):
    host.call(MARKET, "prices", PRICES)
    host.call(TAX, "analysisForm", {"analysis": {}, "locale": "en"})
    slow = threading.Thread(target=host.call, args=(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 2.0}))
    slow.start()
    time.sleep(0.3)
    installed.update(MARKET, command=[*installed.entries[MARKET]["command"], "--changed"])
    draining = threading.Thread(target=host.call, args=(MARKET, "prices", PRICES))
    draining.start()
    time.sleep(0.3)
    started = time.monotonic()
    host.call(TAX, "analysisForm", {"analysis": {}, "locale": "en"})
    assert time.monotonic() - started < 1.0
    slow.join()
    draining.join()


def test_a_registry_that_breaks_during_a_start_leaves_no_plugin_running(installed, host):
    installed.set_fault(MARKET, start="slow_ready")
    result = {}
    worker = threading.Thread(target=lambda: result.setdefault("state", host.ensure_started(MARKET)))
    worker.start()
    time.sleep(0.3)
    installed.registry_path.write_bytes(b"{not json")
    worker.join()
    assert result["state"] == "unavailable"
    assert all(wait_dead(pid) for pid in installed.pids(MARKET))


def test_a_running_plugin_stops_when_its_confirmation_is_removed(installed, host):
    host.call(MARKET, "prices", PRICES)
    (pid,) = installed.pids(MARKET)
    installed.update(MARKET, confirm=False)
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES)
    assert raised.value.code == "unconfirmed"
    assert wait_dead(pid)


def test_the_unavailable_state_clears_when_the_registry_is_repaired(installed, host):
    host.call(MARKET, "prices", PRICES)
    good = installed.registry_path.read_bytes()
    installed.registry_path.write_bytes(b"{not json")
    host.refresh()
    assert _states(host)[MARKET] == "unavailable"
    installed.registry_path.write_bytes(good)
    host.refresh()
    assert _states(host)[MARKET] == "confirmed"


@pytest.mark.parametrize(
    "content", ["{broken", '{"fixture_api_key": ' + "9" * 5000 + "}"], ids=["invalid", "huge_integer"]
)
def test_a_corrupt_secrets_file_makes_the_plugin_unavailable(installed, host, content):
    installed.update(MARKET, credentials={"api_key": {"secret": "fixture_api_key", "env": None}})
    (installed.data_dir / ".secrets.json").write_text(content, encoding="utf-8")
    assert host.ensure_started(MARKET) == "unavailable"
    assert installed.pids(MARKET) == []


def test_a_command_that_leaves_the_version_directory_is_not_started(installed, host, tmp_path):
    outside = installed.home / MARKET / "outside.sh"
    outside.write_text("#!/bin/sh\ntouch started\n", encoding="utf-8")
    outside.chmod(0o755)
    installed.update(MARKET, command=[str(installed.version_dir(MARKET) / ".." / "outside.sh")])
    assert host.ensure_started(MARKET) == "inventory_mismatch"
    assert not (installed.version_dir(MARKET) / "started").exists()


def test_a_slow_response_is_limited_by_the_request_deadline(installed, host, monkeypatch):
    host.call(MARKET, "prices", PRICES)
    monkeypatch.setitem(contract.OPERATIONS["market-data"], "prices", 0.5)
    started = time.monotonic()
    with pytest.raises(PluginTimeout):
        host.call(MARKET, "prices", {**PRICES, "fault": "drip"})
    assert time.monotonic() - started < 1.5


def test_a_cancelled_request_is_not_sent(installed, host):
    host.call(MARKET, "prices", PRICES)
    (pid,) = installed.pids(MARKET)
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", {**PRICES, "fault": "crash"}, cancel=cancel)
    assert raised.value.code == "request_cancelled"
    time.sleep(0.3)
    assert alive(pid)
    assert installed.pids(MARKET) == [pid]


@pytest.mark.parametrize("fault", ["health_list", "deep_ready"])
def test_a_malformed_start_answer_leaves_no_process(installed, host, fault):
    installed.set_fault(MARKET, start=fault)
    assert host.ensure_started(MARKET) == "crashed"
    assert installed.pids(MARKET)
    assert all(wait_dead(pid) for pid in installed.pids(MARKET))


def test_a_free_text_problem_code_is_not_passed_on(installed, host):
    with pytest.raises(PluginProblem) as raised:
        host.call(MARKET, "prices", {**PRICES, "fault": "free_text_code"})
    assert raised.value.code == "plugin_problem"


def test_a_closing_slow_response_is_limited_by_the_request_deadline(installed, host, monkeypatch):
    host.call(MARKET, "prices", PRICES)
    monkeypatch.setitem(contract.OPERATIONS["market-data"], "prices", 0.5)
    started = time.monotonic()
    with pytest.raises(PluginTimeout):
        host.call(MARKET, "prices", {**PRICES, "fault": "drip_close"})
    assert time.monotonic() - started < 1.5


def test_a_call_that_waits_for_the_semaphore_can_be_cancelled(installed, host):
    installed.set_fault(MARKET, max_concurrency=1, operations=["prices", "info"])
    blocker = threading.Thread(target=host.call, args=(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 2.0}))
    blocker.start()
    time.sleep(0.3)
    cancel = threading.Event()
    threading.Timer(0.2, cancel.set).start()
    started = time.monotonic()
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES, cancel=cancel)
    assert raised.value.code == "request_cancelled"
    assert time.monotonic() - started < 1.0
    blocker.join()


def test_the_tax_grant_is_absolute_for_a_relative_data_directory(installed, monkeypatch):
    monkeypatch.chdir(installed.data_dir.parent)
    plugin_host = PluginHost(data_dir=lambda: "data", limits=FAST)
    try:
        plugin_host.call(TAX, "analysisForm", {"analysis": {}, "locale": "en"})
    finally:
        plugin_host.stop_all()
    received = json.loads((installed.cache_dir(TAX) / "received.json").read_text(encoding="utf-8"))
    assert received["handshake"]["grants"]["tax_dir"] == str((installed.data_dir / "tax" / "ZZ").resolve())


def test_the_list_shows_confirmed_after_a_failed_start_is_confirmed(installed, host):
    installed.update(MARKET, confirm=False)
    assert host.ensure_started(MARKET) == "unconfirmed"
    installed.update(MARKET)
    assert _states(host)[MARKET] == "confirmed"


def test_a_registry_change_seen_by_another_plugin_does_not_wait_for_the_drain(installed, host):
    host.call(MARKET, "prices", PRICES)
    host.call(TAX, "analysisForm", {"analysis": {}, "locale": "en"})
    slow = threading.Thread(target=host.call, args=(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 2.0}))
    slow.start()
    time.sleep(0.3)
    installed.update(MARKET, command=[*installed.entries[MARKET]["command"], "--changed"])
    started = time.monotonic()
    host.call(TAX, "analysisForm", {"analysis": {}, "locale": "en"})
    assert time.monotonic() - started < 1.0
    slow.join()


def test_a_lost_url_endpoint_is_crashed_and_the_next_call_reads_the_token_again(installed, host, tmp_path):
    command = installed.entries[MARKET]["command"]

    def serve(token):
        process = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=installed.version_dir(MARKET),
        )
        handshake = {
            "protocol_version": 1,
            "token": token,
            "grants": {"plugin_cache": str(installed.cache_dir(MARKET))},
            "secrets": {},
            "locale": "en",
            "lock_path": str(installed.home / MARKET / "plugin.lock"),
        }
        process.stdin.write(json.dumps(handshake).encode() + b"\n")
        process.stdin.flush()
        return process, json.loads(process.stdout.readline())["port"]

    first, port = serve("d" * 64)
    token_file = tmp_path / "token"
    token_file.write_text("d" * 64, encoding="utf-8")
    second = None
    try:
        installed.update(
            MARKET, command=None, url=f"http://127.0.0.1:{port}", token_file=str(token_file), inventory_sha256=None
        )
        host.call(MARKET, "prices", PRICES)
        first.kill()
        first.wait()
        with pytest.raises(PluginCrashed):
            host.call(MARKET, "prices", PRICES)
        deadline = time.monotonic() + 5
        while _states(host)[MARKET] != "crashed" and time.monotonic() < deadline:
            time.sleep(0.05)
        assert _states(host)[MARKET] == "crashed"
        second, second_port = serve("e" * 64)
        token_file.write_text("e" * 64, encoding="utf-8")
        installed.update(MARKET, url=f"http://127.0.0.1:{second_port}")
        assert host.call(MARKET, "prices", PRICES)["price_currency"] == "USD"
    finally:
        for process in (first, second):
            if process is not None:
                process.kill()
                process.wait()


class _DeveloperPlugin:
    def __init__(self, entry: dict) -> None:
        self.token = "f" * 64
        self.rejection = "problem"
        self.reply: tuple[int, str, bytes, int] | None = None
        manifest = {key: entry[key] for key in ("id", "family", "version", "contract_version", "contract_revision")}
        manifest["capabilities"] = {"operations": ["prices"], "max_concurrency": 2}
        plugin = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args) -> None:
                pass

            def _send(self, status: int, payload: dict) -> None:
                body = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json" if status < 400 else "application/problem+json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _route(self) -> None:
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                if self.headers.get("Authorization") != f"Bearer {plugin.token}" and plugin.rejection != "problem":
                    media_type, body = {
                        "plain": ("text/plain", b"unauthorized"),
                        "json_empty": ("application/json", b""),
                        "json_string": ("application/json", b'"unauthorized"'),
                    }[plugin.rejection]
                    self.send_response(401)
                    self.send_header("Content-Type", media_type)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                elif self.headers.get("Authorization") != f"Bearer {plugin.token}":
                    self._send(401, {"type": "about:blank", "title": "token", "status": 401, "code": "token_rejected"})
                elif self.path == "/v1/manifest":
                    self._send(200, manifest)
                elif self.path == "/v1/health":
                    self._send(200, {"status": "ok", "tools": []})
                elif plugin.reply is not None:
                    status, media_type, body, declared = plugin.reply
                    self.send_response(status)
                    self.send_header("Content-Type", media_type)
                    self.send_header("Content-Length", str(declared))
                    self.end_headers()
                    self.wfile.write(body)
                    self.close_connection = True
                else:
                    self._send(200, {"price_currency": "USD"})

            do_GET = _route
            do_POST = _route

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.port = self.server.server_address[1]

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.mark.parametrize("rejection", ["problem", "plain", "json_empty", "json_string"])
def test_a_url_endpoint_with_a_new_token_is_used_after_one_rejected_call(installed, host, tmp_path, rejection):
    developer = _DeveloperPlugin(installed.entries[MARKET])
    developer.rejection = rejection
    token_file = tmp_path / "token"
    token_file.write_text(developer.token, encoding="utf-8")
    try:
        installed.update(
            MARKET,
            command=None,
            url=f"http://127.0.0.1:{developer.port}",
            token_file=str(token_file),
            inventory_sha256=None,
        )
        assert host.call(MARKET, "prices", PRICES) == {"price_currency": "USD"}
        developer.token = "9" * 64
        token_file.write_text(developer.token, encoding="utf-8")
        with pytest.raises(PluginProblem):
            host.call(MARKET, "prices", PRICES)
        deadline = time.monotonic() + 5
        while _states(host)[MARKET] != "crashed" and time.monotonic() < deadline:
            time.sleep(0.05)
        assert host.call(MARKET, "prices", PRICES) == {"price_currency": "USD"}
    finally:
        developer.close()


def test_a_token_file_with_two_lines_makes_a_url_entry_unavailable(installed, host, tmp_path):
    developer = _DeveloperPlugin(installed.entries[MARKET])
    token_file = tmp_path / "token"
    token_file.write_text("abc\ndef\n", encoding="utf-8")
    try:
        installed.update(
            MARKET,
            command=None,
            url=f"http://127.0.0.1:{developer.port}",
            token_file=str(token_file),
            inventory_sha256=None,
        )
        assert host.ensure_started(MARKET) == "unavailable"
    finally:
        developer.close()


def test_a_cancel_does_not_wait_for_the_drain_of_a_changed_entry(installed, host):
    host.call(MARKET, "prices", PRICES)
    slow = threading.Thread(target=host.call, args=(MARKET, "prices", {**PRICES, "fault": "slow", "seconds": 3.0}))
    slow.start()
    time.sleep(0.3)
    installed.update(MARKET, command=[*installed.entries[MARKET]["command"], "--changed"])
    host.refresh()
    cancel = threading.Event()
    threading.Timer(0.1, cancel.set).start()
    started = time.monotonic()
    with pytest.raises(PluginError) as raised:
        host.call(MARKET, "prices", PRICES, cancel=cancel)
    assert raised.value.code == "request_cancelled"
    assert time.monotonic() - started < 1.0
    slow.join()
    assert len(installed.pids(MARKET)) == 1


@pytest.mark.parametrize(
    ("reply", "code"),
    [
        ((200, "application/json", b'{"price_currency":"USD"}', 256), "plugin_crashed"),
        ((201, "application/json", b"{", 1), "invalid_json"),
    ],
)
def test_a_short_or_malformed_reply_of_a_url_endpoint_is_an_error(installed, host, tmp_path, reply, code):
    developer = _DeveloperPlugin(installed.entries[MARKET])
    token_file = tmp_path / "token"
    token_file.write_text(developer.token, encoding="utf-8")
    try:
        installed.update(
            MARKET,
            command=None,
            url=f"http://127.0.0.1:{developer.port}",
            token_file=str(token_file),
            inventory_sha256=None,
        )
        developer.reply = reply
        with pytest.raises(PluginError) as raised:
            host.call(MARKET, "prices", PRICES)
        assert raised.value.code == code
    finally:
        developer.close()


def _upload(boundary: str, parts: list[tuple[str, str | None, bytes]]) -> client.Content:
    data = b""
    for field_name, filename, payload in parts:
        disposition = f'form-data; name="{field_name}"' + (f'; filename="{filename}"' if filename else "")
        data += (
            f"--{boundary}\r\nContent-Disposition: {disposition}\r\n"
            "Content-Type: application/octet-stream\r\n\r\n".encode()
            + payload
            + b"\r\n"
        )
    return client.Content(f"multipart/form-data; boundary={boundary}", data + f"--{boundary}--\r\n".encode())


def test_a_tax_source_over_twenty_mib_goes_in_as_multipart_and_comes_back_as_pdf(installed, host):
    uploaded = b"%PDF-1.7\n%" + b"s" * (21 * 1024 * 1024) + b"\n%%EOF\n"
    upload = _upload("fixture-boundary", [("note", None, b"ignored"), ("files", "uploaded.pdf", uploaded)])
    stored = host.call(TAX, "putSource", upload)
    assert stored == {"results": [{"name": "uploaded.pdf", "status": "stored", "code": None, "warnings": []}]}
    assert host.call(TAX, "getSourceContent", {"name": "uploaded.pdf"}) == client.Content("application/pdf", uploaded)
    with pytest.raises(PluginProblem) as missing:
        host.call(TAX, "getSourceContent", {"name": "missing.pdf"})
    assert (missing.value.code, missing.value.http_status) == ("source_not_found", 404)
    with pytest.raises(PluginProtocolError) as raised:
        host.call(TAX, "getSourceContent", {"name": "uploaded.pdf", "fault": "large", "bytes": 8})
    assert raised.value.code == "invalid_content_type"


@pytest.mark.parametrize(
    ("operation", "body"),
    [
        ("putSource", {"files": []}),
        ("putSource", client.Content("application/json", b"{}")),
        ("putSource", client.Content("multipart/form-data; boundary=b\r\nX-Injected: 1", b"")),
        ("putSource", client.Content("multipart/form-data; boundary=\u20ac", b"")),
        ("analysisForm", client.Content("application/json", b"{}")),
    ],
)
def test_a_body_that_does_not_fit_the_operation_is_refused(installed, host, operation, body):
    with pytest.raises(PluginError) as raised:
        host.call(TAX, operation, body)
    assert (raised.value.code, raised.value.status_code) == ("invalid_request", 422)


@pytest.mark.parametrize(
    "name", ["sample file.pdf", " source.pdf ", "<source.pdf>", '"source.pdf"', "=?utf-8?q?source=2Epdf?="]
)
def test_a_source_name_that_the_contract_does_not_allow_is_rejected(installed, host, name):
    stored = b"%PDF-1.7\n%stored\n%%EOF\n"
    host.call(TAX, "putSource", _upload("fixture-boundary", [("files", "source.pdf", stored)]))
    upload = _upload("fixture-boundary", [("files", name, b"%PDF-1.7\n%%EOF\n")])
    assert host.call(TAX, "putSource", upload) == {
        "results": [{"name": "rejected", "status": "rejected", "code": "invalid_name", "warnings": []}]
    }
    assert host.call(TAX, "getSourceContent", {"name": "source.pdf"}).data == stored


def test_a_read_during_a_replacement_gets_one_whole_version(installed, host):
    versions = [b"%PDF-1.7\n%" + bytes([letter]) * (1024 * 1024) + b"\n%%EOF\n" for letter in b"ab"]
    host.call(TAX, "putSource", _upload("fixture-boundary", [("files", "same.pdf", versions[0])]))
    stop = threading.Event()

    def replace() -> int:
        turn = 0
        while not stop.is_set():
            turn += 1
            host.call(TAX, "putSource", _upload("fixture-boundary", [("files", "same.pdf", versions[turn % 2])]))
        return turn

    with ThreadPoolExecutor(max_workers=1) as pool:
        writer = pool.submit(replace)
        try:
            reads = [host.call(TAX, "getSourceContent", {"name": "same.pdf"}).data for _ in range(60)]
        finally:
            stop.set()
        replacements = writer.result()
    assert replacements >= 2
    assert set(reads) == set(versions)


def test_an_error_over_the_json_limit_is_refused_also_for_a_pdf_operation():
    problem = json.dumps(
        {
            "type": "about:blank",
            "title": "x",
            "status": 404,
            "code": "source_not_found",
            "detail": "x" * (21 * 1024 * 1024),
        }
    ).encode()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            self.send_response(404)
            self.send_header("Content-Type", "application/problem+json")
            self.send_header("Content-Length", str(len(problem)))
            self.end_headers()
            self.wfile.write(problem)

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        endpoint = client.Endpoint(base_url=f"http://127.0.0.1:{server.server_address[1]}", token="f" * 64)
        with pytest.raises(PluginProtocolError) as raised:
            client.request(
                endpoint,
                "POST",
                "/v1/getSourceContent",
                client.json_content({"name": "missing.pdf"}),
                accept="application/pdf",
                timeout=30,
                max_bytes=contract.operation_response_limit("tax", "getSourceContent"),
            )
        assert raised.value.code == "response_too_large"
    finally:
        server.shutdown()
        server.server_close()


def test_a_source_name_at_the_contract_limit_goes_in_and_comes_back(installed, host):
    name = "a" * 251 + ".pdf"
    pdf = b"%PDF-1.7\n%%EOF\n"
    stored = host.call(TAX, "putSource", _upload("fixture-boundary", [("files", name, pdf)]))
    assert stored["results"][0]["status"] == "stored"
    assert host.call(TAX, "getSourceContent", {"name": name}) == client.Content("application/pdf", pdf)


def test_an_explicit_limit_of_a_json_call_also_applies_to_its_error():
    problem = json.dumps(
        {
            "type": "about:blank",
            "title": "x",
            "status": 400,
            "code": "fixture_error",
            "detail": "x" * (21 * 1024 * 1024),
        }
    ).encode()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            self.send_response(400)
            self.send_header("Content-Type", "application/problem+json")
            self.send_header("Content-Length", str(len(problem)))
            self.end_headers()
            self.wfile.write(problem)

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        endpoint = client.Endpoint(base_url=f"http://127.0.0.1:{server.server_address[1]}", token="f" * 64)
        with pytest.raises(PluginProblem) as raised:
            client.request_json(endpoint, "POST", "/v1/prices", {}, timeout=30, max_bytes=22 * 1024 * 1024)
        assert raised.value.code == "fixture_error"
    finally:
        server.shutdown()
        server.server_close()


def test_an_upload_without_its_closing_boundary_keeps_the_stored_source(installed, host):
    kept = b"%PDF-1.7\nkept\n%%EOF\n"
    host.call(TAX, "putSource", _upload("fixture-boundary", [("files", "kept.pdf", kept)]))
    whole = _upload("fixture-boundary", [("files", "kept.pdf", b"%PDF-1.7\npartial")])
    cut = client.Content(whole.media_type, whole.data[: -len(b"\r\n--fixture-boundary--\r\n")])
    with pytest.raises(PluginProblem) as raised:
        host.call(TAX, "putSource", cut)
    assert raised.value.code == "invalid_multipart"
    assert host.call(TAX, "getSourceContent", {"name": "kept.pdf"}) == client.Content("application/pdf", kept)


def test_a_pdf_of_exactly_fifty_mib_comes_back_and_one_byte_more_does_not(installed, host):
    limit = 50 * 1024 * 1024
    assert contract.operation_response_limit("tax", "getSourceContent") == limit
    head, tail = b"%PDF-1.7\n%", b"\n%%EOF\n"
    for name, size in (("limit.pdf", limit), ("over.pdf", limit + 1)):
        pdf = head + b"s" * (size - len(head) - len(tail)) + tail
        host.call(TAX, "putSource", _upload("fixture-boundary", [("files", name, pdf)]))
    assert len(host.call(TAX, "getSourceContent", {"name": "limit.pdf"}).data) == limit
    with pytest.raises(PluginProtocolError) as raised:
        host.call(TAX, "getSourceContent", {"name": "over.pdf"})
    assert raised.value.code == "response_too_large"
