import os
import sys

import numpy as np
import pandas as pd
import pytest

from server.features.retirement.engine import (
    GlidePathConfig,
    GoalRetirement,
    GoalSavings,
    SimulationConfig,
    TaxConfig,
    TickerWeight,
)
from server.features.retirement.realestate import (
    ClosingCosts,
    MortgageConfig,
    OngoingCosts,
    RealEstateConfig,
    RealEstateEngine,
    TaxOnSale,
)
from server.platform.market_data.downloads import _write_ticker_manifest
from tests.market_fixture import MarketFixture, fiscal_year_end, fund_meta, stock_meta


@pytest.fixture(autouse=True)
def _private_plugin_registry(tmp_path_factory, monkeypatch):
    monkeypatch.setenv("MERIDIAN_PLUGIN_REGISTRY", str(tmp_path_factory.mktemp("plugin-home") / "registry.json"))


@pytest.fixture(autouse=True)
def _clear_shared_yahoo_observations():
    screening = sys.modules.get("server.features.stock_selection.stock_screening")
    if screening is not None:
        screening._yahoo_observations.clear()


def _make_sf1_rows():
    return [
        {
            "reportperiod": fiscal_year_end(),
            "calendardate": fiscal_year_end(),
            "datekey": fiscal_year_end(),
            "revenue": 1_200_000_000,
            "netinc": 120_000_000,
            "netinccmn": 120_000_000,
            "gp": 500_000_000,
            "opinc": 240_000_000,
            "ebitda": 294_000_000,
            "ebit": 240_000_000,
            "eps": 5.0,
            "epsdil": 4.8,
            "shareswa": 25_000_000,
            "shareswadil": 26_000_000,
            "taxexp": 36_000_000,
            "ebt": 228_000_000,
            "assets": 2_000_000_000,
            "equity": 900_000_000,
            "debt": 460_000_000,
            "debtnc": 360_000_000,
            "assetsc": 640_000_000,
            "liabilitiesc": 280_000_000,
            "cashneq": 170_000_000,
            "sharesbas": 25_000_000,
            "investmentsc": 30_000_000,
            "goodwill": 100_000_000,
            "intangibles": 50_000_000,
            "ncfo": 270_000_000,
            "capex": -90_000_000,
            "fcf": 180_000_000,
            "depamor": 54_000_000,
            "ncfdiv": -50_000_000,
            "ncfdebt": 20_000_000,
            "ncfcommon": -15_000_000,
            "price": 120.0,
        },
        {
            "reportperiod": fiscal_year_end(1),
            "calendardate": fiscal_year_end(1),
            "datekey": fiscal_year_end(1),
            "revenue": 1_100_000_000,
            "netinc": 110_000_000,
            "netinccmn": 110_000_000,
            "gp": 450_000_000,
            "opinc": 220_000_000,
            "ebitda": 272_000_000,
            "ebit": 220_000_000,
            "eps": 4.6,
            "epsdil": 4.4,
            "shareswa": 25_000_000,
            "shareswadil": 26_000_000,
            "taxexp": 33_000_000,
            "ebt": 209_000_000,
            "assets": 2_000_000_000,
            "equity": 850_000_000,
            "debt": 480_000_000,
            "debtnc": 380_000_000,
            "assetsc": 620_000_000,
            "liabilitiesc": 290_000_000,
            "cashneq": 160_000_000,
            "sharesbas": 25_000_000,
            "investmentsc": 25_000_000,
            "goodwill": 100_000_000,
            "intangibles": 50_000_000,
            "ncfo": 260_000_000,
            "capex": -85_000_000,
            "fcf": 175_000_000,
            "depamor": 52_000_000,
            "ncfdiv": -55_000_000,
            "ncfdebt": 15_000_000,
            "ncfcommon": -10_000_000,
            "price": 110.0,
        },
        {
            "reportperiod": fiscal_year_end(2),
            "calendardate": fiscal_year_end(2),
            "datekey": fiscal_year_end(2),
            "revenue": 1_000_000_000,
            "netinc": 100_000_000,
            "netinccmn": 100_000_000,
            "gp": 400_000_000,
            "opinc": 200_000_000,
            "ebitda": 250_000_000,
            "ebit": 200_000_000,
            "eps": 4.2,
            "epsdil": 4.0,
            "shareswa": 25_000_000,
            "shareswadil": 26_000_000,
            "taxexp": 30_000_000,
            "ebt": 190_000_000,
            "assets": 2_000_000_000,
            "equity": 800_000_000,
            "debt": 500_000_000,
            "debtnc": 400_000_000,
            "assetsc": 600_000_000,
            "liabilitiesc": 300_000_000,
            "cashneq": 150_000_000,
            "sharesbas": 25_000_000,
            "investmentsc": 20_000_000,
            "goodwill": 100_000_000,
            "intangibles": 50_000_000,
            "ncfo": 250_000_000,
            "capex": -80_000_000,
            "fcf": 170_000_000,
            "depamor": 50_000_000,
            "ncfdiv": -60_000_000,
            "ncfdebt": 10_000_000,
            "ncfcommon": -5_000_000,
            "price": 100.0,
        },
    ]


