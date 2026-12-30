import json
import logging
import os
import stat

import pytest
from httpx import ASGITransport, AsyncClient

from server.api import app
from server.features.stock_selection import routes as stock_selection_routes
from server.platform import runtime
from server.platform.market_data.provider import ProviderUnavailable, SourceInvalid
from server.plugins import market
from server.plugins import routes as plugin_routes
from server.plugins.errors import PluginTimeout, PluginUnavailable
from server.plugins.host import HostLimits, PluginHost
from tests.market_fixture import MarketFixture, fund_meta, problem

MARKET = "meridian-fixture-market"
CREDENTIALS = {"api_key": {"secret": "sharadar_api_key", "env": "SHARADAR_API_KEY"}}
PRICES = {"ticker": "SYN", "start": None, "force_refresh": False, "max_age_hours": 168}
FAST = HostLimits(ready_seconds=5.0, stop_grace_seconds=0.5, idle_seconds=600.0)
CANARY = "synthetic-canary-value"


@pytest.fixture
def client():
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.fixture
def sharadar(installed, monkeypatch):
    monkeypatch.setattr(runtime._state, "data_dir", str(installed.data_dir))
    monkeypatch.delenv("SHARADAR_API_KEY", raising=False)
    installed.update(MARKET, binding={"provider_id": "sharadar"}, credentials=CREDENTIALS)
    yield installed
    plugin_routes.host.stop_all()


def _credentials(plugin_id=MARKET) -> str:
    return f"/api/plugins/{plugin_id}/credentials"


def _store_key(installed, value="synthetic-stored-key"):
    (installed.data_dir / ".secrets.json").write_text(json.dumps({"sharadar_api_key": value}), encoding="utf-8")


async def test_without_a_registry_entry_the_credential_state_is_unknown(tmp_path, monkeypatch, client):
    monkeypatch.setenv("MERIDIAN_PLUGIN_REGISTRY", str(tmp_path / "home" / "registry.json"))
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    status = await client.get(_credentials("meridian-provider-sharadar"))
    saved = await client.put(_credentials("meridian-provider-sharadar"), json={"value": "synthetic-key"})
    removed = await client.delete(_credentials("meridian-provider-sharadar"))

    assert (status.status_code, status.json()) == (200, {"configured": None, "source": None})
    assert (saved.status_code, saved.json()["detail"]) == (404, "plugin_not_registered")
    assert (removed.status_code, removed.json()["detail"]) == (404, "plugin_not_registered")


async def test_the_credential_state_reads_host_storage_and_starts_no_plugin(sharadar, client, monkeypatch):
    absent = await client.get(_credentials())
    _store_key(sharadar)
    stored = await client.get(_credentials())
    monkeypatch.setenv("SHARADAR_API_KEY", "synthetic-environment-key")
    environment = await client.get(_credentials())

    assert absent.json() == {"configured": False, "source": None}
    assert stored.json() == {"configured": True, "source": "file"}
    assert environment.json() == {"configured": True, "source": "env"}
    assert sharadar.pids(MARKET) == []


async def test_an_invalid_secrets_file_is_an_error_and_stays_unchanged(sharadar, client):
    secrets_file = sharadar.data_dir / ".secrets.json"
    secrets_file.write_text("not json", encoding="utf-8")

    status = await client.get(_credentials())
    removed = await client.delete(_credentials())

    assert status.status_code == removed.status_code == 500
    assert secrets_file.read_text(encoding="utf-8") == "not json"


