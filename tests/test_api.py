import asyncio
import hashlib
import json
import multiprocessing
import os
import platform
import subprocess
import sys
import threading
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pandas as pd
import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient

from server import api
from server.api import app
from server.features.budget import config as budget_config
from server.features.retirement import routes as retirement_routes
from server.features.retirement.routes import RealEstateRequest, SimulationRequest, SweepRequest, TaxConfigModel
from server.features.stock_selection import routes as stock_selection_routes
from server.features.stock_selection.routes import (
    STOCK_SELECTION_MAX_TICKERS,
    FIIMarketParamsRequest,
    ScreenRequest,
    ValuationRequest,
)
from server.features.strategy import provenance as strategy_provenance
from server.features.strategy import routes as strategy_routes
from server.features.strategy.routes import (
    AssetConstraintModel,
    AssetGroupModel,
    BacktestRequest,
    ClusterRequest,
    OptimizeRequest,
)
from server.platform import config_store, runtime
from server.platform import data_dir as data_dir_routes
from server.platform import http as origin_policy
from server.platform.market_data import access as market_access
from server.platform.market_data import routes as market_data_routes
from server.plugins import market as market_plugins
from server.plugins import secrets as plugin_secrets
from server.stock_selection_contract import SCREENING_ALGORITHM_VERSION, SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION
from tests.budget_api_helpers import KEY, async_create_budget, async_save_budget, budget_save_body
from tests.market_fixture import MarketFixture


async def test_cluster_fund_assets_is_retired_without_reading_data(client, monkeypatch):
    monkeypatch.setattr(runtime, "get_data_dir", lambda: pytest.fail("Retired route accessed owner data"))
    response = await client.post("/api/cluster/fund-assets", json={"tickers": ["BBB", "AAA"]})
    assert response.status_code == 410
    assert "retired" in response.json()["detail"]


async def test_cluster_fund_assets_uses_the_loopback_origin_boundary(client):
    response = await client.post(
        "/api/cluster/fund-assets", json={"tickers": ["AAA"]}, headers={"Origin": "https://untrusted.invalid"}
    )
    assert response.status_code == 403


class NamespaceBoundAsyncClient(AsyncClient):
    async def post(self, url, *args, **kwargs):
        payload = kwargs.get("json")
        if url == "/api/config/user-configs" and isinstance(payload, dict):
            kwargs["json"] = {"namespaceId": runtime._data_namespace_id(), **payload}
        return await super().post(url, *args, **kwargs)


@pytest.mark.parametrize(
    "request_type,base",
    [
        (BacktestRequest, {"weights": [{"ticker": "SPY", "weight": 1.0}]}),
        (OptimizeRequest, {"tickers": ["SPY"]}),
    ],
)
def test_strategy_fixed_transaction_fee_is_strict_bounded_and_additive(request_type, base):
    assert request_type(**base).transaction_cost_fixed == 0.0
    assert request_type(**base, transaction_cost_fixed=25.5).transaction_cost_fixed == 25.5
    for invalid in (-0.01, 100.01, float("nan"), float("inf"), True, "25"):
        with pytest.raises(ValueError):
            request_type(**base, transaction_cost_fixed=invalid)


@pytest.fixture
def client():
    transport = ASGITransport(app=app)
    return NamespaceBoundAsyncClient(transport=transport, base_url="http://test")


def _scenario_mutation_process(
    data_dir: str,
    operation: str,
    scenario_id: str | None,
    read_barrier,
    delete_done,
    ready,
    start,
    output,
) -> None:
    from fastapi.testclient import TestClient

    runtime._state.data_dir = data_dir
    original_load = retirement_routes._load_scenarios

    def synchronized_load(*args, **kwargs):
        scenarios = original_load(*args, **kwargs)
        lock_path = retirement_routes._scenarios_path().with_suffix(".lock")
        read_without_transaction_lock = not lock_path.exists()
        if read_without_transaction_lock:
            read_barrier.wait(timeout=10)
            if operation == "rename" and not delete_done.wait(timeout=10):
                raise TimeoutError("delete did not finish")
        return scenarios

    retirement_routes._load_scenarios = synchronized_load
    try:
        with TestClient(api.app) as process_client:
            ready.put((operation, os.getpid()))
            if not start.wait(timeout=60):
                raise TimeoutError("parent did not release ready scenario workers")
            if operation == "create":
                response = process_client.post(
                    "/api/scenarios",
                    json={"name": f"Created by {os.getpid()}", "config": {}, "summary": {}},
                )
            elif operation == "rename":
                response = process_client.patch(f"/api/scenarios/{scenario_id}", json={"name": "Renamed concurrently"})
            elif operation == "delete":
                response = process_client.delete(f"/api/scenarios/{scenario_id}")
                delete_done.set()
            else:
                raise AssertionError(f"unknown operation: {operation}")
        output.put((operation, response.status_code, response.text))
    except Exception as exc:  # pragma: no cover - reported in the parent assertion
        output.put((operation, "error", repr(exc)))


def test_atomic_secret_json_write_is_owner_only(tmp_path):
    target = tmp_path / ".secrets.json"

    config_store._atomic_write_json(target, {"sharadar_api_key": "synthetic-test-value"}, mode=0o600)

    assert target.stat().st_mode & 0o777 == 0o600
    assert json.loads(target.read_text()) == {"sharadar_api_key": "synthetic-test-value"}
    assert not list(tmp_path.glob(".secrets.json.tmp.*"))


@pytest.mark.asyncio
async def test_health(client):
    resp = await client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "healthy"
    assert "timestamp" in data


@pytest.mark.asyncio
async def test_local_api_rejects_untrusted_host(client):
    response = await client.get("/health", headers={"Host": "attacker.example"})
    assert response.status_code == 400


def test_cors_origins_are_loopback_only():
    assert origin_policy._is_loopback_origin("http://localhost:5173")
    assert origin_policy._is_loopback_origin("http://127.0.0.1:5173")
    assert origin_policy._is_loopback_origin("http://[::1]:5173")
    assert not origin_policy._is_loopback_origin("https://example.com")
    assert not origin_policy._is_loopback_origin("http://localhost.example.com")


def test_cors_origins_allow_exact_tauri_production_origins():
    assert origin_policy._is_local_app_origin("tauri://localhost")
    assert origin_policy._is_local_app_origin("http://tauri.localhost")
    assert origin_policy._is_local_app_origin("https://tauri.localhost")
    assert not origin_policy._is_local_app_origin("https://attacker.tauri.localhost")


@pytest.mark.asyncio
async def test_cross_origin_mutation_is_rejected_before_persistence(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    response = await client.post(
        "/api/scenarios",
        json={"name": "must not persist"},
        headers={"Origin": "https://attacker.example"},
    )

    assert response.status_code == 403
    assert not retirement_routes._scenarios_path().exists()


@pytest.mark.asyncio
async def test_cross_site_fetch_metadata_without_origin_is_rejected(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    response = await client.post(
        "/api/scenarios",
        json={"name": "must not persist"},
        headers={"Sec-Fetch-Site": "cross-site"},
    )

    assert response.status_code == 403
    assert not retirement_routes._scenarios_path().exists()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/api/index-constituents?index=sp500",
        "/api/validate-ticker?ticker=AAPL&data_source=yfinance",
    ],
)
async def test_cross_origin_side_effecting_get_is_rejected_before_provider_access(client, path):
    response = await client.get(path, headers={"Origin": "https://attacker.example"})

    assert response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        "/api/index-constituents?index=sp500",
        "/api/validate-ticker?ticker=AAPL&data_source=yfinance",
    ],
)
async def test_cross_site_side_effecting_get_without_origin_is_rejected(client, path):
    response = await client.get(path, headers={"Sec-Fetch-Site": "cross-site"})

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_configured_local_origin_can_mutate(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    response = await client.post(
        "/api/scenarios",
        json={"name": "local"},
        headers={"Origin": origin_policy._cors_origins[0]},
    )

    assert response.status_code == 200
    assert retirement_routes._scenarios_path().exists()


@pytest.mark.asyncio
async def test_configured_origin_can_mutate_when_webview_reports_cross_site(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    response = await client.post(
        "/api/scenarios",
        json={"name": "desktop"},
        headers={
            "Origin": origin_policy._cors_origins[0],
            "Sec-Fetch-Site": "cross-site",
        },
    )

    assert response.status_code == 200
    assert retirement_routes._scenarios_path().exists()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        {"tickers": ["../../outside"]},
        {"tickers": ["SPY"], "start_date": "1990-01-01&id=ATTACKER"},
        {"tickers": ["SPY"], "start_date": "1899-12-31"},
        {"tickers": ["SPY"], "start_date": (date.today() + timedelta(days=1)).isoformat()},
        {"tickers": ["SPY"], "data_source": "unknown"},
        {"tickers": ["SPY"] * 51},
    ],
)
async def test_download_rejects_unbounded_or_path_shaped_input(client, monkeypatch, payload):
    monkeypatch.setattr(
        market_access,
        "download_ticker",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("download boundary must not run")),
    )
    monkeypatch.setattr(
        market_access,
        "download_cpi",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("download boundary must not run")),
    )

    response = await client.post("/api/download", json=payload)

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_download_normalizes_valid_input_before_provider_calls(client, monkeypatch):
    seen = []
    monkeypatch.setattr(market_access, "download_ticker", lambda ticker, *_args, **_kwargs: seen.append(ticker) or "ok")
    monkeypatch.setattr(market_access, "download_cpi", lambda *_args, **_kwargs: "ok")

    response = await client.post(
        "/api/download",
        json={"tickers": ["spy"], "start_date": "2001-02-03", "download_inflation": False},
    )

    assert response.status_code == 200
    assert seen == ["SPY"]


@pytest.mark.asyncio
async def test_download_does_not_return_the_local_file_path(client, monkeypatch, tmp_path):
    monkeypatch.setattr(market_access, "download_ticker", lambda *_args, **_kwargs: str(tmp_path / "SPY.csv"))
    monkeypatch.setattr(market_access, "download_cpi", lambda *_args, **_kwargs: str(tmp_path / "cpi.csv"))

    response = await client.post("/api/download", json={"tickers": ["SPY"]})

    assert response.json() == {"downloaded": {"SPY": "ok", "inflation": "ok"}, "errors": {}}


@pytest.mark.asyncio
@pytest.mark.parametrize("failing", ["download_ticker", "download_cpi"])
async def test_data_range_does_not_return_the_exception_text(client, monkeypatch, caplog, failing):
    def fail(*_args, **_kwargs):
        raise ValueError("https://provider.invalid/?api_key=synthetic-canary")

    monkeypatch.setattr(market_access, "download_ticker", lambda *_args, **_kwargs: "ok")
    monkeypatch.setattr(market_access, failing, fail)

    response = await client.get("/api/data-range", params={"tickers": "SPY"})

    assert (response.status_code, response.json()) == (400, {"detail": "Could not read the data range"})
    assert "synthetic-canary" not in caplog.text


@pytest.mark.asyncio
async def test_data_range_names_an_invalid_ticker(client):
    response = await client.get("/api/data-range", params={"tickers": "SPY,BAD/T"})

    assert response.status_code == 400
    assert response.json()["detail"].endswith("invalid: ['BAD/T']")


def test_folder_picker_rejects_unsupported_platforms(monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Windows")

    with pytest.raises(HTTPException) as exc_info:
        data_dir_routes.pick_directory()

    assert exc_info.value.status_code == 501
    assert exc_info.value.detail == "Directory picker is unsupported on Windows; Meridian supports macOS and Linux."


def test_macos_folder_picker_passes_initial_path_as_argv(monkeypatch, tmp_path):
    initial = tmp_path / 'owner"s; injected path'
    monkeypatch.setattr(runtime._state, "data_dir", str(initial))
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    captured = {}

    def fake_run(argv, **_kwargs):
        captured["argv"] = argv
        return type("Result", (), {"stdout": str(initial)})()

    monkeypatch.setattr(subprocess, "run", fake_run)

    assert data_dir_routes.pick_directory() == {"path": str(initial)}
    assert str(initial) not in captured["argv"][2]
    assert captured["argv"][-1] == str(initial.resolve())


@pytest.mark.asyncio
async def test_simulate_invalid_body(client):
    resp = await client.post("/api/simulate", content="not json")
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_validate_ticker_normalizes_bare_fii_11f(client, monkeypatch):
    seen = {}

    def fake_validate(ticker, **kwargs):
        seen["ticker"] = ticker
        seen.update(kwargs)
        return {"valid": True, "name": ticker}

    provider = MagicMock(provider_id="sharadar")
    provider.info.return_value = {}
    monkeypatch.setattr(market_plugins, "market_provider", lambda *_args, **_kwargs: provider)
    monkeypatch.setattr(stock_selection_routes, "validate_ticker", fake_validate)

    resp = await client.get("/api/validate-ticker", params={"ticker": "hglg11f", "data_source": "sharadar"})

    assert resp.status_code == 200
    assert seen["ticker"] == "HGLG11F.SA"
    assert seen["data_source"] == "sharadar"


@pytest.mark.asyncio
async def test_validate_ticker_keeps_confirmed_brazilian_etf_on_sharadar(client, monkeypatch):
    provider = MagicMock(provider_id="sharadar")
    provider.info.return_value = {"quoteType": "ETF"}
    provider.validate.return_value = {"valid": True, "name": "iShares Ibovespa"}
    monkeypatch.setattr(market_plugins, "market_provider", lambda *_args, **_kwargs: provider)
    monkeypatch.setattr(
        stock_selection_routes,
        "validate_ticker",
        lambda *_args, **_kwargs: pytest.fail("Brazilian ETF reached the yfinance FII exception"),
    )

    response = await client.get(
        "/api/validate-ticker",
        params={"ticker": "ABCD11", "data_source": "sharadar"},
    )

    assert response.status_code == 200
    provider.validate.assert_called_once_with("ABCD11.SA")


@pytest.mark.asyncio
@pytest.mark.parametrize("ticker", ["AAPL.SA", "FOO.SA.SA"])
async def test_validate_ticker_rejects_ambiguous_sharadar_identity_before_provider(client, monkeypatch, ticker):
    provider = MagicMock(provider_id="sharadar")
    monkeypatch.setattr(market_plugins, "market_provider", lambda *_args, **_kwargs: provider)
    monkeypatch.setattr(
        stock_selection_routes,
        "validate_ticker",
        lambda *_args, **_kwargs: pytest.fail("invalid provider identity reached validation"),
    )

    response = await client.get(
        "/api/validate-ticker",
        params={"ticker": ticker, "data_source": "sharadar"},
    )

    assert response.status_code == 422
    provider.info.assert_not_called()


@pytest.mark.asyncio
async def test_validate_ticker_rejects_malformed_provider_name(client, monkeypatch):
    monkeypatch.setattr(
        stock_selection_routes,
        "validate_ticker",
        lambda *_args, **_kwargs: {"valid": True, "name": {"provider": "object"}},
    )

    response = await client.get(
        "/api/validate-ticker",
        params={"ticker": "AAPL", "data_source": "yfinance"},
    )

    assert response.status_code == 200
    assert response.json() == {"valid": False, "name": None}


def _synthetic_sp500(prefix: str = "SP") -> list[str]:
    tickers = [f"{prefix}{position:03d}" for position in range(500)]
    if prefix == "SP":
        tickers[0] = "BRK.B"
    return tickers


def test_screen_request_binds_exact_index_membership(tmp_path):
    from server.features.stock_selection.index_constituents import _write_cached_index, get_index_provenance

    tickers = _synthetic_sp500()
    _write_cached_index(str(tmp_path), "sp500", tickers)
    evidence = {
        **get_index_provenance(str(tmp_path), "sp500", tickers),
        "tickers": tickers,
    }

    request = stock_selection_routes.ScreenRequest(
        tickers=tickers,
        data_source="sharadar",
        index_universe_provenance=[evidence],
    )

    assert request.tickers[0] == "BRK.B"
    assert request.index_universe_provenance[0].tickers[0] == "BRK.B"
    assert request.index_universe_provenance[0].artifact_sha256 == evidence["artifact_sha256"]


def test_screen_request_rejects_legacy_index_evidence(tmp_path):
    from server.features.stock_selection.index_constituents import _write_cached_index, get_index_provenance

    tickers = _synthetic_sp500()
    _write_cached_index(str(tmp_path), "sp500", tickers)
    evidence = {
        **get_index_provenance(str(tmp_path), "sp500", tickers),
        "schema_version": 1,
        "parser_version": "wikipedia-constituent-table-v1",
        "tickers": tickers,
    }

    with pytest.raises(ValueError):
        stock_selection_routes.ScreenRequest(tickers=tickers, index_universe_provenance=[evidence])


def test_screen_request_rejects_tampered_or_out_of_cohort_index_membership(tmp_path):
    from server.features.stock_selection.index_constituents import _write_cached_index, get_index_provenance

    tickers = _synthetic_sp500()
    _write_cached_index(str(tmp_path), "sp500", tickers)
    evidence = {**get_index_provenance(str(tmp_path), "sp500", tickers), "tickers": tickers}

    with pytest.raises(ValueError, match="invalid or stale"):
        stock_selection_routes.ScreenRequest(
            tickers=tickers,
            index_universe_provenance=[{**evidence, "tickers": ["TAMPERED", *tickers[1:]]}],
        )
    with pytest.raises(ValueError, match="outside the screen request"):
        stock_selection_routes.ScreenRequest(tickers=tickers[:-1], index_universe_provenance=[evidence])


def test_screen_request_rejects_self_consistent_evidence_that_differs_from_server_cache(tmp_path, monkeypatch):
    from server.features.stock_selection.index_constituents import _write_cached_index, get_index_provenance

    server_dir = tmp_path / "server"
    alternate_dir = tmp_path / "alternate"
    server_tickers = _synthetic_sp500("SERVER")
    alternate_tickers = _synthetic_sp500("ALT")
    _write_cached_index(str(server_dir), "sp500", server_tickers)
    _write_cached_index(str(alternate_dir), "sp500", alternate_tickers)
    alternate = {
        **get_index_provenance(str(alternate_dir), "sp500", alternate_tickers),
        "tickers": alternate_tickers,
    }
    request = stock_selection_routes.ScreenRequest(tickers=alternate_tickers, index_universe_provenance=[alternate])
    monkeypatch.setattr(runtime._state, "data_dir", str(server_dir))

    with pytest.raises(RuntimeError, match="changed while fetching"):
        stock_selection_routes._validate_universe_evidence_against_server(request)


def test_screen_request_binds_exact_fii_manager_membership():
    from server.features.stock_selection.index_constituents import get_fii_manager_artifact

    artifact = get_fii_manager_artifact()
    evidence = {
        **artifact["provenance"],
        "managers": artifact["managers"],
        "selected_managers": ["Kinea"],
    }
    request = stock_selection_routes.ScreenRequest(
        tickers=artifact["managers"]["Kinea"],
        fii_manager_universe_provenance=evidence,
    )

    assert request.fii_manager_universe_provenance.artifact_sha256 == evidence["artifact_sha256"]


def test_screen_request_rejects_tampered_or_out_of_cohort_fii_membership():
    from server.features.stock_selection.index_constituents import get_fii_manager_artifact

    artifact = get_fii_manager_artifact()
    evidence = {
        **artifact["provenance"],
        "managers": artifact["managers"],
        "selected_managers": ["Kinea"],
    }
    tampered = json.loads(json.dumps(evidence))
    tampered["managers"]["Kinea"].append("FAKE11")
    tampered["managers"]["Kinea"].sort()
    tampered["membership_count"] += 1

    with pytest.raises(ValueError, match="provenance is invalid"):
        stock_selection_routes.ScreenRequest(
            tickers=[*artifact["managers"]["Kinea"], "FAKE11"],
            fii_manager_universe_provenance=tampered,
        )
    with pytest.raises(ValueError, match="outside the screen request"):
        stock_selection_routes.ScreenRequest(tickers=["AAPL"], fii_manager_universe_provenance=evidence)


def test_screen_request_rejects_fii_evidence_after_repository_membership_changes(monkeypatch):
    from server.features.stock_selection import index_constituents

    artifact = index_constituents.get_fii_manager_artifact()
    evidence = {
        **artifact["provenance"],
        "managers": artifact["managers"],
        "selected_managers": ["Kinea"],
    }
    request = stock_selection_routes.ScreenRequest(
        tickers=artifact["managers"]["Kinea"],
        fii_manager_universe_provenance=evidence,
    )
    changed = {manager: list(tickers) for manager, tickers in index_constituents.FII_MANAGERS.items()}
    changed["Kinea"] = [*changed["Kinea"], "FAKE11"]
    monkeypatch.setattr(index_constituents, "FII_MANAGERS", changed)

    with pytest.raises(ValueError, match="no longer matches"):
        stock_selection_routes._validate_universe_evidence_against_server(request)


@pytest.mark.asyncio
async def test_yfinance_stockselection_endpoints_never_resolve_irrelevant_sharadar_secret(client, monkeypatch):
    from dataclasses import fields

    from server.features.stock_selection.stock_screening import (
        NonFinancialFScore,
        QualityResult,
        _screening_cache_identity,
    )

    observed_at = datetime.now(timezone.utc).isoformat()
    resolver = MagicMock(side_effect=AssertionError("Sharadar secret must not be read"))
    monkeypatch.setattr(plugin_secrets, "resolve", resolver)
    monkeypatch.setattr(
        stock_selection_routes,
        "_validate_stock_selection_ticker",
        lambda *_args, **_kwargs: {"valid": False, "name": None},
    )

    valuation_row = _valid_etf_valuation_row(observed_at)

    class OfflineValuationEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return {
                "results": [valuation_row],
                "source_fetched_at": observed_at,
                "market_data": {"status": "not_required", "fetched_at": None, "provenance": {}},
                "algorithm_version": SCREENING_ALGORITHM_VERSION,
            }

    quality_row = QualityResult(
        ticker="AAPL",
        name="Synthetic",
        type="stock",
        currency="USD",
        statement_currency="USD",
        price=100.0,
        f_score=10,
        f_score_max=18,
        f_breakdown={field.name: int(index < 10) for index, field in enumerate(fields(NonFinancialFScore))},
        cached_at=observed_at,
        cache_identity=_screening_cache_identity("AAPL", "yfinance", sma_periods=3),
        data_provenance={
            "provider": "yfinance",
            "ticker": "AAPL",
            "denominations": {"price_currency": "USD", "statement_currency": "USD"},
            "observations": {
                key: {
                    "source": "yfinance",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": digest * 64,
                }
                for key, digest in {
                    "history": "a",
                    "financials": "b",
                    "balance_sheet": "c",
                    "cashflow": "d",
                }.items()
            },
        },
    ).to_dict()

    class OfflineScreeningEngine:
        def __init__(self, *args, **kwargs):
            pass

        def requires_fii_params(self, _tickers, *, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return False

        def run(self, _tickers, force_refresh=False, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return {"results": [quality_row], "meta": {"total": 1, "cache_hits": 0, "computed": 1}}

        def run_streaming(self, *_args, **_kwargs):
            yield 0, "AAPL", quality_row, False, 1

    monkeypatch.setattr(stock_selection_routes, "ValuationEngine", OfflineValuationEngine)
    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", OfflineScreeningEngine)

    responses = [
        await client.get("/api/validate-ticker", params={"ticker": "AAPL", "data_source": "yfinance"}),
        await client.post("/api/valuation", json={"tickers": ["SPY"], "data_source": "yfinance"}),
        await client.post("/api/screen", json={"tickers": ["AAPL"], "data_source": "yfinance"}),
        await client.post("/api/screen-stream", json={"tickers": ["AAPL"], "data_source": "yfinance"}),
    ]

    assert all(response.status_code == 200 for response in responses)
    assert json.loads(responses[-1].text.splitlines()[-1])["type"] == "done"
    resolver.assert_not_called()


@pytest.mark.asyncio
async def test_stockselection_enum_errors_do_not_reflect_unbounded_query_text(client):
    attacker_text = "x" * 16_000

    response = await client.get("/api/index-constituents", params={"index": attacker_text})

    assert response.status_code == 400
    assert attacker_text not in response.text
    assert response.json()["detail"] == "Unknown index. Expected: sp500 or nasdaq100"


@pytest.mark.asyncio
async def test_stockselection_500s_are_sanitized(client, monkeypatch):
    synthetic_repo_path = "/Users/" + "example/meridian"

    class BoomValuationEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg):
            raise RuntimeError(f"{synthetic_repo_path}/server/valuation.py exploded")

    class BoomScreeningEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, *args, **kwargs):
            raise RuntimeError(f"{synthetic_repo_path}/server/stock_screening.py exploded")

    monkeypatch.setattr(stock_selection_routes, "ValuationEngine", BoomValuationEngine)
    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", BoomScreeningEngine)
    monkeypatch.setattr(stock_selection_routes, "_build_fii_params", lambda _req: object())

    val = await client.post("/api/valuation", json={"tickers": ["AAPL"]})
    screen = await client.post("/api/screen", json={"tickers": ["AAPL"]})

    for resp in (val, screen):
        assert resp.status_code == 500
        detail = resp.json()["detail"]
        assert "/Users/" not in detail
        assert "Traceback" not in detail
        assert "See server logs" in detail


@pytest.mark.asyncio
async def test_screen_stream_failure_event_is_sanitized(client, monkeypatch):
    synthetic_repo_path = "/Users/" + "example/meridian"

    class BoomStreamingEngine:
        def __init__(self, *args, **kwargs):
            pass

        def requires_fii_params(self, _tickers, *, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return False

        def run_streaming(self, *args, **kwargs):
            raise RuntimeError(f"{synthetic_repo_path}/server/api.py exploded")

    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", BoomStreamingEngine)
    monkeypatch.setattr(stock_selection_routes, "_build_fii_params", lambda _req: object())

    resp = await client.post("/api/screen-stream", json={"tickers": ["AAPL"]})
    text = resp.text

    assert resp.status_code == 200
    assert '"type": "failed"' in text
    assert "/Users/" not in text
    assert "Traceback" not in text


@pytest.mark.asyncio
async def test_screen_stream_closes_provider_iterator_before_done(client, monkeypatch):
    state = {"closed": False}
    from dataclasses import fields

    from server.features.stock_selection.stock_screening import (
        NonFinancialFScore,
        QualityResult,
        _screening_cache_identity,
    )

    observed_at = datetime.now(timezone.utc).isoformat()
    row = QualityResult(
        ticker="AAPL",
        currency="USD",
        statement_currency="USD",
        price=100.0,
        f_score=10,
        f_score_max=18,
        f_breakdown={field.name: int(index < 10) for index, field in enumerate(fields(NonFinancialFScore))},
        cached_at=observed_at,
        cache_identity=_screening_cache_identity("AAPL", "yfinance", sma_periods=3),
        data_provenance={
            "provider": "yfinance",
            "ticker": "AAPL",
            "denominations": {"price_currency": "USD", "statement_currency": "USD"},
            "observations": {
                key: {
                    "source": "yfinance",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": digest * 64,
                }
                for key, digest in {
                    "history": "a",
                    "financials": "b",
                    "balance_sheet": "c",
                    "cashflow": "d",
                }.items()
            },
        },
    ).to_dict()

    class ClosableRows:
        def __init__(self):
            self._done = False

        def __iter__(self):
            return self

        def __next__(self):
            if self._done:
                raise StopIteration
            self._done = True
            return 0, "AAPL", row, False, 1

        def close(self):
            state["closed"] = True

    class ClosingStreamingEngine:
        def __init__(self, *args, **kwargs):
            pass

        def requires_fii_params(self, _tickers, *, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return False

        def run_streaming(self, *args, **kwargs):
            return ClosableRows()

    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", ClosingStreamingEngine)

    resp = await client.post("/api/screen-stream", json={"tickers": ["AAPL"]})

    assert resp.status_code == 200
    assert state["closed"] is True
    frames = [json.loads(line) for line in resp.text.splitlines()]
    assert frames[-1]["type"] == "done"
    assert [frame["type"] for frame in frames] == ["started", "progress", "result", "done"]
    assert "request_canonical" in frames[0]
    assert all("request_canonical" not in frame for frame in frames[1:])


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/valuation", "/api/screen"])
async def test_cancelled_stockselection_batch_worker_is_drained_before_publication(
    client,
    monkeypatch,
    endpoint,
):
    started = threading.Event()
    stopped = threading.Event()
    published = threading.Event()

    def cooperative_run(cancel_check):
        started.set()
        try:
            for _ in range(200):
                cancel_check()
                time.sleep(0.005)
        finally:
            stopped.set()
        published.set()
        return {"results": []}

    class CooperativeValuationEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg, *, cancel_check=None):
            return cooperative_run(cancel_check)

    class CooperativeScreeningEngine:
        def __init__(self, *args, **kwargs):
            pass

        def requires_fii_params(self, _tickers, *, cancel_check=None):
            cancel_check()
            return False

        def set_fii_params(self, _params):
            pass

        def run(self, _tickers, *, force_refresh=False, cancel_check=None):
            return cooperative_run(cancel_check)

    monkeypatch.setattr(stock_selection_routes, "ValuationEngine", CooperativeValuationEngine)
    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", CooperativeScreeningEngine)

    analysis = asyncio.create_task(client.post(endpoint, json={"tickers": ["AAPL"]}))
    assert await asyncio.to_thread(started.wait, 1.0)
    analysis.cancel()
    with pytest.raises(asyncio.CancelledError):
        await analysis
    assert await asyncio.to_thread(stopped.wait, 1.0)
    assert not published.is_set()


@pytest.mark.asyncio
async def test_cancelled_stockselection_stream_drains_active_ticker(client, monkeypatch):
    started = threading.Event()
    stopped = threading.Event()
    published = threading.Event()

    class CooperativeStreamingEngine:
        def __init__(self, *args, **kwargs):
            pass

        def requires_fii_params(self, _tickers, *, cancel_check=None):
            cancel_check()
            return False

        def set_fii_params(self, _params):
            pass

        def run_streaming(self, _tickers, *, force_refresh=False, cancel_check=None):
            started.set()
            try:
                for _ in range(200):
                    cancel_check()
                    time.sleep(0.005)
            finally:
                stopped.set()
            published.set()
            yield 0, "AAPL", {}, False, 1

    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", CooperativeStreamingEngine)

    analysis = asyncio.create_task(client.post("/api/screen-stream", json={"tickers": ["AAPL"]}))
    assert await asyncio.to_thread(started.wait, 1.0)
    analysis.cancel()
    with pytest.raises(asyncio.CancelledError):
        await analysis
    assert await asyncio.to_thread(stopped.wait, 1.0)
    assert not published.is_set()


@pytest.mark.asyncio
async def test_auxiliary_outage_rows_publish_in_batch_and_stream_without_caching(
    client,
    monkeypatch,
    tmp_path,
):
    from dataclasses import fields

    from server.features.stock_selection.stock_screening import NonFinancialFScore, QualityResult, ScreeningEngine

    observed_at = datetime.now(timezone.utc).isoformat()

    class AuxiliaryOutageEngine(ScreeningEngine):
        def _screen_single(self, ticker):
            return QualityResult(
                ticker=ticker,
                name="Synthetic",
                type="stock",
                currency="USD",
                statement_currency="USD",
                price=100.0,
                f_score=10,
                f_score_max=18,
                f_breakdown={field.name: int(index < 10) for index, field in enumerate(fields(NonFinancialFScore))},
                cached_at=observed_at,
                data_provenance={
                    "provider": "yfinance",
                    "ticker": ticker,
                    "denominations": {"price_currency": "USD", "statement_currency": "USD"},
                    "observations": {
                        key: {
                            "source": "yfinance",
                            "retrieved_at": observed_at,
                            "as_of": observed_at,
                            "sha256": digest * 64,
                        }
                        for key, digest in {
                            "history": "a",
                            "financials": "b",
                            "balance_sheet": "c",
                            "cashflow": "d",
                        }.items()
                    },
                    "auxiliary": {
                        "fii_fundamentals": {
                            "source": "https://example.invalid/fundamentals",
                            "retrieved_at": observed_at,
                            "attempted_at": observed_at,
                            "source_fetched_at": None,
                            "sha256": None,
                            "status": "unavailable",
                        }
                    },
                },
            )

    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", AuxiliaryOutageEngine)
    payload = {"tickers": ["AAPL"], "force_refresh": True}

    batch = await client.post("/api/screen", json=payload)
    streamed = await client.post("/api/screen-stream", json=payload)

    assert batch.status_code == 200
    assert batch.json()["results"][0]["cache_identity"] is not None
    frames = [json.loads(line) for line in streamed.text.splitlines()]
    assert [frame["type"] for frame in frames] == ["started", "progress", "result", "done"]
    assert frames[2]["data"]["cache_identity"] is not None
    assert not (tmp_path / "cache" / "screening" / "yfinance" / "AAPL.json").exists()


@pytest.mark.asyncio
async def test_stockselection_batch_endpoints_reject_wrong_result_cohort(client, monkeypatch):
    class WrongValuationEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg):
            return {"results": [{"ticker": "MSFT"}], "market_data": {}}

    class WrongScreeningEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, *args, **kwargs):
            return {"results": [{"ticker": "MSFT"}], "meta": {"total": 1}}

    monkeypatch.setattr(stock_selection_routes, "ValuationEngine", WrongValuationEngine)
    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", WrongScreeningEngine)

    valuation = await client.post("/api/valuation", json={"tickers": ["AAPL"]})
    screen = await client.post("/api/screen", json={"tickers": ["AAPL"]})

    for response in (valuation, screen):
        assert response.status_code == 500
        assert "See server logs" in response.json()["detail"]
        assert "MSFT" not in response.text


