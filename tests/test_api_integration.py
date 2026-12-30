import hashlib
import json
from dataclasses import fields, replace
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from httpx import ASGITransport, AsyncClient

from server.api import app
from server.features.retirement import routes as retirement_routes
from server.features.stock_selection import routes as stock_selection_routes
from server.features.stock_selection.index_constituents import _index_cache_payload, _index_payload_sha256
from server.features.stock_selection.stock_screening import (
    NonFinancialFScore,
    QualityResult,
    is_brazilian_fii_candidate,
)
from server.platform import runtime
from server.platform.market_data import access as market_access
from server.platform.market_data.downloads import (
    _ticker_csv_write_path,
    _write_ticker_manifest,
)
from server.stock_selection_contract import SCREENING_ALGORITHM_VERSION


def _publish_strategy_price_artifacts(data_dir, tickers, data_source="yfinance", start="1990-01-01"):
    for ticker in tickers:
        source = Path(data_dir) / f"{ticker}.csv"
        target = Path(_ticker_csv_write_path(data_dir, ticker, data_source))
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.read_bytes())
        _write_ticker_manifest(str(target), ticker, data_source, start, "USD")


@pytest.fixture
def _patch_data_dir(temp_data_dir, monkeypatch):
    _publish_strategy_price_artifacts(temp_data_dir, ["SPY", "GLD", "EFA"])
    monkeypatch.setattr(runtime, "get_data_dir", lambda: temp_data_dir)
    monkeypatch.setattr(market_access, "download_ticker", lambda *a, **kw: None)
    monkeypatch.setattr(market_access, "download_cpi", lambda *a, **kw: None)


@pytest.fixture
def client(_patch_data_dir):
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


def _parse_ndjson(text: str) -> list[dict]:
    lines = [l.strip() for l in text.strip().split("\n") if l.strip()]
    return [json.loads(line) for line in lines]


def _assert_quality_result_provenance(row: dict) -> None:
    provenance = row["result_provenance"]
    assert set(provenance) == {"schema_version", "result_canonical", "result_sha256"}
    assert provenance["schema_version"] == 1
    content = dict(row)
    del content["result_provenance"]
    assert json.loads(provenance["result_canonical"]) == content
    assert hashlib.sha256(provenance["result_canonical"].encode()).hexdigest() == provenance["result_sha256"]


@pytest.mark.asyncio
async def test_simulate_valid(client):
    payload = {
        "tickers": ["SPY", "GLD", "EFA"],
        "initial_wealth": 100_000,
        "simulation_years": 5,
        "display_years": 5,
        "n_simulations": 50,
        "block_min_months": 6,
        "block_max_months": 24,
        "milestones_equity": [0, 1_000_000_000_000],
        "milestones_withdrawal": [0, 1_000_000_000_000],
        "glide": {
            "start_weights": [
                {"ticker": "SPY", "weight": 0.6},
                {"ticker": "GLD", "weight": 0.2},
                {"ticker": "EFA", "weight": 0.2},
            ],
            "end_weights": [
                {"ticker": "SPY", "weight": 0.6},
                {"ticker": "GLD", "weight": 0.2},
                {"ticker": "EFA", "weight": 0.2},
            ],
            "glide_years": 0,
        },
    }
    resp = await client.post("/api/simulate", json=payload)
    assert resp.status_code == 200
    data = resp.json()
    assert "percentiles" in data
    assert "ruin_rate" in data
    assert "survival" in data
    validated = retirement_routes.SimulationRequest.model_validate(payload)
    assert data["schema_version"] == 6
    assert data["simulation_months"] == 60
    assert data["request_identity"] == validated.model_dump(mode="json", exclude={"request_id"})
    assert all(values[0] == payload["initial_wealth"] for values in data["percentiles"].values())
    assert all(path[0] == payload["initial_wealth"] for path in data["sample_paths"])
    assert len(data["sample_paths"]) <= 32
    assert data["extreme_paths"]["best"][0] == payload["initial_wealth"]
    assert data["extreme_paths"]["worst"][0] == payload["initial_wealth"]
    assert data["vulnerability_progression"] == []
    assert data["vulnerability_score"] is None
    assert data["survival"][0] == 1.0
    assert set(data["milestones"]["equity"]) == {"0", "1000000000000"}
    assert data["milestones"]["equity"]["1000000000000"] == {
        "probability": 0.0,
        "never_pct": 1.0,
        "p90_months": None,
        "p50_months": None,
        "p10_months": None,
    }
    assert set(data["milestones"]["withdrawal"]) == {"0", "1000000000000"}
    assert data["milestones"]["withdrawal"]["1000000000000"] == {
        "probability": 0.0,
        "never_pct": 1.0,
        "portfolio_needed": 360_000_000_000_000.0,
        "p90_months": None,
        "p50_months": None,
        "p10_months": None,
    }


@pytest.mark.asyncio
async def test_simulate_invalid_blocks(client):
    payload = {
        "tickers": ["SPY"],
        "block_min_months": 24,
        "block_max_months": 6,
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
    }
    resp = await client.post("/api/simulate", json=payload)
    assert resp.status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,value",
    [
        ("simulation_years", 0),
        ("simulation_years", 201),
        ("display_years", 0),
        ("n_simulations", 0),
        ("n_simulations", 100_000),
        ("block_min_months", 0),
        ("block_max_months", 200),
        ("initial_wealth", -100.0),
        ("order_cost_pct", 0.5),
        ("withdrawal_multiplier", 0.0),
    ],
)
async def test_simulate_rejects_out_of_bounds_numerics(client, field, value):
    payload = {
        "tickers": ["SPY"],
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
        field: value,
    }
    resp = await client.post("/api/simulate", json=payload)
    assert resp.status_code == 422, f"{field}={value} should be rejected; got {resp.status_code} {resp.text}"