async def test_a_new_key_is_checked_by_the_plugin_stored_and_the_plugin_stopped(sharadar, client, monkeypatch):
    calls, stops = [], []

    def call(plugin_id, operation, body, **_kwargs):
        calls.append((plugin_id, operation, body))
        return {
            "valid": body["candidate"] == "synthetic-good-key",
            "code": None if body["candidate"] == "synthetic-good-key" else "key_rejected",
        }

    monkeypatch.setattr(plugin_routes.host, "call", call)
    monkeypatch.setattr(plugin_routes.host, "stop", stops.append)

    rejected = await client.put(_credentials(), json={"value": "synthetic-bad-key"})
    assert not (sharadar.data_dir / ".secrets.json").exists()
    saved = await client.put(_credentials(), json={"value": "  synthetic-good-key  "})

    assert (rejected.status_code, rejected.json()["detail"]) == (401, "key_rejected")
    assert (saved.status_code, saved.json()) == (200, {"status": "ok", "source": "file"})
    assert "synthetic-good-key" not in saved.text and "synthetic-bad-key" not in rejected.text
    assert calls[-1] == (MARKET, "validateCredentials", {"secret_name": "api_key", "candidate": "synthetic-good-key"})
    secrets_file = sharadar.data_dir / ".secrets.json"
    assert json.loads(secrets_file.read_text(encoding="utf-8")) == {"sharadar_api_key": "synthetic-good-key"}
    assert stat.S_IMODE(os.stat(secrets_file).st_mode) == 0o600
    assert stops == [MARKET]


async def test_a_key_longer_than_the_contract_limit_is_rejected_before_the_plugin(sharadar, client, monkeypatch):
    monkeypatch.setattr(plugin_routes.host, "call", lambda *_args, **_kwargs: pytest.fail("the plug-in was called"))

    response = await client.put(_credentials(), json={"value": "x" * 4097})

    assert response.status_code == 422


async def test_a_delete_removes_only_a_stored_key(sharadar, client, monkeypatch):
    stops = []
    monkeypatch.setattr(plugin_routes.host, "stop", stops.append)
    (sharadar.data_dir / ".secrets.json").write_text(
        json.dumps({"sharadar_api_key": "synthetic-stored-key", "other": "kept"}), encoding="utf-8"
    )
    monkeypatch.setenv("SHARADAR_API_KEY", "synthetic-environment-key")
    from_environment = await client.delete(_credentials())
    monkeypatch.delenv("SHARADAR_API_KEY")
    removed = await client.delete(_credentials())

    assert (from_environment.status_code, from_environment.json()["detail"]) == (409, "credential_from_environment")
    assert removed.status_code == 200
    assert json.loads((sharadar.data_dir / ".secrets.json").read_text(encoding="utf-8")) == {"other": "kept"}
    assert stops == [MARKET]


async def test_a_developer_url_entry_reports_its_own_credentials_and_refuses_writes(sharadar, client, tmp_path):
    token = tmp_path / "token"
    token.write_text("synthetic-token", encoding="utf-8")
    sharadar.update(MARKET, command=None, inventory_sha256=None, url="http://127.0.0.1:9", token_file=str(token))

    status = await client.get(_credentials())
    saved = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert status.json() == {"configured": True, "source": "developer"}
    assert (saved.status_code, saved.json()["detail"]) == (409, "developer_entry")


async def test_an_unready_plugin_gives_502_while_the_credential_state_stays_exact(sharadar, client):
    absent = await client.get(_credentials())
    _store_key(sharadar)
    sharadar.set_fault(MARKET, start="exit_before_ready")
    present = await client.get(_credentials())
    unready = await client.post("/api/download", json={"tickers": ["SPY"], "data_source": "sharadar"})

    assert (absent.status_code, absent.json()["configured"]) == (200, False)
    assert (present.status_code, present.json()["configured"]) == (200, True)
    assert unready.status_code == 502
    assert unready.json()["detail"] == "The sharadar market-data plug-in is not ready (state crashed)"


SIMULATION = {
    "tickers": ["SPY"],
    "data_source": "sharadar",
    "glide": {
        "start_weights": [{"ticker": "SPY", "weight": 1.0}],
        "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        "glide_years": 0,
    },
}
NAMED_PROVIDER_REQUESTS = [
    ("post", "/api/download", {"tickers": ["SPY"], "data_source": "sharadar"}),
    ("post", "/api/simulate", SIMULATION),
    ("get", "/api/validate-ticker?ticker=AAPL&data_source=sharadar", None),
]


async def _request(client, method, path, body):
    return await (client.get(path) if body is None else getattr(client, method)(path, json=body))