def test_stockselection_cohort_rejects_missing_or_future_valuation_source_timestamp():
    with pytest.raises(RuntimeError, match="omitted the cohort source timestamp"):
        stock_selection_routes._validate_stock_result_cohort(
            {"results": []},
            [],
            operation="valuation",
            requested_data_source="yfinance",
            valuation_thresholds=(0.85, 1.15),
        )

    future = (datetime.now(timezone.utc) + timedelta(days=3650)).isoformat()
    with pytest.raises(RuntimeError, match="invalid cohort source timestamp"):
        stock_selection_routes._validate_stock_result_cohort(
            {"results": [], "source_fetched_at": future},
            [],
            operation="valuation",
            requested_data_source="yfinance",
            valuation_thresholds=(0.85, 1.15),
        )


def _observed_valuation_market_data(observed_at: str, *, require_brazil: bool = False) -> dict:
    def observation(source: str, digest: str) -> dict:
        return {
            "status": "observed",
            "source": source,
            "retrieved_at": observed_at,
            "source_fetched_at": observed_at,
            "sha256": digest * 64,
        }

    return {
        "status": "observed",
        "us_risk_free_rate": 0.04,
        "us_erp": 0.05,
        "br_country_risk": 0.03 if require_brazil else 0.0,
        "br_risk_free_rate": None,
        "fetched_at": observed_at,
        "provenance": {
            "us_risk_free_rate": observation("yfinance:^TNX", "1"),
            "us_erp": observation("synthetic:erp", "2"),
            "br_country_risk": (
                observation("synthetic:crp", "3")
                if require_brazil
                else {
                    "status": "not_required",
                    "source": None,
                    "retrieved_at": None,
                    "source_fetched_at": None,
                    "sha256": None,
                }
            ),
            "br_risk_free_rate": {
                "status": "unavailable" if require_brazil else "not_required",
                "source": "synthetic:selic" if require_brazil else None,
                "retrieved_at": observed_at if require_brazil else None,
                "source_fetched_at": None,
                "sha256": None,
            },
        },
    }


def _valid_etf_valuation_row(observed_at: str) -> dict:
    from server.features.stock_selection.valuation import TickerResult

    return TickerResult(
        ticker="SPY",
        type="etf",
        model="none",
        currency="USD",
        statement_currency=None,
        price=100.0,
        signal="n/a",
        data_provenance={
            "provider": "yfinance",
            "ticker": "SPY",
            "denominations": {"price_currency": "USD", "statement_currency": None},
            "observations": {
                "history": {
                    "source": "yfinance",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": "a" * 64,
                }
            },
        },
    ).to_dict()


@pytest.mark.asyncio
async def test_valuation_mixed_cohort_publishes_ddm_with_undefined_base(client, monkeypatch):
    from server.features.stock_selection.valuation import TickerResult

    observed_at = datetime.now(timezone.utc).isoformat()
    observation = {
        "source": "yfinance",
        "retrieved_at": observed_at,
        "as_of": observed_at,
        "sha256": "b" * 64,
    }
    ddm_row = TickerResult(
        ticker="O",
        name="Synthetic REIT",
        type="reit",
        model="ddm",
        signal="n/a",
        currency="USD",
        statement_currency=None,
        price=100.0,
        beta=1.0,
        cost_of_equity=0.09,
        annual_dividend=8.0,
        dividend_growth=0.03,
        data_provenance={
            "provider": "yfinance",
            "ticker": "O",
            "denominations": {"price_currency": "USD", "statement_currency": None},
            "observations": {
                "history": {**observation, "sha256": "c" * 64},
                "dividends": observation,
            },
        },
    ).to_dict()
    payload = {
        "results": [_valid_etf_valuation_row(observed_at), ddm_row],
        "source_fetched_at": observed_at,
        "market_data": _observed_valuation_market_data(observed_at),
        "algorithm_version": SCREENING_ALGORITHM_VERSION,
    }

    class OfflineValuationEngine:
        def __init__(self, *_args, **_kwargs):
            pass

        def run(self, _cfg, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return payload

    monkeypatch.setattr(stock_selection_routes, "ValuationEngine", OfflineValuationEngine)

    response = await client.post(
        "/api/valuation",
        json={"tickers": ["SPY", "O"], "perpetual_growth_rate": 0.10},
    )

    assert response.status_code == 200
    assert [row["ticker"] for row in response.json()["results"]] == ["SPY", "O"]
    assert response.json()["results"][1]["fair_value"] is None
    assert response.json()["results"][1]["price_to_fair_value"] is None
    assert response.json()["results"][1]["signal"] == "n/a"


def test_stockselection_cohort_rejects_malformed_market_data_and_forged_fresh_timestamp():
    observed_at = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    forged_fresh = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    row = _valid_etf_valuation_row(observed_at)

    with pytest.raises(ValueError, match="malformed market data"):
        stock_selection_routes._validate_stock_result_cohort(
            {
                "results": [row],
                "source_fetched_at": observed_at,
                "market_data": {"status": "observed", "provenance": {}},
            },
            ["SPY"],
            operation="valuation",
            requested_data_source="yfinance",
            valuation_thresholds=(0.85, 1.15),
        )

    with pytest.raises(ValueError, match="inconsistent with its evidence"):
        stock_selection_routes._validate_stock_result_cohort(
            {
                "results": [row],
                "source_fetched_at": forged_fresh,
                "market_data": {"status": "not_required", "fetched_at": None, "provenance": {}},
            },
            ["SPY"],
            operation="valuation",
            requested_data_source="yfinance",
            valuation_thresholds=(0.85, 1.15),
        )


def test_stockselection_cohort_rejects_same_ticker_malformed_screen_row():
    with pytest.raises(ValueError, match="malformed quality row"):
        stock_selection_routes._validate_stock_result_cohort(
            {"results": [{"ticker": "AAPL"}]},
            ["AAPL"],
            operation="screen",
            requested_data_source="yfinance",
        )


def test_stockselection_cohort_rejects_provider_substitution():
    from dataclasses import fields

    from server.features.stock_selection.stock_screening import (
        NonFinancialFScore,
        QualityResult,
        _screening_cache_identity,
    )

    observed_at = datetime.now(timezone.utc).isoformat()
    row = QualityResult(
        ticker="AAPL",
        type="stock",
        currency="USD",
        price=100.0,
        f_score=10,
        f_score_max=18,
        f_breakdown={field.name: int(index < 10) for index, field in enumerate(fields(NonFinancialFScore))},
        cached_at=observed_at,
        cache_identity=_screening_cache_identity("AAPL", "yfinance", sma_periods=None),
        data_provenance={
            "provider": "yfinance",
            "ticker": "AAPL",
            "observations": {
                key: {
                    "source": "yfinance",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": digest * 64,
                }
                for key, digest in {
                    "history": "a",
                    "financials": "b",
                    "balance_sheet": "c",
                    "cashflow": "d",
                }.items()
            },
        },
    ).to_dict()

    with pytest.raises(ValueError, match="malformed quality row"):
        stock_selection_routes._validate_stock_result_cohort(
            {"results": [row]},
            ["AAPL"],
            operation="screen",
            requested_data_source="sharadar",
        )


def test_stockselection_cohort_accepts_provider_confirmed_brazilian_etf_from_requested_provider():
    from server.features.stock_selection.stock_screening import QualityResult, _screening_cache_identity

    observed_at = datetime.now(timezone.utc).isoformat()
    current_start = (datetime.fromisoformat(observed_at).date() - timedelta(days=14)).isoformat()
    current_history_key = 'history:{"auto_adjust":false,"period":"5d","timeout":10}'
    metadata_identity = {
        "provider": "sharadar",
        "table": "TICKERS",
        "ticker": "ABCD11",
    }
    price_identity = {
        "provider": "sharadar",
        "table": "SFP",
        "ticker": "ABCD11",
        "start": current_start,
    }
    row = QualityResult(
        ticker="ABCD11.SA",
        name="iShares Ibovespa",
        type="etf",
        currency="BRL",
        statement_currency=None,
        price=100.0,
        cached_at=observed_at,
        cache_identity=_screening_cache_identity("ABCD11.SA", "sharadar", sma_periods=None),
        warnings=["ETFs skipped — no fundamental screening"],
        data_provenance={
            "provider": "sharadar",
            "ticker": "ABCD11.SA",
            "denominations": {"price_currency": "BRL", "statement_currency": None},
            "asset_identity": {
                "schema_version": 1,
                "quote_type": "ETF",
                "sector": "",
                "industry": "",
            },
            "source_observation_schema_version": SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
            "observations": {
                current_history_key: {
                    "source": "sharadar",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": "a" * 64,
                    "source_identities": [metadata_identity, price_identity],
                }
            },
            "source_observations": [
                {
                    "source": "SHARADAR/TICKERS",
                    "source_fetched_at": observed_at,
                    "sha256": "b" * 64,
                    "identity": metadata_identity,
                },
                {
                    "source": "SHARADAR/SFP",
                    "source_fetched_at": observed_at,
                    "sha256": "c" * 64,
                    "identity": price_identity,
                },
            ],
        },
    ).to_dict()

    stock_selection_routes._validate_stock_result_cohort(
        {"results": [row]},
        ["ABCD11.SA"],
        operation="screen",
        requested_data_source="sharadar",
    )

    sf1_identity = {
        "provider": "sharadar",
        "table": "SF1",
        "ticker": "ABCD11",
        "dimension": "MRY",
    }
    row["data_provenance"]["observations"]["financials"] = {
        "source": "sharadar",
        "retrieved_at": observed_at,
        "as_of": observed_at,
        "sha256": "d" * 64,
        "source_identities": [sf1_identity],
    }
    row["data_provenance"]["source_observations"].append(
        {
            "source": "SHARADAR/SF1",
            "source_fetched_at": observed_at,
            "sha256": "d" * 64,
            "identity": sf1_identity,
        }
    )
    with pytest.raises(ValueError, match="malformed quality row"):
        stock_selection_routes._validate_stock_result_cohort(
            {"results": [row]},
            ["ABCD11.SA"],
            operation="screen",
            requested_data_source="sharadar",
        )


def test_stockselection_cohort_accepts_explicit_ddm_override_without_retyping_stock():
    from server.features.stock_selection.valuation import TickerResult

    observed_at = datetime.now(timezone.utc).isoformat()
    anchor = pd.Timestamp(observed_at).tz_convert("UTC").normalize().tz_localize(None)
    current_start = (anchor - pd.Timedelta(days=15)).date().isoformat()
    beta_start = (anchor - pd.DateOffset(years=5, months=2)).date().isoformat()
    current_history_key = 'history:{"auto_adjust":false,"period":"5d","timeout":10}'
    metadata_identity = {"provider": "sharadar", "table": "TICKERS", "ticker": "KO"}
    sf1_identity = {
        "provider": "sharadar",
        "table": "SF1",
        "ticker": "KO",
        "dimension": "MRY",
    }
    price_identity = {
        "provider": "sharadar",
        "table": "SEP",
        "ticker": "KO",
        "start": current_start,
    }
    beta_identity = {
        "provider": "sharadar",
        "table": "SEP",
        "ticker": "KO",
        "start": beta_start,
    }
    benchmark_identity = {
        "provider": "sharadar",
        "table": "SFP",
        "ticker": "SPY",
        "start": beta_start,
    }
    row = TickerResult(
        ticker="KO",
        type="stock",
        model="ddm",
        currency="USD",
        statement_currency="USD",
        price=60.0,
        fair_value=34.0,
        price_to_fair_value=1.765,
        signal="overvalued",
        beta=0.8,
        cost_of_equity=0.08,
        annual_dividend=2.0,
        fair_value_bear=31.88,
        pfv_bear=1.882,
        fair_value_bull=36.43,
        pfv_bull=1.647,
        data_provenance={
            "provider": "sharadar",
            "ticker": "KO",
            "denominations": {"price_currency": "USD", "statement_currency": "USD"},
            "source_observation_schema_version": SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
            "observations": {
                key: {
                    "source": "sharadar",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": digest * 64,
                    "source_identities": (
                        [metadata_identity, price_identity] if key == current_history_key else [sf1_identity]
                    ),
                }
                for key, digest in {current_history_key: "a", "dividends": "c"}.items()
            }
            | {
                "info": {
                    "source": "sharadar",
                    "retrieved_at": observed_at,
                    "sha256": "f" * 64,
                    "source_identities": [
                        metadata_identity,
                        sf1_identity,
                        beta_identity,
                        benchmark_identity,
                    ],
                }
            },
            "source_observations": [
                {
                    "source": "SHARADAR/TICKERS",
                    "source_fetched_at": observed_at,
                    "sha256": "b" * 64,
                    "identity": metadata_identity,
                },
                {
                    "source": "SHARADAR/SF1",
                    "source_fetched_at": observed_at,
                    "sha256": "c" * 64,
                    "identity": sf1_identity,
                },
                {
                    "source": "SHARADAR/SEP",
                    "source_fetched_at": observed_at,
                    "sha256": "d" * 64,
                    "identity": price_identity,
                },
                {
                    "source": "SHARADAR/SEP",
                    "source_fetched_at": observed_at,
                    "sha256": "f" * 64,
                    "identity": beta_identity,
                },
                {
                    "source": "SHARADAR/SFP",
                    "source_fetched_at": observed_at,
                    "sha256": "e" * 64,
                    "identity": benchmark_identity,
                },
            ],
        },
    ).to_dict()

    stock_selection_routes._validate_stock_result_cohort(
        {
            "results": [row],
            "source_fetched_at": observed_at,
            "market_data": _observed_valuation_market_data(observed_at),
            "algorithm_version": SCREENING_ALGORITHM_VERSION,
        },
        ["KO"],
        operation="valuation",
        requested_data_source="sharadar",
        valuation_thresholds=(0.85, 1.15),
        valuation_model_overrides={"KO": "ddm"},
    )

    with pytest.raises(ValueError, match="discount rate inconsistent with market evidence"):
        stock_selection_routes._validate_stock_result_cohort(
            {
                "results": [{**row, "beta": 0.9}],
                "source_fetched_at": observed_at,
                "market_data": _observed_valuation_market_data(observed_at),
                "algorithm_version": SCREENING_ALGORITHM_VERSION,
            },
            ["KO"],
            operation="valuation",
            requested_data_source="sharadar",
            valuation_thresholds=(0.85, 1.15),
            valuation_model_overrides={"KO": "ddm"},
        )


def test_stockselection_cohort_neutralizes_intrinsic_override_for_etf():
    observed_at = datetime.now(timezone.utc).isoformat()
    row = _valid_etf_valuation_row(observed_at)

    stock_selection_routes._validate_stock_result_cohort(
        {
            "results": [row],
            "source_fetched_at": observed_at,
            "market_data": {"status": "not_required", "fetched_at": None, "provenance": {}},
            "algorithm_version": SCREENING_ALGORITHM_VERSION,
        },
        ["SPY"],
        operation="valuation",
        requested_data_source="yfinance",
        valuation_thresholds=(0.85, 1.15),
        valuation_model_overrides={"SPY": "ddm"},
    )


@pytest.mark.parametrize("algorithm_version", [None, "stock-selection-2026-09-04-r21"])
def test_stockselection_cohort_rejects_valuation_without_current_algorithm_version(algorithm_version):
    observed_at = datetime.now(timezone.utc).isoformat()
    envelope = {
        "results": [_valid_etf_valuation_row(observed_at)],
        "source_fetched_at": observed_at,
        "market_data": {"status": "not_required", "fetched_at": None, "provenance": {}},
    }
    if algorithm_version is not None:
        envelope["algorithm_version"] = algorithm_version

    with pytest.raises(ValueError, match="current Stock Selection algorithm version"):
        stock_selection_routes._validate_stock_result_cohort(
            envelope,
            ["SPY"],
            operation="valuation",
            requested_data_source="yfinance",
            valuation_thresholds=(0.85, 1.15),
        )


@pytest.mark.asyncio
async def test_screen_stream_rejects_wrong_result_cohort(client, monkeypatch):
    class WrongStreamingEngine:
        def __init__(self, *args, **kwargs):
            pass

        def requires_fii_params(self, _tickers, *, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return False

        def run_streaming(self, *args, **kwargs):
            yield 0, "MSFT", {"ticker": "MSFT"}, False, 1

    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", WrongStreamingEngine)

    response = await client.post("/api/screen-stream", json={"tickers": ["AAPL"]})
    frames = [json.loads(line) for line in response.text.splitlines()]

    assert [frame["type"] for frame in frames] == ["started", "failed"]
    assert "MSFT" not in response.text


@pytest.mark.asyncio
async def test_simulate_500_is_sanitized(client, monkeypatch):
    synthetic_repo_path = "/Users/" + "example/meridian"

    class BoomEngine:
        def __init__(self, *args, **kwargs):
            pass

        def load(self, *_args):
            return None

        def run(self, _cfg):
            raise RuntimeError(f"{synthetic_repo_path}/server/engine.py exploded")

    monkeypatch.setattr(market_access, "download_ticker", lambda *args, **kwargs: "x.csv")
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: "inflation.csv")
    monkeypatch.setattr(retirement_routes, "MonteCarloEngine", BoomEngine)

    payload = {
        "tickers": ["SPY"],
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
    }
    resp = await client.post("/api/simulate", json=payload)

    assert resp.status_code == 500
    detail = resp.json()["detail"]
    assert "/Users/" not in detail
    assert "Traceback" not in detail
    assert "See server logs" in detail


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["download", "load"])
async def test_simulate_provider_and_load_errors_are_sanitized(client, monkeypatch, stage):
    secret = "/Users/" + "owner/private/provider-token"

    class LoadFailureEngine:
        def __init__(self, *args, **kwargs):
            pass

        def load(self, *_args):
            raise ValueError(f"corrupt cache at {secret}")

    if stage == "download":
        monkeypatch.setattr(
            market_access,
            "download_ticker",
            lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError(f"provider URL contained {secret}")),
        )
    else:
        monkeypatch.setattr(market_access, "download_ticker", lambda *args, **kwargs: "SPY.csv")
        monkeypatch.setattr(retirement_routes, "MonteCarloEngine", LoadFailureEngine)
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: "inflation.csv")

    response = await client.post(
        "/api/simulate",
        json={
            "tickers": ["SPY"],
            "glide": {
                "start_weights": [{"ticker": "SPY", "weight": 1.0}],
                "end_weights": [{"ticker": "SPY", "weight": 1.0}],
            },
        },
    )

    assert response.status_code in {400, 502}
    assert secret not in response.text
    assert "/Users/" not in response.text
    assert "provider URL" not in response.text


@pytest.mark.asyncio
async def test_simulate_finite_history_overflow_returns_sanitized_domain_error(client, monkeypatch, tmp_path):
    from server.features.retirement.engine import MonteCarloEngine as RealMonteCarloEngine

    class FiniteOverflowEngine(RealMonteCarloEngine):
        def load(self, tickers, denomination="USD"):
            assert tickers == ["SPY"]
            assert denomination == "USD"
            index = pd.date_range("2024-01-31", periods=1, freq="ME")
            self.tickers = tickers
            self.nominal_returns = pd.DataFrame({"SPY": [0.5]}, index=index)
            self.cpi_monthly = pd.Series([0.0], index=index, name="CPI")
            return self

    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(market_access, "download_ticker", lambda *_args, **_kwargs: "SPY.csv")
    monkeypatch.setattr(market_access, "download_cpi", lambda *_args, **_kwargs: "inflation.csv")
    monkeypatch.setattr(retirement_routes, "MonteCarloEngine", FiniteOverflowEngine)

    response = await client.post(
        "/api/simulate",
        json={
            "tickers": ["SPY"],
            "initial_wealth": 100.0,
            "simulation_years": 200,
            "display_years": 200,
            "n_simulations": 1,
            "block_min_months": 1,
            "block_max_months": 1,
            "glide": {
                "start_weights": [{"ticker": "SPY", "weight": 1.0}],
                "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                "glide_years": 0,
            },
            "savings": {"monthly_contribution": 0.0, "start_year": 0.0},
            "retirement": {
                "withdrawal_method": "fixed_real",
                "monthly_withdrawal": 0.0,
                "withdrawal_rate": 0.0,
                "start_year": 199.0,
            },
            "tax": {
                "capital_gains_rate": 0.0,
                "dividend_rate": 0.0,
                "dividend_yield_estimate": 0.0,
                "withdrawal_gain_fraction": 0.0,
            },
            "order_cost": 0.0,
            "order_cost_pct": 0.0,
            "milestones_equity": [],
            "milestones_withdrawal": [],
        },
    )

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Simulation input or cached data is invalid. Review the portfolio and phase settings, then retry."
    }
    assert "nan" not in response.text.lower()
    assert "out of range" not in response.text.lower()


@pytest.mark.asyncio
@pytest.mark.parametrize("nonfinite", [float("nan"), float("inf"), float("-inf")], ids=["nan", "inf", "neg-inf"])
async def test_simulate_final_result_guard_maps_nonfinite_numbers_to_sanitized_domain_error(
    client, monkeypatch, nonfinite
):
    class MissedNonFiniteEngine:
        def __init__(self, *_args, **_kwargs):
            pass

        def load(self, *_args):
            return self

        def run(self, _cfg, *, seed=None, cancel_check=None):
            return {"percentiles": {"p50": [100.0, {"terminal": nonfinite}]}}

    monkeypatch.setattr(market_access, "download_ticker", lambda *_args, **_kwargs: "SPY.csv")
    monkeypatch.setattr(market_access, "download_cpi", lambda *_args, **_kwargs: "inflation.csv")
    monkeypatch.setattr(retirement_routes, "MonteCarloEngine", MissedNonFiniteEngine)

    response = await client.post(
        "/api/simulate",
        json={
            "tickers": ["SPY"],
            "glide": {
                "start_weights": [{"ticker": "SPY", "weight": 1.0}],
                "end_weights": [{"ticker": "SPY", "weight": 1.0}],
            },
        },
    )

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Simulation input or cached data is invalid. Review the portfolio and phase settings, then retry."
    }


@pytest.mark.asyncio
async def test_simulate_offloads_blocking_pipeline_from_event_loop(client, monkeypatch):
    started = threading.Event()
    release = threading.Event()

    class FastEngine:
        def __init__(self, *args, **kwargs):
            pass

        def load(self, *_args):
            return self

        def run(self, _cfg, *, seed=None, cancel_check=None):
            return {"percentiles": {"p50": [1.0]}}

    def blocked_download(*_args, **_kwargs):
        started.set()
        assert release.wait(timeout=5.0)
        return "SPY.csv"

    monkeypatch.setattr(market_access, "download_ticker", blocked_download)
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: "inflation.csv")
    monkeypatch.setattr(retirement_routes, "MonteCarloEngine", FastEngine)
    payload = {
        "tickers": ["SPY"],
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
    }

    simulation = asyncio.create_task(client.post("/api/simulate", json=payload))
    assert await asyncio.to_thread(started.wait, 5.0)
    health = await client.get("/health")
    release.set()
    response = await simulation

    assert health.status_code == 200
    assert response.status_code == 200