@pytest.fixture
def sharadar_sf1_rows():
    return _make_sf1_rows()


def scaled_sf1_rows(ticker: str) -> list[dict]:
    scale = 1 + (sum(map(ord, ticker)) % 7) / 10
    return [
        {
            "ticker": ticker,
            "dimension": "MRY",
            **{
                key: value * scale if isinstance(value, (int, float)) and key != "price" else value
                for key, value in row.items()
            },
        }
        for row in _make_sf1_rows()
    ]


def synthetic_market(tickers, **options) -> MarketFixture:
    names = set(tickers)
    return MarketFixture(
        sf1={ticker: scaled_sf1_rows(ticker) for ticker in names},
        meta={**{ticker: stock_meta(ticker) for ticker in names}, "SPY": fund_meta("SPY")},
        beta={ticker: 0.8 + (sum(map(ord, ticker)) % 5) / 10 for ticker in names},
        **options,
    )


@pytest.fixture
def market_fixture():
    return synthetic_market


@pytest.fixture
def sharadar_provider_mock(sharadar_sf1_rows):
    fixture = MarketFixture(
        sf1={"TESTCO": [{"ticker": "TESTCO", "dimension": "MRY", **row} for row in sharadar_sf1_rows]},
        meta={"TESTCO": stock_meta("TESTCO", name="Test Company Inc")},
    )
    return fixture.provider()


@pytest.fixture
def sharadar_ticker_data(sharadar_provider_mock):
    from server.features.stock_selection.stock_screening import TickerData

    return TickerData("TESTCO", source="sharadar", provider=sharadar_provider_mock)


@pytest.fixture
def yfinance_equivalent_dfs(sharadar_sf1_rows):
    rows = sharadar_sf1_rows
    dates = [pd.Timestamp(r["calendardate"]) for r in rows]

    financials = pd.DataFrame(
        {
            d: {
                "Total Revenue": float(r["revenue"]),
                "Net Income": float(r["netinc"]),
                "Net Income Common Stockholders": float(r["netinccmn"]),
                "Gross Profit": float(r["gp"]),
                "Operating Income": float(r["opinc"]),
                "EBITDA": float(r["ebitda"]),
                "EBIT": float(r["ebit"]),
                "Basic EPS": float(r["eps"]),
                "Diluted EPS": float(r["epsdil"]),
                "Basic Average Shares": float(r["shareswa"]),
                "Diluted Average Shares": float(r["shareswadil"]),
                "Tax Provision": float(r["taxexp"]),
                "Pretax Income": float(r["ebt"]),
            }
            for d, r in zip(dates, rows)
        }
    )

    balance_sheet = pd.DataFrame(
        {
            d: {
                "Total Assets": float(r["assets"]),
                "Stockholders Equity": float(r["equity"]),
                "Total Debt": float(r["debt"]),
                "Long Term Debt": float(r["debtnc"]),
                "Current Assets": float(r["assetsc"]),
                "Current Liabilities": float(r["liabilitiesc"]),
                "Cash And Cash Equivalents": float(r["cashneq"]),
                "Cash Cash Equivalents And Short Term Investments": float(r["cashneq"]),
                "Ordinary Shares Number": float(r["sharesbas"]),
                "Other Short Term Investments": float(r["investmentsc"]),
                "Goodwill": float(r["goodwill"]),
                "Intangible Assets": float(r["intangibles"]),
            }
            for d, r in zip(dates, rows)
        }
    )

    cashflow = pd.DataFrame(
        {
            d: {
                "Operating Cash Flow": float(r["ncfo"]),
                "Total Cash From Operating Activities": float(r["ncfo"]),
                "Capital Expenditure": float(r["capex"]),
                "Free Cash Flow": float(r["fcf"]),
                "Depreciation And Amortization": float(r["depamor"]),
                "Depreciation Amortization Depletion": float(r["depamor"]),
                "Cash Dividends Paid": float(r["ncfdiv"]),
                "Net Debt Issuance": float(r["ncfdebt"]),
            }
            for d, r in zip(dates, rows)
        }
    )

    return financials, balance_sheet, cashflow