@pytest.mark.parametrize(("method", "path", "body"), NAMED_PROVIDER_REQUESTS)
async def test_each_named_provider_request_without_a_key_gives_422_with_a_text_detail(
    sharadar, client, method, path, body
):
    response = await _request(client, method, path, body)

    assert response.status_code == 422
    assert response.json()["detail"] == "data_source='sharadar' requires a configured API key"


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("post", "/api/download", {"tickers": ["SPY"], "data_source": "sharadar"}),
        ("get", "/api/data-range?tickers=SPY&data_source=sharadar", None),
        ("post", "/api/screen", {"tickers": ["AAPL"], "data_source": "sharadar"}),
        ("post", "/api/valuation", {"tickers": ["AAPL"], "data_source": "sharadar"}),
        ("get", "/api/validate-ticker?ticker=AAPL&data_source=sharadar", None),
        ("post", "/api/cluster", {"data_source": "sharadar"}),
        ("post", "/api/simulate", SIMULATION),
        ("post", "/api/backtest", {"weights": [{"ticker": "SPY", "weight": 1.0}], "data_source": "sharadar"}),
        ("post", "/api/optimize", {"tickers": ["SPY", "AGG"], "data_source": "sharadar"}),
    ],
)
async def test_a_stored_key_without_a_registry_entry_fails_closed_with_503(
    tmp_path, monkeypatch, client, method, path, body
):
    monkeypatch.setenv("MERIDIAN_PLUGIN_REGISTRY", str(tmp_path / "home" / "registry.json"))
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    (tmp_path / ".secrets.json").write_text(json.dumps({"sharadar_api_key": "synthetic-key"}), encoding="utf-8")

    response = await (client.get(path) if body is None else getattr(client, method)(path, json=body))

    assert response.status_code == 503
    assert response.json()["detail"] == "The sharadar market-data plug-in is not installed"


async def test_an_environment_key_does_not_read_the_secrets_file(sharadar, client, monkeypatch):
    (sharadar.data_dir / ".secrets.json").write_text("not json", encoding="utf-8")
    monkeypatch.setenv("SHARADAR_API_KEY", "synthetic-environment-key")

    status = await client.get(_credentials())
    removed = await client.delete(_credentials())

    assert status.json() == {"configured": True, "source": "env"}
    assert (removed.status_code, removed.json()["detail"]) == (409, "credential_from_environment")


@pytest.mark.parametrize(
    ("fault", "status"),
    [
        (SourceInvalid("/v1/validate"), 502),
        (ProviderUnavailable("plugin_crashed", "/v1/validate", status_code=502), 502),
        (ProviderUnavailable("plugin_timeout", "/v1/validate", status_code=504), 504),
    ],
)
async def test_ticker_validation_failures_give_a_sanitized_error(client, monkeypatch, fault, status):
    class Failing:
        provider_id = "sharadar"

        def validate(self, _ticker):
            raise fault

    monkeypatch.setattr(market, "market_provider", lambda *_args, **_kwargs: Failing())

    response = await client.get("/api/validate-ticker", params={"ticker": "AAPL", "data_source": "sharadar"})

    assert response.status_code == status
    assert response.json() == {"detail": stock_selection_routes.TICKER_VALIDATION_UNAVAILABLE}
    assert "v1" not in response.text


@pytest.mark.parametrize("headers", [{"Origin": "https://example.invalid"}, {"Sec-Fetch-Site": "cross-site"}])
async def test_a_cross_site_data_range_request_is_rejected_before_a_download(client, monkeypatch, headers):
    monkeypatch.setattr(market, "market_provider", lambda *_args, **_kwargs: pytest.fail("a provider was resolved"))

    response = await client.get("/api/data-range", params={"tickers": "SPY"}, headers=headers)

    assert response.status_code == 403


@pytest.fixture
def host(installed):
    plugin_host = PluginHost(data_dir=lambda: str(installed.data_dir), limits=FAST)
    yield plugin_host
    plugin_host.stop_all()


PROXY_AND_CA = {
    "HTTPS_PROXY": "http://127.0.0.1:9/https",
    "HTTP_PROXY": "http://127.0.0.1:9/http",
    "ALL_PROXY": "socks5://127.0.0.1:9",
    "NO_PROXY": "localhost,127.0.0.1",
    "https_proxy": "http://127.0.0.1:9/lower-https",
    "http_proxy": "http://127.0.0.1:9/lower-http",
    "all_proxy": "socks5://127.0.0.1:9/lower",
    "no_proxy": "localhost",
    "REQUESTS_CA_BUNDLE": "/synthetic/requests-ca.pem",
    "CURL_CA_BUNDLE": "/synthetic/curl-ca.pem",
}


