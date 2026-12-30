import json
import os
from dataclasses import fields
from datetime import datetime, timedelta, timezone

import pytest
from httpx import ASGITransport, AsyncClient

from server.api import app
from server.features.stock_selection import routes as stock_selection_routes
from server.features.stock_selection.stock_screening import NonFinancialFScore, QualityResult
from server.platform import runtime
from server.platform.market_data import access as market_access
from server.plugins import market as market_plugins
from server.stock_selection_contract import SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION
from tests.market_fixture import MarketFixture


def _parse_ndjson(text: str) -> list[dict]:
    lines = [l.strip() for l in text.strip().split("\n") if l.strip()]
    return [json.loads(line) for line in lines]


@pytest.fixture
def _patch_sharadar_data_dir(temp_data_dir, monkeypatch):
    monkeypatch.setattr(runtime, "get_data_dir", lambda: temp_data_dir)
    monkeypatch.setattr(market_access, "download_ticker", lambda *a, **kw: None)
    monkeypatch.setattr(market_access, "download_cpi", lambda *a, **kw: None)
    provider = MarketFixture().provider()
    monkeypatch.setattr(market_plugins, "market_provider", lambda *_args, **_kwargs: provider)

    from server.platform.market_data.downloads import _write_ticker_manifest

    for ticker in ("SPY", "GLD", "EFA"):
        csv_path = os.path.join(temp_data_dir, f"{ticker}.csv")
        _write_ticker_manifest(csv_path, ticker, "sharadar", "1990-01-01", "USD", provider.provider_plugin)


@pytest.fixture
def sharadar_client(_patch_sharadar_data_dir):
    transport = ASGITransport(app=app)
    return AsyncClient(transport=transport, base_url="http://test")


class TestSimulateSharadar:
    @pytest.mark.asyncio
    async def test_simulate_sharadar_200(self, sharadar_client):
        payload = {
            "tickers": ["SPY", "GLD", "EFA"],
            "initial_wealth": 100_000,
            "simulation_years": 5,
            "display_years": 5,
            "n_simulations": 50,
            "block_min_months": 6,
            "block_max_months": 24,
            "data_source": "sharadar",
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
        resp = await sharadar_client.post("/api/simulate", json=payload)
        assert resp.status_code == 200
        data = resp.json()
        assert "percentiles" in data
        assert "ruin_rate" in data
        assert "survival" in data


class TestBacktestSharadar:
    @pytest.mark.asyncio
    async def test_backtest_sharadar_streaming(self, sharadar_client):
        payload = {
            "weights": [
                {"ticker": "SPY", "weight": 0.6},
                {"ticker": "GLD", "weight": 0.2},
                {"ticker": "EFA", "weight": 0.2},
            ],
            "initial_amount": 100_000,
            "rebalance": "annual",
            "data_source": "sharadar",
        }
        resp = await sharadar_client.post("/api/backtest", json=payload)
        assert resp.status_code == 200
        messages = _parse_ndjson(resp.text)
        done_msgs = [m for m in messages if m.get("type") == "done"]
        assert len(done_msgs) == 1
        data = done_msgs[0]["data"]
        assert "stats" in data
        assert "dates" in data
        assert "wealth_nominal" in data


class TestOptimizeSharadar:
    @pytest.mark.asyncio
    async def test_optimize_sharadar_sharpe(self, sharadar_client):
        payload = {
            "tickers": ["SPY", "GLD", "EFA"],
            "objective": "sharpe",
            "n_bootstrap": 20,
            "block_min": 6,
            "block_max": 24,
            "initial_amount": 100_000,
            "data_source": "sharadar",
        }
        resp = await sharadar_client.post("/api/optimize", json=payload)
        assert resp.status_code == 200
        messages = _parse_ndjson(resp.text)
        done_msgs = [m for m in messages if m.get("type") == "done"]
        assert len(done_msgs) == 1
        data = done_msgs[0]["data"]
        assert "optimal_weights" in data
        assert data["converged"] > 0

    @pytest.mark.asyncio
    async def test_optimize_sharadar_hrp(self, sharadar_client):
        payload = {
            "tickers": ["SPY", "GLD", "EFA"],
            "objective": "hrp",
            "initial_amount": 100_000,
            "data_source": "sharadar",
        }
        resp = await sharadar_client.post("/api/optimize", json=payload)
        assert resp.status_code == 200
        messages = _parse_ndjson(resp.text)
        done_msgs = [m for m in messages if m.get("type") == "done"]
        assert len(done_msgs) == 1
        data = done_msgs[0]["data"]
        assert data["converged"] == 1


def _make_synthetic_result(ticker: str) -> QualityResult:
    observed_at = datetime.now(timezone.utc).isoformat()
    current_start = (datetime.fromisoformat(observed_at).date() - timedelta(days=14)).isoformat()
    current_history_key = 'history:{"auto_adjust":false,"period":"5d","timeout":10}'
    metadata_identity = {"provider": "sharadar", "table": "TICKERS", "ticker": ticker}
    sf1_identity = {
        "provider": "sharadar",
        "table": "SF1",
        "ticker": ticker,
        "dimension": "MRY",
    }
    price_identity = {
        "provider": "sharadar",
        "table": "SEP",
        "ticker": ticker,
        "start": current_start,
    }
    return QualityResult(
        ticker=ticker,
        name=f"Test {ticker}",
        type="stock",
        currency="USD",
        statement_currency="USD",
        price=100.0,
        f_score=12,
        f_score_max=18,
        f_breakdown={field.name: int(index < 12) for index, field in enumerate(fields(NonFinancialFScore))},
        cached_at=observed_at,
        data_provenance={
            "provider": "sharadar",
            "ticker": ticker,
            "denominations": {
                "price_currency": "USD",
                "statement_currency": "USD",
            },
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
                for key, digest in {
                    current_history_key: "a",
                    "financials": "c",
                    "balance_sheet": "d",
                    "cashflow": "e",
                }.items()
            },
            "source_observations": [
                {
                    "source": "SHARADAR/TICKERS",
                    "identity": metadata_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "b" * 64,
                },
                {
                    "source": "SHARADAR/SF1",
                    "identity": sf1_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "c" * 64,
                },
                {
                    "source": "SHARADAR/SEP",
                    "identity": price_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "d" * 64,
                },
            ],
        },
    )