@pytest.fixture
def sharadar_temp_data_dir(tmp_path):
    rng = np.random.default_rng(seed=42)
    n = 360
    dates = pd.date_range("1993-01-31", periods=n, freq="ME")

    sharadar_dir = os.path.join(str(tmp_path), "cache", "sharadar")
    os.makedirs(sharadar_dir, exist_ok=True)

    for tkr, mu, sig in [
        ("SPY", 0.10 / 12, 0.18 / np.sqrt(12)),
        ("GLD", 0.04 / 12, 0.14 / np.sqrt(12)),
        ("EFA", 0.07 / 12, 0.16 / np.sqrt(12)),
    ]:
        rets = rng.normal(mu, sig, n)
        close = 100 * np.cumprod(1 + rets)
        div_spread = rng.normal(0.0015, 0.0003, n)
        adj_close = 100 * np.cumprod(1 + rets + np.maximum(div_spread, 0))
        ticker_path = os.path.join(sharadar_dir, f"{tkr}.csv")
        pd.DataFrame(
            {
                "Date": dates,
                "Open": close * 0.99,
                "High": close * 1.01,
                "Low": close * 0.98,
                "Close": close,
                "Adj Close": adj_close,
                "Volume": np.full(n, 50_000_000),
            }
        ).to_csv(ticker_path, index=False)
        _write_ticker_manifest(ticker_path, tkr, "sharadar", "1990-01-01", "USD")

    inf_dir = os.path.join(str(tmp_path), "cache", "inflation")
    os.makedirs(inf_dir, exist_ok=True)
    cpi_vals = 100 * np.cumprod(1 + rng.normal(0.025 / 12, 0.002, n))
    pd.DataFrame({"Date": dates, "CPI": cpi_vals}).to_csv(os.path.join(inf_dir, "inflation.csv"), index=False)
    return str(tmp_path)


@pytest.fixture
def rng():
    return np.random.default_rng(seed=42)


@pytest.fixture
def synthetic_returns():
    rng = np.random.default_rng(seed=42)
    n_months = 120
    means = np.array([0.008, 0.005, 0.006])
    vols = np.array([0.04, 0.035, 0.045])
    data = rng.normal(means, vols, size=(n_months, 3))
    dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
    return pd.DataFrame(data, index=dates, columns=["SPY", "GLD", "EFA"])


@pytest.fixture
def synthetic_cpi():
    rng = np.random.default_rng(seed=42)
    n_months = 120
    data = rng.normal(0.002, 0.001, size=n_months)
    dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
    return pd.Series(data, index=dates, name="CPI")


@pytest.fixture
def default_sim_config():
    return SimulationConfig(
        initial_wealth=600_000.0,
        simulation_years=10,
        display_years=10,
        n_simulations=100,
        block_min_months=6,
        block_max_months=24,
        glide=GlidePathConfig(
            start_weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            end_weights=[
                TickerWeight("SPY", 0.4),
                TickerWeight("GLD", 0.3),
                TickerWeight("EFA", 0.3),
            ],
            glide_years=5,
        ),
        savings=GoalSavings(monthly_contribution=1500.0, start_year=0.0),
        retirement=GoalRetirement(
            withdrawal_method="fixed_real",
            monthly_withdrawal=3000.0,
            withdrawal_rate=0.04,
            start_year=5.0,
        ),
        tax=TaxConfig(),
        milestones_equity=[500_000, 1_000_000],
        milestones_withdrawal=[3000, 5000],
    )