def test_a_market_data_plugin_gets_the_ten_proxy_and_ca_variables_unchanged(installed, host, monkeypatch):
    for name, value in PROXY_AND_CA.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("SYNTHETIC_CANARY", CANARY)
    monkeypatch.setenv("SSL_CERT_FILE", "/synthetic/ssl.pem")
    monkeypatch.setenv("SSL_CERT_DIR", "/synthetic/certs")

    host.call(MARKET, "prices", PRICES)

    environment = json.loads((installed.cache_dir(MARKET) / "received.json").read_text(encoding="utf-8"))["environment"]
    assert {name: environment.get(name) for name in PROXY_AND_CA} == PROXY_AND_CA
    assert not {"SYNTHETIC_CANARY", "SSL_CERT_FILE", "SSL_CERT_DIR"} & set(environment)


def test_an_unset_proxy_or_ca_variable_is_not_passed(installed, host, monkeypatch):
    for name in PROXY_AND_CA:
        monkeypatch.delenv(name, raising=False)

    host.call(MARKET, "prices", PRICES)

    environment = json.loads((installed.cache_dir(MARKET) / "received.json").read_text(encoding="utf-8"))["environment"]
    assert not set(PROXY_AND_CA) & set(environment)


def test_a_tax_plugin_gets_no_proxy_variable(installed, host, monkeypatch):
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:9")

    host.call("meridian-fixture-tax", "analysisForm", {"analysis": {}, "locale": "en"})

    received = json.loads((installed.cache_dir("meridian-fixture-tax") / "received.json").read_text(encoding="utf-8"))
    assert "HTTPS_PROXY" not in received["environment"]


@pytest.mark.parametrize("name", ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"])
def test_a_proxy_with_credentials_stops_the_start_and_the_log_names_only_the_variable(
    installed, host, monkeypatch, caplog, name
):
    monkeypatch.setenv(name, f"http://user:{CANARY}@127.0.0.1:9")

    with caplog.at_level(logging.DEBUG), pytest.raises(PluginUnavailable) as raised:
        host.call(MARKET, "prices", PRICES)

    assert raised.value.code == "unavailable"
    assert installed.pids(MARKET) == []
    assert name in caplog.text
    assert CANARY not in caplog.text


def test_the_host_connects_to_the_plugin_directly_when_a_proxy_is_set(installed, host, monkeypatch):
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:9")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:9")
    monkeypatch.delenv("NO_PROXY", raising=False)
    monkeypatch.delenv("no_proxy", raising=False)

    assert host.call(MARKET, "prices", PRICES)["price_currency"] == "USD"


@pytest.mark.parametrize("body", [{"value": CANARY * 300}, {"value": CANARY, "other": 1}, {"value": "   "}])
async def test_a_rejected_credential_body_never_repeats_the_value(sharadar, client, monkeypatch, body):
    monkeypatch.setattr(plugin_routes.host, "call", lambda *_args, **_kwargs: pytest.fail("the plug-in was called"))

    response = await client.put(_credentials(), json=body)

    assert (response.status_code, response.json()) == (422, {"detail": "credential_invalid"})
    assert CANARY not in response.text


async def test_an_unknown_plugin_error_code_is_not_passed_to_the_browser(sharadar, client, monkeypatch):
    monkeypatch.setattr(plugin_routes.host, "call", lambda *_args, **_kwargs: {"valid": False, "code": CANARY})

    response = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert (response.status_code, response.json()) == (401, {"detail": "credential_rejected"})


@pytest.mark.parametrize(
    "answer",
    [{"valid": True}, {"valid": False, "code": ["key_rejected"]}, {"valid": True, "code": "key_rejected"}, []],
    ids=["no-code", "list-code", "valid-with-code", "not-an-object"],
)
async def test_a_malformed_credential_check_answer_writes_nothing(sharadar, client, monkeypatch, answer):
    monkeypatch.setattr(plugin_routes.host, "call", lambda *_args, **_kwargs: answer)

    response = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert (response.status_code, response.json()) == (502, {"detail": "plugin_protocol_error"})
    assert not (sharadar.data_dir / ".secrets.json").exists()