@pytest.mark.asyncio
async def test_simulate_returns_schema_v6_complete_validated_request_identity(client, monkeypatch):
    monkeypatch.setattr(retirement_routes, "_run_simulation_pipeline", lambda _req, _cancelled: {})
    payload = {
        "tickers": [" spy ", "gld"],
        "initial_wealth": 123_456.0,
        "simulation_years": 7,
        "display_years": 3,
        "n_simulations": 11,
        "block_min_months": 2,
        "block_max_months": 4,
        "glide": {
            "start_weights": [
                {"ticker": " spy ", "weight": 0.6},
                {"ticker": "gld", "weight": 0.4},
            ],
            "end_weights": [
                {"ticker": "SPY", "weight": 0.5},
                {"ticker": " GLD ", "weight": 0.5},
            ],
            "glide_years": 3,
        },
        "savings": {"monthly_contribution": 321.0, "start_year": 0.0},
        "retirement": {
            "withdrawal_method": "fixed_real",
            "monthly_withdrawal": 654.0,
            "withdrawal_rate": 0.03,
            "start_year": 5.0,
            "guardrails": None,
        },
        "tax": {
            "capital_gains_rate": 0.2,
            "dividend_rate": 0.1,
            "dividend_yield_estimate": 0.015,
            "withdrawal_gain_fraction": 0.75,
        },
        "order_cost": 12.0,
        "order_cost_pct": 0.002,
        "milestones_equity": [250_000],
        "milestones_withdrawal": [2_000],
        "withdrawal_multiplier": 300.0,
        "data_source": "yfinance",
        "denomination": "EUR",
        "seed": 987,
        "request_id": "transport-only",
        "phases": [
            {
                "name": "Whole horizon",
                "start_year": 0,
                "portfolio_weights": [
                    {"ticker": " spy", "weight": 0.4},
                    {"ticker": "GLD ", "weight": 0.6},
                ],
            }
        ],
    }

    response = await client.post("/api/simulate", json=payload)
    validated = SimulationRequest.model_validate(payload)

    assert response.status_code == 200
    assert response.json() == {
        "elapsed_seconds": response.json()["elapsed_seconds"],
        "schema_version": 6,
        "simulation_months": 84,
        "request_identity": validated.model_dump(mode="json", exclude={"request_id"}),
        "request_id": "transport-only",
    }
    assert "request_id" not in response.json()["request_identity"]
    assert response.json()["request_identity"]["tickers"] == ["SPY", "GLD"]
    assert response.json()["request_identity"]["phases"][0]["portfolio_weights"] == [
        {"ticker": "SPY", "weight": 0.4},
        {"ticker": "GLD", "weight": 0.6},
    ]


@pytest.mark.asyncio
async def test_cancelled_simulation_worker_cannot_publish_result(client, monkeypatch):
    started = threading.Event()
    stopped = threading.Event()
    published = threading.Event()

    class CooperativeEngine:
        def __init__(self, *args, **kwargs):
            pass

        def load(self, *_args):
            return self

        def run(self, _cfg, *, seed=None, cancel_check=None):
            started.set()
            try:
                for _ in range(200):
                    cancel_check()
                    time.sleep(0.005)
            finally:
                stopped.set()
            published.set()
            return {"percentiles": {"p50": [1.0]}}

    monkeypatch.setattr(market_access, "download_ticker", lambda *args, **kwargs: "SPY.csv")
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: "inflation.csv")
    monkeypatch.setattr(retirement_routes, "MonteCarloEngine", CooperativeEngine)
    payload = {
        "tickers": ["SPY"],
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
    }

    simulation = asyncio.create_task(client.post("/api/simulate", json=payload))
    assert await asyncio.to_thread(started.wait, 1.0)
    simulation.cancel()
    with pytest.raises(asyncio.CancelledError):
        await simulation
    assert await asyncio.to_thread(stopped.wait, 1.0)
    assert not published.is_set()