@pytest.fixture
def default_re_config():
    return RealEstateConfig(
        property_price=500_000.0,
        mortgage=MortgageConfig(
            type="german_annuitat",
            annual_rate=0.035,
            term_years=15,
            down_payment_pct=0.20,
            initial_tilgung_pct=0.02,
            sondertilgung_annual=0.0,
        ),
        closing_costs=ClosingCosts(
            transfer_tax_pct=0.06,
            notary_pct=0.015,
            broker_pct=0.0357,
        ),
        ongoing=OngoingCosts(
            property_tax_annual_pct=0.002,
            insurance_annual=600.0,
            maintenance_pct=0.01,
            hoa_monthly=250.0,
        ),
        tax_on_sale=TaxOnSale(
            capital_gains_pct=0.0,
            holding_period_exempt_years=10,
            mortgage_interest_deductible=False,
            selling_cost_pct=0.02,
        ),
        monthly_rent=1500.0,
        rent_growth_annual_pct=0.02,
        investment_return_annual=0.07,
        inflation_rate=0.02,
        appreciation_mode="inflation",
        fixed_appreciation_rate=0.0,
        holding_years=30,
        initial_wealth=600_000.0,
        monthly_savings=2000.0,
        country="de",
    )


@pytest.fixture
def re_engine():
    return RealEstateEngine()


@pytest.fixture
def backtest_data():
    rng = np.random.default_rng(seed=42)
    n_months = 120
    dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")

    price_means = np.array([0.007, 0.004, 0.005])
    price_vols = np.array([0.04, 0.035, 0.045])
    price_rets = rng.normal(price_means, price_vols, size=(n_months, 3))

    div_spread = rng.normal(0.0015, 0.0003, size=(n_months, 3))
    div_spread = np.maximum(div_spread, 0)
    total_rets = price_rets + div_spread

    tickers = ["SPY", "GLD", "EFA"]
    total_df = pd.DataFrame(total_rets, index=dates, columns=tickers)
    price_df = pd.DataFrame(price_rets, index=dates, columns=tickers)

    cpi = pd.Series(rng.normal(0.002, 0.001, size=n_months), index=dates, name="CPI")
    return total_df, price_df, cpi


@pytest.fixture
def clustered_returns():
    rng = np.random.default_rng(seed=42)
    n_months = 120
    dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")

    tickers = []
    data = np.zeros((n_months, 15))

    for cluster_id in range(3):
        factor = rng.normal(0.005 + cluster_id * 0.002, 0.03, size=n_months)
        for j in range(5):
            col_idx = cluster_id * 5 + j
            idio = rng.normal(0, 0.01, size=n_months)
            data[:, col_idx] = 0.9 * factor + 0.1 * idio
            tickers.append(f"C{cluster_id}_{j}")

    return pd.DataFrame(data, index=dates, columns=tickers)


@pytest.fixture
def temp_data_dir(tmp_path):
    rng = np.random.default_rng(seed=42)
    n = 360
    dates = pd.date_range("1993-01-31", periods=n, freq="ME")

    for tkr, mu, sig in [
        ("SPY", 0.10 / 12, 0.18 / np.sqrt(12)),
        ("GLD", 0.04 / 12, 0.14 / np.sqrt(12)),
        ("EFA", 0.07 / 12, 0.16 / np.sqrt(12)),
    ]:
        rets = rng.normal(mu, sig, n)
        close = 100 * np.cumprod(1 + rets)
        div_spread = rng.normal(0.0015, 0.0003, n)
        adj_close = 100 * np.cumprod(1 + rets + np.maximum(div_spread, 0))
        ticker_path = os.path.join(str(tmp_path), f"{tkr}.csv")
        pd.DataFrame(
            {
                "Date": dates,
                "Close": close,
                "Adj Close": adj_close,
                "Dividends": np.r_[100.0, close[:-1]] * np.maximum(div_spread, 0),
            }
        ).to_csv(ticker_path, index=False)
        _write_ticker_manifest(ticker_path, tkr, "yfinance", "1990-01-01", "USD")

    cpi_vals = 100 * np.cumprod(1 + rng.normal(0.025 / 12, 0.002, n))
    pd.DataFrame({"Date": dates, "CPI": cpi_vals}).to_csv(os.path.join(str(tmp_path), "inflation.csv"), index=False)
    return str(tmp_path)