async def test_a_registry_change_during_the_credential_check_writes_nothing(sharadar, client, monkeypatch):
    def call(*_args, **_kwargs):
        sharadar.update(MARKET, credentials={"api_key": {"secret": "other_api_key", "env": None}})
        return {"valid": True, "code": None}

    monkeypatch.setattr(plugin_routes.host, "call", call)

    response = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert (response.status_code, response.json()) == (409, {"detail": "registry_changed"})
    assert not (sharadar.data_dir / ".secrets.json").exists()


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("get", "/api/data-range?tickers=SPY&data_source=sharadar", None),
        ("post", "/api/simulate", SIMULATION),
    ],
)
@pytest.mark.parametrize(
    ("failure", "status"),
    [(PluginTimeout("synthetic"), 504), (PluginUnavailable("busy"), 503), (problem("source_invalid"), 502)],
)
async def test_a_price_failure_keeps_its_status_on_the_non_streaming_routes(
    tmp_path, monkeypatch, client, method, path, body, failure, status
):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    fixture = MarketFixture(meta={"SPY": fund_meta("SPY")}, fault=lambda *_args: failure)
    monkeypatch.setattr(market, "market_provider", lambda *_args, **_kwargs: fixture.provider())

    response = await _request(client, method, path, body)

    assert response.status_code == status
    assert isinstance(response.json()["detail"], str)


async def test_an_unreadable_registry_fails_closed_for_providers_and_credentials(tmp_path, monkeypatch, client):
    registry_file = tmp_path / "home" / "registry.json"
    registry_file.parent.mkdir()
    registry_file.write_text("not json", encoding="utf-8")
    monkeypatch.setenv("MERIDIAN_PLUGIN_REGISTRY", str(registry_file))
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    validation = await client.get("/api/validate-ticker", params={"ticker": "AAPL", "data_source": "sharadar"})
    status = await client.get(_credentials("meridian-provider-sharadar"))
    saved = await client.put(_credentials("meridian-provider-sharadar"), json={"value": "synthetic-key"})

    assert (validation.status_code, validation.json()["detail"]) == (503, "The plug-in registry cannot be read")
    assert (status.status_code, saved.status_code) == (503, 503)
    assert market.fund_provider() is None


async def test_a_candidate_never_reaches_an_entry_that_replaced_the_checked_one(sharadar, client, monkeypatch):
    from server.plugins import client as plugin_client

    sent = []
    request = plugin_client.request
    candidate = plugin_routes._candidate

    def recording(endpoint, method, path, *args, **kwargs):
        sent.append(path)
        return request(endpoint, method, path, *args, **kwargs)

    async def replaced_after_the_read(http_request):
        value = await candidate(http_request)
        sharadar.update(MARKET, credentials={"api_key": {"secret": "other_api_key", "env": None}})
        return value

    sharadar.set_fault(MARKET, operations=["prices", "info", "validateCredentials"])
    monkeypatch.setattr(plugin_client, "request", recording)
    monkeypatch.setattr(plugin_routes, "_candidate", replaced_after_the_read)

    response = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert (response.status_code, response.json()) == (409, {"detail": "registry_changed"})
    assert "/v1/validateCredentials" not in sent
    assert not (sharadar.data_dir / ".secrets.json").exists()


async def test_a_secrets_file_that_a_delete_removes_during_the_read_is_not_configured(sharadar, client, monkeypatch):
    from server.plugins import secrets as plugin_secrets

    vanished = sharadar.data_dir / ".secrets.json"

    class RemovedAfterTheCheck(type(vanished)):
        def exists(self, *_args, **_kwargs):
            return True

    monkeypatch.setattr(plugin_secrets, "secrets_path", lambda _data_dir: RemovedAfterTheCheck(vanished))

    response = await client.get(_credentials())

    assert (response.status_code, response.json()) == (200, {"configured": False, "source": None})