@pytest.mark.asyncio
async def test_disconnected_simulation_request_stops_worker_before_publication(monkeypatch):
    started = threading.Event()
    stopped = threading.Event()
    published = threading.Event()

    class DisconnectedRequest:
        async def json(self):
            return {
                "tickers": ["SPY"],
                "glide": {
                    "start_weights": [{"ticker": "SPY", "weight": 1.0}],
                    "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                },
            }

        async def is_disconnected(self):
            return started.is_set()

    def cooperative_pipeline(_req, cancelled):
        started.set()
        try:
            if cancelled.wait(timeout=5.0):
                raise retirement_routes._SimulationAbandoned("simulation request was abandoned")
        finally:
            stopped.set()
        published.set()
        return {}

    monkeypatch.setattr(retirement_routes, "_run_simulation_pipeline", cooperative_pipeline)

    with pytest.raises(asyncio.CancelledError):
        await retirement_routes.simulate(DisconnectedRequest())

    assert stopped.is_set()
    assert not published.is_set()


@pytest.mark.asyncio
async def test_save_scenario_persists_data_source(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    resp = await client.post(
        "/api/scenarios",
        json={"name": "Sharadar case", "config": {"dataSource": "sharadar"}, "summary": {}},
    )
    assert resp.status_code == 200
    scenario_id = resp.json()["id"]

    listed = await client.get("/api/scenarios")
    detail = await client.get(f"/api/scenarios/{scenario_id}")

    assert listed.json()["scenarios"][0]["data_source"] == "sharadar"
    assert listed.json()["scenarios"][0]["denomination"] == "USD"
    assert detail.json()["data_source"] == "sharadar"
    assert detail.json()["denomination"] == "USD"


@pytest.mark.asyncio
async def test_scenario_store_writes_utf8_when_platform_default_is_not_utf8(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    original_write_text = Path.write_text

    def non_utf8_default_write_text(path, data, encoding=None, errors=None, newline=None):
        return original_write_text(
            path,
            data,
            encoding=encoding or "cp1252",
            errors=errors,
            newline=newline,
        )

    monkeypatch.setattr(Path, "write_text", non_utf8_default_write_text)

    created = await client.post("/api/scenarios", json={"name": "Retirement · UTF-8"})
    listed = await client.get("/api/scenarios")

    assert created.status_code == 200
    assert listed.status_code == 200
    assert listed.json()["scenarios"][0]["name"] == "Retirement · UTF-8"
    assert b"\xc2\xb7" in retirement_routes._scenarios_path().read_bytes()


@pytest.mark.asyncio
async def test_save_scenario_projects_explicit_eur_denomination_to_list_and_detail(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    created = await client.post(
        "/api/scenarios",
        json={
            "name": "EUR case",
            "config": {"denomination": "EUR"},
            "summary": {"medianFinal": 250_000},
        },
    )
    scenario_id = created.json()["id"]

    listed = await client.get("/api/scenarios")
    detail = await client.get(f"/api/scenarios/{scenario_id}")
    stored = json.loads(retirement_routes._scenarios_path().read_text(encoding="utf-8"))

    assert listed.status_code == 200
    assert listed.json()["scenarios"] == [
        {
            "id": scenario_id,
            "name": "EUR case",
            "created": detail.json()["created"],
            "summary": {"medianFinal": 250_000},
            "data_source": None,
            "denomination": "EUR",
        }
    ]
    assert detail.json()["denomination"] == "EUR"
    assert stored["scenarios"][0]["denomination"] == "EUR"


@pytest.mark.asyncio
async def test_scenario_legacy_denomination_derives_from_config_or_defaults_to_usd(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    path = retirement_routes._scenarios_path()
    path.parent.mkdir(parents=True)
    path.write_text(
        json.dumps(
            {
                "scenarios": [
                    {
                        "id": "sc-1700000000001",
                        "name": "Legacy EUR",
                        "config": {"denomination": "EUR"},
                    },
                    {
                        "id": "sc-1700000000002",
                        "name": "Legacy USD default",
                        "config": {},
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    listed = await client.get("/api/scenarios")
    eur_detail = await client.get("/api/scenarios/sc-1700000000001")
    usd_detail = await client.get("/api/scenarios/sc-1700000000002")

    assert listed.status_code == 200
    assert [scenario["denomination"] for scenario in listed.json()["scenarios"]] == ["EUR", "USD"]
    assert eur_detail.json()["denomination"] == "EUR"
    assert usd_detail.json()["denomination"] == "USD"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "record",
    [
        {
            "id": "sc-1700000000003",
            "name": "Malformed",
            "config": {"denomination": "USD"},
            "denomination": "GBP",
        },
        {
            "id": "sc-1700000000004",
            "name": "Conflicting",
            "config": {"denomination": "EUR"},
            "denomination": "USD",
        },
        {
            "id": "sc-1700000000005",
            "name": "Null identity",
            "config": {"denomination": "EUR"},
            "denomination": None,
        },
    ],
)
async def test_scenario_current_denomination_identity_fails_closed(client, monkeypatch, tmp_path, record):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    path = retirement_routes._scenarios_path()
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"scenarios": [record]}), encoding="utf-8")

    response = await client.get("/api/scenarios")

    assert response.status_code == 500
    assert "could not be read safely" in response.json()["detail"]


@pytest.mark.asyncio
async def test_scenario_post_rejects_malformed_config_denomination(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    response = await client.post(
        "/api/scenarios",
        json={"name": "Malformed", "config": {"denomination": "GBP"}},
    )

    assert response.status_code == 422
    assert not retirement_routes._scenarios_path().exists()


@pytest.mark.asyncio
async def test_patch_scenario_renames_without_rekeying(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    created = await client.post(
        "/api/scenarios",
        json={"name": "Original", "config": {"dataSource": "sharadar"}, "summary": {"ruin_rate": 0.1}},
    )
    scenario_id = created.json()["id"]

    patched = await client.patch(f"/api/scenarios/{scenario_id}", json={"name": "  Renamed  "})
    detail = await client.get(f"/api/scenarios/{scenario_id}")

    assert patched.status_code == 200
    assert patched.json() == {"status": "ok", "id": scenario_id, "name": "Renamed"}
    assert detail.json()["id"] == scenario_id
    assert detail.json()["name"] == "Renamed"
    assert detail.json()["data_source"] == "sharadar"


@pytest.mark.parametrize("operations", [("create", "create"), ("delete", "rename")])
def test_scenario_mutations_are_one_cross_process_transaction(tmp_path, operations):
    configs = tmp_path / "configs"
    configs.mkdir()
    path = configs / "scenarios.json"
    scenario_id = "sc-1700000000000"
    if operations[0] == "delete":
        path.write_text(
            json.dumps(
                {
                    "scenarios": [
                        {
                            "id": scenario_id,
                            "name": "Original",
                            "config": {},
                            "summary": {},
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )

    context = multiprocessing.get_context("spawn")
    read_barrier = context.Barrier(2)
    delete_done = context.Event()
    ready = context.Queue()
    start = context.Event()
    output = context.Queue()
    processes = [
        context.Process(
            target=_scenario_mutation_process,
            args=(
                str(tmp_path),
                operation,
                scenario_id,
                read_barrier,
                delete_done,
                ready,
                start,
                output,
            ),
        )
        for operation in operations
    ]

    for process in processes:
        process.start()
    results = []
    try:
        ready_operations = sorted(ready.get(timeout=60)[0] for _ in processes)
        assert ready_operations == sorted(operations)
        start.set()
        results = [output.get(timeout=20) for _ in processes]
        for process in processes:
            process.join(timeout=20)
            assert process.exitcode == 0
    finally:
        start.set()
        for process in processes:
            if process.is_alive():
                process.terminate()
            process.join(timeout=5)
        for channel in (ready, output):
            channel.close()
            channel.join_thread()

    stored = json.loads(path.read_text(encoding="utf-8"))["scenarios"]
    if operations[0] == "create":
        assert sorted(status for _operation, status, _body in results) == [200, 200]
        assert len(stored) == 2
        assert len({scenario["id"] for scenario in stored}) == 2
    else:
        by_operation = {operation: status for operation, status, _body in results}
        assert by_operation["delete"] == 200
        assert by_operation["rename"] in (200, 404)
        assert all(scenario["id"] != scenario_id for scenario in stored)


@pytest.mark.asyncio
async def test_scenario_transaction_lock_timeout_preserves_store(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    path = retirement_routes._scenarios_path()
    path.parent.mkdir(parents=True)
    original = json.dumps({"scenarios": []}, separators=(",", ":")).encode()
    path.write_bytes(original)
    monkeypatch.setattr(config_store, "_CONFIG_LOCK_TIMEOUT_SECONDS", 0)

    with config_store._config_write_lock(path, "other-process"):
        response = await client.post("/api/scenarios", json={"name": "Must not commit"})

    assert response.status_code == 500
    assert response.json() == {"detail": "Saved scenarios could not be updated; no scenario changes were committed."}
    assert path.read_bytes() == original
    assert path.with_suffix(".lock").exists()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "route", "payload"),
    [
        ("GET", "/api/scenarios", None),
        ("POST", "/api/scenarios", {"name": "Must not create"}),
        ("DELETE", "/api/scenarios/sc-1700000000000", None),
    ],
)
async def test_duplicate_scenario_ids_fail_read_and_write_routes_closed_without_changing_store(
    client, monkeypatch, tmp_path, method, route, payload
):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    path = retirement_routes._scenarios_path()
    path.parent.mkdir(parents=True)
    original = json.dumps(
        {
            "scenarios": [
                {
                    "id": "sc-1700000000000",
                    "name": "First authority candidate",
                    "config": {"denomination": "USD"},
                },
                {
                    "id": "sc-1700000000000",
                    "name": "Second authority candidate",
                    "config": {"denomination": "EUR"},
                },
            ]
        },
        separators=(",", ":"),
    ).encode()
    path.write_bytes(original)
    request_kwargs = {"json": payload} if payload is not None else {}

    response = await client.request(method, route, **request_kwargs)

    assert response.status_code == 500
    assert response.json() == {
        "detail": "Saved scenarios could not be read safely; the scenarios file was left unchanged."
    }
    assert path.read_bytes() == original


@pytest.mark.asyncio
async def test_scenario_store_corruption_fails_closed_and_is_not_overwritten(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    path = retirement_routes._scenarios_path()
    path.parent.mkdir(parents=True)
    original = b'{"scenarios": [not-json]}'
    path.write_bytes(original)

    listed = await client.get("/api/scenarios")
    fetched = await client.get("/api/scenarios/sc-1700000000000")
    created = await client.post("/api/scenarios", json={"name": "must not overwrite"})

    assert listed.status_code == 500
    assert fetched.status_code == 500
    assert created.status_code == 500
    assert "could not be read safely" in listed.json()["detail"]
    assert path.read_bytes() == original


@pytest.mark.asyncio
async def test_scenario_store_unreadable_and_write_errors_are_sanitized(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    secret = "/Users/" + "owner/private/scenarios.json"

    class UnreadableScenarioPath:
        def exists(self):
            return True

        def read_text(self, **_kwargs):
            raise PermissionError(secret)

    monkeypatch.setattr(retirement_routes, "_scenarios_path", lambda: UnreadableScenarioPath())
    unreadable = await client.get("/api/scenarios")
    assert unreadable.status_code == 500
    assert secret not in unreadable.text

    monkeypatch.setattr(retirement_routes, "_scenarios_path", lambda: tmp_path / "configs" / "scenarios.json")
    monkeypatch.setattr(
        config_store,
        "_atomic_write_json",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(PermissionError(secret)),
    )
    unwritable = await client.post("/api/scenarios", json={"name": "Cannot save"})
    assert unwritable.status_code == 500
    assert "no scenario changes were committed" in unwritable.json()["detail"]
    assert secret not in unwritable.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stored",
    [
        [],
        {"scenarios": {}},
        {"scenarios": [{"id": 123, "name": "bad id"}]},
    ],
)
async def test_scenario_store_wrong_shapes_fail_closed(client, monkeypatch, tmp_path, stored):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    path = retirement_routes._scenarios_path()
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(stored), encoding="utf-8")

    response = await client.get("/api/scenarios")

    assert response.status_code == 500
    assert "could not be read safely" in response.json()["detail"]


@pytest.mark.asyncio
async def test_scenario_post_is_strict_bounded_and_uses_uuid_ids(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    unknown = await client.post("/api/scenarios", json={"name": "x", "unexpected": True})
    oversized = await client.post("/api/scenarios", json={"name": "x" * 121})
    wrong_config_type = await client.post("/api/scenarios", json={"config": []})
    oversized_config_value = await client.post("/api/scenarios", json={"config": {"note": "x" * 10_001}})
    first = await client.post("/api/scenarios", json={"name": "First"})
    second = await client.post("/api/scenarios", json={"name": "Second"})

    assert unknown.status_code == 422
    assert oversized.status_code == 422
    assert wrong_config_type.status_code == 422
    assert oversized_config_value.status_code == 422
    first_id = first.json()["id"]
    second_id = second.json()["id"]
    assert first_id != second_id
    assert first_id.startswith("sc-") and len(first_id) == 35
    assert second_id.startswith("sc-") and len(second_id) == 35


@pytest.mark.asyncio
async def test_scenario_legacy_shape_loads_and_missing_delete_is_404(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    path = retirement_routes._scenarios_path()
    path.parent.mkdir(parents=True)
    path.write_text(
        json.dumps(
            {
                "scenarios": [
                    {
                        "id": "sc-1700000000000",
                        "name": "Legacy",
                        "config": {"dataSource": "sharadar"},
                    }
                ]
            }
        ),
        encoding="utf-8",
    )

    listed = await client.get("/api/scenarios")
    missing = await client.delete("/api/scenarios/sc-0000000000000")

    assert listed.status_code == 200
    assert listed.json()["scenarios"][0]["data_source"] == "sharadar"
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_user_configs_persists_realestate_key(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    saved = await client.post(
        "/api/config/user-configs",
        json={"configs": {"meridian:realestate": {"country": "br"}, "meridian:unknown": {"drop": True}}},
    )
    loaded = await client.get("/api/config/user-configs")

    assert saved.json()["saved"] == ["meridian:realestate"]
    realestate = loaded.json()["configs"]["meridian:realestate"]
    assert realestate["country"] == "br"
    assert realestate["_meta"]["deviceId"] == "legacy"
    assert realestate["_meta"]["version"] == 0


@pytest.mark.asyncio
async def test_user_configs_persists_explore_strategy_key(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    explore_config = {
        "categories": ["US Large Cap"],
        "nClusters": 4,
        "denomination": "EUR",
        "randomSeed": 123,
    }

    saved = await client.post(
        "/api/config/user-configs",
        json={"configs": {"meridian:explore": explore_config}},
    )
    loaded = await client.get("/api/config/user-configs")

    assert saved.json()["saved"] == ["meridian:explore"]
    loaded_explore = loaded.json()["configs"]["meridian:explore"]
    assert {key: loaded_explore[key] for key in explore_config} == explore_config


@pytest.mark.asyncio
@pytest.mark.parametrize(("key", "eur_rate"), [("meridian:backtest", 1.5), ("meridian:optimize", 0)])
async def test_user_configs_keep_eur_risk_free_rate_after_older_client_write(
    client, monkeypatch, tmp_path, key, eur_rate
):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    await client.post(
        "/api/config/user-configs",
        json={
            "configs": {key: {"riskFreeRate": 4, "riskFreeRateEur": eur_rate}},
            "deviceId": "synthetic-new-client",
            "versions": {key: 1},
        },
    )
    await client.post(
        "/api/config/user-configs",
        json={
            "configs": {key: {"riskFreeRate": 3, "rebalanceSpreadPct": 0.2}},
            "deviceId": "synthetic-old-client",
            "versions": {key: 2},
        },
    )
    loaded = (await client.get("/api/config/user-configs")).json()["configs"][key]

    assert (loaded["riskFreeRate"], loaded["riskFreeRateEur"], loaded["rebalanceSpreadPct"]) == (3, eur_rate, 0.2)


@pytest.mark.asyncio
async def test_user_configs_persists_scalar_strategy_denomination(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    saved = await client.post(
        "/api/config/user-configs",
        json={
            "configs": {"meridian:denomination": "EUR"},
            "deviceId": "synthetic-device",
            "versions": {"meridian:denomination": 3},
        },
    )
    loaded = await client.get("/api/config/user-configs")

    assert saved.json()["saved"] == ["meridian:denomination"]
    denomination = loaded.json()["configs"]["meridian:denomination"]
    assert denomination["value"] == "EUR"
    assert denomination["_meta"]["deviceId"] == "synthetic-device"
    assert denomination["_meta"]["version"] == 3
    assert denomination["_meta"]["writtenAt"]


@pytest.mark.asyncio
async def test_user_configs_acknowledges_semantic_noop_without_rewriting(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    request = {
        "configs": {"meridian:realestate": {"country": "br"}},
        "deviceId": "synthetic-device",
        "versions": {"meridian:realestate": 10},
    }

    first = await client.post("/api/config/user-configs", json=request)
    filepath = tmp_path / "configs" / "realestate.json"
    before_bytes = filepath.read_bytes()
    before_stat = filepath.stat()

    request["versions"]["meridian:realestate"] = 20
    duplicate = await client.post("/api/config/user-configs", json=request)

    assert first.status_code == 200
    assert duplicate.status_code == 200
    assert duplicate.json()["saved"] == ["meridian:realestate"]
    assert filepath.read_bytes() == before_bytes
    assert filepath.stat().st_ino == before_stat.st_ino
    assert json.loads(filepath.read_text())["_meta"]["version"] == 10

    changed = await client.post(
        "/api/config/user-configs",
        json={
            "configs": {"meridian:realestate": {"country": "de"}},
            "deviceId": "synthetic-device",
            "versions": {"meridian:realestate": 15},
        },
    )
    assert changed.status_code == 200
    persisted = json.loads(filepath.read_text())
    assert persisted["country"] == "de", "a skipped delivery version must not block a later real edit"
    assert persisted["_meta"]["version"] == 15


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("key", "payload"),
    [
        (
            KEY,
            {
                "baseCurrency": "EUR",
                "fxRates": {},
                "fxRatesByDate": {},
                "importRules": [],
                "imports": {"appliedHashes": []},
                "yearTombstones": {},
                "years": {},
                "_mergeMeta": {"topLevel": {}, "years": {}},
            },
        ),
        ("meridian:tax", {"activeId": None, "analyses": [], "analysisTombstones": {}}),
        (
            "meridian:networth",
            {
                "snapshots": [],
                "snapshotTombstones": {},
                "groupTagWeights": {},
                "_mergeMeta": {"topLevel": {}, "snapshots": {}, "snapshotFields": {}},
            },
        ),
    ],
)
async def test_merged_user_configs_skip_stable_noop(client, monkeypatch, tmp_path, key, payload):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    name = key.removeprefix("meridian:")
    filepath = tmp_path / "configs" / f"{name}.json"

    identity = (await async_create_budget(client))["_budgetDataset"] if key == KEY else None

    async def save(value, version):
        if identity is not None:
            return await async_save_budget(client, value, identity, device_id="synthetic-device", version=version)
        return await client.post(
            "/api/config/user-configs",
            json={"configs": {key: value}, "deviceId": "synthetic-device", "versions": {key: version}},
        )

    assert (await save(payload, 1)).status_code == 200
    normalized = (await client.get("/api/config/user-configs")).json()["configs"][key]
    normalized.pop("_meta", None)
    assert (await save(normalized, 2)).status_code == 200
    normalized = (await client.get("/api/config/user-configs")).json()["configs"][key]
    normalized.pop("_meta", None)
    before_bytes = filepath.read_bytes()
    before_inode = filepath.stat().st_ino

    response = await save(normalized, 3)

    assert response.status_code == 200
    assert response.json()["saved"] == [key]
    assert filepath.read_bytes() == before_bytes
    assert filepath.stat().st_ino == before_inode


@pytest.mark.asyncio
async def test_budget_user_config_saves_merge_same_year_months(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    jan = {
        "baseCurrency": "EUR",
        "fxRates": {"BRL/EUR": 0.165},
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {"1": {"transactions": [], "manualEntries": {"Rent": -1000}}},
            }
        },
        "_mergeMeta": {"years": {"2026": {"months": {"1": "2026-05-10T10:00:00.000Z"}}}},
    }
    feb = {
        "baseCurrency": "EUR",
        "fxRates": {"BRL/EUR": 0.165},
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {"2": {"transactions": [], "manualEntries": {"Salary": 5000}}},
            }
        },
        "_mergeMeta": {"years": {"2026": {"months": {"2": "2026-05-10T10:00:01.000Z"}}}},
    }

    identity = (await async_create_budget(client))["_budgetDataset"]
    first = await async_save_budget(client, jan, identity)
    second = await async_save_budget(client, feb, identity)
    assert first.status_code == 200
    assert second.status_code == 200

    loaded = (await client.get("/api/config/user-configs")).json()["configs"][KEY]
    assert loaded["years"]["2026"]["months"]["1"]["manualEntries"]["Rent"] == -1000
    assert loaded["years"]["2026"]["months"]["2"]["manualEntries"]["Salary"] == 5000


@pytest.mark.asyncio
async def test_budget_user_config_merges_disjoint_manual_entries_in_same_month(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    def config(name, amount, stamp):
        return {
            "schemaVersion": 2,
            "baseCurrency": "EUR",
            "fxRates": {},
            "fxRatesByDate": {},
            "decimals": 0,
            "availableTags": [],
            "tagHealthWarnings": [],
            "imports": {"appliedHashes": []},
            "importRules": [],
            "yearTombstones": {},
            "years": {
                "2026": {
                    "type": "dynamic",
                    "groups": [],
                    "months": {
                        "1": {
                            "transactions": [],
                            "manualEntries": {name: amount},
                            "manualEntryItemIds": {name: None},
                            "manualEntryMeta": {name: {"updatedAt": stamp}},
                        }
                    },
                }
            },
            "_mergeMeta": {"years": {"2026": {"months": {"1": stamp}}}},
        }

    rent = config("Rent", -1000, "2026-08-08T10:00:00.000Z")
    salary = config("Salary", 5000, "2026-08-08T10:00:01.000Z")
    identity = (await async_create_budget(client))["_budgetDataset"]
    assert (await async_save_budget(client, rent, identity)).status_code == 200
    assert (await async_save_budget(client, salary, identity)).status_code == 200

    month = (await client.get("/api/config/user-configs")).json()["configs"][KEY]["years"]["2026"]["months"]["1"]
    assert month["manualEntries"] == {"Rent": -1000, "Salary": 5000}


@pytest.mark.asyncio
async def test_budget_user_config_transaction_tombstone_blocks_resurrection(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    original = {
        "baseCurrency": "EUR",
        "fxRates": {"BRL/EUR": 0.165},
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {
                    "1": {
                        "transactions": [
                            {
                                "id": "tx-a",
                                "date": "2026-01-05",
                                "amount": -10,
                                "currency": "EUR",
                                "created": "2026-05-29T09:00:00.000Z",
                            }
                        ],
                        "manualEntries": {},
                    }
                },
            }
        },
        "_mergeMeta": {"years": {"2026": {"months": {"1": "2026-05-29T09:00:00.000Z"}}}},
    }
    deleted = {
        "baseCurrency": "EUR",
        "fxRates": {"BRL/EUR": 0.165},
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {
                    "1": {
                        "transactions": [],
                        "manualEntries": {},
                        "transactionTombstones": {"tx-a": "2026-05-29T10:00:00.000Z"},
                    }
                },
            }
        },
        "_mergeMeta": {"years": {"2026": {"months": {"1": "2026-05-29T10:00:00.000Z"}}}},
    }

    identity = (await async_create_budget(client))["_budgetDataset"]
    assert (await async_save_budget(client, original, identity)).status_code == 200
    assert (await async_save_budget(client, deleted, identity)).status_code == 200
    assert (await async_save_budget(client, original, identity)).status_code == 200

    loaded = (await client.get("/api/config/user-configs")).json()["configs"][KEY]
    month = loaded["years"]["2026"]["months"]["1"]
    assert month["transactions"] == []
    assert month["transactionTombstones"]["tx-a"] == "2026-05-29T10:00:00.000Z"


@pytest.mark.asyncio
async def test_budget_user_config_merges_dated_fx_rates(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    feb_rate = {
        "baseCurrency": "EUR",
        "fxRates": {"BRL/EUR": 0.165},
        "fxRatesByDate": {
            "BRL/EUR": {"2026-02-05": {"rate": 0.18, "date": "2026-02-04", "fetchedAt": "2026-05-01T10:00:00Z"}}
        },
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {},
    }
    mar_rate = {
        "baseCurrency": "EUR",
        "fxRates": {"BRL/EUR": 0.165},
        "fxRatesByDate": {
            "BRL/EUR": {"2026-03-10": {"rate": 0.17, "date": "2026-03-10", "fetchedAt": "2026-05-01T10:01:00Z"}}
        },
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {},
    }

    identity = (await async_create_budget(client))["_budgetDataset"]
    first = await async_save_budget(client, feb_rate, identity)
    second = await async_save_budget(client, mar_rate, identity)
    assert first.status_code == 200
    assert second.status_code == 200

    loaded = (await client.get("/api/config/user-configs")).json()["configs"][KEY]
    assert loaded["fxRatesByDate"]["BRL/EUR"]["2026-02-05"]["rate"] == 0.18
    assert loaded["fxRatesByDate"]["BRL/EUR"]["2026-03-10"]["rate"] == 0.17


def test_budget_dated_fx_merge_uses_semantic_clock_with_legacy_fallback():
    request_date = "2026-08-10"
    physical_newer = {
        "rate": 0.17,
        "date": "2026-08-07",
        "fetchedAt": "2026-08-09T12:00:00.000Z",
        "updatedAt": "2026-08-09T10:00:00.000Z",
        "provisional": True,
    }
    semantic_newer = {
        "rate": 0.18,
        "date": "2026-08-07",
        "fetchedAt": "2026-08-09T11:00:00.000Z",
        "updatedAt": "2026-08-09T13:00:00.000Z",
        "provisional": True,
    }
    legacy_older = {"rate": 0.15, "date": "2026-08-07", "fetchedAt": "2026-08-09T08:00:00Z"}
    legacy_newer = {"rate": 0.16, "date": "2026-08-07", "fetchedAt": "2026-08-09T09:00:00Z"}

    for left, right, expected in (
        (physical_newer, semantic_newer, semantic_newer),
        (semantic_newer, physical_newer, semantic_newer),
        (legacy_older, legacy_newer, legacy_newer),
        (legacy_newer, legacy_older, legacy_newer),
    ):
        merged = budget_config._merge_budget_fx_rates_by_date(
            {"BRL/EUR": {request_date: left}},
            {"BRL/EUR": {request_date: right}},
        )
        assert merged["BRL/EUR"][request_date] == expected


@pytest.mark.asyncio
async def test_budget_user_config_merges_import_rules(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    local_rule = {
        "baseCurrency": "EUR",
        "fxRates": {"BRL/EUR": 0.165},
        "importRules": [
            {
                "id": "rule-local",
                "action": "suppress_auto_tag",
                "match": {
                    "bank": "DKB",
                    "merchant": "TRANSFER",
                    "currency": "EUR",
                    "direction": "expense",
                },
                "createdAt": "2026-05-31T10:00:00.000Z",
                "updatedAt": "2026-05-31T10:00:00.000Z",
            }
        ],
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {},
    }
    incoming_rule = {
        "baseCurrency": "EUR",
        "fxRates": {"BRL/EUR": 0.165},
        "importRules": [
            {
                "id": "rule-incoming",
                "action": "suppress_auto_tag",
                "match": {
                    "bank": "C6",
                    "merchant": "PIX",
                    "currency": "BRL",
                    "direction": "income",
                },
                "createdAt": "2026-05-31T10:01:00.000Z",
                "updatedAt": "2026-05-31T10:01:00.000Z",
            }
        ],
        "imports": {"appliedHashes": []},
        "yearTombstones": {},
        "years": {},
    }

    identity = (await async_create_budget(client))["_budgetDataset"]
    first = await async_save_budget(client, local_rule, identity)
    second = await async_save_budget(client, incoming_rule, identity)
    assert first.status_code == 200
    assert second.status_code == 200

    loaded = (await client.get("/api/config/user-configs")).json()["configs"][KEY]
    assert sorted(rule["match"]["merchant"] for rule in loaded["importRules"]) == ["PIX", "TRANSFER"]


def _complete_budget_config(*, years=None, tombstones=None, merge_meta=None):
    return {
        "schemaVersion": 2,
        "baseCurrency": "EUR",
        "fxRates": {},
        "fxRatesByDate": {},
        "decimals": 0,
        "availableTags": [],
        "tagHealthWarnings": [],
        "imports": {"appliedHashes": []},
        "importRules": [],
        "yearTombstones": tombstones or {},
        "years": years or {},
        "_mergeMeta": merge_meta or {"topLevel": {}, "years": {}},
    }


def _budget_salary_year(*, static):
    clock = "2000-01-01T00:00:00.000Z"
    year = {
        "type": "static" if static else "dynamic",
        "groups": [
            {
                "id": "group-income",
                "name": "Income",
                "type": "income",
                "updatedAt": clock,
                "categories": [
                    {
                        "id": "category-work",
                        "name": "Work",
                        "updatedAt": clock,
                        "items": [{"id": "item-salary", "name": "Salary", "updatedAt": clock}],
                    }
                ],
            }
        ],
    }
    if static:
        year.update(
            {
                "values": {"Salary": [5000] + [0] * 11},
                "valueItemIds": {"Salary": "item-salary"},
                "staticValueMeta": {"Salary": [clock] + [None] * 11},
            }
        )
    else:
        year["months"] = {
            "1": {
                "transactions": [],
                "manualEntries": {"Salary": 5000},
                "manualEntryItemIds": {"Salary": "item-salary"},
                "manualEntryMeta": {"Salary": {"updatedAt": clock}},
            }
        }
    return year


@pytest.mark.asyncio
async def test_data_directory_change_never_merges_live_budget_into_new_root(client, monkeypatch, tmp_path):
    old_root = tmp_path / "old-root"
    new_root = tmp_path / "new-root"
    old_root.mkdir()
    (new_root / "configs").mkdir(parents=True)
    rc_path = tmp_path / "meridian-rc.json"
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setattr(runtime, "MERIDIAN_RC", rc_path)
    monkeypatch.setattr(runtime._state, "data_dir", str(old_root))
    monkeypatch.setattr(runtime._state, "pending_data_dir", None)

    old_budget = _complete_budget_config(years={"2026": _budget_salary_year(static=True)})
    new_budget = _complete_budget_config(years={"2027": _budget_salary_year(static=True)})
    config_store._atomic_write_json(new_root / "configs" / "budget.json", new_budget, mode=0o600)
    identity = (await async_create_budget(client))["_budgetDataset"]
    saved_old = await async_save_budget(client, old_budget, identity)
    assert saved_old.status_code == 200

    changed = await client.post("/api/config/data-dir", json={"path": str(new_root)})
    assert changed.status_code == 200
    assert changed.json()["restartRequired"] is True
    assert runtime.get_data_dir() == str(old_root)

    pending = await client.get("/api/config/data-dir")
    assert pending.status_code == 200
    assert pending.json()["path"] == str(old_root)
    assert pending.json()["configuredPath"] == str(new_root)
    assert pending.json()["restartRequired"] is True

    stale_write = await async_save_budget(client, old_budget, identity)
    assert stale_write.status_code == 409
    assert stale_write.json()["detail"] == "data_directory_restart_required"
    assert set(json.loads((new_root / "configs" / "budget.json").read_text())["years"]) == {"2027"}
    assert set(json.loads((old_root / "configs" / "budget-catalog-preview.json").read_text())["years"]) == {"2026"}


@pytest.mark.asyncio
async def test_data_directory_restart_transition_can_only_be_cancelled_back_to_active_root(
    client, monkeypatch, tmp_path
):
    active_root = tmp_path / "active-root"
    next_root = tmp_path / "next-root"
    active_root.mkdir()
    rc_path = tmp_path / "meridian-rc.json"
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setattr(runtime, "MERIDIAN_RC", rc_path)
    monkeypatch.setattr(runtime._state, "data_dir", str(active_root))
    monkeypatch.setattr(runtime._state, "pending_data_dir", None)

    selected = await client.post("/api/config/data-dir", json={"path": str(next_root)})
    assert selected.status_code == 200
    assert selected.json()["restartRequired"] is True

    cancelled = await client.post("/api/config/data-dir", json={"path": str(active_root)})
    assert cancelled.status_code == 200
    assert cancelled.json()["restartRequired"] is False
    assert runtime._state.pending_data_dir is None
    assert json.loads(rc_path.read_text())["data_dir"] == str(active_root)

    configs = await client.get("/api/config/user-configs")
    assert configs.status_code == 200


@pytest.mark.parametrize("invalid_cell", [None, False, "", "100"])
def test_budget_legacy_static_cells_remain_invalid_at_backend_boundary(invalid_cell):
    config = _complete_budget_config(years={"2026": _budget_salary_year(static=True)})
    config.pop("schemaVersion")
    config["years"]["2026"]["values"]["Salary"][0] = invalid_cell

    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(config)


@pytest.mark.parametrize("series", [[5000], [5000] * 13])
def test_budget_legacy_static_series_length_remains_invalid_at_backend_boundary(series):
    config = _complete_budget_config(years={"2026": _budget_salary_year(static=True)})
    config.pop("schemaVersion")
    config["years"]["2026"]["values"]["Salary"] = series

    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(config)


@pytest.mark.asyncio
@pytest.mark.parametrize("static", [True, False])
async def test_budget_post_rejects_metadata_only_aliases_without_writing(client, monkeypatch, tmp_path, static):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    config = _complete_budget_config(years={"2026": _budget_salary_year(static=static)})
    year = config["years"]["2026"]
    if static:
        year["valueItemIds"]["Former Salary"] = "item-salary"
        year["staticValueMeta"]["Former Salary"] = ["2000-01-01T00:00:01.000Z"] + [None] * 11
    else:
        month = year["months"]["1"]
        month["manualEntryItemIds"]["Former Salary"] = "item-salary"
        month["manualEntryMeta"]["Former Salary"] = {"updatedAt": "2000-01-01T00:00:01.000Z"}

    identity = (await async_create_budget(client))["_budgetDataset"]
    canonical = tmp_path / "configs" / "budget-catalog-preview.json"
    before = canonical.read_bytes()
    response = await async_save_budget(client, config, identity)

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "budget_config_invalid"
    assert canonical.read_bytes() == before
    assert not (tmp_path / "configs" / "budget.json").exists()


@pytest.mark.asyncio
@pytest.mark.parametrize("static", [True, False])
@pytest.mark.parametrize("populated", [True, False])
async def test_budget_exact_v2_rejects_opposite_financial_containers_without_writing(
    client, monkeypatch, tmp_path, static, populated
):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    config = _complete_budget_config(years={"2026": _budget_salary_year(static=static)})
    year = config["years"]["2026"]
    if static:
        year["months"] = (
            {
                "1": {
                    "transactions": [],
                    "manualEntries": {},
                    "manualEntryItemIds": {},
                    "manualEntryMeta": {},
                }
            }
            if populated
            else {}
        )
    else:
        year.update(
            {
                "values": {"Dormant": [100] + [0] * 11} if populated else {},
                "valueItemIds": {"Dormant": None} if populated else {},
                "staticValueMeta": ({"Dormant": ["2000-01-01T00:00:00.000Z"] + [None] * 11} if populated else {}),
            }
        )

    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_config_for_persistence(config)
    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._prepare_budget_config_for_persistence(config)

    identity = (await async_create_budget(client))["_budgetDataset"]
    canonical = tmp_path / "configs" / "budget-catalog-preview.json"
    before = canonical.read_bytes()
    response = await async_save_budget(client, config, identity)

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "budget_config_invalid"
    assert canonical.read_bytes() == before
    assert not (tmp_path / "configs" / "budget.json").exists()


@pytest.mark.parametrize("static", [True, False])
def test_budget_single_container_legacy_shape_still_migrates(static):
    legacy = _complete_budget_config(years={"2026": _budget_salary_year(static=static)})
    legacy.pop("schemaVersion")

    migrated = budget_config._prepare_budget_config_for_persistence(legacy)

    assert migrated["schemaVersion"] == 2
    if static:
        assert "months" not in migrated["years"]["2026"]
        assert migrated["years"]["2026"]["values"]["Salary"][0] == 5000
    else:
        assert "values" not in migrated["years"]["2026"]
        assert migrated["years"]["2026"]["months"]["1"]["manualEntries"]["Salary"] == 5000


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_root", [None, "scalar", [{}]])
async def test_budget_backend_rejects_non_object_roots_without_writing(client, monkeypatch, tmp_path, invalid_root):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    identity = (await async_create_budget(client))["_budgetDataset"]
    canonical = tmp_path / "configs" / "budget-catalog-preview.json"
    before = canonical.read_bytes()
    response = await client.post(
        "/api/config/budget-preview", json={**budget_save_body({}, identity), "config": invalid_root}
    )

    assert response.status_code == 422
    assert canonical.read_bytes() == before
    assert not (tmp_path / "configs" / "budget.json").exists()


def test_budget_backend_retires_superseded_year_tombstones():
    deleted = _complete_budget_config(
        tombstones={"2026": "2026-08-08T10:00:00.000Z"},
    )
    edited = _complete_budget_config(
        years={"2026": {"type": "dynamic", "groups": [], "months": {}}},
        merge_meta={
            "topLevel": {},
            "years": {"2026": {"__year": "2026-08-08T10:00:01.000Z", "months": {}}},
        },
    )

    merged = budget_config._merge_budget_configs(
        budget_config._normalize_budget_config(deleted),
        budget_config._normalize_budget_config(edited),
    )
    assert "2026" in merged["years"]
    assert "2026" not in merged["yearTombstones"]

    later_deletion = _complete_budget_config(
        tombstones={"2026": "2026-08-08T10:00:02.000Z"},
    )
    deleted_again = budget_config._merge_budget_configs(merged, later_deletion)
    assert "2026" not in deleted_again["years"]
    assert deleted_again["yearTombstones"]["2026"] == "2026-08-08T10:00:02.000Z"


def test_budget_backend_reconciles_stale_financial_labels_by_item_id():
    def year(name, amount, schema_stamp, amount_stamp):
        return {
            "type": "dynamic",
            "groups": [
                {
                    "id": "group-home",
                    "name": "Home",
                    "type": "expense",
                    "updatedAt": schema_stamp,
                    "categories": [
                        {
                            "id": "category-home",
                            "name": "Housing",
                            "updatedAt": schema_stamp,
                            "items": [{"id": "item-rent", "name": name, "updatedAt": schema_stamp}],
                        }
                    ],
                }
            ],
            "months": {
                "1": {
                    "transactions": [
                        {
                            "id": "tx-rent",
                            "date": "2026-01-01",
                            "amount": amount,
                            "currency": "EUR",
                            "tag": name,
                            "updatedAt": amount_stamp,
                        }
                    ],
                    "manualEntries": {name: amount},
                    "manualEntryMeta": {name: {"updatedAt": amount_stamp}},
                }
            },
        }

    renamed = _complete_budget_config(
        years={
            "2026": year(
                "Housing",
                -1000,
                "2026-08-08T10:00:01.000Z",
                "2026-08-08T10:00:01.000Z",
            )
        },
        merge_meta={
            "topLevel": {},
            "years": {
                "2026": {
                    "__year": "2026-08-08T10:00:01.000Z",
                    "months": {"1": "2026-08-08T10:00:01.000Z"},
                }
            },
        },
    )
    stale_edit = _complete_budget_config(
        years={
            "2026": year(
                "Rent",
                -1200,
                "2026-08-08T09:59:59.000Z",
                "2026-08-08T10:00:02.000Z",
            )
        },
        merge_meta={
            "topLevel": {},
            "years": {
                "2026": {
                    "__year": "2026-08-08T09:59:59.000Z",
                    "months": {"1": "2026-08-08T10:00:02.000Z"},
                }
            },
        },
    )

    merged = budget_config._merge_budget_configs(
        budget_config._normalize_budget_config(renamed),
        budget_config._normalize_budget_config(stale_edit),
    )
    month = merged["years"]["2026"]["months"]["1"]
    assert merged["years"]["2026"]["groups"][0]["categories"][0]["items"][0]["name"] == "Housing"
    assert month["manualEntries"] == {"Housing": -1200}
    assert month["transactions"][0]["tag"] == "Housing"
    assert month["transactions"][0]["tagItemId"] == "item-rent"


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("decimals", 101),
        ("availableTags", {"bad": True}),
        ("currency", {"code": "BRL"}),
    ],
)
def test_budget_backend_rejects_malformed_complete_v2_fields(field, value):
    config = _complete_budget_config(
        years={
            "2026": {
                "type": "dynamic",
                "groups": [],
                "months": {
                    "1": {
                        "transactions": [
                            {
                                "id": "tx-1",
                                "date": "2026-01-01",
                                "amount": 100,
                                "currency": "EUR",
                                "tag": None,
                            }
                        ],
                        "manualEntries": {},
                    }
                },
            }
        }
    )
    if field == "currency":
        config["years"]["2026"]["months"]["1"]["transactions"][0]["currency"] = value
    else:
        config[field] = value

    with pytest.raises(budget_config.BudgetConfigValidationError):
        budget_config._validate_budget_config_for_persistence(budget_config._normalize_budget_config(config))


@pytest.mark.asyncio
async def test_tax_user_config_merges_analysis_file_sets(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    csv_update = {
        "activeId": "a1",
        "analyses": [
            {
                "id": "a1",
                "name": "Alex 2024",
                "csvFiles": ["U1_2024_executions.csv"],
                "pwcFiles": [],
                "jointSplitScheduleByYear": {},
                "pauschbetragAlreadyUsedByYear": {"2023": "0"},
                "filingContextCompleteByYear": {"2023": True},
            }
        ],
    }
    pwc_update = {
        "activeId": "a1",
        "analyses": [
            {
                "id": "a1",
                "name": "Alex 2024",
                "csvFiles": [],
                "pwcFiles": ["U1.2024.PWC_DE.pdf"],
                "jointSplitScheduleByYear": {
                    "2024": [{"startDate": "2024-01-01", "endDate": "2024-12-31", "share": 1}]
                },
                "pauschbetragAlreadyUsedByYear": {"2024": "500"},
                "filingContextCompleteByYear": {"2024": False},
            }
        ],
    }

    first = await client.post("/api/config/user-configs", json={"configs": {"meridian:tax": csv_update}})
    second = await client.post("/api/config/user-configs", json={"configs": {"meridian:tax": pwc_update}})
    assert first.status_code == 200
    assert second.status_code == 200

    loaded = (await client.get("/api/config/user-configs")).json()["configs"]["meridian:tax"]
    analysis = loaded["analyses"][0]
    assert analysis["csvFiles"] == ["U1_2024_executions.csv"]
    assert analysis["pwcFiles"] == ["U1.2024.PWC_DE.pdf"]
    assert "2024" in analysis["jointSplitScheduleByYear"]
    assert analysis["pauschbetragAlreadyUsedByYear"] == {"2023": "0", "2024": "500"}
    assert analysis["filingContextCompleteByYear"] == {"2023": True, "2024": False}


@pytest.mark.asyncio
async def test_a_legacy_tax_analysis_without_territory_round_trips_and_merges_the_additive_field(
    client, monkeypatch, tmp_path
):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    legacy = {
        "activeId": "legacy",
        "dismissed": ["auto-U0000001-2023"],
        "analyses": [
            {
                "id": "legacy",
                "name": "Synthetic legacy",
                "csvFiles": ["U0000001_2024_executions.csv"],
                "pwcFiles": [],
                "kist_rate": 0,
                "married": False,
                "spekCarryBack": False,
                "spekCarryBackCap": "1000000",
                "jointSplitScheduleByYear": {},
                "noActivityYears": ["2022", 2022],
                "pauschbetragAlreadyUsedByYear": {},
                "filingContextCompleteByYear": {},
            }
        ],
    }
    with_territory = {**legacy, "analyses": [{**legacy["analyses"][0], "territory": "DE", "csvFiles": []}]}

    saved = await client.post("/api/config/user-configs", json={"configs": {"meridian:tax": legacy}})
    loaded = (await client.get("/api/config/user-configs")).json()["configs"]["meridian:tax"]
    merged_response = await client.post("/api/config/user-configs", json={"configs": {"meridian:tax": with_territory}})
    merged = (await client.get("/api/config/user-configs")).json()["configs"]["meridian:tax"]

    assert saved.status_code == merged_response.status_code == 200
    assert {key: value for key, value in loaded.items() if key != "_meta"} == legacy
    assert merged["analyses"][0] == {**legacy["analyses"][0], "territory": "DE"}


def _tax_blob(version, analyses, **fields):
    return {
        "activeId": analyses[0]["id"] if analyses else None,
        "analyses": analyses,
        "_meta": {"deviceId": "synthetic-device", "version": version, "writtenAt": f"2026-02-0{version}T00:00:00.000Z"},
        **fields,
    }


async def _save_and_load_tax(client, value):
    saved = await client.post("/api/config/user-configs", json={"configs": {"meridian:tax": value}})
    assert saved.status_code == 200
    return (await client.get("/api/config/user-configs")).json()["configs"]["meridian:tax"]


@pytest.mark.asyncio
@pytest.mark.parametrize("removal_version", [1, 3], ids=["older-blob", "newer-blob"])
async def test_tax_removals_stay_removed_after_the_server_merge(client, monkeypatch, tmp_path, removal_version):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    removed_at = "2026-02-03T00:00:00.000Z"
    await _save_and_load_tax(
        client,
        _tax_blob(
            2,
            [
                {"id": "a2", "csvFiles": ["U2_2024.csv"], "pwcFiles": []},
                {
                    "id": "a1",
                    "csvFiles": ["U1_2024.csv", "WRONG_2024.csv"],
                    "pwcFiles": ["WRONG_2024.pdf"],
                },
            ],
        ),
    )

    loaded = await _save_and_load_tax(
        client,
        _tax_blob(
            removal_version,
            [
                {
                    "id": "a1",
                    "csvFiles": ["U1_2024.csv"],
                    "pwcFiles": [],
                    "fileTombstones": {"WRONG_2024.csv": removed_at, "WRONG_2024.pdf": removed_at},
                }
            ],
            analysisTombstones={"a2": removed_at},
        ),
    )

    assert [(item["id"], item["csvFiles"], item["pwcFiles"]) for item in loaded["analyses"]] == [
        ("a1", ["U1_2024.csv"], [])
    ]
    assert loaded["activeId"] == "a1"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("added_at", "expected"),
    [("2026-02-02T00:00:00.000Z", []), ("2026-02-02T00:00:00.001Z", ["U1_2024.csv"])],
    ids=["same-time", "later"],
)
async def test_a_tax_file_returns_only_after_a_later_add(client, monkeypatch, tmp_path, added_at, expected):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    removed = {"id": "a1", "csvFiles": [], "fileTombstones": {"U1_2024.csv": "2026-02-02T00:00:00.000Z"}}
    await _save_and_load_tax(client, _tax_blob(2, [removed]))

    loaded = await _save_and_load_tax(
        client, _tax_blob(3, [{"id": "a1", "csvFiles": ["U1_2024.csv"], "fileAddedAt": {"U1_2024.csv": added_at}}])
    )

    assert loaded["analyses"][0]["csvFiles"] == expected


@pytest.mark.asyncio
async def test_the_tax_merge_keeps_the_order_of_the_removed_files(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    names = [f"U{index}_2024.csv" for index in range(8)]
    tombstones = [(name, "2026-02-02T00:00:00.000Z") for name in names]
    await _save_and_load_tax(client, _tax_blob(2, [{"id": "a1", "fileTombstones": dict(tombstones[:4])}]))

    loaded = await _save_and_load_tax(client, _tax_blob(3, [{"id": "a1", "fileTombstones": dict(tombstones)}]))

    assert list(loaded["analyses"][0]["fileTombstones"]) == names


@pytest.mark.asyncio
async def test_the_tax_merge_keeps_the_file_order_of_the_last_save(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    await _save_and_load_tax(client, _tax_blob(2, [{"id": "a1", "csvFiles": ["U2_2024.csv"]}]))

    loaded = await _save_and_load_tax(client, _tax_blob(3, [{"id": "a1", "csvFiles": ["U1_2024.csv", "U2_2024.csv"]}]))

    assert loaded["analyses"][0]["csvFiles"] == ["U1_2024.csv", "U2_2024.csv"]

    stale = _tax_blob(1, [{"id": "a1", "csvFiles": ["U2_2024.csv"], "pwcFiles": ["U1_2024.pdf"]}])
    after_stale = await _save_and_load_tax(client, stale)

    assert after_stale["analyses"][0]["csvFiles"] == ["U1_2024.csv", "U2_2024.csv"]
    assert after_stale["_meta"] == loaded["_meta"]


@pytest.mark.asyncio
@pytest.mark.parametrize("number", ["NaN", "-Infinity", "1e400"])
async def test_a_non_finite_user_config_is_refused_and_the_other_configs_still_load(
    client, monkeypatch, tmp_path, number
):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    assert (
        await client.post("/api/config/user-configs", json={"configs": {"meridian:visibleTabs": ["budget"]}})
    ).status_code == 200
    body = '{"namespaceId": "%s", "configs": {"meridian:retirement": {"initialWealth": %s}}}'

    refused = await client.post(
        "/api/config/user-configs",
        content=body % (runtime._data_namespace_id(), number),
        headers={"content-type": "application/json"},
    )
    assert refused.status_code == 422
    assert not (tmp_path / "configs" / "retirement.json").exists()

    (tmp_path / "configs" / "retirement.json").write_text(f'{{"initialWealth": {number}}}', encoding="utf-8")
    loaded = await client.get("/api/config/user-configs")
    assert loaded.status_code == 200
    assert "meridian:visibleTabs" in loaded.json()["configs"]
    assert loaded.json()["errors"] == {"meridian:retirement": {"code": "saved_config_unreadable"}}


@pytest.mark.asyncio
async def test_a_non_finite_budget_is_refused_before_the_first_write(client, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    headers = {"content-type": "application/json"}
    config = {"years": {}, "baseCurrency": "EUR", "fxRates": {}, "decimals": 0}
    body = {"namespaceId": runtime._data_namespace_id(), "initialConfig": {**config, "unknownExtra": float("nan")}}

    refused = await client.post("/api/config/budget-preview/create", content=json.dumps(body), headers=headers)
    created = await async_create_budget(client, config)
    save = budget_save_body({**created, "unknownExtra": float("inf")}, created["_budgetDataset"])
    refused_save = await client.post("/api/config/budget-preview", content=json.dumps(save), headers=headers)

    assert (refused.status_code, refused.json()) == (409, {"detail": {"code": "budget_preview_create_failed"}})
    assert (refused_save.status_code, refused_save.json()) == (422, {"detail": {"code": "budget_config_invalid"}})


@pytest.mark.asyncio
async def test_realestate_sweep_preserves_investment_mode_fields(client, monkeypatch):
    captured = {}

    class CaptureRealEstateEngine:
        def price_sweep(self, cfg, sweep, *, cancel_check=None):
            captured["cfg"] = cfg
            return {"prices": [], "rent_fi_month": None, "scenarios": {}, "sweet_spots": {}, "breakeven_prices": {}}

    monkeypatch.setattr(retirement_routes, "RealEstateEngine", CaptureRealEstateEngine)
    resp = await client.post(
        "/api/realestate/sweep",
        json={
            "analysis_currency": "EUR",
            "usage": "investment",
            "depreciation_reference_price": 500_000,
            "monthly_rent": 5000,
            "vacancy_rate": 0.25,
            "property_mgmt_pct": 0.08,
            "rental_income_tax": {"annual_rate": 0.30, "deductible_expenses_pct": 0.20},
            "tax_on_sale": {"capital_gains_pct": 0.30, "depreciation_claimed_annual": 0.0},
        },
    )

    assert resp.status_code == 200
    cfg = captured["cfg"]
    assert cfg.usage == "investment"
    assert cfg.property_price == 500_000
    assert cfg.vacancy_rate == 0.25
    assert cfg.property_mgmt_pct == 0.08
    assert cfg.rental_income_tax.annual_rate == 0.30


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/realestate", "/api/realestate/sweep"])
async def test_realestate_routes_do_not_block_the_event_loop(client, monkeypatch, endpoint):
    started = threading.Event()
    release = threading.Event()

    class BlockedRealEstateEngine:
        def run(self, _cfg, *, cancel_check=None):
            started.set()
            assert release.wait(timeout=5.0)
            return {}

        def price_sweep(self, _cfg, _sweep, *, cancel_check=None):
            return self.run(_cfg)

    monkeypatch.setattr(retirement_routes, "RealEstateEngine", BlockedRealEstateEngine)

    analysis = asyncio.create_task(client.post(endpoint, json={"analysis_currency": "EUR"}))
    assert await asyncio.to_thread(started.wait, 5.0)
    health = await client.get("/health")
    release.set()
    response = await analysis

    assert health.status_code == 200
    assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/realestate", "/api/realestate/sweep"])
async def test_cancelled_realestate_worker_cannot_publish_result(client, monkeypatch, endpoint):
    started = threading.Event()
    stopped = threading.Event()
    published = threading.Event()

    class CooperativeRealEstateEngine:
        @staticmethod
        def _run(cancel_check):
            started.set()
            try:
                for _ in range(200):
                    cancel_check()
                    time.sleep(0.005)
            finally:
                stopped.set()
            published.set()
            return {}

        def run(self, _cfg, *, cancel_check=None):
            return self._run(cancel_check)

        def price_sweep(self, _cfg, _sweep, *, cancel_check=None):
            return self._run(cancel_check)

    monkeypatch.setattr(retirement_routes, "RealEstateEngine", CooperativeRealEstateEngine)

    analysis = asyncio.create_task(client.post(endpoint, json={"analysis_currency": "EUR"}))
    assert await asyncio.to_thread(started.wait, 1.0)
    analysis.cancel()
    with pytest.raises(asyncio.CancelledError):
        await analysis
    assert await asyncio.to_thread(stopped.wait, 1.0)
    assert not published.is_set()


@pytest.mark.asyncio
async def test_realestate_routes_forward_brazil_currency_context(client, monkeypatch):
    captured = []

    class CaptureRealEstateEngine:
        def run(self, cfg, *, cancel_check=None):
            captured.append(cfg)
            return {"schema_version": 1, "analysis_currency": cfg.analysis_currency}

        def price_sweep(self, cfg, _sweep, *, cancel_check=None):
            captured.append(cfg)
            return {"schema_version": 1, "analysis_currency": cfg.analysis_currency}

    monkeypatch.setattr(retirement_routes, "RealEstateEngine", CaptureRealEstateEngine)
    payload = {
        "analysis_currency": "EUR",
        "brl_to_analysis_rate": 0.20,
        "country": "br",
        "tax_on_sale": {"holding_period_exempt_years": 0},
    }

    main = await client.post("/api/realestate", json=payload)
    sweep = await client.post("/api/realestate/sweep", json=payload)

    assert main.status_code == 200
    assert sweep.status_code == 200
    assert [cfg.analysis_currency for cfg in captured] == ["EUR", "EUR"]
    assert [cfg.brl_to_analysis_rate for cfg in captured] == [0.20, 0.20]


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/realestate", "/api/realestate/sweep"])
async def test_realestate_routes_require_analysis_currency(client, monkeypatch, endpoint):
    class EngineMustNotRun:
        def run(self, _cfg, *, cancel_check=None):
            raise AssertionError("missing currency reached the engine")

        def price_sweep(self, _cfg, _sweep, *, cancel_check=None):
            raise AssertionError("missing currency reached the engine")

    monkeypatch.setattr(retirement_routes, "RealEstateEngine", EngineMustNotRun)

    response = await client.post(endpoint, json={})

    assert response.status_code == 422
    assert "analysis_currency" in response.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("endpoint", "payload"),
    [
        ("/api/realestate", {"unexpected": True}),
        ("/api/realestate", {"mortgage": {"annual_raet": 0.10}}),
        ("/api/realestate/sweep", {"unexpected": True}),
    ],
)
async def test_realestate_routes_reject_unknown_top_level_and_nested_fields(client, monkeypatch, endpoint, payload):
    class EngineMustNotRun:
        def run(self, _cfg, *, cancel_check=None):
            raise AssertionError("invalid real-estate request reached the engine")

        def price_sweep(self, _cfg, _sweep, *, cancel_check=None):
            raise AssertionError("invalid real-estate sweep reached the engine")

    monkeypatch.setattr(retirement_routes, "RealEstateEngine", EngineMustNotRun)

    response = await client.post(endpoint, json=payload)

    assert response.status_code == 422
    assert "extra_forbidden" in response.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/realestate", "/api/realestate/sweep"])
async def test_realestate_routes_echo_validated_bounded_request_id(client, monkeypatch, endpoint):
    class CapturingEngine:
        def run(self, _cfg, *, cancel_check=None):
            return {}

        def price_sweep(self, _cfg, _sweep, *, cancel_check=None):
            return {}

    monkeypatch.setattr(retirement_routes, "RealEstateEngine", CapturingEngine)

    response = await client.post(endpoint, json={"analysis_currency": "EUR", "request_id": "request-123"})

    assert response.status_code == 200
    assert response.json()["request_id"] == "request-123"


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/realestate", "/api/realestate/sweep"])
async def test_realestate_routes_reject_unsupported_mortgage_interest_deduction(client, monkeypatch, endpoint):
    class EngineMustNotRun:
        def run(self, _cfg, *, cancel_check=None):
            raise AssertionError("unsupported tax assumption reached the engine")

        def price_sweep(self, _cfg, _sweep, *, cancel_check=None):
            raise AssertionError("unsupported tax assumption reached the engine")

    monkeypatch.setattr(retirement_routes, "RealEstateEngine", EngineMustNotRun)

    response = await client.post(
        endpoint,
        json={"analysis_currency": "EUR", "tax_on_sale": {"mortgage_interest_deductible": True}},
    )

    assert response.status_code == 422
    assert "unsupported" in response.json()["detail"]


@pytest.mark.asyncio
async def test_fx_route_never_discloses_raw_provider_exception(client, monkeypatch):
    import sys
    import types

    from server.platform.market_data.downloads import fetch_fx_rate as engine_fetch_fx_rate

    private_detail = "provider URL contained a secret query value"
    fake_yfinance = types.ModuleType("yfinance")

    def fail_ticker(_pair):
        raise RuntimeError(private_detail)

    fake_yfinance.Ticker = fail_ticker
    monkeypatch.setitem(sys.modules, "yfinance", fake_yfinance)
    monkeypatch.setattr(market_data_routes, "fetch_fx_rate", engine_fetch_fx_rate)

    response = await client.get("/api/fx-rate", params={"base": "EUR", "target": "USD"})

    assert response.status_code == 200
    assert response.json() == {
        "valid": False,
        "error_code": "provider_unavailable",
        "error": "FX rate provider is unavailable. Retry later.",
    }
    assert private_detail not in response.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fred_response",
    [OSError("provider URL contained a secret query value"), "DATE,ECBDFR\n", "DATE,ECBDFR\n2026-11-01,nan\n"],
    ids=["download_failure", "header_only", "non_finite"],
)
async def test_margin_rate_is_unavailable_when_fred_fails(client, monkeypatch, caplog, fred_response):
    from server.platform.market_data import downloads

    def fake_download(_url, destination):
        if isinstance(fred_response, Exception):
            raise fred_response
        Path(destination).write_text(fred_response, encoding="utf-8")

    monkeypatch.setattr(downloads, "_download_url_to_file", fake_download)

    with caplog.at_level("WARNING"):
        response = await client.get("/api/margin-rate", params={"currency": "EUR", "broker_spread": 0.01})

    assert response.status_code == 503
    assert response.json() == {"detail": {"code": "margin_rate_unavailable"}}
    assert any(record.name == "server.platform.market_data.routes" for record in caplog.records)
    assert "secret" not in caplog.text


@pytest.mark.asyncio
async def test_fx_route_rejects_observation_after_requested_as_of_date(client, monkeypatch):
    monkeypatch.setattr(
        market_data_routes,
        "fetch_fx_rate",
        lambda *_args, **_kwargs: {
            "valid": True,
            "rate": 0.18,
            "date": "2026-08-06",
            "source": "synthetic-test",
        },
    )

    response = await client.get(
        "/api/fx-rate",
        params={"base": "BRL", "target": "EUR", "date": "2026-08-05"},
    )

    assert response.status_code == 200
    assert response.json()["valid"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "base,target,expected_rate",
    [("BRL", "EUR", 0.17), ("EUR", "BRL", 1 / 0.17)],
)
async def test_fx_route_uses_only_explicit_synthetic_demo_spot_fixture(
    client, monkeypatch, tmp_path, base, target, expected_rate
):
    (tmp_path / "cache" / "fx").mkdir(parents=True)
    (tmp_path / "DEMO_DATA.md").write_text(
        'generated by tools/seed_demo_data.py\n"synthetic": true\n', encoding="utf-8"
    )
    (tmp_path / "cache" / "fx" / "latest.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "source": "synthetic_demo",
                "as_of": "2026-06-04",
                "rates": {"BRL/EUR": 0.17, "USD/EUR": 0.92},
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(runtime, "get_data_dir", lambda: str(tmp_path))
    monkeypatch.setattr(
        market_data_routes,
        "fetch_fx_rate",
        lambda *_args, **_kwargs: pytest.fail("synthetic demo quote reached the live provider"),
    )

    response = await client.get("/api/fx-rate", params={"base": base, "target": target})

    assert response.status_code == 200
    assert response.json() == {
        "valid": True,
        "rate": expected_rate,
        "date": "2026-06-04",
        "source": "synthetic_demo",
    }


@pytest.mark.parametrize("invalid_rate", [True, "0.17", 0.0, -0.17])
def test_synthetic_demo_fx_fixture_rejects_invalid_direct_and_inverse_rates(tmp_path, invalid_rate):
    (tmp_path / "cache" / "fx").mkdir(parents=True)
    (tmp_path / "DEMO_DATA.md").write_text(
        'generated by tools/seed_demo_data.py\n"synthetic": true\n', encoding="utf-8"
    )
    fixture = tmp_path / "cache" / "fx" / "latest.json"
    for pair in ("BRL/EUR", "EUR/BRL"):
        fixture.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "source": "synthetic_demo",
                    "as_of": "2026-06-04",
                    "rates": {pair: invalid_rate},
                }
            ),
            encoding="utf-8",
        )
        assert market_data_routes._synthetic_demo_fx_rate(str(tmp_path), "BRL", "EUR") is None


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid_rate", [float("nan"), float("inf"), 0.0, -0.25])
async def test_fx_route_rejects_invalid_successful_provider_rate(client, monkeypatch, invalid_rate):
    monkeypatch.setattr(
        market_data_routes,
        "fetch_fx_rate",
        lambda *_args, **_kwargs: {"valid": True, "rate": invalid_rate, "date": "2024-06-14"},
    )

    response = await client.get("/api/fx-rate", params={"base": "EUR", "target": "USD"})

    assert response.status_code == 200
    assert response.json() == {
        "valid": False,
        "error_code": "provider_unavailable",
        "error": "FX rate provider is unavailable. Retry later.",
    }


class TestSimulationRequestPhase2Validators:
    def _base(self, **overrides):
        payload = {
            "tickers": ["SPY"],
            "glide": {
                "start_weights": [{"ticker": "SPY", "weight": 1.0}],
                "end_weights": [{"ticker": "SPY", "weight": 1.0}],
            },
        }
        payload.update(overrides)
        return payload

    def test_path_traversal_rejected_across_ticker_surfaces(self):
        with pytest.raises(ValueError, match="tickers"):
            SimulationRequest(**self._base(tickers=["../../escape"]))
        with pytest.raises(ValueError, match="tickers"):
            SimulationRequest(
                **self._base(
                    glide={
                        "start_weights": [{"ticker": "../escape", "weight": 1.0}],
                        "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                    }
                )
            )
        with pytest.raises(ValueError, match="tickers"):
            SimulationRequest(
                **self._base(
                    phases=[
                        {
                            "name": "p",
                            "start_year": 0,
                            "end_year": 1,
                            "portfolio_weights": [{"ticker": "../escape", "weight": 1.0}],
                        }
                    ]
                )
            )

    @pytest.mark.parametrize(
        "overrides",
        [
            {"n_simulations": True},
            {"tax": {"capital_gains_rate": float("nan")}},
            {"savings": {"monthly_contribution": -1.0}},
            {"retirement": {"monthly_withdrawal": float("inf")}},
            {"milestones_equity": [float("inf")]},
        ],
    )
    def test_non_finite_bool_and_negative_numeric_inputs_rejected(self, overrides):
        with pytest.raises(ValueError):
            SimulationRequest(**self._base(**overrides))

    @pytest.mark.parametrize(
        "overrides",
        [
            {"milestones_equity": [500_000.5]},
            {"milestones_withdrawal": [3_000.0]},
            {"milestones_equity": [500_000, 500_000]},
            {"milestones_withdrawal": [3_000, 3_000]},
        ],
    )
    def test_milestones_require_unique_strict_whole_unit_targets(self, overrides):
        with pytest.raises(ValueError, match="milestones"):
            SimulationRequest(**self._base(**overrides))

    def test_milestone_sets_are_canonicalized_for_request_identity(self):
        req = SimulationRequest(
            **self._base(
                milestones_equity=[2_000_000, 1_000_000],
                milestones_withdrawal=[5_000, 3_000],
            )
        )

        assert req.milestones_equity == [1_000_000, 2_000_000]
        assert req.milestones_withdrawal == [3_000, 5_000]

    def test_zero_initial_wealth_and_360_default_accept(self):
        req = SimulationRequest(**self._base(initial_wealth=0.0))
        assert req.initial_wealth == 0.0
        assert req.withdrawal_multiplier == 360.0

    def test_seed_is_strict_bounded_integer(self):
        req = SimulationRequest(**self._base(seed=123))
        assert req.seed == 123
        with pytest.raises(ValueError, match="seed"):
            SimulationRequest(**self._base(seed=-1))
        with pytest.raises(ValueError, match="seed"):
            SimulationRequest(**self._base(seed=True))

    def test_effective_withdrawal_tax_rejected(self):
        with pytest.raises(ValueError, match="capital_gains_rate"):
            TaxConfigModel(capital_gains_rate=1.0, withdrawal_gain_fraction=1.0)

    def test_simulation_memory_budget_rejected(self):
        with pytest.raises(ValueError, match="memory budget"):
            SimulationRequest(
                **self._base(
                    tickers=[f"T{i}" for i in range(50)],
                    glide={
                        "start_weights": [{"ticker": f"T{i}", "weight": 1 / 50} for i in range(50)],
                        "end_weights": [{"ticker": f"T{i}", "weight": 1 / 50} for i in range(50)],
                    },
                    simulation_years=200,
                    display_years=200,
                    n_simulations=20_000,
                )
            )

    def test_zero_sum_and_duplicate_glide_weights_rejected(self):
        with pytest.raises(ValueError, match="sum to 1.0"):
            SimulationRequest(
                **self._base(
                    glide={
                        "start_weights": [{"ticker": "SPY", "weight": 0.0}],
                        "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                    }
                )
            )
        with pytest.raises(ValueError, match="duplicate"):
            SimulationRequest(
                **self._base(
                    glide={
                        "start_weights": [
                            {"ticker": "SPY", "weight": 0.5},
                            {"ticker": "spy", "weight": 0.5},
                        ],
                        "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                    }
                )
            )

    def test_allocation_weights_must_sum_to_one_with_one_tolerance(self):
        with pytest.raises(ValueError, match="sum to 1.0"):
            SimulationRequest(
                **self._base(
                    glide={
                        "start_weights": [{"ticker": "SPY", "weight": 0.9}],
                        "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                    }
                )
            )
        req = SimulationRequest(
            **self._base(
                tickers=["SPY", "GLD"],
                glide={
                    "start_weights": [
                        {"ticker": "SPY", "weight": 0.60000025},
                        {"ticker": "GLD", "weight": 0.40000025},
                    ],
                    "end_weights": [
                        {"ticker": "SPY", "weight": 0.6},
                        {"ticker": "GLD", "weight": 0.4},
                    ],
                },
            )
        )
        assert sum(weight.weight for weight in req.glide.start_weights) == pytest.approx(1.0000005)

    @pytest.mark.parametrize(
        "overrides",
        [
            {"unexpected": True},
            {
                "glide": {
                    "start_weights": [{"ticker": "SPY", "weight": 1.0}],
                    "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                    "unexpected": True,
                }
            },
            {"savings": {"monthly_contribution": 1.0, "unexpected": True}},
            {"retirement": {"monthly_withdrawal": 1.0, "unexpected": True}},
            {"tax": {"capital_gains_rate": 0.1, "unexpected": True}},
            {
                "retirement": {
                    "withdrawal_method": "guyton_klinger",
                    "guardrails": {"initial_rate": 0.04, "unexpected": True},
                }
            },
            {
                "glide": {
                    "start_weights": [{"ticker": "SPY", "weight": 1.0, "unexpected": True}],
                    "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                }
            },
            {"phases": [{"name": "p", "start_year": 0.0, "unexpected": True}]},
        ],
    )
    def test_retirement_request_and_nested_shapes_forbid_unknown_fields(self, overrides):
        with pytest.raises(ValueError, match="extra"):
            SimulationRequest(**self._base(**overrides))

    def test_request_id_is_explicitly_bounded(self):
        assert SimulationRequest(**self._base(request_id="request-123")).request_id == "request-123"
        with pytest.raises(ValueError, match="request_id"):
            SimulationRequest(**self._base(request_id="x" * 129))

    @pytest.mark.parametrize("request_type", [RealEstateRequest, SweepRequest])
    def test_realestate_request_id_is_explicitly_bounded_and_strict(self, request_type):
        assert request_type(analysis_currency="EUR", request_id="request-123").request_id == "request-123"
        with pytest.raises(ValueError, match="request_id"):
            request_type(analysis_currency="EUR", request_id="x" * 129)
        with pytest.raises(ValueError, match="request_id"):
            request_type(analysis_currency="EUR", request_id=123)

    def test_legacy_savings_cannot_start_after_retirement(self):
        with pytest.raises(ValueError, match="savings.start_year"):
            SimulationRequest(
                **self._base(
                    savings={"start_year": 6.0},
                    retirement={"start_year": 5.0},
                )
            )

    @pytest.mark.parametrize(
        "overrides",
        [
            {"savings": {"start_year": 0.1}},
            {"retirement": {"start_year": 10.1}},
            {"phases": [{"name": "fractional", "start_year": 0.1}]},
            {"phases": [{"name": "fractional", "start_year": 0.0, "end_year": 1.1}]},
        ],
    )
    def test_phase_years_must_lie_on_month_grid(self, overrides):
        with pytest.raises(ValueError, match="whole-month boundary"):
            SimulationRequest(**self._base(**overrides))

    def test_phase_contract_and_list_bounds_rejected(self):
        with pytest.raises(ValueError, match="end_year"):
            SimulationRequest(**self._base(phases=[{"name": "bad", "start_year": 5, "end_year": 5}]))
        with pytest.raises(ValueError, match="outside simulation_years"):
            SimulationRequest(
                **self._base(simulation_years=5, display_years=5, phases=[{"name": "late", "start_year": 5}])
            )
        with pytest.raises(ValueError, match="overlap"):
            SimulationRequest(
                **self._base(
                    phases=[
                        {"name": "a", "start_year": 0, "end_year": 5},
                        {"name": "b", "start_year": 4, "end_year": 6},
                    ]
                )
            )
        with pytest.raises(ValueError):
            SimulationRequest(**self._base(phases=[{"name": f"p{i}", "start_year": i} for i in range(101)]))
        with pytest.raises(ValueError):
            SimulationRequest(
                **self._base(
                    glide={
                        "start_weights": [{"ticker": f"T{i}", "weight": 1 / 51} for i in range(51)],
                        "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                    }
                )
            )

    def test_reversed_phases_are_canonicalized_before_config_translation(self):
        req = SimulationRequest(
            **self._base(
                phases=[
                    {"name": "Retire", "start_year": 1.0, "monthly_withdrawal": 100.0},
                    {"name": "Save", "start_year": 0.0, "end_year": 1.0, "monthly_contribution": 100.0},
                ]
            )
        )

        assert [phase.name for phase in req.phases] == ["Save", "Retire"]
        config = retirement_routes._build_simulation_config(req)
        assert [phase.name for phase in config.phases] == ["Save", "Retire"]

    def test_glide_years_negative_rejected(self):
        with pytest.raises(ValueError):
            SimulationRequest(
                **self._base(
                    glide={
                        "start_weights": [{"ticker": "SPY", "weight": 1.0}],
                        "end_weights": [{"ticker": "SPY", "weight": 1.0}],
                        "glide_years": -1,
                    }
                )
            )

    def test_realestate_upfront_cash_cannot_exceed_initial_wealth(self):
        with pytest.raises(ValueError, match="upfront cash"):
            RealEstateRequest(
                analysis_currency="EUR",
                property_price=500_000,
                initial_wealth=50_000,
                mortgage={"down_payment_pct": 0.20},
                closing_costs={"transfer_tax_pct": 0.06, "notary_pct": 0.015, "broker_pct": 0.0357},
            )

    @pytest.mark.parametrize("request_type", [RealEstateRequest, SweepRequest])
    def test_realestate_affordability_uses_displayed_cents(self, request_type):
        common = {
            "analysis_currency": "EUR",
            "initial_wealth": 30.0,
            "mortgage": {"down_payment_pct": 0.1},
            "closing_costs": {
                "transfer_tax_pct": 0.2,
                "notary_pct": 0.0,
                "broker_pct": 0.0,
            },
        }
        if request_type is RealEstateRequest:
            request = request_type(property_price=100.0, **common)
            assert request.property_price == 100.0
        else:
            request = request_type(max_price=900.0, price_steps=10, **common)
            assert request.max_price / (request.price_steps - 1) == 100.0

    @pytest.mark.parametrize(
        ("transfer_tax_pct", "accepted"),
        [(0.20004, True), (0.2001, False), (1.005 / 100, True), (1.0051 / 100, False)],
    )
    def test_realestate_affordability_rounds_subcent_and_rejects_one_cent_excess(self, transfer_tax_pct, accepted):
        property_price = 100.0
        down_payment_pct = 0.1 if transfer_tax_pct > 0.1 else 0.0
        initial_wealth = 30.0 if transfer_tax_pct > 0.1 else 1.0
        kwargs = {
            "analysis_currency": "EUR",
            "property_price": property_price,
            "initial_wealth": initial_wealth,
            "mortgage": {"down_payment_pct": down_payment_pct},
            "closing_costs": {
                "transfer_tax_pct": transfer_tax_pct,
                "notary_pct": 0.0,
                "broker_pct": 0.0,
            },
        }
        if accepted:
            assert RealEstateRequest(**kwargs).initial_wealth == initial_wealth
        else:
            with pytest.raises(ValueError, match="upfront cash"):
                RealEstateRequest(**kwargs)

    @pytest.mark.parametrize("request_type", [RealEstateRequest, SweepRequest])
    @pytest.mark.parametrize(("upfront_cash", "accepted"), [(0.015, True), (0.024, False)])
    def test_realestate_affordability_matches_javascript_to_fixed(self, request_type, upfront_cash, accepted):
        kwargs = {
            "analysis_currency": "EUR",
            "initial_wealth": 0.01,
            "mortgage": {"down_payment_pct": 0.0},
            "closing_costs": {
                "transfer_tax_pct": upfront_cash,
                "notary_pct": 0.0,
                "broker_pct": 0.0,
            },
        }
        if request_type is RealEstateRequest:
            kwargs["property_price"] = 1.0
        else:
            kwargs.update(max_price=9.0, price_steps=10)

        if accepted:
            assert request_type(**kwargs).initial_wealth == 0.01
        else:
            with pytest.raises(ValueError, match="upfront cash|no affordable positive purchase point"):
                request_type(**kwargs)

    @pytest.mark.parametrize("request_type", [RealEstateRequest, SweepRequest])
    @pytest.mark.parametrize("accepted", [True, False])
    def test_realestate_affordability_uses_canonical_formula_order(self, request_type, accepted):
        property_price = 630_806.25
        executable_price = property_price if request_type is RealEstateRequest else 630_806.0
        exact_upfront_cents = 214_474.12 if request_type is RealEstateRequest else 214_474.04
        initial_wealth = exact_upfront_cents if accepted else exact_upfront_cents - 0.01
        kwargs = {
            "analysis_currency": "EUR",
            "initial_wealth": initial_wealth,
            "mortgage": {"down_payment_pct": 0.24},
            "closing_costs": {
                "transfer_tax_pct": 0.06,
                "notary_pct": 0.03,
                "broker_pct": 0.01,
            },
        }
        if request_type is RealEstateRequest:
            kwargs["property_price"] = property_price
        else:
            kwargs.update(max_price=property_price * 9, price_steps=10)

        assert executable_price * (((0.24 + 0.06) + 0.03) + 0.01) == pytest.approx(exact_upfront_cents, abs=0.005)

        if accepted:
            assert request_type(**kwargs).initial_wealth == initial_wealth
        else:
            with pytest.raises(ValueError, match="upfront cash|no affordable positive purchase point"):
                request_type(**kwargs)

    @pytest.mark.parametrize(("initial_wealth", "accepted"), [(30_000.4, True), (29_999.99, False)])
    def test_sweep_affordability_uses_rounded_executable_grid_price(self, initial_wealth, accepted):
        kwargs = {
            "analysis_currency": "EUR",
            "initial_wealth": initial_wealth,
            "max_price": 1_170_019.5,
            "price_steps": 40,
            "mortgage": {"down_payment_pct": 1.0},
            "closing_costs": {
                "transfer_tax_pct": 0.0,
                "notary_pct": 0.0,
                "broker_pct": 0.0,
            },
        }

        if accepted:
            assert SweepRequest(**kwargs).initial_wealth == initial_wealth
        else:
            with pytest.raises(ValueError, match="no affordable positive purchase point"):
                SweepRequest(**kwargs)

    def test_sweep_rejects_a_grid_without_a_positive_executable_price(self):
        with pytest.raises(ValueError, match="no positive purchase point"):
            SweepRequest(
                analysis_currency="EUR",
                max_price=0.1,
                price_steps=10,
            )

    @pytest.mark.parametrize("request_type", [RealEstateRequest, SweepRequest])
    def test_german_investment_sale_tax_requires_user_rate_and_depreciation(self, request_type):
        with pytest.raises(ValueError, match="positive marginal"):
            request_type(analysis_currency="EUR", usage="investment")
        with pytest.raises(ValueError, match="depreciation_claimed_annual"):
            request_type(
                analysis_currency="EUR",
                usage="investment",
                tax_on_sale={"capital_gains_pct": 0.30},
            )

        kwargs = {
            "analysis_currency": "EUR",
            "usage": "investment",
            "tax_on_sale": {"capital_gains_pct": 0.30, "depreciation_claimed_annual": 0.0},
        }
        if request_type is SweepRequest:
            kwargs["depreciation_reference_price"] = 500_000.0
        req = request_type(**kwargs)
        assert req.tax_on_sale.tax_year == 2025

    def test_german_investment_sweep_requires_depreciation_reference_price(self):
        with pytest.raises(ValueError, match="depreciation_reference_price"):
            SweepRequest(
                analysis_currency="EUR",
                usage="investment",
                tax_on_sale={"capital_gains_pct": 0.30, "depreciation_claimed_annual": 10_000.0},
            )

        request = SweepRequest(
            analysis_currency="EUR",
            usage="investment",
            depreciation_reference_price=500_000.0,
            tax_on_sale={"capital_gains_pct": 0.30, "depreciation_claimed_annual": 10_000.0},
        )
        assert request.depreciation_reference_price == 500_000.0

        with pytest.raises(ValueError, match="only valid for German investment"):
            SweepRequest(
                analysis_currency="EUR",
                depreciation_reference_price=500_000.0,
            )

    @pytest.mark.parametrize("request_type", [RealEstateRequest, SweepRequest])
    def test_brazil_sale_tax_policy_rejects_flat_rate_and_invalid_exemption_shape(self, request_type):
        with pytest.raises(ValueError, match="progressive brackets"):
            request_type(
                analysis_currency="BRL",
                brl_to_analysis_rate=1.0,
                country="br",
                tax_on_sale={"holding_period_exempt_years": 0, "capital_gains_pct": 0.15},
            )
        with pytest.raises(ValueError, match="positive reinvestment"):
            request_type(
                analysis_currency="BRL",
                brl_to_analysis_rate=1.0,
                country="br",
                tax_on_sale={"holding_period_exempt_years": 0, "br_exemption": "residential_reinvestment"},
            )

        req = request_type(
            analysis_currency="BRL",
            brl_to_analysis_rate=1.0,
            country="br",
            tax_on_sale={
                "holding_period_exempt_years": 0,
                "br_exemption": "residential_reinvestment",
                "br_reinvestment_pct": 0.75,
            },
        )
        assert req.tax_on_sale.br_reinvestment_pct == 0.75

    @pytest.mark.parametrize("request_type", [RealEstateRequest, SweepRequest])
    def test_property_sale_tax_year_and_country_thresholds_fail_closed(self, request_type):
        with pytest.raises(ValueError, match="tax_year"):
            request_type(analysis_currency="EUR", tax_on_sale={"tax_year": 2024})
        with pytest.raises(ValueError, match="threshold"):
            request_type(analysis_currency="EUR", tax_on_sale={"holding_period_exempt_years": 9})
        with pytest.raises(ValueError, match="holding-period"):
            request_type(
                analysis_currency="BRL",
                brl_to_analysis_rate=1.0,
                country="br",
                tax_on_sale={"holding_period_exempt_years": 10},
            )

    def test_realestate_rejects_nan_property_price(self):
        with pytest.raises(ValueError):
            RealEstateRequest(analysis_currency="EUR", property_price=float("nan"))

    def test_realestate_rejects_inf_monthly_rent(self):
        with pytest.raises(ValueError):
            RealEstateRequest(analysis_currency="EUR", monthly_rent=float("inf"))

    def test_realestate_rejects_negative_property_price(self):
        with pytest.raises(ValueError):
            RealEstateRequest(analysis_currency="EUR", property_price=-5_000.0)

    def test_realestate_rejects_negative_term_years(self):
        with pytest.raises(ValueError):
            RealEstateRequest(analysis_currency="EUR", mortgage={"term_years": -1})

    def test_realestate_literals_and_strict_numeric_edges(self):
        with pytest.raises(ValueError, match="appreciation_mode"):
            RealEstateRequest(analysis_currency="EUR", appreciation_mode="flat")
        with pytest.raises(ValueError, match="country"):
            RealEstateRequest(analysis_currency="EUR", country="us")
        with pytest.raises(ValueError, match="usage"):
            RealEstateRequest(analysis_currency="EUR", usage="rental")
        with pytest.raises(ValueError, match="vacancy_rate"):
            RealEstateRequest(analysis_currency="EUR", vacancy_rate=True)

    @pytest.mark.parametrize("request_type", [RealEstateRequest, SweepRequest])
    def test_realestate_currency_context_is_required_and_country_specific(self, request_type):
        with pytest.raises(ValueError, match="analysis_currency"):
            request_type()
        with pytest.raises(ValueError, match="analysis_currency"):
            request_type(analysis_currency="eur")
        with pytest.raises(ValueError, match="brl_to_analysis_rate"):
            request_type(
                analysis_currency="EUR",
                country="br",
                tax_on_sale={"holding_period_exempt_years": 0},
            )
        with pytest.raises(ValueError, match="brl_to_analysis_rate"):
            request_type(
                analysis_currency="EUR",
                brl_to_analysis_rate=0.0,
                country="br",
                tax_on_sale={"holding_period_exempt_years": 0},
            )
        with pytest.raises(ValueError, match="null or omitted"):
            request_type(analysis_currency="EUR", brl_to_analysis_rate=0.20)

        accepted = request_type(
            analysis_currency="EUR",
            brl_to_analysis_rate=0.20,
            country="br",
            tax_on_sale={"holding_period_exempt_years": 0},
        )
        assert accepted.brl_to_analysis_rate == 0.20

    def test_main_request_rejects_inapplicable_unique_property_exemption(self):
        with pytest.raises(ValueError, match=r"R\$440,000 threshold"):
            RealEstateRequest(
                analysis_currency="EUR",
                brl_to_analysis_rate=0.20,
                country="br",
                property_price=88_000.01,
                tax_on_sale={"holding_period_exempt_years": 0, "br_exemption": "unique_property"},
            )

        request = RealEstateRequest(
            analysis_currency="EUR",
            brl_to_analysis_rate=0.20,
            country="br",
            property_price=88_000.0,
            tax_on_sale={"holding_period_exempt_years": 0, "br_exemption": "unique_property"},
        )
        assert request.property_price == 88_000.0

    def test_sweep_allows_unique_property_attestation_across_generated_threshold(self):
        request = SweepRequest(
            analysis_currency="EUR",
            brl_to_analysis_rate=0.20,
            country="br",
            max_price=100_000.0,
            tax_on_sale={"holding_period_exempt_years": 0, "br_exemption": "unique_property"},
        )

        assert request.max_price > 440_000.0 * request.brl_to_analysis_rate

    def test_sweep_request_validates_realestate_contract_too(self):
        with pytest.raises(ValueError, match="appreciation_mode"):
            SweepRequest(analysis_currency="EUR", appreciation_mode="flat")
        with pytest.raises(ValueError, match="no affordable positive purchase point"):
            SweepRequest(
                analysis_currency="EUR",
                initial_wealth=1_000.0,
                monthly_rent=10_000.0,
                max_price=1_000_000.0,
                price_steps=10,
                mortgage={"down_payment_pct": 0.5},
                closing_costs={"transfer_tax_pct": 0.1, "notary_pct": 0.02, "broker_pct": 0.05},
            )


class TestBacktestRequestBounds:
    def _base(self, **overrides):
        payload = {
            "weights": [{"ticker": "SPY", "weight": 1.0}],
        }
        payload.update(overrides)
        return payload

    def test_n_mc_simulations_too_high_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(n_mc_simulations=10_000_000))

    def test_n_mc_simulations_zero_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(n_mc_simulations=0))

    def test_block_min_zero_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(mc_block_min=0))

    def test_block_min_greater_than_max_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(mc_block_min=24, mc_block_max=6))

    def test_initial_amount_zero_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(initial_amount=0.0))

    def test_bool_numeric_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(n_mc_simulations=True))

    def test_start_year_after_end_year_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(start_year=2030, end_year=2020))

    def test_default_payload_accepts(self):
        request = BacktestRequest(**self._base())
        assert request.mc_seed == 42

    def test_mc_seed_is_strict_and_bounded(self):
        assert BacktestRequest(**self._base(mc_seed=0)).mc_seed == 0
        assert BacktestRequest(**self._base(mc_seed=4_294_967_295)).mc_seed == 4_294_967_295
        for bad in (True, -1, 4_294_967_296):
            with pytest.raises(ValueError):
                BacktestRequest(**self._base(mc_seed=bad))

    def test_denomination_is_strict(self):
        assert BacktestRequest(**self._base(denomination="EUR")).denomination == "EUR"
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(denomination="GBP"))

    def test_ticker_whitespace_is_canonicalized(self):
        req = BacktestRequest(**self._base(weights=[{"ticker": " SPY ", "weight": 1.0}]))
        assert req.weights[0].ticker == "SPY"

    def test_unknown_fields_are_rejected_at_every_strategy_boundary(self):
        with pytest.raises(ValueError, match="extra"):
            BacktestRequest(**self._base(typo_field=True))
        with pytest.raises(ValueError, match="extra"):
            BacktestRequest(**self._base(cashflow={"mode": "none", "typo_field": 1}))

    def test_path_traversal_ticker_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(weights=[{"ticker": "../../etc/passwd", "weight": 1.0}]))

    def test_duplicate_ticker_rejected(self):
        with pytest.raises(ValueError, match="duplicate"):
            BacktestRequest(
                **self._base(
                    weights=[
                        {"ticker": "SPY", "weight": 0.5},
                        {"ticker": "SPY", "weight": 0.3},
                    ]
                )
            )

    def test_zero_weight_row_is_retained_while_positive_gross_remains_required(self):
        request = BacktestRequest(
            **self._base(
                weights=[
                    {"ticker": "TLT", "weight": 0.0},
                    {"ticker": "SPY", "weight": 1.0},
                ]
            )
        )
        assert [(row.ticker, row.weight) for row in request.weights] == [("TLT", 0.0), ("SPY", 1.0)]

        with pytest.raises(ValueError, match="gross exposure"):
            BacktestRequest(**self._base(weights=[{"ticker": "TLT", "weight": 0.0}]))

        positive_boundary = 1e-12
        request = BacktestRequest(
            **self._base(
                weights=[
                    {"ticker": "TLT", "weight": positive_boundary},
                    {"ticker": "SPY", "weight": 1.0 - positive_boundary},
                ]
            )
        )
        assert request.weights[0].weight == positive_boundary

    @pytest.mark.asyncio
    async def test_zero_weight_row_is_excluded_from_effective_backtest_universe(self, client, monkeypatch):
        observed = {"downloads": [], "copies": [], "weights": []}

        def capture_downloads(tickers, *_args, **_kwargs):
            observed["downloads"].append(list(tickers))
            return []

        class CapturingBacktestEngine:
            def __init__(self, *args, **kwargs):
                pass

            def run(self, cfg):
                observed["weights"].append([(row.ticker, row.weight) for row in cfg.weights])
                yield {"type": "result", "data": {}}

        monkeypatch.setattr(market_access, "_download_with_progress", capture_downloads)
        monkeypatch.setattr(market_access, "_prepare_strategy_denomination_data", lambda *args, **kwargs: None)
        monkeypatch.setattr(
            strategy_provenance,
            "_copy_strategy_data_artifacts",
            lambda _source, _snapshot, tickers, *_args, **_kwargs: observed["copies"].append(list(tickers)),
        )
        monkeypatch.setattr(strategy_provenance, "_strategy_provenance", lambda *args, **kwargs: {})
        monkeypatch.setattr(strategy_routes, "BacktestEngine", CapturingBacktestEngine)

        response = await client.post(
            "/api/backtest",
            json={
                "weights": [
                    {"ticker": "TLT", "weight": 0.0},
                    {"ticker": "SPY", "weight": 1.0},
                ]
            },
        )

        assert response.status_code == 200
        assert '"type": "done"' in response.text
        assert observed == {
            "downloads": [["SPY"]],
            "copies": [["SPY"]],
            "weights": [[("SPY", 1.0)]],
        }

    def test_invalid_rebalance_rejected(self):
        for bad in ["weekly", "Annual", "", "monthly"]:
            with pytest.raises(ValueError, match="rebalance"):
                BacktestRequest(**self._base(rebalance=bad))

    def test_valid_rebalance_accepts(self):
        for good in ["annual", "quarterly", "threshold", "none"]:
            BacktestRequest(**self._base(rebalance=good))

    def test_invalid_data_source_rejected(self):
        with pytest.raises(ValueError, match="data_source"):
            BacktestRequest(**self._base(data_source="bloomberg"))

    def test_invalid_cashflow_mode_rejected(self):
        for bad in ["withdraw", "Contribute", "deposit", "", "Contribute"]:
            with pytest.raises(ValueError, match="cashflow.mode"):
                BacktestRequest(**self._base(cashflow={"mode": bad, "monthly_amount": 1000.0}))

    def test_valid_cashflow_mode_accepts(self):
        for good in ["none", "contribute"]:
            BacktestRequest(**self._base(cashflow={"mode": good, "monthly_amount": 0.0}))

    def test_negative_contribution_amount_rejected(self):
        with pytest.raises(ValueError):
            BacktestRequest(**self._base(cashflow={"mode": "contribute", "monthly_amount": -100.0}))

    def test_unleveraged_weight_sum_must_be_one(self):
        with pytest.raises(ValueError, match="gross exposure"):
            BacktestRequest(**self._base(weights=[{"ticker": "SPY", "weight": 0.6}]))
        with pytest.raises(ValueError, match="gross exposure"):
            BacktestRequest(
                **self._base(
                    weights=[
                        {"ticker": "SPY", "weight": 0.6},
                        {"ticker": "GLD", "weight": 0.6},
                    ]
                )
            )

    def test_leveraged_weight_sum_in_range(self):
        BacktestRequest(
            **self._base(
                weights=[{"ticker": "SPY", "weight": 0.8}, {"ticker": "GLD", "weight": 0.7}],
                leverage_enabled=True,
                borrow_rate=0.035,
                max_leverage=2.0,
            )
        )
        with pytest.raises(ValueError, match="must be in"):
            BacktestRequest(
                **self._base(
                    weights=[{"ticker": "SPY", "weight": 0.5}],
                    leverage_enabled=True,
                    borrow_rate=0.035,
                )
            )
        with pytest.raises(ValueError, match="must be in"):
            BacktestRequest(
                **self._base(
                    weights=[{"ticker": "SPY", "weight": 1.5}, {"ticker": "GLD", "weight": 1.0}],
                    leverage_enabled=True,
                    borrow_rate=0.035,
                    max_leverage=2.0,
                )
            )

    def test_leveraged_short_weight_rejected_at_field_boundary(self):
        with pytest.raises(ValueError) as exc_info:
            BacktestRequest(
                **self._base(
                    weights=[{"ticker": "SPY", "weight": 1.2}, {"ticker": "GLD", "weight": -0.2}],
                    leverage_enabled=True,
                    borrow_rate=0.035,
                    max_leverage=1.5,
                )
            )
        assert "weights.1.weight" in str(exc_info.value)
        assert "greater than or equal to 0" in str(exc_info.value)

    def test_leverage_requires_positive_borrow_rate(self):
        with pytest.raises(ValueError, match="borrow_rate"):
            BacktestRequest(
                **self._base(
                    weights=[{"ticker": "SPY", "weight": 1.2}],
                    leverage_enabled=True,
                    borrow_rate=0.0,
                    max_leverage=1.5,
                )
            )

    def test_unleveraged_signed_weights_rejected_at_field_boundary(self):
        with pytest.raises(ValueError):
            BacktestRequest(
                **self._base(
                    weights=[
                        {"ticker": "SPY", "weight": 0.7},
                        {"ticker": "GLD", "weight": -0.3},
                    ]
                )
            )


class TestOptimizeRequestBounds:
    def _base(self, **overrides):
        payload = {
            "tickers": ["SPY", "GLD"],
        }
        payload.update(overrides)
        return payload

    def test_n_bootstrap_too_high_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(n_bootstrap=10_000_000))

    def test_n_projections_too_high_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(n_projections=10_000_000))

    def test_block_min_zero_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(block_min=0))

    def test_block_min_greater_than_max_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(block_min=24, block_max=6))

    def test_projection_years_negative_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(projection_years=-1))

    def test_bl_view_empty_assets_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(bl_views=[{"assets": [], "q": 0.05, "confidence": 0.5}]))

    def test_bl_view_too_many_assets_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(
                **self._base(
                    bl_views=[
                        {
                            "assets": [{"ticker": f"T{i}", "weight": 1.0} for i in range(501)],
                            "q": 0.05,
                            "confidence": 0.5,
                        }
                    ]
                )
            )

    def test_bl_view_row_sum_must_be_absolute_or_relative(self):
        with pytest.raises(ValueError, match="sum to 1.0"):
            OptimizeRequest(
                **self._base(
                    bl_views=[
                        {
                            "assets": [{"ticker": "SPY", "weight": 0.5}],
                            "q": 0.05,
                            "confidence": 0.5,
                        }
                    ]
                )
            )

    def test_random_seed_is_strict_and_bounded(self):
        assert OptimizeRequest(**self._base(random_seed=0)).random_seed == 0
        assert OptimizeRequest(**self._base(random_seed=4_294_967_295)).random_seed == 4_294_967_295
        for bad in (-1, 4_294_967_296, True, 1.5):
            with pytest.raises(ValueError):
                OptimizeRequest(**self._base(random_seed=bad))

    def test_duplicate_strategy_surfaces_are_rejected(self):
        with pytest.raises(ValueError, match="duplicate"):
            OptimizeRequest(**self._base(tickers=["SPY", " spy "]))
        with pytest.raises(ValueError, match="duplicate"):
            OptimizeRequest(
                **self._base(
                    constraints=[
                        {"ticker": "SPY", "min_weight": 0.0, "max_weight": 1.0},
                        {"ticker": " spy ", "min_weight": 0.0, "max_weight": 1.0},
                    ]
                )
            )
        with pytest.raises(ValueError, match="duplicate"):
            OptimizeRequest(
                **self._base(
                    bl_views=[
                        {
                            "assets": [
                                {"ticker": "SPY", "weight": 1.0},
                                {"ticker": "SPY", "weight": -1.0},
                            ],
                            "q": 0.05,
                            "confidence": 0.5,
                        }
                    ]
                )
            )

    def test_unknown_or_dropped_optimize_inputs_are_rejected(self):
        with pytest.raises(ValueError, match="extra"):
            OptimizeRequest(**self._base(typo_field=True))
        with pytest.raises(ValueError, match="not present"):
            OptimizeRequest(
                **self._base(bl_views=[{"assets": [{"ticker": "TLT", "weight": 1.0}], "q": 0.05, "confidence": 0.5}])
            )

    def test_path_traversal_ticker_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(tickers=["../../etc/passwd"]))

    def test_path_traversal_in_constraint_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(
                **self._base(
                    tickers=["SPY", "GLD"],
                    constraints=[{"ticker": "../escape", "min_weight": 0.0, "max_weight": 1.0}],
                )
            )

    def test_path_traversal_in_group_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(
                **self._base(
                    tickers=["SPY", "GLD"],
                    groups=[{"name": "g", "tickers": ["../escape"], "budget": 0.5}],
                )
            )

    def test_invalid_rebalance_rejected(self):
        for bad in ["weekly", "Annual", "", "monthly"]:
            with pytest.raises(ValueError, match="rebalance"):
                OptimizeRequest(**self._base(rebalance=bad))

    def test_initial_amount_zero_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(initial_amount=0.0))

    def test_bool_numeric_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(n_bootstrap=True))

    def test_ticker_case_canonicalized_across_optimize_surfaces(self):
        req = OptimizeRequest(
            **self._base(
                tickers=["spy", "gld"],
                constraints=[{"ticker": "spy", "min_weight": 0.0, "max_weight": 1.0}],
                groups=[{"name": "safe", "tickers": ["gld"], "budget": 0.5}],
                bl_views=[{"assets": [{"ticker": "spy", "weight": 1.0}], "q": 0.05, "confidence": 0.5}],
            )
        )
        assert req.tickers == ["SPY", "GLD"]
        assert req.constraints[0].ticker == "SPY"
        assert req.groups[0].tickers == ["GLD"]
        assert req.bl_views[0].assets[0].ticker == "SPY"

    def test_group_budget_bounds_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(groups=[{"name": "bad", "tickers": ["SPY"], "budget": -0.1}]))
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(groups=[{"name": "bad", "tickers": ["SPY"], "budget": 1.1}]))

    def test_group_budget_sum_rejected(self):
        with pytest.raises(ValueError, match="group budgets"):
            OptimizeRequest(
                **self._base(
                    groups=[
                        {"name": "equity", "tickers": ["SPY"], "budget": 0.7},
                        {"name": "bonds", "tickers": ["AGG"], "budget": 0.4},
                    ]
                )
            )

    def test_group_budget_sum_allows_leveraged_total(self):
        OptimizeRequest(
            **self._base(
                leverage_enabled=True,
                borrow_rate=0.035,
                max_leverage=1.5,
                groups=[
                    {"name": "equity", "tickers": ["SPY"], "budget": 0.8},
                    {"name": "bonds", "tickers": ["GLD"], "budget": 0.7},
                ],
            )
        )

    @pytest.mark.parametrize("objective", ["sharpe", "sortino", "kelly", "hrp", "cvar"])
    def test_default_group_max_allows_leveraged_exact_budget_for_every_objective(self, objective):
        req = OptimizeRequest(
            **self._base(
                objective=objective,
                leverage_enabled=True,
                borrow_rate=0.035,
                max_leverage=1.5,
                groups=[{"name": "whole book", "tickers": ["SPY", "GLD"], "budget": 1.25}],
            )
        )

        assert req.groups[0].max_weight == 1.0
        assert req.groups[0].budget == 1.25

    def test_nested_default_max_defers_leverage_aware_minimum_validation(self):
        asset = AssetConstraintModel(ticker="SPY", min_weight=1.2)
        group = AssetGroupModel(name="risk", tickers=["SPY"], min_weight=1.2)

        assert asset.max_weight == 1.0
        assert group.max_weight == 1.0

    @pytest.mark.parametrize("constraint_kind", ["asset", "group"])
    def test_default_max_allows_leveraged_minimum_above_one(self, constraint_kind):
        overrides = {
            "leverage_enabled": True,
            "borrow_rate": 0.035,
            "max_leverage": 1.5,
        }
        if constraint_kind == "asset":
            overrides["constraints"] = [{"ticker": "SPY", "min_weight": 1.2}]
        else:
            overrides["groups"] = [{"name": "risk", "tickers": ["SPY"], "min_weight": 1.2}]

        req = OptimizeRequest(**self._base(**overrides))

        record = req.constraints[0] if constraint_kind == "asset" else req.groups[0]
        assert record.min_weight == 1.2
        assert record.max_weight == 1.0

    @pytest.mark.parametrize("constraint_kind", ["asset", "group"])
    def test_default_max_rejects_unleveraged_minimum_above_one(self, constraint_kind):
        overrides = {}
        if constraint_kind == "asset":
            overrides["constraints"] = [{"ticker": "SPY", "min_weight": 1.2}]
        else:
            overrides["groups"] = [{"name": "risk", "tickers": ["SPY"], "min_weight": 1.2}]

        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(**overrides))

    def test_explicit_leveraged_group_max_above_one_remains_binding(self):
        with pytest.raises(ValueError, match="effective min/max bounds"):
            OptimizeRequest(
                **self._base(
                    leverage_enabled=True,
                    borrow_rate=0.035,
                    max_leverage=1.5,
                    groups=[
                        {
                            "name": "equity",
                            "tickers": ["SPY"],
                            "budget": 1.3,
                            "max_weight": 1.2,
                        }
                    ],
                )
            )

    def test_explicit_leveraged_asset_max_above_one_is_preserved(self):
        req = OptimizeRequest(
            **self._base(
                leverage_enabled=True,
                borrow_rate=0.035,
                max_leverage=1.5,
                constraints=[{"ticker": "SPY", "max_weight": 1.2}],
            )
        )

        assert req.constraints[0].max_weight == 1.2

    def test_exhaustive_group_budgets_cannot_leave_unallocated_gross(self):
        with pytest.raises(ValueError, match="exhaustive positive group budgets"):
            OptimizeRequest(
                **self._base(
                    groups=[
                        {"name": "equity", "tickers": ["SPY"], "budget": 0.3},
                        {"name": "gold", "tickers": ["GLD"], "budget": 0.3},
                    ]
                )
            )

    def test_zero_budget_group_explicitly_absorbs_remainder(self):
        req = OptimizeRequest(
            **self._base(
                groups=[
                    {"name": "equity", "tickers": ["SPY"], "budget": 0.3},
                    {"name": "gold", "tickers": ["GLD"], "budget": 0.0},
                ]
            )
        )
        assert [group.budget for group in req.groups] == [0.3, 0.0]

    @pytest.mark.parametrize(
        "overrides",
        [
            {
                "groups": [
                    {"name": "equity", "tickers": ["SPY"], "min_weight": 0.70},
                    {"name": "gold", "tickers": ["GLD"], "min_weight": 0.60},
                ]
            },
            {
                "constraints": [{"ticker": "SPY", "min_weight": 0.40}],
                "groups": [{"name": "equity", "tickers": ["SPY"], "budget": 0.30}],
            },
            {
                "constraints": [{"ticker": "GLD", "max_weight": 0.50}],
                "groups": [{"name": "equity", "tickers": ["SPY"], "max_weight": 0.40}],
            },
        ],
        ids=["joint-group-minimums", "exact-budget-vs-member-minimum", "group-and-ungrouped-capacity"],
    )
    def test_joint_asset_group_constraint_capacity_is_proven(self, overrides):
        with pytest.raises(ValueError, match="optimizer constraint system is infeasible"):
            OptimizeRequest(**self._base(**overrides))

    def test_exact_group_budget_must_satisfy_group_bounds(self):
        with pytest.raises(ValueError, match="exact budget"):
            OptimizeRequest(
                **self._base(
                    groups=[
                        {
                            "name": "equity",
                            "tickers": ["SPY"],
                            "budget": 0.6,
                            "max_weight": 0.5,
                        }
                    ]
                )
            )

    def test_constraint_max_capacity_must_reach_one(self):
        with pytest.raises(ValueError, match="max_weights"):
            OptimizeRequest(
                **self._base(
                    constraints=[
                        {"ticker": "SPY", "min_weight": 0.0, "max_weight": 0.0},
                        {"ticker": "GLD", "min_weight": 0.0, "max_weight": 0.0},
                    ]
                )
            )

    def test_short_constraints_rejected(self):
        with pytest.raises(ValueError):
            OptimizeRequest(
                **self._base(
                    constraints=[
                        {"ticker": "SPY", "min_weight": 0.5, "max_weight": 1.0},
                        {"ticker": "GLD", "min_weight": -0.5, "max_weight": 0.0},
                    ]
                )
            )

    def test_pure_hrp_rejects_bl_views(self):
        with pytest.raises(ValueError, match="HRP return tilt"):
            OptimizeRequest(
                **self._base(
                    objective="hrp",
                    hrp_kappa=0.0,
                    bl_views=[{"assets": [{"ticker": "SPY", "weight": 1.0}], "q": 0.05, "confidence": 0.5}],
                )
            )

    def test_return_tilted_hrp_accepts_bl_views(self):
        OptimizeRequest(
            **self._base(
                objective="hrp",
                hrp_kappa=1.0,
                bl_views=[{"assets": [{"ticker": "SPY", "weight": 1.0}], "q": 0.05, "confidence": 0.5}],
            )
        )

    def test_hrp_rejects_noncanonical_min_max_constraints(self):
        with pytest.raises(ValueError, match="does not support.*min/max"):
            OptimizeRequest(
                **self._base(
                    objective="hrp",
                    hrp_kappa=1.0,
                    constraints=[{"ticker": "SPY", "min_weight": 0.2, "max_weight": 0.8}],
                )
            )

    def test_constraint_and_group_min_must_not_exceed_max(self):
        with pytest.raises(ValueError):
            OptimizeRequest(**self._base(constraints=[{"ticker": "SPY", "min_weight": 0.8, "max_weight": 0.2}]))
        with pytest.raises(ValueError):
            OptimizeRequest(
                **self._base(groups=[{"name": "bad", "tickers": ["SPY"], "min_weight": 0.8, "max_weight": 0.2}])
            )

    def test_leverage_requires_positive_borrow_rate(self):
        with pytest.raises(ValueError, match="borrow_rate"):
            OptimizeRequest(**self._base(leverage_enabled=True, borrow_rate=0.0))