class TestScreenSharadar:
    @pytest.fixture
    def _patch_screening(self, monkeypatch):
        from server.features.stock_selection import stock_screening

        monkeypatch.setattr(
            stock_screening.ScreeningEngine,
            "_screen_single",
            lambda self, ticker: _make_synthetic_result(ticker),
        )
        monkeypatch.setattr(
            stock_selection_routes,
            "fetch_fii_market_params",
            lambda *a, **kw: stock_screening.FIIMarketParams(),
        )

    @pytest.fixture
    def screen_client(self, _patch_sharadar_data_dir, _patch_screening):
        transport = ASGITransport(app=app)
        return AsyncClient(transport=transport, base_url="http://test")

    @pytest.mark.asyncio
    async def test_screen_sharadar(self, screen_client):
        resp = await screen_client.post(
            "/api/screen",
            json={
                "tickers": ["AAPL", "MSFT"],
                "force_refresh": True,
                "data_source": "sharadar",
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert "results" in data
        assert "meta" in data
        assert len(data["results"]) == 2
        assert data["meta"]["total"] == 2

    @pytest.mark.asyncio
    async def test_screen_stream_sharadar(self, screen_client):
        resp = await screen_client.post(
            "/api/screen-stream",
            json={
                "tickers": ["AAPL"],
                "force_refresh": True,
                "data_source": "sharadar",
            },
        )
        assert resp.status_code == 200
        messages = _parse_ndjson(resp.text)
        types = [m["type"] for m in messages]
        assert "progress" in types
        assert "result" in types
        assert "done" in types


class TestDataRangeSharadar:
    @pytest.mark.asyncio
    async def test_data_range_sharadar(self, sharadar_client):
        resp = await sharadar_client.get("/api/data-range?tickers=SPY,GLD,EFA&data_source=sharadar")
        assert resp.status_code == 200
        data = resp.json()
        assert "start_year" in data
        assert "end_year" in data
        assert "months" in data
        assert data["months"] > 0

    @pytest.mark.asyncio
    async def test_data_range_sharadar_empty(self, sharadar_client):
        resp = await sharadar_client.get("/api/data-range?tickers=&data_source=sharadar")
        assert resp.status_code == 400