async def test_a_registry_lock_that_cannot_be_opened_stops_the_credential_delete(sharadar, client):
    _store_key(sharadar)
    lock = sharadar.registry_path.parent / "registry.lock"
    lock.touch()
    lock.chmod(0)
    try:
        response = await client.delete(_credentials())
    finally:
        lock.chmod(0o600)

    assert (response.status_code, response.json()) == (503, {"detail": "registry_unavailable"})
    assert (sharadar.data_dir / ".secrets.json").exists()


async def test_a_credential_with_an_unpaired_surrogate_is_invalid(sharadar, client):
    response = await client.put(
        _credentials(), content=b'{"value": "synthetic\\ud800key"}', headers={"Content-Type": "application/json"}
    )

    assert (response.status_code, response.json()) == (422, {"detail": "credential_invalid"})


async def test_a_deeply_nested_credential_body_is_invalid(sharadar, client):
    response = await client.put(_credentials(), content=b"[" * 200_000, headers={"Content-Type": "application/json"})

    assert (response.status_code, response.json()) == (422, {"detail": "credential_invalid"})


def test_a_market_data_call_never_reaches_an_entry_that_replaced_the_resolved_one(sharadar, monkeypatch):
    from server.platform.market_data.provider import ProviderUnavailable
    from server.plugins import client as plugin_client
    from server.plugins import registry
    from server.plugins.market_adapter import RemoteMarketDataProvider

    sent = []
    request = plugin_client.request

    def recording(endpoint, method, path, *args, **kwargs):
        sent.append(path)
        return request(endpoint, method, path, *args, **kwargs)

    monkeypatch.setattr(plugin_client, "request", recording)
    provider = RemoteMarketDataProvider(
        registry.read_registry().entries[MARKET], max_age_hours=168, host=plugin_routes.host
    )
    sharadar.update(MARKET, credentials={"api_key": {"secret": "other_api_key", "env": None}})

    with pytest.raises(ProviderUnavailable) as raised:
        provider.prices("SYN", "2026-01-01", force_refresh=False)

    assert (raised.value.code, raised.value.status_code) == ("registry_changed", 503)
    assert "/v1/prices" not in sent


async def test_a_registry_install_during_the_credential_save_wins_and_nothing_is_written(sharadar, client, monkeypatch):
    import threading
    import time

    from server.plugins import cli

    locked = threading.Event()

    def install_while_the_key_is_checked():
        with cli._registry_lock():
            locked.set()
            time.sleep(0.3)
            sharadar.update(MARKET, credentials={"api_key": {"secret": "other_api_key", "env": None}})

    def call(*_args, **_kwargs):
        threading.Thread(target=install_while_the_key_is_checked, daemon=True).start()
        locked.wait(5)
        return {"valid": True, "code": None}

    monkeypatch.setattr(plugin_routes.host, "call", call)

    response = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert (response.status_code, response.json()) == (409, {"detail": "registry_changed"})
    assert not (sharadar.data_dir / ".secrets.json").exists()


async def test_a_developer_url_entry_needs_no_stored_key(sharadar, monkeypatch, tmp_path):
    token = tmp_path / "token"
    token.write_text("synthetic-token", encoding="utf-8")
    sharadar.update(MARKET, command=None, inventory_sha256=None, url="http://127.0.0.1:9", token_file=str(token))
    monkeypatch.setattr(market.shared_host, "ensure_started", lambda _plugin_id: "ready")

    provider = market.market_provider("sharadar")

    assert provider.plugin_id == MARKET


def test_an_unconfirmed_fii_entry_gives_no_fund_provider(installed, monkeypatch):
    installed.update(MARKET, binding={"auxiliary": "fii_fundamentals"})
    assert market.fund_provider() is not None

    installed.update(MARKET, binding={"auxiliary": "fii_fundamentals"}, confirm=False)

    assert market.fund_provider() is None