_STRATEGY_BOOL_FIELDS = [
    ("backtest", ("cashflow", "inflation_adjust")),
    ("backtest", ("monte_carlo",)),
    ("optimize", ("rate_stress",)),
]


def _strategy_payload_with_value(workflow: str, field_path: tuple[str, ...], value: object) -> dict:
    payload = {"weights": [{"ticker": "SPY", "weight": 1.0}]} if workflow == "backtest" else {"tickers": ["SPY"]}
    target = payload
    for key in field_path[:-1]:
        target = target.setdefault(key, {})
    target[field_path[-1]] = value
    return payload


@pytest.mark.parametrize(
    ("workflow", "field_path"),
    _STRATEGY_BOOL_FIELDS,
    ids=[f"{workflow}-{'-'.join(path)}" for workflow, path in _STRATEGY_BOOL_FIELDS],
)
@pytest.mark.parametrize("bad_value", [0, "false"], ids=["integer", "string"])
def test_strategy_models_reject_coercive_boolean_types(workflow, field_path, bad_value):
    model = BacktestRequest if workflow == "backtest" else OptimizeRequest

    with pytest.raises(ValueError):
        model(**_strategy_payload_with_value(workflow, field_path, bad_value))


@pytest.mark.parametrize("workflow", ["backtest", "optimize"])
def test_strategy_models_reject_string_rolling_window_entries(workflow):
    model = BacktestRequest if workflow == "backtest" else OptimizeRequest

    with pytest.raises(ValueError):
        model(**_strategy_payload_with_value(workflow, ("rolling_windows",), ["12", "36"]))


