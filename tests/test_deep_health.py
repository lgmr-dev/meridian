import subprocess
import sys
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from server.api import app
from server.platform import status_routes

EXPECTED_DEEP_HEALTH_MODULES = [
    "numpy",
    "scipy.optimize",
    "scipy.cluster.hierarchy",
    "pandas",
    "openpyxl",
    "yfinance",
    "bs4",
]
ROOT = Path(__file__).resolve().parents[1]


def test_api_startup_defers_route_specific_native_stacks():
    probe = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys; import server.api; "
                "blocked = {'lxml', 'numpy', 'pandas', 'scipy', 'sqlite3', 'yaml', 'yfinance'}; "
                "loaded = sorted(name for name in sys.modules "
                "if name.split('.', 1)[0] in blocked); "
                "assert not loaded, 'eager native analytics imports: ' + ', '.join(loaded)"
            ),
        ],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
        timeout=30,
    )

    assert probe.returncode == 0, probe.stderr or probe.stdout


ENGINE_MODULES = (
    "server.features.retirement.engine",
    "server.features.retirement.realestate",
    "server.features.strategy.backtest",
    "server.features.strategy.optimizer",
    "server.features.strategy.clustering",
    "server.features.strategy.returns",
    "server.features.strategy.etf_trading_activity",
    "server.features.stock_selection.stock_screening",
    "server.features.stock_selection.valuation",
    "server.features.stock_selection.index_constituents",
    "server.features.stock_selection.financial_periods",
    "server.features.budget.catalog",
    "server.features.budget.deletion",
    "server.features.budget.promotion",
    "server.platform.market_data.fx_history",
    "server.platform.market_data.hicp_history",
    "server.platform.market_data.downloads",
)


def test_only_the_api_import_makes_new_files_private():
    probe = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import importlib, os; os.umask(0o022); "
                f"[importlib.import_module(name) for name in {ENGINE_MODULES!r}]; "
                "engine_mask = os.umask(0o022); "
                "import server.api; api_mask = os.umask(0o022); "
                "print(oct(engine_mask), oct(api_mask))"
            ),
        ],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
        timeout=120,
    )

    assert probe.returncode == 0, probe.stderr or probe.stdout
    assert probe.stdout.split() == ["0o22", "0o77"]


@pytest.fixture
async def client():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as test_client:
        yield test_client


@pytest.mark.asyncio
async def test_deep_health_verifies_frozen_scientific_stack(client):
    resp = await client.get("/health/deep")

    assert resp.status_code == 200
    assert resp.json() == {
        "status": "healthy",
        "modules": EXPECTED_DEEP_HEALTH_MODULES,
    }


@pytest.mark.asyncio
async def test_deep_health_reports_failing_module(client, monkeypatch):
    def fail_probe() -> None:
        raise ImportError("missing bundled module")

    monkeypatch.setattr(status_routes, "_DEEP_HEALTH_CHECKS", (("example.missing", fail_probe),))

    resp = await client.get("/health/deep")

    assert resp.status_code == 503
    assert resp.json() == {
        "status": "unhealthy",
        "module": "example.missing",
        "error": "ImportError: missing bundled module",
        "verified": [],
    }