async def test_a_registry_install_during_the_credential_delete_wins_and_nothing_is_removed(
    sharadar, client, monkeypatch
):
    import threading
    import time

    from server.plugins import cli
    from server.plugins import secrets as plugin_secrets

    _store_key(sharadar)
    resolve = plugin_secrets.resolve
    locked = threading.Event()

    def install_during_the_delete():
        with cli._registry_lock():
            locked.set()
            time.sleep(0.3)
            sharadar.update(MARKET, credentials={"api_key": {"secret": "other_api_key", "env": None}})

    def resolve_then_install(entry, data_dir):
        present = resolve(entry, data_dir)
        threading.Thread(target=install_during_the_delete, daemon=True).start()
        locked.wait(5)
        return present

    monkeypatch.setattr(plugin_secrets, "resolve", resolve_then_install)

    response = await client.delete(_credentials())

    assert (response.status_code, response.json()) == (409, {"detail": "registry_changed"})
    assert json.loads((sharadar.data_dir / ".secrets.json").read_text(encoding="utf-8")) == {
        "sharadar_api_key": "synthetic-stored-key"
    }


@pytest.mark.parametrize(
    "value",
    [
        f"//user:{CANARY}@127.0.0.1:9",
        f"user:{CANARY}@127.0.0.1:9",
        f"socks5h://{CANARY}@127.0.0.1:9",
        f"http:/user:{CANARY}@127.0.0.1:9",
        f"http:///user:{CANARY}@127.0.0.1:9",
    ],
    ids=["scheme-relative", "no-scheme", "user-only", "one-slash", "three-slashes"],
)
def test_each_proxy_form_with_credentials_stops_the_start(installed, host, monkeypatch, caplog, value):
    monkeypatch.setenv("HTTPS_PROXY", value)

    with caplog.at_level(logging.DEBUG), pytest.raises(PluginUnavailable):
        host.call(MARKET, "prices", PRICES)

    assert installed.pids(MARKET) == []
    assert CANARY not in caplog.text


async def test_a_price_source_outage_gives_503_on_the_data_range(tmp_path, monkeypatch, client):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    fixture = MarketFixture(meta={"SPY": fund_meta("SPY")}, fault=lambda *_args: problem("source_unavailable", 503))
    monkeypatch.setattr(market, "market_provider", lambda *_args, **_kwargs: fixture.provider())

    response = await client.get("/api/data-range", params={"tickers": "SPY", "data_source": "sharadar"})

    assert (response.status_code, response.json()) == (503, {"detail": "Market data is unavailable"})


async def test_a_confirmation_removed_during_the_credential_check_writes_nothing(sharadar, client, monkeypatch):
    def call(*_args, **_kwargs):
        sharadar.update(MARKET, confirm=False)
        return {"valid": True, "code": None}

    monkeypatch.setattr(plugin_routes.host, "call", call)

    response = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert (response.status_code, response.json()) == (409, {"detail": "registry_changed"})
    assert not (sharadar.data_dir / ".secrets.json").exists()


async def test_a_secrets_lock_timeout_gives_a_fixed_503(sharadar, client, monkeypatch):
    from server.platform.config_store import ConfigLockTimeout
    from server.plugins import secrets as plugin_secrets

    def time_out(*_args, **_kwargs):
        raise ConfigLockTimeout("synthetic timeout")

    monkeypatch.setattr(plugin_routes.host, "call", lambda *_args, **_kwargs: {"valid": True, "code": None})
    monkeypatch.setattr(plugin_secrets, "write_secret", time_out)

    response = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert (response.status_code, response.json()) == (503, {"detail": "secrets_unavailable"})


async def test_an_unconfirmed_plugin_gives_503(sharadar, client):
    _store_key(sharadar)
    sharadar.update(MARKET, confirm=False)

    response = await client.post("/api/download", json={"tickers": ["SPY"], "data_source": "sharadar"})

    assert (response.status_code, response.json()["detail"]) == (
        503,
        "The sharadar market-data plug-in is not ready (state unconfirmed)",
    )


async def test_a_credential_check_problem_code_never_reaches_the_log(sharadar, client, monkeypatch, caplog):
    from server.plugins.client import PluginProblem

    def call(*_args, **_kwargs):
        raise PluginProblem({"type": "about:blank", "code": "synthetic_canary_value"}, 502)

    monkeypatch.setattr(plugin_routes.host, "call", call)

    with caplog.at_level(logging.DEBUG):
        response = await client.put(_credentials(), json={"value": "synthetic-key"})

    assert (response.status_code, response.json()) == (502, {"detail": "plugin_problem"})
    assert "synthetic_canary_value" not in caplog.text