def test_strategy_strict_models_preserve_valid_json_types():
    backtest = BacktestRequest(
        weights=[{"ticker": "SPY", "weight": 1.0}],
        cashflow={"inflation_adjust": True},
        compare_spy=False,
        compare_equal=True,
        monte_carlo=False,
        leverage_enabled=True,
        intra_month_proxy=True,
        rate_stress=False,
        rolling_windows=[12, 36],
    )
    optimize = OptimizeRequest(
        tickers=["SPY"],
        compare_spy=False,
        compare_equal=True,
        leverage_enabled=True,
        intra_month_proxy=True,
        rate_stress=False,
        rolling_windows=[12, 36],
    )

    assert backtest.rolling_windows == [12, 36]
    assert optimize.rolling_windows == [12, 36]


@pytest.mark.parametrize(
    ("workflow", "field_path"),
    _STRATEGY_BOOL_FIELDS,
    ids=[f"{workflow}-{'-'.join(path)}" for workflow, path in _STRATEGY_BOOL_FIELDS],
)
@pytest.mark.asyncio
async def test_strategy_api_rejects_coercive_boolean_types(client, workflow, field_path):
    response = await client.post(
        f"/api/{workflow}",
        json=_strategy_payload_with_value(workflow, field_path, "false"),
    )

    assert response.status_code == 422