@pytest.mark.parametrize(
    "fields,expected",
    [
        ({}, (40, 40, 42)),
        ({"simulation_years": 20}, (20, 20, 42)),
        ({"simulation_years": 20, "display_years": 10, "seed": None}, (20, 10, None)),
    ],
)
def test_simulate_request_defaults_fit_the_requested_horizon(fields, expected):
    from server.features.retirement.routes import SimulationRequest

    request = SimulationRequest.model_validate(
        {
            "tickers": ["SPY"],
            "glide": {
                "start_weights": [{"ticker": "SPY", "weight": 1.0}],
                "end_weights": [{"ticker": "SPY", "weight": 1.0}],
            },
            **fields,
        }
    )
    assert (request.simulation_years, request.display_years, request.seed) == expected


@pytest.mark.asyncio
async def test_simulate_rejects_display_exceeding_simulation_years(client):
    payload = {
        "tickers": ["SPY"],
        "simulation_years": 5,
        "display_years": 10,
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
    }
    resp = await client.post("/api/simulate", json=payload)
    assert resp.status_code == 422
    assert "display_years" in resp.text


@pytest.mark.asyncio
async def test_simulate_accepts_zero_initial_wealth_and_equal_blocks(client):
    payload = {
        "tickers": ["SPY"],
        "initial_wealth": 0.0,
        "simulation_years": 5,
        "display_years": 5,
        "n_simulations": 50,
        "block_min_months": 6,
        "block_max_months": 6,
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
    }
    resp = await client.post("/api/simulate", json=payload)
    assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_simulate_rejects_too_many_tickers(client):
    payload = {
        "tickers": ["SPY"] * 100,
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
    }
    resp = await client.post("/api/simulate", json=payload)
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_simulate_guyton_klinger_end_to_end(client):
    payload = {
        "tickers": ["SPY", "GLD", "EFA"],
        "initial_wealth": 1_000_000,
        "simulation_years": 10,
        "display_years": 10,
        "n_simulations": 50,
        "glide": {
            "start_weights": [
                {"ticker": "SPY", "weight": 0.6},
                {"ticker": "GLD", "weight": 0.2},
                {"ticker": "EFA", "weight": 0.2},
            ],
            "end_weights": [
                {"ticker": "SPY", "weight": 0.6},
                {"ticker": "GLD", "weight": 0.2},
                {"ticker": "EFA", "weight": 0.2},
            ],
            "glide_years": 0,
        },
        "retirement": {
            "withdrawal_method": "guyton_klinger",
            "monthly_withdrawal": 0,
            "withdrawal_rate": 0.04,
            "start_year": 0,
            "guardrails": {
                "initial_rate": 0.04,
                "upper_guard_pct": 0.20,
                "lower_guard_pct": 0.20,
                "cut_pct": 0.10,
                "raise_pct": 0.10,
                "no_cut_last_years": 0,
            },
        },
    }
    resp = await client.post("/api/simulate", json=payload)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert "percentiles" in data
    retire_phase = next(p for p in data["phases"] if p["name"] == "Retirement")
    assert retire_phase["type"] == "withdrawal"


@pytest.mark.asyncio
async def test_simulate_gk_without_guardrails_rejected(client):
    payload = {
        "tickers": ["SPY"],
        "glide": {
            "start_weights": [{"ticker": "SPY", "weight": 1.0}],
            "end_weights": [{"ticker": "SPY", "weight": 1.0}],
        },
        "retirement": {
            "withdrawal_method": "guyton_klinger",
        },
    }
    resp = await client.post("/api/simulate", json=payload)
    assert resp.status_code == 422
    assert "guyton_klinger" in resp.text.lower()


@pytest.mark.asyncio
async def test_backtest_valid(client):
    payload = {
        "weights": [
            {"ticker": "SPY", "weight": 0.6},
            {"ticker": "GLD", "weight": 0.2},
            {"ticker": "EFA", "weight": 0.2},
        ],
        "initial_amount": 100_000,
        "rebalance": "annual",
    }
    resp = await client.post("/api/backtest", json=payload)
    assert resp.status_code == 200
    messages = _parse_ndjson(resp.text)
    done_msgs = [m for m in messages if m.get("type") == "done"]
    assert len(done_msgs) == 1
    data = done_msgs[0]["data"]
    assert "stats" in data
    assert "dates" in data
    assert "wealth_nominal" in data