@pytest.mark.parametrize("workflow", ["backtest", "optimize"])
@pytest.mark.asyncio
async def test_strategy_api_rejects_string_rolling_window_entries(client, workflow):
    response = await client.post(
        f"/api/{workflow}",
        json=_strategy_payload_with_value(workflow, ("rolling_windows",), ["12"]),
    )

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_optimize_api_accepts_leveraged_default_max_exact_budget(client, monkeypatch):
    def stop_after_validation(*_args: object, **_kwargs: object) -> None:
        raise strategy_routes._backtest.BacktestInputError("validated")

    monkeypatch.setattr(market_access, "_download_with_progress", stop_after_validation)
    response = await client.post(
        "/api/optimize",
        json={
            "tickers": ["SPY"],
            "objective": "hrp",
            "leverage_enabled": True,
            "max_leverage": 1.5,
            "borrow_rate": 0.035,
            "groups": [{"name": "whole book", "tickers": ["SPY"], "budget": 1.25}],
        },
    )

    assert response.status_code == 200
    assert json.loads(response.text) == {"type": "error", "detail": "validated"}


@pytest.mark.parametrize("constraint_kind", ["asset", "group"])
@pytest.mark.asyncio
async def test_optimize_api_resolves_default_max_against_leverage(client, monkeypatch, constraint_kind):
    def stop_after_validation(*_args: object, **_kwargs: object) -> None:
        raise strategy_routes._backtest.BacktestInputError("validated")

    monkeypatch.setattr(market_access, "_download_with_progress", stop_after_validation)
    record = {"ticker": "SPY", "min_weight": 1.2}
    key = "constraints"
    if constraint_kind == "group":
        record = {"name": "risk", "tickers": ["SPY"], "min_weight": 1.2}
        key = "groups"
    response = await client.post(
        "/api/optimize",
        json={
            "tickers": ["SPY"],
            "leverage_enabled": True,
            "max_leverage": 1.5,
            "borrow_rate": 0.035,
            key: [record],
        },
    )

    assert response.status_code == 200
    assert json.loads(response.text) == {"type": "error", "detail": "validated"}


@pytest.mark.asyncio
async def test_optimize_api_rejects_jointly_infeasible_group_system_before_streaming(client, monkeypatch):
    def unexpected_download(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("downloads must not run for an infeasible constraint system")

    monkeypatch.setattr(market_access, "_download_with_progress", unexpected_download)

    response = await client.post(
        "/api/optimize",
        json={
            "tickers": ["SPY", "GLD"],
            "groups": [
                {"name": "equity", "tickers": ["SPY"], "min_weight": 0.70},
                {"name": "gold", "tickers": ["GLD"], "min_weight": 0.60},
            ],
        },
    )

    assert response.status_code == 422
    assert "optimizer constraint system is infeasible" in response.json()["detail"]


class TestScreenRequestBounds:
    def test_empty_tickers_rejected(self):
        with pytest.raises(ValueError):
            ScreenRequest(tickers=[])

    def test_too_many_tickers_rejected(self):
        with pytest.raises(ValueError):
            ScreenRequest(tickers=[f"X{i:04d}" for i in range(STOCK_SELECTION_MAX_TICKERS + 1)])

    def test_complete_supported_source_cohort_fits_bound(self):
        request = ScreenRequest(tickers=[f"X{i:04d}" for i in range(STOCK_SELECTION_MAX_TICKERS)])

        assert len(request.tickers) == STOCK_SELECTION_MAX_TICKERS

    def test_engine_without_provider_asset_resolution_fails_closed(self):
        with pytest.raises(ValueError, match="provider asset identity"):
            stock_selection_routes._screening_engine_requires_fii_params(object(), ["HGLG11.SA"])

    def test_negative_sma_periods_rejected(self):
        with pytest.raises(ValueError):
            ScreenRequest(tickers=["AAPL"], sma_periods=-1)

    def test_sma_periods_above_ui_cap_rejected(self):
        with pytest.raises(ValueError):
            ScreenRequest(tickers=["AAPL"], sma_periods=21)

    def test_default_payload_accepts(self):
        assert ScreenRequest(tickers=["AAPL"]).sma_periods == 3

    def test_sharadar_payload_defaults_to_ten_analysis_periods(self):
        assert ScreenRequest(tickers=["AAPL"], data_source="sharadar").sma_periods == 10

    def test_explicit_null_sma_periods_is_rejected(self):
        with pytest.raises(ValueError):
            ScreenRequest(tickers=["AAPL"], sma_periods=None)

    def test_brazil_tickers_normalized_before_dedup(self):
        req = ScreenRequest(tickers=["hglg11", "HGLG11.SA", "PETR4", "PETR4.SA"])
        assert req.tickers == ["HGLG11.SA", "PETR4.SA"]

    def test_path_traversal_ticker_rejected(self):
        for bad in ["/etc/passwd", "../../foo", "AAPL/../../bar", "AAPL$"]:
            with pytest.raises(ValueError):
                ScreenRequest(tickers=[bad])

    @pytest.mark.parametrize("ticker", ["BRK.SA.B", "FOO.SA.SA"])
    def test_ambiguous_sa_suffix_rejected(self, ticker):
        with pytest.raises(ValueError, match="suffix"):
            ScreenRequest(tickers=[ticker])

    @pytest.mark.parametrize("ticker", ["AAPL.SA", "PETR4.SA"])
    def test_sharadar_rejects_unsupported_brazilian_alias(self, ticker):
        with pytest.raises(ValueError, match="Sharadar does not support"):
            ScreenRequest(tickers=[ticker], data_source="sharadar")

    def test_sharadar_accepts_us_class_and_b3_classification_candidate(self):
        request = ScreenRequest(tickers=["BRK.B", "BOVA11.SA"], data_source="sharadar")

        assert request.tickers == ["BRK.B", "BOVA11.SA"]

    def test_overlong_ticker_rejected(self):
        with pytest.raises(ValueError, match="at most"):
            ScreenRequest(tickers=["A" * 21])


class TestValuationRequestBounds:
    def test_canonical_request_includes_defaulted_scenarios_flag(self):
        request = ValuationRequest(tickers=["AAPL"])

        provenance = stock_selection_routes._stock_request_provenance(request, "valuation")

        assert json.loads(provenance["request_canonical"])["scenarios_enabled"] is True

    @pytest.mark.parametrize(
        ("kwargs", "expected_fragment", "expected_digest"),
        [
            (
                {"perpetual_growth_rate": -0.0},
                '"perpetual_growth_rate":-0.0',
                "4259bd97b1f123c57e5a903f66fb62b0db11af9870758a980eb9aaf1c59c5255",
            ),
            (
                {"overvalued_threshold": 1.0},
                '"overvalued_threshold":1.0',
                "13880bc11848888e19afb0ac7e0052ffa078c7c25793d0bfc8040a0a21602f8f",
            ),
            (
                {"perpetual_growth_rate": 1e-6},
                '"perpetual_growth_rate":1e-06',
                "8f88ccdda8a4c2469e263d91ff4704890ff4bf63a53af327c6420fc65d56128a",
            ),
        ],
    )
    def test_canonical_request_preserves_python_float_bytes(self, kwargs, expected_fragment, expected_digest):
        request = ValuationRequest(tickers=["AAPL"], **kwargs)

        provenance = stock_selection_routes._stock_request_provenance(request, "valuation")

        assert expected_fragment in provenance["request_canonical"]
        assert provenance["request_sha256"] == expected_digest

    def test_perpetual_growth_too_high_rejected(self):
        with pytest.raises(ValueError):
            ValuationRequest(tickers=["AAPL"], perpetual_growth_rate=0.20)

    def test_projection_years_too_high_rejected(self):
        with pytest.raises(ValueError):
            ValuationRequest(tickers=["AAPL"], projection_years=100)

    def test_threshold_ordering_rejected(self):
        with pytest.raises(ValueError):
            ValuationRequest(
                tickers=["AAPL"],
                undervalued_threshold=1.20,
                overvalued_threshold=1.10,
            )

    def test_unknown_model_override_rejected(self):
        with pytest.raises(ValueError):
            ValuationRequest(
                tickers=["AAPL"],
                model_overrides={"AAPL": "magic_model"},
            )

    def test_known_model_override_accepts(self):
        ValuationRequest(
            tickers=["AAPL", "JPM"],
            model_overrides={"AAPL": "fcfe", "JPM": "excess_return"},
        )

    def test_model_override_outside_requested_cohort_rejected(self):
        with pytest.raises(ValueError, match="not present in tickers"):
            ValuationRequest(tickers=["AAPL"], model_overrides={"JPM": "excess_return"})

    def test_canonically_duplicate_model_overrides_rejected(self):
        with pytest.raises(ValueError, match="duplicate canonical ticker"):
            ValuationRequest(
                tickers=["HGLG11"],
                model_overrides={"HGLG11": "ddm", "HGLG11.SA": "auto"},
            )

    def test_tickers_normalized_and_deduplicated(self):
        req = ValuationRequest(tickers=["hglg11", "HGLG11.SA", "AAPL", "aapl"])
        assert req.tickers == ["HGLG11.SA", "AAPL"]

    def test_path_traversal_ticker_rejected(self):
        for bad in ["/etc/passwd", "../../foo", "AAPL$"]:
            with pytest.raises(ValueError):
                ValuationRequest(tickers=[bad])

    @pytest.mark.parametrize("ticker", ["AAPL.SA", "PETR4.SA"])
    def test_sharadar_rejects_unsupported_brazilian_alias(self, ticker):
        with pytest.raises(ValueError, match="Sharadar does not support"):
            ValuationRequest(tickers=[ticker], data_source="sharadar")

    def test_bool_numeric_rejected(self):
        for kwargs in [
            {"projection_years": True},
            {"perpetual_growth_rate": False},
            {"undervalued_threshold": True},
        ]:
            with pytest.raises(ValueError):
                ValuationRequest(tickers=["AAPL"], **kwargs)

    def test_path_traversal_in_model_overrides_rejected(self):
        with pytest.raises(ValueError):
            ValuationRequest(
                tickers=["AAPL"],
                model_overrides={"/etc/passwd": "fcfe"},
            )

    def test_oversized_model_overrides_rejected(self):
        big = {f"X{i}": "auto" for i in range(STOCK_SELECTION_MAX_TICKERS + 1)}
        with pytest.raises(ValueError):
            ValuationRequest(tickers=["AAPL"], model_overrides=big)


class TestFIIMarketParamsBounds:
    def test_negative_coe_rejected(self):
        with pytest.raises(ValueError):
            FIIMarketParamsRequest(coe_10y=-0.05)

    def test_extreme_perpetual_growth_rejected(self):
        with pytest.raises(ValueError):
            FIIMarketParamsRequest(perpetual_growth=0.20)

    def test_bool_numeric_rejected(self):
        for kwargs in [{"coe_10y": False}, {"beta_re": True}, {"perpetual_growth": False}]:
            with pytest.raises(ValueError):
                FIIMarketParamsRequest(**kwargs)


class TestClusterRequestBounds:
    def test_unknown_field_rejected(self):
        with pytest.raises(ValueError, match="extra"):
            ClusterRequest(typo_field=True)

    def test_denomination_is_strict(self):
        assert ClusterRequest(denomination="EUR").denomination == "EUR"
        with pytest.raises(ValueError):
            ClusterRequest(denomination="GBP")

    def test_unknown_category_rejected(self):
        with pytest.raises(ValueError, match="categories"):
            ClusterRequest(categories=["Not A Real Category"])

    def test_category_length_bound_rejected(self):
        with pytest.raises(ValueError):
            ClusterRequest(categories=["X" * 101])

    def test_block_ordering_rejected(self):
        with pytest.raises(ValueError, match="block_min"):
            ClusterRequest(block_min=24, block_max=6)

    def test_bool_numeric_rejected(self):
        with pytest.raises(ValueError):
            ClusterRequest(stability_bootstrap=True)

    def test_random_seed_is_strict_and_bounded(self):
        assert ClusterRequest(random_seed=0).random_seed == 0
        assert ClusterRequest(random_seed=4_294_967_295).random_seed == 4_294_967_295
        for bad in (-1, 4_294_967_296, True, 1.5):
            with pytest.raises(ValueError):
                ClusterRequest(random_seed=bad)


def test_strategy_provenance_hashes_request_source_data_and_seeds(tmp_path, monkeypatch):
    yahoo_dir = tmp_path / "cache" / "yahoo"
    inflation_dir = tmp_path / "cache" / "inflation"
    yahoo_dir.mkdir(parents=True)
    inflation_dir.mkdir(parents=True)
    ticker_path = yahoo_dir / "SPY.csv"
    ticker_path.write_text("Date,Close\n2020-01-31,100\n", encoding="utf-8")
    Path(f"{ticker_path}.manifest.json").write_text(
        json.dumps(
            {
                "schema_version": 2,
                "ticker": "SPY",
                "data_source": "yfinance",
                "requested_start": "1990-01-01",
                "price_currency": "USD",
                "csv_sha256": hashlib.sha256(ticker_path.read_bytes()).hexdigest(),
            }
        ),
        encoding="utf-8",
    )
    (inflation_dir / "inflation.csv").write_text("Date,CPI\n2020-01-31,100\n", encoding="utf-8")
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    request = BacktestRequest(weights=[{"ticker": "SPY", "weight": 1.0}], mc_seed=7)

    first = strategy_provenance._strategy_provenance("backtest", request, ["SPY"], {"monte_carlo": 7})
    second = strategy_provenance._strategy_provenance("backtest", request, ["SPY"], {"monte_carlo": 7})

    assert first == second
    assert first["schema_version"] == 3
    assert first["effective_tickers"] == ["SPY"]
    assert first["random_seeds"] == {"monte_carlo": 7}
    assert first["request_sha256"]
    assert first["source"]["sha256"]
    assert first["data"]["sha256"]
    assert first["data"]["missing"] == []
    assert {item["name"] for item in first["data"]["files"]} == {
        "yfinance:SPY",
        "yfinance:SPY:manifest",
        "inflation:CPI",
    }
    spy_artifact = next(item for item in first["data"]["files"] if item["name"] == "yfinance:SPY")
    assert spy_artifact["price_currency"] == "USD"
    assert str(tmp_path) not in json.dumps(first)

    comparison_snapshot = strategy_provenance._strategy_provenance(
        "backtest",
        request,
        ["SPY", "AGG"],
        {"monte_carlo": 7},
        effective_tickers=["SPY"],
    )
    assert comparison_snapshot["effective_tickers"] == ["SPY"]
    assert {item["name"] for item in comparison_snapshot["data"]["files"]} >= {
        "yfinance:SPY",
        "yfinance:SPY:manifest",
    }

    ticker_path.write_text("Date,Close\n2020-01-31,101\n", encoding="utf-8")
    manifest_path = Path(f"{ticker_path}.manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["csv_sha256"] = hashlib.sha256(ticker_path.read_bytes()).hexdigest()
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    changed = strategy_provenance._strategy_provenance("backtest", request, ["SPY"], {"monte_carlo": 7})
    assert changed["data"]["sha256"] != first["data"]["sha256"]


def test_strategy_source_manifest_matches_live_source_tree():
    manifest = strategy_provenance._load_strategy_source_manifest()

    assert manifest["schema_version"] == 1
    assert set(manifest["workflows"]) == {"backtest", "optimize", "explore"}
    assert manifest["manifest_sha256"]


def test_strategy_source_manifest_fails_loud_on_live_source_drift(monkeypatch):
    real_sha256_file = strategy_provenance._sha256_strategy_source_file

    def changed_api_hash(path: Path) -> str:
        if path.as_posix().endswith("server/features/strategy/routes.py"):
            return "0" * 64
        return real_sha256_file(path)

    monkeypatch.setattr(strategy_provenance, "_sha256_strategy_source_file", changed_api_hash)

    with pytest.raises(RuntimeError, match=r"stale for server/features/strategy/routes\.py"):
        strategy_provenance._load_strategy_source_manifest()


def test_strategy_source_runtime_hashing_is_newline_agnostic(tmp_path):
    lf = tmp_path / "lf.py"
    crlf = tmp_path / "crlf.py"
    lf.write_bytes(b"a = 1\nb = 2\n")
    crlf.write_bytes(b"a = 1\r\nb = 2\r\n")

    assert strategy_provenance._sha256_strategy_source_file(lf) == strategy_provenance._sha256_strategy_source_file(
        crlf
    )
    assert strategy_provenance._sha256_file(lf) != strategy_provenance._sha256_file(crlf)


def _install_frozen_strategy_manifest(tmp_path: Path, monkeypatch) -> Path:
    bundle_root = tmp_path / "frozen-bundle"
    embedded_manifest = bundle_root / strategy_provenance._STRATEGY_SOURCE_MANIFEST
    embedded_manifest.parent.mkdir(parents=True)
    source_manifest = (
        Path(strategy_provenance.__file__).resolve().parents[3] / strategy_provenance._STRATEGY_SOURCE_MANIFEST
    )
    embedded_manifest.write_bytes(source_manifest.read_bytes())
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(bundle_root), raising=False)
    return bundle_root


def test_frozen_strategy_source_manifest_rejects_tampering(tmp_path, monkeypatch):
    bundle_root = _install_frozen_strategy_manifest(tmp_path, monkeypatch)
    manifest_path = bundle_root / strategy_provenance._STRATEGY_SOURCE_MANIFEST
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["files"]["server/features/strategy/routes.py"] = "0" * 64
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    with pytest.raises(RuntimeError, match="failed its integrity check"):
        strategy_provenance._load_strategy_source_manifest()


def _strategy_done_data(response) -> dict:
    frames = [json.loads(line) for line in response.text.splitlines() if line]
    return next(frame["data"] for frame in frames if frame.get("type") == "done")


def _write_strategy_snapshot_inputs(tmp_path: Path, tickers: list[str]) -> Path:
    yahoo_dir = tmp_path / "cache" / "yahoo"
    inflation_dir = tmp_path / "cache" / "inflation"
    yahoo_dir.mkdir(parents=True)
    inflation_dir.mkdir(parents=True)
    for ticker in tickers:
        ticker_path = yahoo_dir / f"{ticker}.csv"
        ticker_path.write_text(
            "Date,Close,Adj Close,Dividends\n2020-01-31,100,100,0\n2020-02-29,101,101,0\n",
            encoding="utf-8",
        )
        manifest = {
            "schema_version": 2,
            "ticker": ticker,
            "data_source": "yfinance",
            "requested_start": "1990-01-01",
            "price_currency": "USD",
            "csv_sha256": hashlib.sha256(ticker_path.read_bytes()).hexdigest(),
        }
        Path(f"{ticker_path}.manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    (inflation_dir / "inflation.csv").write_text("Date,CPI\n2020-01-31,100\n2020-02-29,101\n", encoding="utf-8")
    return yahoo_dir / f"{tickers[0]}.csv"


@pytest.mark.parametrize(
    ("workflow", "request_model", "seeds"),
    [
        ("backtest", BacktestRequest(weights=[{"ticker": "SPY", "weight": 1.0}]), {"monte_carlo": 42}),
        ("optimize", OptimizeRequest(tickers=["SPY"]), {"optimization": 42}),
        ("explore", ClusterRequest(), {"stability_bootstrap": 42}),
    ],
)
def test_frozen_strategy_provenance_uses_embedded_manifest_without_raw_sources(
    tmp_path,
    monkeypatch,
    workflow,
    request_model,
    seeds,
):
    _write_strategy_snapshot_inputs(tmp_path, ["SPY"])
    bundle_root = _install_frozen_strategy_manifest(tmp_path, monkeypatch)

    provenance = strategy_provenance._strategy_provenance(
        workflow,
        request_model,
        ["SPY"],
        seeds,
        data_dir=tmp_path,
    )

    assert provenance["workflow"] == workflow
    assert provenance["source"]["manifest_sha256"]
    assert provenance["source"]["files"]
    assert all(item["name"].startswith("server/") for item in provenance["source"]["files"])
    assert not list(bundle_root.rglob("*.py"))


def test_strategy_data_candidates_use_each_tickers_effective_provider(tmp_path):
    candidates = strategy_provenance._strategy_data_candidates(
        tmp_path,
        ["SPY", "ABCD11.SA"],
        "sharadar",
        "USD",
    )

    paths = {name: path for name, path in candidates}
    assert paths["sharadar:SPY"] == tmp_path / "cache" / "sharadar" / "SPY.csv"
    assert paths["yfinance:ABCD11.SA"] == tmp_path / "cache" / "yahoo" / "ABCD11.SA.csv"


@pytest.mark.asyncio
async def test_backtest_provenance_uses_immutable_request_snapshot(client, tmp_path, monkeypatch):
    ticker_path = _write_strategy_snapshot_inputs(tmp_path, ["SPY"])
    expected_sha = hashlib.sha256(ticker_path.read_bytes()).hexdigest()
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(market_access, "_download_with_progress", lambda *args, **kwargs: [])
    snapshot_dirs = []

    class MutatingBacktestEngine:
        def __init__(self, *args, **kwargs):
            self.data_dir = Path(args[0])
            snapshot_dirs.append(self.data_dir)

        def run(self, _cfg):
            ticker_path.write_text("Date,Close\n2020-01-31,101\n", encoding="utf-8")
            observed = pd.read_csv(Path(self.data_dir) / "cache" / "yahoo" / "SPY.csv")["Close"].iloc[0]
            yield {"type": "result", "data": {"observed_close": float(observed)}}

    monkeypatch.setattr(strategy_routes, "BacktestEngine", MutatingBacktestEngine)
    response = await client.post("/api/backtest", json={"weights": [{"ticker": "SPY", "weight": 1.0}]})

    data = _strategy_done_data(response)
    spy = next(item for item in data["provenance"]["data"]["files"] if item["name"] == "yfinance:SPY")
    assert data["observed_close"] == 100.0
    assert spy["sha256"] == expected_sha
    assert spy["price_currency"] == "USD"
    assert spy["sha256"] != hashlib.sha256(ticker_path.read_bytes()).hexdigest()
    assert snapshot_dirs and not snapshot_dirs[0].exists()


@pytest.mark.asyncio
async def test_optimize_provenance_uses_immutable_request_snapshot(client, tmp_path, monkeypatch):
    ticker_path = _write_strategy_snapshot_inputs(tmp_path, ["SPY"])
    expected_sha = hashlib.sha256(ticker_path.read_bytes()).hexdigest()
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(market_access, "_download_with_progress", lambda *args, **kwargs: [])
    snapshot_dirs = []

    class MutatingOptimizer:
        def __init__(self, *args, **kwargs):
            self.data_dir = Path(args[0])
            snapshot_dirs.append(self.data_dir)

        def run(self, _cfg):
            ticker_path.write_text("Date,Close\n2020-01-31,101\n", encoding="utf-8")
            observed = pd.read_csv(Path(self.data_dir) / "cache" / "yahoo" / "SPY.csv")["Close"].iloc[0]
            yield {"type": "result", "data": {"observed_close": float(observed)}}

    monkeypatch.setattr(strategy_routes, "PortfolioOptimizer", MutatingOptimizer)
    response = await client.post("/api/optimize", json={"tickers": ["SPY"]})

    data = _strategy_done_data(response)
    spy = next(item for item in data["provenance"]["data"]["files"] if item["name"] == "yfinance:SPY")
    assert data["observed_close"] == 100.0
    assert spy["sha256"] == expected_sha
    assert spy["price_currency"] == "USD"
    assert spy["sha256"] != hashlib.sha256(ticker_path.read_bytes()).hexdigest()
    assert snapshot_dirs and not snapshot_dirs[0].exists()


@pytest.mark.asyncio
async def test_explore_provenance_uses_immutable_request_snapshot(client, tmp_path, monkeypatch):
    tickers = ["SPY", "TLT", "GLD"]
    ticker_path = _write_strategy_snapshot_inputs(tmp_path, tickers)
    expected_sha = hashlib.sha256(ticker_path.read_bytes()).hexdigest()
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    snapshot_dirs = []

    class MutatingClusterer:
        def __init__(self, *args, **kwargs):
            self.data_dir = Path(args[0])
            self._stream_download_outcome = None

        def _resolve_tickers(self, _categories):
            return tickers, {}, {}

        def run_streaming(self, _cfg):
            self._stream_download_outcome = (tuple(tickers), frozenset(tickers), frozenset())
            yield {"type": "progress", "phase": "filtering"}
            snapshot_dirs.append(Path(self.data_dir))
            ticker_path.write_text("Date,Close\n2020-01-31,101\n", encoding="utf-8")
            observed = pd.read_csv(Path(self.data_dir) / "cache" / "yahoo" / "SPY.csv")["Close"].iloc[0]
            yield {
                "type": "done",
                "data": {
                    "tickers_original_order": tickers,
                    "tickers_dropped": [],
                    "observed_close": float(observed),
                    "history_end": "2020-02-29",
                    "clusters": [],
                },
            }

    monkeypatch.setattr(strategy_routes, "UniverseClusterer", MutatingClusterer)
    response = await client.post("/api/cluster", json={"categories": ["US Large Cap"]})

    data = _strategy_done_data(response)
    assert data["provenance"]["random_seeds"] == {
        "hierarchy_bootstrap": 43,
        "stability": 43,
    }
    spy = next(item for item in data["provenance"]["data"]["files"] if item["name"] == "yfinance:SPY")
    assert data["observed_close"] == 100.0
    assert spy["sha256"] == expected_sha
    assert spy["price_currency"] == "USD"
    assert spy["sha256"] != hashlib.sha256(ticker_path.read_bytes()).hexdigest()
    assert snapshot_dirs and not snapshot_dirs[0].exists()


def test_strategy_snapshot_rejects_incoherent_csv_manifest_pair(tmp_path):
    ticker_path = _write_strategy_snapshot_inputs(tmp_path / "source", ["SPY"])
    manifest_path = Path(f"{ticker_path}.manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["csv_sha256"] = "0" * 64
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    with pytest.raises(RuntimeError, match="coherent Strategy cache generation"):
        strategy_provenance._copy_strategy_data_artifacts(
            tmp_path / "source",
            tmp_path / "snapshot",
            ["SPY"],
            "yfinance",
            "USD",
        )


def test_strategy_snapshot_rejects_provider_confirmed_non_usd_prices(tmp_path):
    ticker_path = _write_strategy_snapshot_inputs(tmp_path, ["NOVO-B.CO"])
    manifest_path = Path(f"{ticker_path}.manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["price_currency"] = "DKK"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    with pytest.raises(ValueError, match="NOVO-B\\.CO.*DKK"):
        strategy_provenance._strategy_data_snapshot(
            ["NOVO-B.CO"],
            "yfinance",
            "USD",
            data_dir=tmp_path,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("data_source", "representative_method"), [("sharadar", "correlation"), ("yfinance", "most_traded")]
)
async def test_explore_trading_activity_through_real_engine(
    client, tmp_path, monkeypatch, data_source, representative_method
):
    from tools.seed_demo_data import DEMO_STRATEGY_TICKERS, seed_strategy_market_data

    seed_strategy_market_data(tmp_path, force=False)
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    if data_source == "sharadar":
        market = MarketFixture()
        monkeypatch.setattr(market_plugins, "market_provider", lambda *_args, **_kwargs: market.provider())
        sharadar = tmp_path / "cache" / "sharadar"
        sharadar.mkdir()
        for ticker in DEMO_STRATEGY_TICKERS:
            source = tmp_path / "cache" / "yahoo" / f"{ticker}.csv"
            destination = sharadar / source.name
            destination.write_bytes(source.read_bytes())
            manifest = json.loads(Path(f"{source}.manifest.json").read_text())
            manifest["data_source"] = "sharadar"
            manifest["provider_plugin"] = market.plugin
            Path(f"{destination}.manifest.json").write_text(json.dumps(manifest))

    response = await client.post(
        "/api/cluster",
        json={
            "categories": ["US Large Cap"],
            "data_source": data_source,
            "representative_method": representative_method,
            "n_clusters": 3,
            "stability_bootstrap": 0,
        },
    )
    data = _strategy_done_data(response)
    assert data["provenance"]["request"]["data_source"] == data_source
    assert data["provenance"]["request"]["representative_method"] == representative_method
    assert all(item["name"].startswith(f"{data_source}:") for item in data["provenance"]["data"]["files"])
    if data_source == "sharadar":
        tickers = [item for item in data["provenance"]["data"]["files"] if not item["name"].endswith(":manifest")]
        assert tickers and all(item["provider_plugin"] == market.plugin for item in tickers)
    all_groups = [*data["clusters"], *(cluster for cut in data["cluster_cuts"].values() for cluster in cut["clusters"])]
    activity = data["representative_volume"]
    assert activity["provider"] == data_source
    assert activity["currency"] == "USD"
    assert activity["method"] == "median_daily_dollar_volume"
    digest = hashlib.sha256(json.dumps(activity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    assert data["provenance"]["representative_volume"]["sha256"] == digest
    for ticker, row in activity["observations"].items():
        path = tmp_path / "cache" / ("yahoo" if data_source == "yfinance" else "sharadar") / f"{ticker}.csv"
        prices = pd.read_csv(path).set_index("Date").loc[activity["sessions"]]
        assert row["value"] == pytest.approx(float((prices["Close"] * prices["Volume"]).median()))
    assert '"phase": "fund_assets"' not in response.text
    if representative_method == "most_traded":
        assets = data["representative_selection"]
        assert assets == activity
        sizes = {ticker: row["value"] for ticker, row in activity["observations"].items()}
        for cluster in all_groups:
            assert cluster["representative"] == max(cluster["tickers"], key=sizes.get)
    else:
        assert "representative_selection" not in data
        assert "representative_selection" not in data["provenance"]
        tickers = data["tickers_original_order"]
        matrix_tickers = data["tickers"]
        distance = np.sqrt(np.clip((1 - np.asarray(data["correlation_matrix"])) / 2, 0, 1))
        for cluster in all_groups:
            members = sorted(cluster["tickers"], key=tickers.index)
            medoid = min(
                members,
                key=lambda t: sum(distance[matrix_tickers.index(t), matrix_tickers.index(other)] for other in members),
            )
            assert cluster["representative"] == medoid


@pytest.mark.asyncio
@pytest.mark.parametrize("method", [True, "unknown", "market_cap", "etf_aum"])
async def test_explore_rejects_invalid_representative_method(client, method):
    response = await client.post("/api/cluster", json={"representative_method": method})
    assert response.status_code == 422
    assert "representative_method" in response.text


def test_explore_legacy_request_defaults_to_most_traded():
    assert strategy_routes.ClusterRequest().representative_method == "most_traded"


@pytest.mark.parametrize("invalid_kind", ["incoherent_hash", "insufficient_coverage"])
def test_explore_snapshot_records_invalid_failed_ticker_as_missing(tmp_path, invalid_kind):
    source_root = tmp_path / "source"
    snapshot_root = tmp_path / "snapshot"
    ticker_path = _write_strategy_snapshot_inputs(source_root, ["SPY"])
    manifest_path = Path(f"{ticker_path}.manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if invalid_kind == "incoherent_hash":
        manifest["csv_sha256"] = "0" * 64
    else:
        manifest["requested_start"] = "2024-01-01"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    strategy_provenance._copy_strategy_data_artifacts(
        source_root,
        snapshot_root,
        ["SPY"],
        "yfinance",
        "USD",
        allow_missing_tickers={"SPY"},
    )

    assert not (snapshot_root / "cache" / "yahoo" / "SPY.csv").exists()
    assert not (snapshot_root / "cache" / "yahoo" / "SPY.csv.manifest.json").exists()
    snapshot = strategy_provenance._strategy_data_snapshot(
        ["SPY"],
        "yfinance",
        "USD",
        data_dir=snapshot_root,
    )
    assert snapshot["missing"] == ["yfinance:SPY", "yfinance:SPY:manifest"]


@pytest.mark.asyncio
async def test_explore_snapshot_tolerates_only_recorded_download_failures(client, tmp_path, monkeypatch):
    tickers = ["SPY", "TLT", "GLD", "IEF"]
    ticker_path = _write_strategy_snapshot_inputs(tmp_path, tickers)
    manifest_path = Path(f"{ticker_path}.manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["csv_sha256"] = "0" * 64
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    class FailedTickerClusterer:
        def __init__(self, *args, **kwargs):
            self.data_dir = Path(args[0])
            self._stream_download_outcome = None

        def run_streaming(self, _cfg):
            self._stream_download_outcome = (
                tuple(tickers),
                frozenset({"TLT", "GLD", "IEF"}),
                frozenset({"SPY"}),
            )
            yield {"type": "progress", "phase": "filtering"}
            yield {
                "type": "done",
                "data": {
                    "tickers_original_order": tickers[1:],
                    "tickers_dropped": ["SPY"],
                    "history_end": "2020-02-29",
                    "clusters": [],
                },
            }

    monkeypatch.setattr(strategy_routes, "UniverseClusterer", FailedTickerClusterer)

    response = await client.post("/api/cluster", json={"categories": ["US Large Cap"]})

    data = _strategy_done_data(response)
    assert data["provenance"]["data"]["missing"] == ["yfinance:SPY", "yfinance:SPY:manifest"]
    assert "_stream_download_outcome" not in response.text


@pytest.mark.parametrize(
    "invalid_currency_evidence",
    [
        "download-failure",
        "missing-manifest",
        "wrong-provider",
        "short-history-dkk",
    ],
)
@pytest.mark.asyncio
async def test_explore_eur_rejects_invalid_currency_evidence_before_history_filtering(
    client,
    tmp_path,
    monkeypatch,
    invalid_currency_evidence,
):
    import server.features.strategy.clustering as clustering_module
    from server.features.strategy.clustering import UniverseClusterer

    tickers = ["SPY", "TLT", "GLD", "AOA"]
    _write_strategy_snapshot_inputs(tmp_path, tickers)
    bad_path = tmp_path / "cache" / "yahoo" / "AOA.csv"
    bad_manifest_path = Path(f"{bad_path}.manifest.json")
    manifest = json.loads(bad_manifest_path.read_text(encoding="utf-8"))
    if invalid_currency_evidence == "missing-manifest":
        bad_manifest_path.unlink()
    elif invalid_currency_evidence == "wrong-provider":
        manifest["data_source"] = "sharadar"
        bad_manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    elif invalid_currency_evidence == "short-history-dkk":
        manifest["price_currency"] = "DKK"
        bad_manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(
        UniverseClusterer,
        "_resolve_tickers",
        lambda _self, _categories: (
            tickers,
            {ticker: "Synthetic" for ticker in tickers},
            {ticker: ticker for ticker in tickers},
        ),
    )
    monkeypatch.setattr(clustering_module.time, "sleep", lambda _seconds: None)

    def download(ticker, *_args, **_kwargs):
        if ticker == "AOA" and invalid_currency_evidence == "download-failure":
            raise ValueError("synthetic unavailable currency evidence")
        return str(tmp_path / "cache" / "yahoo" / f"{ticker}.csv")

    monkeypatch.setattr(clustering_module, "download_ticker", download)

    response = await client.post(
        "/api/cluster",
        json={
            "categories": ["US Large Cap"],
            "denomination": "EUR",
            "n_clusters": 2,
            "stability_bootstrap": 0,
        },
    )

    frames = [json.loads(line) for line in response.text.splitlines() if line]
    assert frames[-1]["type"] == "error"
    if invalid_currency_evidence == "download-failure":
        assert frames[-1] == {
            "type": "error",
            "detail": "EUR Explore requires every selected ticker to have validated USD price data; AOA failed",
        }
    else:
        assert frames[-1]["detail"].startswith("Clustering failed unexpectedly (diagnostic ")
        assert frames[-1]["diagnostic_id"] in frames[-1]["detail"]
    assert not [frame for frame in frames if frame.get("type") == "done"]


@pytest.mark.asyncio
async def test_explore_usd_retains_ordinary_failed_ticker_tolerance(client, tmp_path, monkeypatch):
    import server.features.strategy.clustering as clustering_module
    from server.features.strategy.clustering import UniverseClusterer

    tickers = ["SPY", "TLT", "GLD", "AOA"]
    retained = tickers[:3]
    _write_strategy_snapshot_inputs(tmp_path, tickers)
    failed_path = tmp_path / "cache" / "yahoo" / "AOA.csv"
    failed_path.unlink()
    Path(f"{failed_path}.manifest.json").unlink()
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(
        UniverseClusterer,
        "_resolve_tickers",
        lambda _self, _categories: (
            tickers,
            {ticker: "Synthetic" for ticker in tickers},
            {ticker: ticker for ticker in tickers},
        ),
    )
    monkeypatch.setattr(clustering_module.time, "sleep", lambda _seconds: None)

    def download(ticker, *_args, **_kwargs):
        if ticker == "AOA":
            raise ValueError("synthetic unavailable ticker")
        return str(tmp_path / "cache" / "yahoo" / f"{ticker}.csv")

    returns = pd.DataFrame(
        {
            "SPY": np.tile([0.01, -0.01, 0.02], 40),
            "TLT": np.tile([-0.01, 0.02, 0.01], 40),
            "GLD": np.tile([0.02, 0.01, -0.01], 40),
        },
        index=pd.date_range("2010-01-31", periods=120, freq="ME"),
    )
    monkeypatch.setattr(clustering_module, "download_ticker", download)
    monkeypatch.setattr(
        UniverseClusterer,
        "_filter_history",
        lambda _self, available, failed, _min_years, _denomination: (available, failed, returns),
    )

    response = await client.post(
        "/api/cluster",
        json={
            "categories": ["US Large Cap"],
            "denomination": "USD",
            "n_clusters": 2,
            "stability_bootstrap": 0,
        },
    )

    data = _strategy_done_data(response)
    assert data["tickers_original_order"] == retained
    assert data["tickers_dropped"] == ["AOA"]
    assert data["provenance"]["data"]["missing"] == ["yfinance:AOA", "yfinance:AOA:manifest"]


@pytest.mark.parametrize("mutation", ["disappear", "incoherent"])
@pytest.mark.asyncio
async def test_explore_snapshot_rejects_recorded_success_that_changes_before_capture(
    client,
    tmp_path,
    monkeypatch,
    mutation,
):
    tickers = ["SPY", "TLT", "GLD"]
    ticker_path = _write_strategy_snapshot_inputs(tmp_path, tickers)
    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))

    class ChangedSuccessfulTickerClusterer:
        def __init__(self, *args, **kwargs):
            self.data_dir = Path(args[0])
            self._stream_download_outcome = None

        def run_streaming(self, _cfg):
            self._stream_download_outcome = (tuple(tickers), frozenset(tickers), frozenset())
            if mutation == "disappear":
                ticker_path.unlink()
            else:
                manifest_path = Path(f"{ticker_path}.manifest.json")
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                manifest["csv_sha256"] = "0" * 64
                manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            yield {"type": "progress", "phase": "filtering"}
            yield {"type": "done", "data": {"should_not": "be returned"}}

    monkeypatch.setattr(strategy_routes, "UniverseClusterer", ChangedSuccessfulTickerClusterer)

    response = await client.post("/api/cluster", json={"categories": ["US Large Cap"]})
    frames = [json.loads(line) for line in response.text.splitlines() if line]

    assert frames[-1]["type"] == "error"
    assert frames[-1]["detail"].startswith("Clustering failed unexpectedly (diagnostic ")
    assert frames[-1]["diagnostic_id"] in frames[-1]["detail"]
    assert not [frame for frame in frames if frame.get("type") == "done"]


@pytest.mark.asyncio
async def test_backtest_stream_error_is_sanitized(client, monkeypatch):
    monkeypatch.delenv("MERIDIAN_DEV_MODE", raising=False)

    class BoomBacktestEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg):
            raise RuntimeError("/tmp/private/path/backtest.py exploded")

    monkeypatch.setattr(market_access, "_download_with_progress", lambda *args, **kwargs: [])
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_routes, "BacktestEngine", BoomBacktestEngine)
    resp = await client.post("/api/backtest", json={"weights": [{"ticker": "SPY", "weight": 1.0}]})
    assert resp.status_code == 200
    frame = json.loads(resp.text)
    assert frame["detail"].startswith("Backtest failed unexpectedly (diagnostic ")
    assert frame["diagnostic_id"] in frame["detail"]
    assert "Traceback" not in resp.text
    assert "/tmp/private" not in resp.text


def test_strategy_development_diagnostic_is_bounded_and_redacts_sensitive_values(monkeypatch):
    monkeypatch.setenv("MERIDIAN_DEV_MODE", "1")
    monkeypatch.setenv("SHARADAR_API_KEY", "synthetic-secret-value")
    monkeypatch.setattr(runtime, "get_data_dir", lambda: "/")
    exc = RuntimeError(
        "provider failed at /tmp/private/portfolio.csv; "
        "url=https://example.invalid/prices?q=private; api_key=synthetic-secret-value"
    )

    frame = strategy_routes._strategy_unexpected_error_frame("Backtest", exc)

    assert frame["detail"].startswith("Backtest failed unexpectedly (diagnostic ")
    assert frame["diagnostic_id"] in frame["detail"]
    assert "RuntimeError" in frame["technical_detail"]
    assert "<redacted-path>" in frame["technical_detail"]
    assert "<redacted-url>" in frame["technical_detail"]
    assert "/tmp/private" not in frame["technical_detail"]
    assert "example.invalid" not in frame["technical_detail"]
    assert "synthetic-secret-value" not in frame["technical_detail"]
    assert len(frame["technical_detail"]) <= 6000


@pytest.mark.asyncio
async def test_backtest_user_actionable_date_error_survives_stream_boundary(client, monkeypatch):
    class EmptyRangeBacktestEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg):
            raise strategy_routes._backtest.BacktestInputError("Not enough data for the selected backtest date range")

    monkeypatch.setattr(market_access, "_download_with_progress", lambda *args, **kwargs: [])
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_copy_strategy_data_artifacts", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_strategy_provenance", lambda *args, **kwargs: {})
    monkeypatch.setattr(strategy_routes, "BacktestEngine", EmptyRangeBacktestEngine)

    response = await client.post(
        "/api/backtest",
        json={"weights": [{"ticker": "SPY", "weight": 1.0}], "start_year": 2200},
    )
    frames = [json.loads(line) for line in response.text.splitlines() if line]

    assert frames[-1] == {
        "type": "error",
        "detail": "Not enough data for the selected backtest date range",
    }
    assert not [frame for frame in frames if frame.get("type") == "done"]


@pytest.mark.asyncio
async def test_backtest_preserves_submitted_ticker_order(client, monkeypatch):
    observed_downloads = []
    observed_weights = []

    def capture_downloads(tickers, *_args, **_kwargs):
        observed_downloads.append(list(tickers))
        return []

    class OrderedBacktestEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, cfg):
            observed_weights.append([weight.ticker for weight in cfg.weights])
            yield {"type": "result", "data": {}}

    monkeypatch.setattr(market_access, "_download_with_progress", capture_downloads)
    monkeypatch.setattr(market_access, "_prepare_strategy_denomination_data", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_copy_strategy_data_artifacts", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_strategy_provenance", lambda *args, **kwargs: {})
    monkeypatch.setattr(strategy_routes, "BacktestEngine", OrderedBacktestEngine)

    response = await client.post(
        "/api/backtest",
        json={
            "weights": [
                {"ticker": "TLT", "weight": 0.3},
                {"ticker": "SPY", "weight": 0.2},
                {"ticker": "GLD", "weight": 0.5},
            ]
        },
    )

    assert response.status_code == 200
    assert observed_downloads == [["TLT", "SPY", "GLD"]]
    assert observed_weights == [["TLT", "SPY", "GLD"]]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("endpoint", "request_body", "engine_attr", "completion_message"),
    [
        ("/api/backtest", {"weights": [{"ticker": "SPY", "weight": 1.0}]}, "BacktestEngine", "Backtest failed"),
        ("/api/optimize", {"tickers": ["SPY"]}, "PortfolioOptimizer", "Optimization failed"),
    ],
)
async def test_strategy_server_rejects_engine_completion_without_result(
    client, monkeypatch, endpoint, request_body, engine_attr, completion_message
):
    class EmptyEngine:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg):
            yield {"type": "progress", "phase": "synthetic"}

    monkeypatch.setattr(market_access, "_download_with_progress", lambda *args, **kwargs: [])
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_routes, engine_attr, EmptyEngine)

    response = await client.post(endpoint, json=request_body)
    frames = [json.loads(line) for line in response.text.splitlines() if line]

    assert frames[-1]["type"] == "error"
    assert completion_message in frames[-1]["detail"]
    assert not [frame for frame in frames if frame.get("type") == "done"]


@pytest.mark.asyncio
async def test_optimize_stream_error_is_sanitized(client, monkeypatch):
    monkeypatch.delenv("MERIDIAN_DEV_MODE", raising=False)

    class BoomOptimizer:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg):
            raise RuntimeError("/tmp/private/path/optimizer.py exploded")

    monkeypatch.setattr(market_access, "_download_with_progress", lambda *args, **kwargs: [])
    monkeypatch.setattr(market_access, "download_cpi", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_routes, "PortfolioOptimizer", BoomOptimizer)
    resp = await client.post("/api/optimize", json={"tickers": ["SPY"]})
    assert resp.status_code == 200
    frame = json.loads(resp.text)
    assert frame["detail"].startswith("Optimization failed unexpectedly (diagnostic ")
    assert frame["diagnostic_id"] in frame["detail"]
    assert "Traceback" not in resp.text
    assert "/tmp/private" not in resp.text


@pytest.mark.asyncio
async def test_optimize_stream_surfaces_typed_user_correctable_error(client, monkeypatch):
    from server.features.strategy.optimizer import OptimizerInputError

    class InvalidOptimizer:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg):
            raise OptimizerInputError("HRP leverage ray has no feasible allocation")

    monkeypatch.setattr(market_access, "_download_with_progress", lambda *args, **kwargs: [])
    monkeypatch.setattr(market_access, "_prepare_strategy_denomination_data", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_copy_strategy_data_artifacts", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_strategy_provenance", lambda *args, **kwargs: {})
    monkeypatch.setattr(strategy_routes, "PortfolioOptimizer", InvalidOptimizer)
    response = await client.post("/api/optimize", json={"tickers": ["SPY"]})
    frame = json.loads(response.text)

    assert frame == {"type": "error", "detail": "HRP leverage ray has no feasible allocation"}


@pytest.mark.asyncio
async def test_optimize_provenance_excludes_comparison_only_spy_from_effective_tickers(client, monkeypatch):
    captured = {}

    class ResultOptimizer:
        def __init__(self, *args, **kwargs):
            pass

        def run(self, _cfg):
            yield {"type": "result", "data": {}}

    def capture_provenance(_workflow, _request, data_tickers, _seeds, **kwargs):
        captured["data_tickers"] = data_tickers
        captured["effective_tickers"] = kwargs["effective_tickers"]
        return {}

    monkeypatch.setattr(market_access, "_download_with_progress", lambda *args, **kwargs: [])
    monkeypatch.setattr(market_access, "_prepare_strategy_denomination_data", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_copy_strategy_data_artifacts", lambda *args, **kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_strategy_provenance", capture_provenance)
    monkeypatch.setattr(strategy_routes, "PortfolioOptimizer", ResultOptimizer)

    response = await client.post(
        "/api/optimize",
        json={"tickers": ["GLD"], "compare_spy": True},
    )

    assert response.status_code == 200
    assert captured == {"data_tickers": ["GLD", "SPY"], "effective_tickers": ["GLD"]}


@pytest.mark.asyncio
async def test_optimize_empty_date_range_fails_in_stream_after_one_download_pass(client, temp_data_dir, monkeypatch):
    downloads = []
    monkeypatch.setattr(runtime._state, "data_dir", temp_data_dir)
    monkeypatch.setattr(market_access, "download_cpi", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(market_access, "download_ticker", lambda ticker, *_args, **_kwargs: downloads.append(ticker))
    monkeypatch.setattr("server.features.strategy.optimizer.download_cpi", lambda *_args, **_kwargs: None)
    monkeypatch.setattr("server.features.strategy.optimizer.download_ticker", lambda *_args, **_kwargs: None)

    response = await client.post(
        "/api/optimize",
        json={"tickers": ["SPY", "GLD"], "start_year": 2200, "end_year": 2200},
    )
    frames = [json.loads(line) for line in response.text.splitlines() if line]

    assert response.status_code == 200
    assert downloads == ["SPY", "GLD"]
    assert frames[0] == {"type": "progress", "phase": "download", "ticker": "CPI", "current": 0, "total": 2}
    assert frames[-1] == {
        "type": "error",
        "detail": "Not enough data for the selected optimization date range",
    }
    assert not [frame for frame in frames if frame.get("type") == "done"]


@pytest.mark.asyncio
async def test_cluster_stream_error_is_sanitized(client, monkeypatch):
    monkeypatch.delenv("MERIDIAN_DEV_MODE", raising=False)

    class BoomClusterer:
        def __init__(self, *args, **kwargs):
            pass

        def run_streaming(self, _cfg):
            raise RuntimeError("/tmp/private/path/clustering.py exploded")

    monkeypatch.setattr(strategy_routes, "UniverseClusterer", BoomClusterer)
    resp = await client.post("/api/cluster", json={"categories": ["US Large Cap"]})
    assert resp.status_code == 200
    frame = json.loads(resp.text)
    assert frame["detail"].startswith("Clustering failed unexpectedly (diagnostic ")
    assert frame["diagnostic_id"] in frame["detail"]
    assert "Traceback" not in resp.text
    assert "/tmp/private" not in resp.text


@pytest.mark.asyncio
async def test_cluster_stream_surfaces_typed_actionable_input_error(client, monkeypatch):
    from server.features.strategy.clustering import ClusterInputError

    class InvalidClusterRequest:
        def __init__(self, *args, **kwargs):
            pass

        def run_streaming(self, _cfg):
            raise ClusterInputError("stability block_max (24) must be shorter than the observed history (12 months)")

    monkeypatch.setattr(strategy_routes, "UniverseClusterer", InvalidClusterRequest)

    response = await client.post("/api/cluster", json={"categories": ["US Large Cap"]})
    frames = [json.loads(line) for line in response.text.splitlines() if line]

    assert frames == [
        {
            "type": "error",
            "detail": "stability block_max (24) must be shorter than the observed history (12 months)",
        }
    ]
    assert not [frame for frame in frames if frame.get("type") == "done"]


@pytest.mark.parametrize(
    "terminal_frames",
    [
        [],
        [
            {"type": "done", "data": {"run": 1}},
            {"type": "done", "data": {"run": 2}},
        ],
        [
            {"type": "done", "data": {"run": 1}},
            {"type": "progress", "phase": "late"},
        ],
        [{"type": "done", "data": "malformed"}],
    ],
    ids=["missing", "duplicate", "post-terminal", "malformed"],
)
@pytest.mark.asyncio
async def test_cluster_stream_requires_exactly_one_final_terminal_frame(
    client,
    monkeypatch,
    tmp_path,
    terminal_frames,
):
    tickers = ("SPY", "TLT", "GLD")

    class TerminalClusterer:
        def __init__(self, *args, **kwargs):
            self.data_dir = args[0]
            self._stream_download_outcome = None

        def run_streaming(self, _cfg):
            self._stream_download_outcome = (tickers, frozenset(tickers), frozenset())
            yield {"type": "progress", "phase": "filtering"}
            yield from terminal_frames

    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(strategy_routes, "UniverseClusterer", TerminalClusterer)
    monkeypatch.setattr(market_access, "_prepare_strategy_denomination_data", lambda *_args: None)
    monkeypatch.setattr(strategy_provenance, "_copy_strategy_data_artifacts", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(strategy_provenance, "_strategy_provenance", lambda *_args, **_kwargs: {})

    response = await client.post("/api/cluster", json={"categories": ["US Large Cap"]})
    frames = [json.loads(line) for line in response.text.splitlines() if line]

    assert frames[-1]["type"] == "error"
    assert frames[-1]["detail"].startswith("Clustering failed unexpectedly (diagnostic ")
    assert frames[-1]["diagnostic_id"] in frames[-1]["detail"]
    assert not [frame for frame in frames if frame.get("type") == "done"]


@pytest.mark.asyncio
async def test_cluster_endpoint_forwards_eur_denomination(client, monkeypatch, tmp_path):
    captured = {}
    tickers = ("SPY", "TLT", "GLD")
    _write_strategy_snapshot_inputs(tmp_path, list(tickers))
    (tmp_path / "cache" / "inflation" / "eurusd_month_end_history.csv").write_text(
        "Date,USD_PER_EUR\n2020-01-31,1.1\n2020-02-29,1.2\n", encoding="utf-8"
    )

    class CapturingClusterer:
        def __init__(self, *args, **kwargs):
            self.data_dir = args[0]
            self._stream_download_outcome = None

        def run_streaming(self, cfg):
            captured["denomination"] = cfg.denomination
            self._stream_download_outcome = (tickers, frozenset(tickers), frozenset())
            yield {"type": "progress", "phase": "filtering"}
            yield {
                "type": "done",
                "data": {
                    "denomination": cfg.denomination,
                    "tickers_original_order": list(tickers),
                    "history_end": "2020-02-29",
                    "clusters": [],
                },
            }

    monkeypatch.setattr(runtime._state, "data_dir", str(tmp_path))
    monkeypatch.setattr(strategy_routes, "UniverseClusterer", CapturingClusterer)
    monkeypatch.setattr(market_access, "_prepare_strategy_denomination_data", lambda *_args: None)
    monkeypatch.setattr(strategy_provenance, "_strategy_provenance", lambda *_args, **_kwargs: {})
    resp = await client.post("/api/cluster", json={"categories": ["US Large Cap"], "denomination": "EUR"})

    assert resp.status_code == 200
    assert captured["denomination"] == "EUR"
    assert '"denomination": "EUR"' in resp.text