@pytest.mark.asyncio
async def test_backtest_invalid_json(client):
    resp = await client.post(
        "/api/backtest",
        content="not json",
        headers={"content-type": "application/json"},
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_optimize_sharpe(client):
    payload = {
        "tickers": ["SPY", "GLD", "EFA"],
        "objective": "sharpe",
        "n_bootstrap": 20,
        "block_min": 6,
        "block_max": 24,
        "initial_amount": 100_000,
    }
    resp = await client.post("/api/optimize", json=payload)
    assert resp.status_code == 200
    messages = _parse_ndjson(resp.text)
    done_msgs = [m for m in messages if m.get("type") == "done"]
    assert len(done_msgs) == 1
    data = done_msgs[0]["data"]
    assert "optimal_weights" in data
    assert data["converged"] > 0


@pytest.mark.asyncio
async def test_optimize_hrp(client):
    payload = {
        "tickers": ["SPY", "GLD", "EFA"],
        "objective": "hrp",
        "initial_amount": 100_000,
    }
    resp = await client.post("/api/optimize", json=payload)
    assert resp.status_code == 200
    messages = _parse_ndjson(resp.text)
    done_msgs = [m for m in messages if m.get("type") == "done"]
    assert len(done_msgs) == 1
    data = done_msgs[0]["data"]
    assert data["converged"] == 1


@pytest.mark.asyncio
async def test_optimize_hrp_streams_undefined_sharpe_as_null(client, temp_data_dir):
    months = np.arange(120, dtype=float)
    signal = 5e-7 * np.sin(2 * np.pi * months / 12)
    common = 7e-11 * np.cos(2 * np.pi * months / 10)
    returns = np.column_stack(
        [
            0.001 + signal + common,
            0.001 - signal + common,
        ]
    )
    dates = pd.date_range("2010-01-31", periods=121, freq="ME")
    for idx, ticker in enumerate(("SPY", "GLD")):
        prices = 100.0 * np.cumprod(np.concatenate([[1.0], 1.0 + returns[:, idx]]))
        target = Path(_ticker_csv_write_path(temp_data_dir, ticker, "yfinance"))
        pd.DataFrame({"Date": dates, "Close": prices, "Adj Close": prices, "Dividends": 0.0}).to_csv(
            target, index=False
        )
        _write_ticker_manifest(str(target), ticker, "yfinance", "1990-01-01", "USD")
    pd.DataFrame({"Date": dates, "CPI": np.full(len(dates), 100.0)}).to_csv(
        Path(temp_data_dir) / "inflation.csv",
        index=False,
    )

    response = await client.post(
        "/api/optimize",
        json={
            "tickers": ["SPY", "GLD"],
            "objective": "hrp",
            "projection_years": 0,
            "compare_spy": False,
            "compare_equal": False,
        },
    )

    assert response.status_code == 200
    messages = _parse_ndjson(response.text)
    assert not [message for message in messages if message.get("type") == "error"]
    done = [message for message in messages if message.get("type") == "done"]
    assert len(done) == 1
    assert done[0]["data"]["portfolio_stats"]["sharpe"] is None


@pytest.mark.asyncio
async def test_optimize_invalid_objective(client):
    payload = {
        "tickers": ["SPY"],
        "objective": "bad_objective",
    }
    resp = await client.post("/api/optimize", json=payload)
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_realestate_investment_mode_end_to_end(client):
    payload = {
        "analysis_currency": "EUR",
        "property_price": 300_000,
        "mortgage": {"type": "annuity", "annual_rate": 0.04, "term_years": 30},
        "monthly_rent": 2000,
        "holding_years": 15,
        "initial_wealth": 200_000,
        "monthly_savings": 2000,
        "usage": "investment",
        "tax_on_sale": {"capital_gains_pct": 0.30, "depreciation_claimed_annual": 0.0},
        "vacancy_rate": 0.05,
        "property_mgmt_pct": 0.08,
        "rental_income_tax": {
            "annual_rate": 0.30,
            "deductible_expenses_pct": 0.20,
        },
    }
    resp = await client.post("/api/realestate", json=payload)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["summary"]["usage"] == "investment"
    assert data["summary"]["total_cost_rent"] is None
    assert data["summary"]["total_rental_income_gross"] is not None
    assert data["summary"]["total_rental_income_tax"] > 0
    first = data["monthly_cashflows"][0]
    for k in ["gross_rent", "effective_rent", "rental_income_tax", "net_rent"]:
        assert k in first
    assert all("vacancy_delta" in entry for entry in data["sensitivity"])


@pytest.mark.asyncio
async def test_realestate_sweep(client):
    payload = {
        "analysis_currency": "EUR",
        "mortgage": {"type": "annuity", "annual_rate": 0.035, "term_years": 30},
        "closing_costs": {},
        "ongoing": {},
        "tax_on_sale": {},
        "monthly_rent": 1500,
        "initial_wealth": 200_000,
        "monthly_savings": 2000,
    }
    resp = await client.post("/api/realestate/sweep", json=payload)
    assert resp.status_code == 200
    data = resp.json()
    assert data["schema_version"] == 1
    assert data["analysis_currency"] == "EUR"


@pytest.fixture
def _patch_cluster_data(temp_data_dir, monkeypatch):
    import os

    import numpy as np
    import pandas as pd

    import server.features.strategy.clustering as clustering

    rng = np.random.default_rng(42)
    dates = pd.date_range("1993-01-31", periods=360, freq="ME")
    cluster_tickers = [entry["ticker"] for entry in clustering.ETF_UNIVERSE["US Large Cap"]]
    for tkr in cluster_tickers:
        rets = rng.normal(0.008, 0.04, 360)
        close = 100 * np.cumprod(1 + rets)
        pd.DataFrame({"Date": dates, "Close": close, "Adj Close": close, "Dividends": 0.0}).to_csv(
            os.path.join(temp_data_dir, f"{tkr}.csv"), index=False
        )

    _publish_strategy_price_artifacts(temp_data_dir, cluster_tickers)

    monkeypatch.setattr(runtime, "get_data_dir", lambda: temp_data_dir)
    monkeypatch.setattr(
        clustering,
        "download_ticker",
        lambda ticker, *a, **kw: _ticker_csv_write_path(temp_data_dir, ticker, kw.get("data_source", "yfinance")),
    )


@pytest.fixture
def cluster_client(_patch_cluster_data):
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_cluster_valid(cluster_client):
    payload = {
        "categories": ["US Large Cap"],
        "min_history_years": 5,
        "n_clusters": 3,
        "stability_bootstrap": 0,
    }
    resp = await cluster_client.post("/api/cluster", json=payload)
    assert resp.status_code == 200
    messages = _parse_ndjson(resp.text)
    assert not [message for message in messages if message.get("type") == "error"]
    done_msgs = [m for m in messages if m.get("type") == "done"]
    assert len(done_msgs) == 1
    data = done_msgs[0]["data"]
    assert "clusters" in data
    assert "n_clusters" in data


@pytest.fixture
def _patch_index(monkeypatch):
    sp500 = [f"SP{i:03d}" for i in range(500)]
    nasdaq100 = [f"NQ{i:03d}" for i in range(100)]
    monkeypatch.setattr(stock_selection_routes, "fetch_sp500", lambda *a, **kw: sp500)
    monkeypatch.setattr(stock_selection_routes, "fetch_nasdaq100", lambda *a, **kw: nasdaq100)

    def provenance(_data_dir, name, tickers):
        payload = _index_cache_payload(name, tickers, datetime.now(timezone.utc).isoformat())
        return {
            key: payload[key]
            for key in (
                "schema_version",
                "index",
                "source",
                "parser_version",
                "fetched_at",
                "cache_ttl_hours",
            )
        } | {
            "status": "observed",
            "membership_count": len(tickers),
            "artifact_sha256": _index_payload_sha256(payload),
        }

    monkeypatch.setattr(
        stock_selection_routes,
        "get_index_provenance",
        provenance,
    )


@pytest.fixture
def index_client(_patch_data_dir, _patch_index):
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_index_constituents_sp500(index_client):
    resp = await index_client.get("/api/index-constituents?index=sp500")
    assert resp.status_code == 200
    data = resp.json()
    assert "tickers" in data
    assert "count" in data
    assert data["count"] == 500
    assert data["provenance"]["status"] == "observed"


@pytest.mark.asyncio
async def test_index_constituents_rejects_undersized_digest_bound_universe(index_client, monkeypatch):
    tickers = ["AAPL"]
    payload = _index_cache_payload("sp500", tickers, datetime.now(timezone.utc).isoformat())
    provenance = {
        key: payload[key]
        for key in (
            "schema_version",
            "index",
            "source",
            "parser_version",
            "fetched_at",
            "cache_ttl_hours",
        )
    } | {
        "status": "observed",
        "membership_count": 1,
        "artifact_sha256": _index_payload_sha256(payload),
    }
    monkeypatch.setattr(stock_selection_routes, "fetch_sp500", lambda *args, **kwargs: tickers)
    monkeypatch.setattr(stock_selection_routes, "get_index_provenance", lambda *args, **kwargs: provenance)

    response = await index_client.get("/api/index-constituents?index=sp500")

    assert response.status_code == 500
    assert response.json()["detail"].startswith("Index fetch failed. Diagnostic ID:")


@pytest.mark.asyncio
async def test_index_constituents_unknown(index_client):
    resp = await index_client.get("/api/index-constituents?index=unknown")
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_fii_managers(client):
    resp = await client.get("/api/fii-managers")
    assert resp.status_code == 200
    data = resp.json()
    assert "managers" in data
    assert data["provenance"]["status"] == "curated_subset"
    assert data["provenance"]["completeness"] == "not_claimed"
    assert data["provenance"]["schema_version"] == 1
    assert data["provenance"]["artifact_version"] == "fii-manager-universe-v1"
    assert data["provenance"]["manager_count"] == len(data["managers"])
    assert data["provenance"]["membership_count"] == sum(len(tickers) for tickers in data["managers"].values())
    assert len(data["provenance"]["artifact_sha256"]) == 64


def _make_synthetic_result(ticker: str) -> QualityResult:
    observed_at = datetime.now(timezone.utc).isoformat()
    is_fii = is_brazilian_fii_candidate(ticker)
    return QualityResult(
        ticker=ticker,
        name=f"Test {ticker}",
        type="fii" if is_fii else "stock",
        currency="BRL" if is_fii else "USD",
        statement_currency="BRL" if is_fii else "USD",
        price=100.0,
        f_score=None if is_fii else 12,
        f_score_max=None if is_fii else 18,
        f_breakdown=(
            None if is_fii else {field.name: int(index < 12) for index, field in enumerate(fields(NonFinancialFScore))}
        ),
        cached_at=observed_at,
        data_provenance={
            "provider": "yfinance",
            "ticker": ticker,
            "denominations": {
                "price_currency": "BRL" if is_fii else "USD",
                "statement_currency": "BRL" if is_fii else "USD",
            },
            **(
                {
                    "asset_identity": {
                        "schema_version": 1,
                        "quote_type": "EQUITY",
                        "sector": "real estate",
                        "industry": "reit—diversified",
                    }
                }
                if is_fii
                else {}
            ),
            "observations": {
                key: {
                    "source": "yfinance",
                    "retrieved_at": observed_at,
                    "as_of": observed_at,
                    "sha256": digest * 64,
                }
                for key, digest in (
                    {"history": "a"}
                    if is_fii
                    else {
                        "history": "a",
                        "financials": "b",
                        "balance_sheet": "c",
                        "cashflow": "d",
                    }
                ).items()
            },
            **(
                {
                    "auxiliary": {
                        "fii_fundamentals": {
                            "source": f"https://www.fundsexplorer.com.br/funds/{ticker.removesuffix('.SA').lower()}",
                            "retrieved_at": observed_at,
                            "attempted_at": observed_at,
                            "source_fetched_at": None,
                            "sha256": None,
                            "status": "unavailable",
                        }
                    }
                }
                if is_fii
                else {}
            ),
        },
    )


def _synthetic_fii_market_params():
    from server.features.stock_selection import stock_screening

    observed_at = datetime.now(timezone.utc).isoformat()

    def observation(source: str, digest: str) -> dict:
        return {
            "status": "observed",
            "source": source,
            "retrieved_at": observed_at,
            "source_fetched_at": observed_at,
            "sha256": digest * 64,
        }

    return stock_screening.FIIMarketParams(
        us_rf=0.04,
        us_erp=0.05,
        erp=0.03,
        perpetual_growth=0.05,
        fetched_at=observed_at,
        provenance={
            "us_rf": observation("synthetic:treasury", "1"),
            "us_erp": observation("synthetic:erp", "2"),
            "erp": observation("synthetic:crp", "3"),
            "selic": {
                "status": "unavailable",
                "source": "synthetic:selic",
                "retrieved_at": observed_at,
                "source_fetched_at": None,
                "sha256": None,
            },
        },
    )


@pytest.fixture
def _patch_screening(monkeypatch):
    from server.features.stock_selection import stock_screening

    monkeypatch.setattr(
        stock_screening.ScreeningEngine,
        "_screen_single",
        lambda self, ticker: _make_synthetic_result(ticker),
    )
    monkeypatch.setattr(
        stock_selection_routes,
        "fetch_fii_market_params",
        lambda *a, **kw: _synthetic_fii_market_params(),
    )


@pytest.fixture
def screen_client(_patch_data_dir, _patch_screening):
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_screen_empty_tickers(screen_client):
    resp = await screen_client.post("/api/screen", json={"tickers": []})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_screen_invalid_json(screen_client):
    resp = await screen_client.post(
        "/api/screen",
        content="not json",
        headers={"content-type": "application/json"},
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_screen_happy_path(screen_client):
    resp = await screen_client.post("/api/screen", json={"tickers": ["AAPL", "MSFT"], "force_refresh": True})
    assert resp.status_code == 200
    data = resp.json()
    assert "results" in data
    assert "meta" in data
    assert len(data["results"]) == 2
    assert data["meta"]["total"] == 2


@pytest.mark.asyncio
async def test_screen_stream_happy_path(screen_client):
    resp = await screen_client.post("/api/screen-stream", json={"tickers": ["AAPL"], "force_refresh": True})
    assert resp.status_code == 200
    messages = _parse_ndjson(resp.text)
    types = [m["type"] for m in messages]
    assert "progress" in types
    assert "result" in types
    assert "done" in types
    result = next(message["data"] for message in messages if message["type"] == "result")
    _assert_quality_result_provenance(result)


@pytest.mark.asyncio
async def test_screen_returns_fii_market_data(screen_client):
    resp = await screen_client.post("/api/screen", json={"tickers": ["HGLG11"], "force_refresh": True})
    assert resp.status_code == 200
    data = resp.json()
    _assert_quality_result_provenance(data["results"][0])
    fmd = data["fii_market_data"]
    assert fmd is not None
    for key in ("us_rf", "selic", "erp", "beta_re", "perpetual_growth", "coe_10y", "coe_5y", "coe_damo"):
        assert key in fmd


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/screen", "/api/screen-stream"])
async def test_screen_endpoints_apply_explicit_fii_beta_to_rows_and_summary(
    screen_client,
    monkeypatch,
    endpoint,
):
    from server.features.stock_selection import stock_screening

    monkeypatch.setattr(
        stock_selection_routes,
        "fetch_fii_market_params",
        lambda *_args, **_kwargs: replace(
            _synthetic_fii_market_params(),
            perpetual_growth=0.03,
        ),
    )

    def screen_fii_with_provider_beta(self, ticker):
        result = _make_synthetic_result(ticker)
        pvs = stock_screening.compute_fii_pvs(
            price=result.price,
            annual_dividend=8.0,
            params=self._fii_params,
            beta=1.5,
            dividend_growth=0.03,
        )
        result.dy_12m = 0.08
        for key, value in pvs.items():
            setattr(result, key, value)
        observed_at = result.cached_at
        result.data_provenance["observations"]["dividends"] = {
            "source": "yfinance",
            "retrieved_at": observed_at,
            "as_of": observed_at,
            "sha256": "e" * 64,
        }
        return result

    monkeypatch.setattr(stock_screening.ScreeningEngine, "_screen_single", screen_fii_with_provider_beta)

    response = await screen_client.post(
        endpoint,
        json={"tickers": ["HGLG11"], "force_refresh": True, "fii_params": {"beta_re": 0.5}},
    )

    assert response.status_code == 200
    if endpoint.endswith("stream"):
        messages = _parse_ndjson(response.text)
        row = next(message["data"] for message in messages if message["type"] == "result")
        summary = next(message["fii_market_data"] for message in messages if message["type"] == "done")
    else:
        payload = response.json()
        row = payload["results"][0]
        summary = payload["fii_market_data"]
    assert row["beta"] == 0.5
    assert row["coe_damo"] == pytest.approx(0.095)
    assert summary["beta_re"] == row["beta"]
    assert summary["coe_damo"] == row["coe_damo"]
    assert summary["provenance"]["beta_re"]["status"] == "user_override"


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/screen", "/api/screen-stream"])
async def test_screen_endpoints_reject_fii_row_from_different_market_identity(
    screen_client,
    monkeypatch,
    endpoint,
):
    from server.features.stock_selection import stock_screening

    class CrossBoundFIIEngine:
        def __init__(self, *args, **kwargs):
            self.params = None

        def requires_fii_params(self, _tickers, *, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return True

        def set_fii_params(self, params):
            self.params = params

        def row(self, ticker):
            alternate = replace(self.params, beta_re=0.7)
            result = _make_synthetic_result(ticker)
            pvs = stock_screening.compute_fii_pvs(
                price=result.price,
                annual_dividend=8.0,
                params=alternate,
                dividend_growth=0.03,
            )
            for key, value in pvs.items():
                setattr(result, key, value)
            result.data_provenance["observations"]["dividends"] = {
                "source": "yfinance",
                "retrieved_at": result.cached_at,
                "as_of": result.cached_at,
                "sha256": "e" * 64,
            }
            result.cache_identity = stock_screening._screening_cache_identity(
                ticker,
                "yfinance",
                sma_periods=None,
                fii_params=alternate,
            )
            return result.to_dict()

        def run(self, tickers, **_kwargs):
            return {
                "results": [self.row(tickers[0])],
                "meta": {"total": 1, "cache_hits": 0, "computed": 1},
            }

        def run_streaming(self, tickers, **_kwargs):
            yield 0, tickers[0], self.row(tickers[0]), False, 1

    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", CrossBoundFIIEngine)

    response = await screen_client.post(
        endpoint,
        json={"tickers": ["HGLG11"], "force_refresh": True, "fii_params": {"beta_re": 0.5}},
    )

    if endpoint.endswith("stream"):
        messages = _parse_ndjson(response.text)
        assert response.status_code == 200
        assert [message["type"] for message in messages] == ["started", "failed"]
        assert isinstance(messages[0]["request_canonical"], str)
        assert "request_canonical" not in messages[1]
        assert messages[1]["request_sha256"] == messages[0]["request_sha256"]
    else:
        assert response.status_code == 500
        assert response.json()["detail"].startswith("Screening failed. Diagnostic ID:")


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["/api/screen", "/api/screen-stream"])
async def test_screen_endpoints_reject_omitted_calculable_fii_value(
    screen_client,
    monkeypatch,
    endpoint,
):
    from server.features.stock_selection import stock_screening

    class OmittedFIIValueEngine:
        def __init__(self, *args, **kwargs):
            self.params = None

        def requires_fii_params(self, _tickers, *, cancel_check=None):
            if cancel_check is not None:
                cancel_check()
            return True

        def set_fii_params(self, params):
            self.params = params

        def row(self, ticker):
            result = _make_synthetic_result(ticker)
            pvs = stock_screening.compute_fii_pvs(
                price=result.price,
                annual_dividend=8.0,
                params=self.params,
                dividend_growth=0.03,
            )
            for key, value in pvs.items():
                setattr(result, key, value)
            result.data_provenance["observations"]["dividends"] = {
                "source": "yfinance",
                "retrieved_at": result.cached_at,
                "as_of": result.cached_at,
                "sha256": "e" * 64,
            }
            result.cache_identity = stock_screening._screening_cache_identity(
                ticker,
                "yfinance",
                sma_periods=None,
                fii_params=self.params,
            )
            for suffix in ("10y", "5y", "damo"):
                setattr(result, f"pv_{suffix}", None)
                setattr(result, f"p_pv_{suffix}", None)
            result.avg_p_pv = None
            result.coe_damo = 0.49
            return result.to_dict()

        def run(self, tickers, **_kwargs):
            return {
                "results": [self.row(tickers[0])],
                "meta": {"total": 1, "cache_hits": 0, "computed": 1},
            }

        def run_streaming(self, tickers, **_kwargs):
            yield 0, tickers[0], self.row(tickers[0]), False, 1

    monkeypatch.setattr(stock_selection_routes, "ScreeningEngine", OmittedFIIValueEngine)

    response = await screen_client.post(
        endpoint,
        json={"tickers": ["HGLG11"], "force_refresh": True, "fii_params": {"beta_re": 0.5}},
    )

    if endpoint.endswith("stream"):
        messages = _parse_ndjson(response.text)
        assert response.status_code == 200
        assert [message["type"] for message in messages] == ["started", "failed"]
        assert isinstance(messages[0]["request_canonical"], str)
        assert "request_canonical" not in messages[1]
        assert messages[1]["request_sha256"] == messages[0]["request_sha256"]
    else:
        assert response.status_code == 500
        assert response.json()["detail"].startswith("Screening failed. Diagnostic ID:")


@pytest.fixture
def _patch_valuation(monkeypatch):
    from server.features.stock_selection import valuation

    def _mock_run(self, cfg, *, cancel_check=None):
        if cancel_check is not None:
            cancel_check()
        observed_at = datetime.now(timezone.utc).isoformat()

        def observation(source: str, digest: str) -> dict:
            return {
                "status": "observed",
                "source": source,
                "retrieved_at": observed_at,
                "source_fetched_at": observed_at,
                "sha256": digest * 64,
            }

        results = []
        for t in cfg.tickers:
            results.append(
                valuation.TickerResult(
                    ticker=t,
                    name=f"Test {t}",
                    type="stock",
                    currency="USD",
                    statement_currency="USD",
                    price=120.0,
                    fair_value=100.0,
                    price_to_fair_value=1.2,
                    signal="overvalued",
                    model="fcfe",
                    beta=1.0,
                    cost_of_equity=0.09,
                    fcfe=7.0,
                    fcfe_growth=0.02,
                    fcfe_shares=1.02,
                    net_income=8.4,
                    fair_value_bear=92.53,
                    pfv_bear=1.297,
                    fair_value_bull=108.54,
                    pfv_bull=1.106,
                    data_provenance={
                        "provider": "yfinance",
                        "ticker": t,
                        "denominations": {
                            "price_currency": "USD",
                            "statement_currency": "USD",
                        },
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
            )
        return {
            "results": results,
            "source_fetched_at": observed_at,
            "algorithm_version": SCREENING_ALGORITHM_VERSION,
            "market_data": {
                "status": "observed",
                "us_risk_free_rate": 0.04,
                "us_erp": 0.05,
                "br_country_risk": 0.0,
                "br_risk_free_rate": None,
                "fetched_at": observed_at,
                "provenance": {
                    "us_risk_free_rate": observation("synthetic:treasury", "1"),
                    "us_erp": observation("synthetic:erp", "2"),
                    "br_country_risk": {
                        "status": "not_required",
                        "source": None,
                        "retrieved_at": None,
                        "source_fetched_at": None,
                        "sha256": None,
                    },
                    "br_risk_free_rate": {
                        "status": "not_required",
                        "source": None,
                        "retrieved_at": None,
                        "source_fetched_at": None,
                        "sha256": None,
                    },
                },
            },
        }

    monkeypatch.setattr(valuation.ValuationEngine, "run", _mock_run)


@pytest.fixture
def valuation_client(_patch_data_dir, _patch_valuation):
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_valuation_invalid_json(valuation_client):
    resp = await valuation_client.post(
        "/api/valuation",
        content="not json",
        headers={"content-type": "application/json"},
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_valuation_happy_path(valuation_client):
    resp = await valuation_client.post("/api/valuation", json={"tickers": ["AAPL", "MSFT"]})
    assert resp.status_code == 200
    data = resp.json()
    assert "results" in data
    assert "market_data" in data
    assert len(data["results"]) == 2


@pytest.mark.asyncio
async def test_valuation_rejects_malformed_market_provenance(valuation_client, monkeypatch):
    from server.features.stock_selection import valuation

    original_run = valuation.ValuationEngine.run

    def malformed_run(self, cfg, *, cancel_check=None):
        result = original_run(self, cfg, cancel_check=cancel_check)
        result["market_data"]["provenance"] = {}
        return result

    monkeypatch.setattr(valuation.ValuationEngine, "run", malformed_run)

    response = await valuation_client.post("/api/valuation", json={"tickers": ["AAPL"]})

    assert response.status_code == 500
    assert response.json()["detail"].startswith("Valuation failed. Diagnostic ID:")


@pytest.mark.asyncio
async def test_valuation_rejects_inconsistent_excess_return_spread(valuation_client, monkeypatch):
    from server.features.stock_selection import valuation

    original_run = valuation.ValuationEngine.run

    def malformed_run(self, cfg, *, cancel_check=None):
        result = original_run(self, cfg, cancel_check=cancel_check)
        row = result["results"][0]
        row.update(
            {
                "type": "financial",
                "model": "excess_return",
                "price": 50.0,
                "fair_value": 50.0,
                "price_to_fair_value": 1.0,
                "signal": "fair",
                "book_value_per_share": 50.0,
                "normalized_roe": 0.09,
                "retention_ratio": 0.5,
                "roe": 0.09,
                "excess_return_spread": 0.91,
                "fcfe": None,
                "fcfe_growth": None,
                "fcfe_shares": None,
                "net_income": None,
                "fair_value_bear": None,
                "pfv_bear": None,
                "fair_value_bull": None,
                "pfv_bull": None,
            }
        )
        return result

    monkeypatch.setattr(valuation.ValuationEngine, "run", malformed_run)

    response = await valuation_client.post("/api/valuation", json={"tickers": ["AAPL"]})

    assert response.status_code == 500
    assert response.json()["detail"].startswith("Valuation failed. Diagnostic ID:")


@pytest.mark.asyncio
async def test_valuation_rejects_rebound_values_with_unbound_cost_of_equity(
    valuation_client,
    monkeypatch,
):
    from server.features.stock_selection import valuation
    from server.stock_selection_contract import published_positive_ratio

    original_run = valuation.ValuationEngine.run

    def unbound_run(self, cfg, *, cancel_check=None):
        result = original_run(self, cfg, cancel_check=cancel_check)
        row = result["results"][0]
        row["cost_of_equity"] = 0.14
        valid, fair, bear, bull = valuation._expected_intrinsic_fair_values(
            row,
            projection_years=cfg.projection_years,
            perpetual_growth_rate=cfg.perpetual_growth_rate,
            br_growth_rate=cfg.br_growth_rate,
            scenarios_enabled=cfg.scenarios_enabled,
        )
        assert valid and fair is not None and bear is not None and bull is not None
        row["fair_value"] = fair
        row["price_to_fair_value"] = published_positive_ratio(row["price"], fair, 3)
        row["signal"] = (
            "undervalued"
            if row["price_to_fair_value"] < cfg.undervalued_threshold
            else "overvalued"
            if row["price_to_fair_value"] > cfg.overvalued_threshold
            else "fair"
        )
        row["fair_value_bear"] = bear
        row["pfv_bear"] = published_positive_ratio(row["price"], bear, 3)
        row["fair_value_bull"] = bull
        row["pfv_bull"] = published_positive_ratio(row["price"], bull, 3)
        return result

    monkeypatch.setattr(valuation.ValuationEngine, "run", unbound_run)

    response = await valuation_client.post("/api/valuation", json={"tickers": ["AAPL"]})

    assert response.status_code == 500
    assert response.json()["detail"].startswith("Valuation failed. Diagnostic ID:")


@pytest.mark.asyncio
async def test_valuation_rejects_injected_success_missing_required_model_inputs(
    valuation_client,
    monkeypatch,
):
    from server.features.stock_selection import valuation

    def incomplete_run(self, cfg, *, cancel_check=None):
        if cancel_check is not None:
            cancel_check()
        observed_at = datetime.now(timezone.utc).isoformat()
        row = valuation.TickerResult(
            ticker=cfg.tickers[0],
            name="Incomplete",
            type="stock",
            currency="USD",
            statement_currency="USD",
            price=100.0,
            fair_value=100.0,
            price_to_fair_value=1.0,
            signal="fair",
            model="fcfe",
            data_provenance={
                "provider": "yfinance",
                "ticker": cfg.tickers[0],
                "denominations": {
                    "price_currency": "USD",
                    "statement_currency": "USD",
                },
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
        return {
            "results": [row],
            "source_fetched_at": observed_at,
            "market_data": {"status": "observed"},
        }

    monkeypatch.setattr(valuation.ValuationEngine, "run", incomplete_run)

    response = await valuation_client.post("/api/valuation", json={"tickers": ["AAPL"]})

    assert response.status_code == 500
    assert response.json()["detail"].startswith("Valuation failed. Diagnostic ID:")


@pytest.mark.asyncio
async def test_realestate_presets_de(client):
    resp = await client.get("/api/realestate/presets/de")
    assert resp.status_code == 200
    data = resp.json()
    assert "mortgage" in data
    assert "closing_costs" in data
    assert "ongoing" in data
    assert data["mortgage"]["type"] == "german_annuitat"


@pytest.mark.asyncio
async def test_realestate_presets_br(client):
    resp = await client.get("/api/realestate/presets/br")
    assert resp.status_code == 200
    data = resp.json()
    assert data["mortgage"]["type"] == "sac"
    assert data["mortgage"]["annual_rate"] >= 0.05


@pytest.mark.asyncio
async def test_realestate_presets_unknown(client):
    resp = await client.get("/api/realestate/presets/xx")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_backtest_mc(client):
    payload = {
        "weights": [
            {"ticker": "SPY", "weight": 0.6},
            {"ticker": "GLD", "weight": 0.2},
            {"ticker": "EFA", "weight": 0.2},
        ],
        "initial_amount": 100_000,
        "rebalance": "annual",
        "monte_carlo": True,
        "n_mc_simulations": 50,
        "mc_simulation_years": 5,
    }
    resp = await client.post("/api/backtest", json=payload)
    assert resp.status_code == 200
    messages = _parse_ndjson(resp.text)
    done_msgs = [m for m in messages if m.get("type") == "done"]
    assert len(done_msgs) == 1
    data = done_msgs[0]["data"]
    assert "stats" in data
    assert "projection" in data or "mc_projection" in data or "wealth_nominal" in data


@pytest.mark.asyncio
async def test_realestate_german_annuitat(client):
    payload = {
        "analysis_currency": "EUR",
        "property_price": 500_000,
        "mortgage": {
            "type": "german_annuitat",
            "annual_rate": 0.035,
            "term_years": 15,
            "down_payment_pct": 0.20,
            "initial_tilgung_pct": 0.02,
        },
        "closing_costs": {
            "transfer_tax_pct": 0.06,
            "notary_pct": 0.015,
            "broker_pct": 0.0357,
        },
        "ongoing": {},
        "tax_on_sale": {},
        "monthly_rent": 1500,
        "holding_years": 20,
        "initial_wealth": 200_000,
        "monthly_savings": 2000,
        "country": "de",
    }
    resp = await client.post("/api/realestate", json=payload)
    assert resp.status_code == 200
    data = resp.json()
    assert "buy_path" in data
    assert "rent_path" in data
    assert "summary" in data
    assert "mortgage_schedule_summary" in data
    assert data["mortgage_schedule_summary"]["type"] == "german_annuitat"
