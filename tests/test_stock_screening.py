import copy
import hashlib
import itertools
import json
import threading
from collections import Counter
from dataclasses import fields
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, PropertyMock, patch

import numpy as np
import pandas as pd
import pytest

import server.features.stock_selection.stock_screening as stock_screening
from server.features.stock_selection.stock_screening import (
    FIIMarketParams,
    FinancialFScore,
    NonFinancialFScore,
    QualityResult,
    ScreeningDataUnavailable,
    ScreeningEngine,
    TickerData,
    _get_eps_momentum,
    _get_ffo_momentum,
    _get_price_momentum,
    _normalize_unique_tickers,
    _read_cache,
    _screening_cache_identity,
    _write_cache,
    compute_composite_score,
    compute_fii_pvs,
    compute_fscore_financial,
    compute_fscore_nonfinancial,
    compute_fscore_sma,
    compute_momentum_score,
    compute_quality_metrics,
    validate_quality_result_dict,
)
from server.features.stock_selection.valuation import (
    MarketData,
    SourcedFloat,
    ValuationConfig,
    ValuationEngine,
    is_brazilian_fii_candidate,
)
from server.stock_selection_contract import (
    SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
    StockSelectionAbandoned,
    published_finite_value,
    published_positive_average,
    published_positive_ratio,
    published_positive_value,
    published_valuation_cost_of_equity,
    yfinance_provider_ticker,
)
from tests.market_fixture import FII_BINDING, fiscal_year_end, fund_answer, fund_fixture


def test_published_positive_ratio_uses_the_cross_runtime_half_up_rule():
    assert published_positive_ratio(10_005, 10_000, 3) == 1.001
    assert published_positive_ratio(100_005, 100_000, 4) == 1.0001
    assert published_positive_ratio(16.99, 20.00, 3) == 0.850
    assert published_positive_ratio(1.03, 1.60, 4) == 0.6438


def test_published_positive_value_uses_the_cross_runtime_half_up_rule():
    assert published_positive_value(2.625, 2) == 2.63
    assert published_positive_value(2.675, 2) == 2.68
    assert published_positive_value(1.005, 2) == 1.01
    assert published_positive_value(0.004, 2) is None
    assert published_positive_value(0.005, 2) == 0.01


def test_published_finite_value_and_average_use_exact_cross_runtime_rounding():
    assert published_finite_value(-1.23455, 4) == -1.2346
    assert published_finite_value(0.00005, 4) == 0.0001
    assert published_positive_average([0.8, 0.8039], 4) == 0.802
    assert published_positive_average([0.8, 0.8001, 0.8001], 4) == 0.8001
    assert published_valuation_cost_of_equity(1, "AAPL", 0.04, 0.05, 0.03) == 0.09
    assert published_valuation_cost_of_equity(1, "AAPL", 0.04, 0.01005, 0.03) == 0.0501
    assert published_valuation_cost_of_equity(1, "PETR4.SA", 0.04, 0.05, 0.03) == 0.12


@pytest.mark.parametrize(
    "canonical, provider",
    [
        ("BRK.B", "BRK-B"),
        ("VOD.L", "VOD.L"),
        ("PETR4.SA", "PETR4.SA"),
    ],
)
def test_yfinance_provider_identity_distinguishes_share_classes_from_exchange_suffixes(canonical, provider):
    assert yfinance_provider_ticker(canonical) == provider


def _make_income_stmt(
    ni: list[float],
    revenue: list[float],
    gross_profit: list[float],
    operating_income: list[float] | None = None,
    diluted_shares: list[float] | None = None,
    basic_shares: list[float] | None = None,
    basic_eps: list[float] | None = None,
    diluted_eps: list[float] | None = None,
    ebitda: list[float] | None = None,
    ni_common: list[float] | None = None,
) -> pd.DataFrame:
    n = len(ni)
    dates = pd.date_range(end=fiscal_year_end(), periods=n, freq="YE")[::-1]
    data = {
        "Net Income": ni,
        "Total Revenue": revenue,
        "Gross Profit": gross_profit,
    }
    data["Net Income Common Stockholders"] = ni_common if ni_common is not None else ni
    if operating_income is not None:
        data["Operating Income"] = operating_income
    if diluted_shares is not None:
        data["Diluted Average Shares"] = diluted_shares
    if basic_shares is not None:
        data["Basic Average Shares"] = basic_shares
    if basic_eps is not None:
        data["Basic EPS"] = basic_eps
    if diluted_eps is not None:
        data["Diluted EPS"] = diluted_eps
    if diluted_eps is None and basic_eps is None:
        data["Basic EPS"] = [value / 100 for value in ni]
    if ebitda is not None:
        data["EBITDA"] = ebitda
    else:
        data["EBITDA"] = [100.0] * n
    df = pd.DataFrame(data, index=dates).T
    return df


def _make_balance_sheet(
    total_assets: list[float],
    total_debt: list[float],
    current_assets: list[float],
    current_liabilities: list[float],
    equity: list[float] | None = None,
    long_term_debt: list[float] | None = None,
    ordinary_shares: list[float] | None = None,
    cash: list[float] | None = None,
    short_term_investments: list[float] | None = None,
) -> pd.DataFrame:
    n = len(total_assets)
    dates = pd.date_range(end=fiscal_year_end(), periods=n, freq="YE")[::-1]
    data = {
        "Total Assets": total_assets,
        "Total Debt": total_debt,
        "Current Assets": current_assets,
        "Current Liabilities": current_liabilities,
    }
    data["Stockholders Equity"] = (
        equity if equity is not None else [assets - debt for assets, debt in zip(total_assets, total_debt)]
    )
    data["Long Term Debt"] = long_term_debt if long_term_debt is not None else total_debt
    data["Ordinary Shares Number"] = ordinary_shares if ordinary_shares is not None else [100.0] * n
    data["Cash And Cash Equivalents"] = cash if cash is not None else [0.0] * n
    data["Other Short Term Investments"] = short_term_investments if short_term_investments is not None else [0.0] * n
    df = pd.DataFrame(data, index=dates).T
    return df


def _make_cashflow(
    operating_cf: list[float],
    free_cf: list[float] | None = None,
    depreciation: list[float] | None = None,
) -> pd.DataFrame:
    n = len(operating_cf)
    dates = pd.date_range(end=fiscal_year_end(), periods=n, freq="YE")[::-1]
    data = {"Operating Cash Flow": operating_cf}
    if free_cf is not None:
        data["Free Cash Flow"] = free_cf
    if depreciation is not None:
        data["Depreciation And Amortization"] = depreciation
    df = pd.DataFrame(data, index=dates).T
    return df


def _make_mock_ticker(inc, bs, cf, info=None):
    mock = MagicMock()
    type(mock).financials = PropertyMock(return_value=inc)
    type(mock).balance_sheet = PropertyMock(return_value=bs)
    type(mock).cashflow = PropertyMock(return_value=cf)
    mock.info = {"currency": "USD", "financialCurrency": "USD", **(info or {})}
    return mock


def _financial_quality_ticker_without_cashflow() -> TickerData:
    income = _make_income_stmt(
        ni=[600, 400, 300, 200, 100],
        revenue=[2000, 1800, 1600, 1400, 1200],
        gross_profit=[2000, 1800, 1600, 1400, 1200],
        diluted_eps=[12, 8, 6, 4, 2],
        basic_shares=[50, 55, 60, 65, 70],
    )
    balance = _make_balance_sheet(
        total_assets=[50_000, 45_000, 40_000, 35_000, 30_000],
        total_debt=[30_000, 28_000, 26_000, 24_000, 22_000],
        current_assets=[10_000, 9_000, 8_000, 7_000, 6_000],
        current_liabilities=[8_000, 7_500, 7_000, 6_500, 6_000],
        equity=[6_000, 5_000, 4_000, 3_000, 2_000],
        ordinary_shares=[50, 55, 60, 65, 70],
    )
    current_month = pd.Timestamp.now(tz="UTC").tz_localize(None).to_period("M")
    monthly_index = pd.period_range(end=current_month - 1, periods=24, freq="M").to_timestamp("M")

    class OfflineYFinanceTicker:
        info = {"currency": "USD", "financialCurrency": "USD", "longName": "Synthetic Bank"}
        financials = income
        balance_sheet = balance

        @property
        def cashflow(self):
            raise AssertionError("Financial Quality must not read unused cash flow")

        def history(self, **query):
            if query.get("interval") == "1mo":
                return pd.DataFrame({"Close": np.linspace(100, 123, len(monthly_index))}, index=monthly_index)
            observed_at = pd.Timestamp.now(tz="UTC") - pd.Timedelta(minutes=1)
            return pd.DataFrame({"Close": [100.0]}, index=pd.DatetimeIndex([observed_at]))

    ticker = TickerData("JPM")
    ticker._TickerData__yf = OfflineYFinanceTicker()
    return ticker


def test_cashflow_aliases_select_one_complete_row_for_the_consumed_window():
    frame = pd.DataFrame(
        [[120.0, np.nan], [110.0, 100.0], [15.0, np.nan], [14.0, 13.0]],
        index=[
            stock_screening.OPERATING_CASH_FLOW_KEY,
            stock_screening.OPERATING_CASH_FLOW_ALT_KEY,
            stock_screening.DEPRECIATION_KEY,
            stock_screening.DEPRECIATION_ALT_KEY,
        ],
    )

    assert stock_screening._get_alias_window(
        frame,
        (stock_screening.OPERATING_CASH_FLOW_KEY, stock_screening.OPERATING_CASH_FLOW_ALT_KEY),
        offset=0,
        count=2,
        description="Operating cash flow",
    ) == (110.0, 100.0)
    assert stock_screening._get_alias_window(
        frame,
        (stock_screening.DEPRECIATION_KEY, stock_screening.DEPRECIATION_ALT_KEY),
        offset=0,
        count=2,
        description="Depreciation",
    ) == (14.0, 13.0)


def test_nonfinancial_fscore_never_splices_net_income_or_share_aliases():
    inc = _make_income_stmt(
        ni=[100, 92, 80],
        ni_common=[90, np.nan, np.nan],
        revenue=[1000, 900, 800],
        gross_profit=[400, 350, 300],
        diluted_eps=[5.0, 4.0, 3.0],
        basic_shares=[1000, np.nan, np.nan],
    )
    bs = _make_balance_sheet(
        total_assets=[2000, 1900, 1800],
        total_debt=[400, 420, 440],
        current_assets=[600, 550, 500],
        current_liabilities=[200, 210, 220],
        equity=[900, 850, 800],
        ordinary_shares=[1200, 1150, 1100],
    )
    cf = _make_cashflow(operating_cf=[250, 220, 200])

    score = compute_fscore_nonfinancial(_make_mock_ticker(inc, bs, cf))

    assert score.delta_net_income_pos == 1
    assert score.delta_roa_positive == 1
    assert score.no_dilution == 0


def test_nonfinancial_fscore_adds_depreciation_to_ebit_without_a_reported_ebitda():
    inc = _make_income_stmt(ni=[100, 90], revenue=[1000, 900], gross_profit=[400, 350], basic_shares=[100, 100])
    inc = inc.drop(index="EBITDA")
    inc.loc["EBIT"] = [90.0, 80.0]
    bs = _make_balance_sheet(
        total_assets=[2000, 1900],
        total_debt=[100, 100],
        current_assets=[600, 550],
        current_liabilities=[200, 210],
    )
    cf = _make_cashflow(operating_cf=[250, 220])

    with pytest.raises(ScreeningDataUnavailable, match="income: EBITDA"):
        compute_fscore_nonfinancial(_make_mock_ticker(inc, bs, cf))

    inc.loc["Reconciled Depreciation"] = [20.0, np.nan]
    with pytest.raises(ScreeningDataUnavailable, match="income: EBITDA"):
        compute_fscore_nonfinancial(_make_mock_ticker(inc, bs, cf))

    for depreciation, expected in ((20.0, 1), (5.0, 0)):
        inc.loc["Reconciled Depreciation"] = depreciation
        assert compute_fscore_nonfinancial(_make_mock_ticker(inc, bs, cf)).net_debt_ebitda_ok == expected


def test_eps_growth_and_momentum_bind_one_eps_row_for_the_complete_window():
    inc = _make_income_stmt(
        ni=[100, 90, 80],
        revenue=[1000, 900, 800],
        gross_profit=[400, 350, 300],
        diluted_eps=[np.nan, 1.0, 0.9],
        basic_eps=[1.10, 1.15, 1.05],
    )
    ticker = _make_mock_ticker(inc, pd.DataFrame(), pd.DataFrame())

    assert stock_screening._get_eps_growth(ticker) == -0.0435
    assert _get_eps_momentum(ticker, periods=3) == compute_momentum_score(np.array([1.05, 1.15, 1.10]))


def test_eps_momentum_uses_exactly_ten_requested_observations():
    latest_ten = [float(value) for value in range(20, 10, -1)]
    inc = _make_income_stmt(
        ni=[*latest_ten, -100.0],
        revenue=[*range(2000, 900, -100)],
        gross_profit=[*range(1000, 450, -50)],
        diluted_eps=[*latest_ten, -1.0],
    )
    ticker = _make_mock_ticker(inc, pd.DataFrame(), pd.DataFrame())

    assert _get_eps_momentum(ticker, periods=10) == compute_momentum_score(np.array(tuple(reversed(latest_ten))))
    assert _get_eps_momentum(ticker, periods=11) is None


def test_proxy_momentum_uses_one_share_basis_for_net_income_and_depreciation():
    inc = _make_income_stmt(
        ni=[1000, 1000, 1000],
        revenue=[1000, 900, 800],
        gross_profit=[400, 350, 300],
        basic_eps=[10.0, 10.0, 10.0],
        basic_shares=[100, np.nan, np.nan],
    )
    bs = _make_balance_sheet(
        total_assets=[2000, 1900, 1800],
        total_debt=[400, 420, 440],
        current_assets=[600, 550, 500],
        current_liabilities=[200, 210, 220],
        ordinary_shares=[50, 100, 200],
    )
    cf = _make_cashflow(operating_cf=[250, 220, 200], depreciation=[100, np.nan, np.nan])
    cf.loc[stock_screening.DEPRECIATION_ALT_KEY] = [100, 100, 100]
    ticker = _make_mock_ticker(inc, bs, cf)
    expected = compute_momentum_score(np.array([1100 / 200, 1100 / 100, 1100 / 50]))

    assert stock_screening._get_earnings_plus_da_window(ticker, count=3) == (22.0, 11.0, 5.5)
    assert _get_ffo_momentum(ticker, periods=3) == expected


def test_proxy_momentum_uses_the_exact_requested_annual_horizon():
    inc = _make_income_stmt(
        ni=[300, 200, 100, -500],
        revenue=[1300, 1200, 1100, 1000],
        gross_profit=[520, 480, 440, 400],
        basic_eps=[3.0, 2.0, 1.0, -5.0],
        basic_shares=[100, 100, 100, 100],
    )
    bs = _make_balance_sheet(
        total_assets=[2300, 2200, 2100, 2000],
        total_debt=[370, 380, 390, 400],
        current_assets=[730, 720, 710, 700],
        current_liabilities=[230, 220, 210, 200],
        ordinary_shares=[100, 100, 100, 100],
    )
    cf = _make_cashflow(
        operating_cf=[350, 250, 150, -450],
        depreciation=[50, 50, 50, 50],
    )
    ticker = _make_mock_ticker(inc, bs, cf)

    assert _get_ffo_momentum(ticker, periods=3) == compute_momentum_score(np.array([1.5, 2.5, 3.5]))
    assert _get_ffo_momentum(ticker, periods=4) is None


def test_unresolvable_b3_candidate_is_a_row_failure_not_a_cohort_failure(tmp_path, monkeypatch):
    engine = ScreeningEngine(str(tmp_path))
    monkeypatch.setattr(
        engine,
        "_resolve_ticker",
        lambda _ticker: (_ for _ in ()).throw(ScreeningDataUnavailable("ambiguous provider metadata")),
    )

    assert engine.requires_fii_params(["ABCD11.SA", "AAPL"]) is False
    result = engine.run(["ABCD11.SA"], force_refresh=True)

    assert result["meta"] == {"total": 1, "cache_hits": 0, "computed": 1}
    assert result["results"][0]["ticker"] == "ABCD11.SA"
    assert result["results"][0]["error"].startswith("Screening inputs are unavailable.")


def test_cancelled_screening_stops_before_cache_write_and_later_tickers(tmp_path, monkeypatch):
    cancelled = False
    screened = []
    engine = ScreeningEngine(str(tmp_path))

    def screen_single(ticker):
        nonlocal cancelled
        screened.append(ticker)
        cancelled = True
        return QualityResult(ticker=ticker)

    def cancel_check():
        if cancelled:
            raise StockSelectionAbandoned("cancelled")

    monkeypatch.setattr(engine, "_screen_single", screen_single)

    with pytest.raises(StockSelectionAbandoned, match="cancelled"):
        engine.run(["AAPL", "MSFT"], force_refresh=True, cancel_check=cancel_check)

    assert screened == ["AAPL"]
    assert not (tmp_path / "cache" / "screening").exists()


def _without_timestamps(value):
    if isinstance(value, dict):
        return {
            key: _without_timestamps(item)
            for key, item in value.items()
            if key not in {"cached_at", "retrieved_at", "source_fetched_at"}
        }
    if isinstance(value, list):
        return [_without_timestamps(item) for item in value]
    return value


def _sharadar_screening_engine(data_dir, market) -> ScreeningEngine:
    return ScreeningEngine(str(data_dir), sma_periods=3, data_source="sharadar", provider=market.provider())


def test_sharadar_quality_runs_tickers_concurrently_with_serial_rows_and_provenance(
    tmp_path, monkeypatch, market_fixture
):
    tickers = [f"SYN{letter}" for letter in "ABCDEFGHIJ"]
    monkeypatch.setattr(stock_screening, "SHARADAR_TICKER_WORKERS", 1)
    serial_tables = market_fixture(tickers)
    serial_batch = _sharadar_screening_engine(tmp_path / "serial", serial_tables).run(tickers)
    monkeypatch.setattr(stock_screening, "SHARADAR_TICKER_WORKERS", 8)
    overlap = threading.Barrier(2, timeout=5)
    arrivals = itertools.count()

    def wait_for_second_ticker(_operation, _ticker):
        if next(arrivals) < 2:
            overlap.wait()

    tables = market_fixture(tickers, gate=wait_for_second_ticker)
    batch = _sharadar_screening_engine(tmp_path / "batch", tables).run(tickers)
    stream = list(_sharadar_screening_engine(tmp_path / "stream", tables).run_streaming(tickers))

    assert serial_tables.max_active == 1
    assert tables.max_active > 1
    assert [row["ticker"] for row in batch["results"]] == tickers
    assert all(row["error"] is None for row in batch["results"])
    assert batch["meta"] == serial_batch["meta"] == {"total": 10, "cache_hits": 0, "computed": 10}
    assert _without_timestamps(batch["results"]) == _without_timestamps(serial_batch["results"])
    assert [(index, ticker, cached, total) for index, ticker, _, cached, total in stream] == [
        (index, ticker, False, 10) for index, ticker in enumerate(tickers)
    ]
    assert _without_timestamps([row for _, _, row, _, _ in stream]) == _without_timestamps(serial_batch["results"])


def test_closed_sharadar_stream_cancels_queued_tickers_without_waiting(tmp_path, market_fixture):
    tickers = [f"SYN{letter}" for letter in "ABCDEFGHIJKLMNOP"]
    release = threading.Event()
    timed_out = []

    def hold_later_tickers(_operation, ticker):
        if ticker != tickers[0] and not release.wait(5):
            timed_out.append(ticker)

    tables = market_fixture(tickers, gate=hold_later_tickers)
    stream = _sharadar_screening_engine(tmp_path, tables).run_streaming(tickers, force_refresh=True)
    index, ticker, row, _, _ = next(stream)
    stream.close()
    release.set()
    for worker in threading.enumerate():
        if worker.name.startswith("stock-selection"):
            worker.join(5)

    started = tables.tickers_called("info")
    assert (index, ticker, row["error"]) == (0, tickers[0], None)
    assert timed_out == []
    assert len(started) > 1
    assert started <= set(tickers[:9])
    assert tables.tickers_called("prices") == {tickers[0]}
    assert [path.stem for path in (tmp_path / "cache" / "screening" / "sharadar").glob("*.json")] == [tickers[0]]


def _counting_yahoo_ticker(statements, calls: Counter):
    financials, balance_sheet, cashflow = statements

    class CountingYahooTicker:
        def __init__(self, _symbol):
            pass

        @property
        def info(self):
            calls["info"] += 1
            return {
                "quoteType": "EQUITY",
                "longName": "Synthetic Corp",
                "currency": "USD",
                "financialCurrency": "USD",
                "beta": 1.1,
                "sharesOutstanding": 25_000_000,
                "sector": "Technology",
                "industry": "Software",
            }

        @property
        def financials(self):
            calls["financials"] += 1
            return financials.copy()

        @property
        def balance_sheet(self):
            calls["balance_sheet"] += 1
            return balance_sheet.copy()

        @property
        def cashflow(self):
            calls["cashflow"] += 1
            return cashflow.copy()

        def get_dividends(self, period="max"):
            calls[f"dividends:{period}"] += 1
            dates = pd.date_range(end=pd.Timestamp.now().normalize() - pd.Timedelta(days=1), periods=24, freq="QE")
            return pd.Series(0.5, index=dates, name="Dividends")

        def history(self, **query):
            calls[f"history:{query['period'] or query['interval']}"] += 1
            end = pd.Timestamp.now(tz="UTC").tz_localize(None).normalize()
            dates = pd.bdate_range(end - pd.DateOffset(years=7), end)
            closes = pd.Series(np.linspace(50.0, 120.0, len(dates)), index=dates)
            frame = pd.DataFrame({"Close": closes, "Adj Close": closes})
            if query.get("interval") == "1mo":
                return frame.resample("MS").last()
            return frame.tail(5) if query["period"] == "5d" else frame

    return CountingYahooTicker


def test_yfinance_observations_are_shared_by_runs_with_original_retrieval_time(
    tmp_path, monkeypatch, yfinance_equivalent_dfs
):
    calls = Counter()
    monkeypatch.setattr(stock_screening.yf, "Ticker", _counting_yahoo_ticker(yfinance_equivalent_dfs, calls))
    monkeypatch.setattr(
        "server.features.stock_selection.valuation.fetch_market_data",
        lambda *_args, **_kwargs: MarketData(
            us_risk_free_rate=0.04, us_erp=0.05, fetched_at=datetime.now(timezone.utc).isoformat()
        ),
    )

    first = ScreeningEngine(str(tmp_path), sma_periods=3).run(["SYN"])["results"][0]
    changed_sma = ScreeningEngine(str(tmp_path), sma_periods=2).run(["SYN"])["results"][0]
    valuation = ValuationEngine(str(tmp_path)).run(ValuationConfig(tickers=["SYN"]))["results"][0]
    threshold_change = ValuationEngine(str(tmp_path)).run(ValuationConfig(tickers=["SYN"], undervalued_threshold=0.8))[
        "results"
    ][0]

    assert [row["error"] for row in (first, changed_sma, valuation, threshold_change)] == [None] * 4
    assert calls == Counter(
        {
            "info": 4,
            "financials": 1,
            "balance_sheet": 1,
            "cashflow": 1,
            "history:5d": 4,
            "history:1mo": 2,
            "dividends:6y": 1,
            "history:6y": 1,
        }
    )
    for key in ("financials", "balance_sheet", "cashflow"):
        retrieved_at = first["data_provenance"]["observations"][key]["retrieved_at"]
        assert changed_sma["data_provenance"]["observations"][key]["retrieved_at"] == retrieved_at
        assert valuation["data_provenance"]["observations"][key]["retrieved_at"] == retrieved_at
    assert (
        valuation["data_provenance"]["observations"]["dividends"]["retrieved_at"]
        == (threshold_change["data_provenance"]["observations"]["dividends"]["retrieved_at"])
    )


def test_yfinance_failures_empty_responses_and_expired_observations_are_fetched_again(
    monkeypatch, yfinance_equivalent_dfs
):
    statement = yfinance_equivalent_dfs[0]
    calls = Counter()

    class FlakyYahooTicker:
        def __init__(self, _symbol):
            pass

        @property
        def financials(self):
            calls["financials"] += 1
            if calls["financials"] == 1:
                raise ConnectionError("synthetic outage")
            if calls["financials"] == 2:
                return pd.DataFrame()
            return statement.copy()

    monkeypatch.setattr(stock_screening.yf, "Ticker", FlakyYahooTicker)

    with pytest.raises(ConnectionError):
        _ = TickerData("SYN").financials
    assert TickerData("SYN").financials.empty
    changed = TickerData("SYN").financials
    changed.iloc[0, 0] = -1.0
    pd.testing.assert_frame_equal(TickerData("SYN").financials, statement)
    assert calls["financials"] == 3

    monkeypatch.setattr(stock_screening, "YAHOO_OBSERVATION_TTL", timedelta(0))
    _ = TickerData("SYN").financials
    assert calls["financials"] == 4


def test_error_rows_and_current_data_are_fetched_again(tmp_path, monkeypatch, yfinance_equivalent_dfs):
    calls = Counter()

    class FirstCurrentCloseIsNaN(_counting_yahoo_ticker(yfinance_equivalent_dfs, calls)):
        @property
        def info(self):
            return {**super().info, "trailingPE": 20.0}

        def history(self, **query):
            frame = super().history(**query)
            if query["period"] == "5d" and calls["history:5d"] == 1:
                return frame.assign(Close=np.nan)
            return frame

    monkeypatch.setattr(stock_screening.yf, "Ticker", FirstCurrentCloseIsNaN)

    assert ScreeningEngine(str(tmp_path)).run(["SYN"])["results"][0]["error"] is not None
    assert calls["financials"] == 1
    assert ScreeningEngine(str(tmp_path)).run(["SYN"])["results"][0]["error"] is None
    assert calls["financials"] == 2
    assert ScreeningEngine(str(tmp_path)).run(["SYN"], force_refresh=True)["results"][0]["error"] is None
    assert (calls["info"], calls["history:5d"], calls["financials"]) == (3, 3, 2)


@pytest.mark.parametrize(("field", "value"), [("marketCap", True), ("marketCap", "large"), ("trailingPE", False)])
def test_malformed_provider_metadata_is_contained_as_a_safe_row(tmp_path, monkeypatch, field, value):
    engine = ScreeningEngine(str(tmp_path))
    info = {"currency": "USD", "quoteType": "EQUITY", field: value}
    ticker = MagicMock()
    monkeypatch.setattr(engine, "_resolve_ticker", lambda _ticker: (ticker, info, "stock"))

    result = engine.run(["AAPL"], force_refresh=True)["results"][0]

    assert result["error"].startswith("Screening inputs are unavailable.")
    assert result["cache_identity"] is None


class TestNonFinancialFScore:
    def test_perfect_score(self):
        inc = _make_income_stmt(
            ni=[120, 100, 80],
            revenue=[1000, 800, 600],
            gross_profit=[400, 300, 250],
            diluted_eps=[6.0, 4.5, 3.5],
            ebitda=[250, 200, 150],
            basic_shares=[100, 110, 110],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600],
            total_debt=[300, 400, 500],
            long_term_debt=[200, 300, 400],
            current_assets=[600, 500, 400],
            current_liabilities=[200, 250, 200],
            equity=[900, 800, 700],
            ordinary_shares=[100, 110, 110],
            cash=[150, 100, 80],
            short_term_investments=[50, 30, 20],
        )
        cf = _make_cashflow(operating_cf=[200, 150, 100])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock, {})

        assert bd.roa_positive == 1
        assert bd.cfo_positive == 1
        assert bd.delta_roa_positive == 1
        assert bd.accruals_quality == 1

        assert bd.delta_leverage_neg == 1
        assert bd.current_ratio_above_thresh == 1
        assert bd.delta_current_ratio_pos == 1
        assert bd.no_dilution == 1
        assert bd.net_debt_ebitda_ok == 1

        assert bd.gross_margin_above_thresh == 1
        assert bd.delta_gross_margin_pos == 1
        assert bd.delta_asset_turnover_pos == 1

        assert bd.equity_positive == 1
        assert bd.delta_equity_pos == 1
        assert bd.eps_positive == 1
        assert bd.delta_eps_pos == 1
        assert bd.net_income_positive == 1
        assert bd.delta_net_income_pos == 1

        assert bd.score == 18
        assert bd.max_score == 18

    @pytest.mark.parametrize("basic_shares", ([0, 110, 110], [100, 0, 110]))
    def test_reported_zero_weighted_shares_never_fall_back_or_award_no_dilution(self, basic_shares):
        inc = _make_income_stmt(
            ni=[120, 100, 80],
            revenue=[1000, 800, 600],
            gross_profit=[400, 300, 250],
            diluted_eps=[6.0, 4.5, 3.5],
            ebitda=[250, 200, 150],
            basic_shares=basic_shares,
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600],
            total_debt=[300, 400, 500],
            long_term_debt=[200, 300, 400],
            current_assets=[600, 500, 400],
            current_liabilities=[200, 250, 200],
            equity=[900, 800, 700],
            ordinary_shares=[100, 110, 110],
            cash=[150, 100, 80],
            short_term_investments=[50, 30, 20],
        )
        ticker = _make_mock_ticker(inc, bs, _make_cashflow(operating_cf=[200, 150, 100]))

        current = compute_fscore_nonfinancial(ticker, {})
        sma, scores, warning = compute_fscore_sma(ticker, "stock", {}, sma_periods=2)

        assert current.no_dilution == 0
        assert current.score == 17
        assert scores[0] == 17
        assert sma == round(sum(scores) / len(scores), 2)
        assert warning is None

    @pytest.mark.parametrize(
        ("denominator", "period", "criteria"),
        [
            ("assets", 0, ("delta_roa_positive", "delta_leverage_neg")),
            ("assets", 1, ("delta_roa_positive", "delta_leverage_neg", "delta_asset_turnover_pos")),
            ("revenue", 0, ("delta_gross_margin_pos",)),
            ("revenue", 1, ("delta_gross_margin_pos",)),
            ("liabilities", 0, ("delta_current_ratio_pos",)),
            ("liabilities", 1, ("delta_current_ratio_pos",)),
        ],
    )
    def test_zero_ratio_denominator_never_awards_dependent_criteria(self, denominator, period, criteria):
        assets = [100, 100]
        revenue = [100, 100]
        gross_profit = [50, 40]
        liabilities = [10, 10]
        if denominator == "assets":
            assets[period] = 0
        elif denominator == "revenue":
            revenue[period] = 0
            gross_profit[1 - period] = -10
        else:
            liabilities[period] = 0
            if period == 0:
                liabilities[1] = -10
        income = _make_income_stmt(
            ni=[10, -10],
            revenue=revenue,
            gross_profit=gross_profit,
            diluted_eps=[1, 1],
            basic_shares=[100, 100],
            ebitda=[100, 100],
        )
        balance = _make_balance_sheet(
            total_assets=assets,
            total_debt=[50, 50],
            long_term_debt=[40, 50],
            current_assets=[20, 10],
            current_liabilities=liabilities,
            equity=[100, 100],
            ordinary_shares=[100, 100],
        )
        ticker = _make_mock_ticker(income, balance, _make_cashflow(operating_cf=[20, 20]))

        breakdown = compute_fscore_nonfinancial(ticker)

        assert all(getattr(breakdown, criterion) == 0 for criterion in criteria)

    def test_zero_denominator_cannot_inflate_current_score_or_fscore_sma(self):
        income = _make_income_stmt(
            ni=[10, -10, -20],
            revenue=[100, 100, 100],
            gross_profit=[50, 40, 30],
            diluted_eps=[1, 1, 1],
            basic_shares=[100, 100, 100],
            ebitda=[100, 100, 100],
        )
        balance = _make_balance_sheet(
            total_assets=[0, 100, 100],
            total_debt=[50, 50, 50],
            long_term_debt=[40, 50, 60],
            current_assets=[20, 10, 10],
            current_liabilities=[10, 10, 10],
            equity=[100, 100, 100],
            ordinary_shares=[100, 100, 100],
        )
        ticker = _make_mock_ticker(income, balance, _make_cashflow(operating_cf=[20, 20, 20]))

        current = compute_fscore_nonfinancial(ticker)
        average, scores, warning = compute_fscore_sma(ticker, "stock", {}, sma_periods=2)

        assert current.delta_roa_positive == 0
        assert current.delta_leverage_neg == 0
        assert scores[0] == current.score
        assert average == round(sum(scores) / len(scores), 2)
        assert warning is None

    def test_missing_weighted_shares_fall_back_to_finite_ordinary_shares(self):
        inc = _make_income_stmt(
            ni=[120, 100],
            revenue=[1000, 800],
            gross_profit=[400, 300],
            diluted_eps=[6.0, 4.5],
            ebitda=[250, 200],
            basic_shares=[np.nan, np.nan],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[300, 400],
            long_term_debt=[200, 300],
            current_assets=[600, 500],
            current_liabilities=[200, 250],
            equity=[900, 800],
            ordinary_shares=[100, 110],
            cash=[150, 100],
            short_term_investments=[50, 30],
        )
        ticker = _make_mock_ticker(inc, bs, _make_cashflow(operating_cf=[200, 150]))

        assert compute_fscore_nonfinancial(ticker, {}).no_dilution == 1

    def test_misaligned_statement_periods_are_not_scored(self):
        inc = _make_income_stmt(
            ni=[120, 100],
            revenue=[1000, 800],
            gross_profit=[400, 300],
            diluted_eps=[6.0, 4.5],
            ebitda=[250, 200],
            basic_shares=[100, 110],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[300, 400],
            long_term_debt=[200, 300],
            current_assets=[600, 500],
            current_liabilities=[200, 250],
            equity=[900, 800],
            ordinary_shares=[100, 110],
            cash=[150, 100],
            short_term_investments=[50, 30],
        )
        cf = _make_cashflow(operating_cf=[200, 150])
        bs.columns = pd.to_datetime([fiscal_year_end(1), fiscal_year_end(2)])

        with pytest.raises(ScreeningDataUnavailable, match="misaligned fiscal periods"):
            compute_fscore_nonfinancial(_make_mock_ticker(inc, bs, cf), {})

    def test_zero_score(self):
        inc = _make_income_stmt(
            ni=[-50, 100, 80],
            revenue=[500, 800, 600],
            gross_profit=[50, 300, 250],
            diluted_eps=[-2.0, 4.5, 3.5],
            ebitda=[100, 200, 150],
            basic_shares=[120, 100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600],
            total_debt=[800, 700, 600],
            long_term_debt=[600, 500, 400],
            current_assets=[200, 500, 400],
            current_liabilities=[300, 250, 200],
            equity=[-100, 200, 300],
            ordinary_shares=[120, 100, 100],
            cash=[10, 100, 80],
            short_term_investments=[5, 30, 20],
        )
        cf = _make_cashflow(operating_cf=[-100, 150, 100])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock, {})
        assert bd.score == 0

    def test_non_positive_equity_cannot_be_a_comparable_roe_placeholder(self):
        income = _make_income_stmt(
            ni=[100, -100],
            revenue=[1000, 1000],
            gross_profit=[1000, 1000],
            diluted_eps=[1, 1],
            basic_shares=[100, 100],
        )
        balance = _make_balance_sheet(
            total_assets=[1000, 1000],
            total_debt=[500, 500],
            current_assets=[100, 100],
            current_liabilities=[100, 100],
            equity=[100, 0],
            ordinary_shares=[100, 100],
        )

        breakdown = compute_fscore_financial(
            _make_mock_ticker(income, balance, _make_cashflow(operating_cf=[100, 100]))
        )

        assert breakdown.roe_positive == 1
        assert breakdown.delta_roe_pos == 0

    def test_missing_data_graceful(self):
        mock = _make_mock_ticker(pd.DataFrame(), pd.DataFrame(), pd.DataFrame())
        with pytest.raises(ScreeningDataUnavailable, match="annual periods"):
            compute_fscore_nonfinancial(mock, {})

    def test_none_financials(self):
        mock = MagicMock()
        type(mock).financials = PropertyMock(return_value=None)
        type(mock).balance_sheet = PropertyMock(return_value=None)
        type(mock).cashflow = PropertyMock(return_value=None)
        with pytest.raises(ScreeningDataUnavailable, match="annual periods"):
            compute_fscore_nonfinancial(mock, {})

    def test_single_period_only(self):
        inc = _make_income_stmt(
            ni=[100],
            revenue=[1000],
            gross_profit=[400],
            diluted_eps=[5.0],
            ebitda=[200],
        )
        bs = _make_balance_sheet(
            total_assets=[2000],
            total_debt=[300],
            long_term_debt=[200],
            current_assets=[600],
            current_liabilities=[200],
            equity=[800],
            ordinary_shares=[100],
            cash=[100],
            short_term_investments=[50],
        )
        cf = _make_cashflow(operating_cf=[200])
        mock = _make_mock_ticker(inc, bs, cf)

        with pytest.raises(ScreeningDataUnavailable, match="2 complete annual periods"):
            compute_fscore_nonfinancial(mock, {})

    def test_nan_required_input_is_unavailable_not_a_failed_criterion(self):
        inc = _make_income_stmt(
            ni=[100, 90],
            revenue=[1000, 900],
            gross_profit=[400, float("nan")],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1900],
            total_debt=[300, 300],
            current_assets=[600, 550],
            current_liabilities=[200, 200],
        )
        cf = _make_cashflow(operating_cf=[200, 180])

        with pytest.raises(ScreeningDataUnavailable, match="Gross Profit"):
            compute_fscore_nonfinancial(_make_mock_ticker(inc, bs, cf), {})

    def test_net_debt_ebitda_threshold(self):
        inc = _make_income_stmt(
            ni=[100, 80],
            revenue=[1000, 800],
            gross_profit=[400, 300],
            ebitda=[200, 150],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[300, 300],
            long_term_debt=[200, 200],
            current_assets=[600, 500],
            current_liabilities=[200, 200],
            equity=[800, 700],
            cash=[100, 80],
            short_term_investments=[50, 30],
        )
        cf = _make_cashflow(operating_cf=[200, 150])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock, {})
        assert bd.net_debt_ebitda_ok == 1

    def test_current_ratio_threshold(self):
        inc = _make_income_stmt(ni=[100, 80], revenue=[1000, 800], gross_profit=[400, 300])
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[300, 300],
            current_assets=[300, 250],
            current_liabilities=[200, 200],
        )
        cf = _make_cashflow(operating_cf=[200, 150])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock, {})
        assert bd.current_ratio_above_thresh == 1

    def test_gross_margin_threshold(self):
        inc = _make_income_stmt(ni=[100, 80], revenue=[1000, 800], gross_profit=[250, 200])
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[300, 300],
            current_assets=[600, 500],
            current_liabilities=[200, 200],
        )
        cf = _make_cashflow(operating_cf=[200, 150])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock, {})
        assert bd.gross_margin_above_thresh == 1

    def test_leverage_uses_long_term_debt(self):
        inc = _make_income_stmt(ni=[100, 80], revenue=[1000, 800], gross_profit=[400, 300])
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[500, 400],
            long_term_debt=[200, 300],
            current_assets=[600, 500],
            current_liabilities=[200, 200],
        )
        cf = _make_cashflow(operating_cf=[200, 150])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock, {})
        assert bd.delta_leverage_neg == 1

    def test_negative_ebitda_with_debt_does_not_pass(self):
        inc = _make_income_stmt(
            ni=[-50, -30, -20],
            revenue=[500, 600, 700],
            gross_profit=[50, 80, 100],
            diluted_eps=[-2.0, -1.0, -0.5],
            ebitda=[-100, -50, -20],
            basic_shares=[100, 100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600],
            total_debt=[600, 500, 400],
            long_term_debt=[400, 300, 200],
            current_assets=[300, 400, 500],
            current_liabilities=[200, 250, 300],
            equity=[200, 300, 400],
            ordinary_shares=[100, 100, 100],
            cash=[50, 100, 150],
            short_term_investments=[10, 20, 30],
        )
        cf = _make_cashflow(operating_cf=[-50, -20, 10])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock, {})
        assert bd.net_debt_ebitda_ok == 0

    def test_negative_ebitda_with_net_cash_passes(self):
        inc = _make_income_stmt(
            ni=[-50, -30, -20],
            revenue=[500, 600, 700],
            gross_profit=[50, 80, 100],
            diluted_eps=[-2.0, -1.0, -0.5],
            ebitda=[-100, -50, -20],
            basic_shares=[100, 100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600],
            total_debt=[100, 200, 300],
            long_term_debt=[50, 150, 250],
            current_assets=[300, 400, 500],
            current_liabilities=[200, 250, 300],
            equity=[200, 300, 400],
            ordinary_shares=[100, 100, 100],
            cash=[200, 100, 50],
            short_term_investments=[50, 20, 10],
        )
        cf = _make_cashflow(operating_cf=[-50, -20, 10])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock, {})
        assert bd.net_debt_ebitda_ok == 1


class TestFinancialFScore:
    def test_perfect_score(self):
        inc = _make_income_stmt(
            ni=[500, 400, 300],
            revenue=[2000, 1800, 1500],
            gross_profit=[2000, 1800, 1500],
            diluted_eps=[10.0, 8.0, 6.0],
            basic_shares=[50, 55, 55],
        )
        bs = _make_balance_sheet(
            total_assets=[50000, 45000, 40000],
            total_debt=[30000, 28000, 25000],
            current_assets=[10000, 9000, 8000],
            current_liabilities=[8000, 7500, 7000],
            equity=[4500, 5000, 3500],
            ordinary_shares=[50, 55, 55],
        )
        cf = _make_cashflow(operating_cf=[1000, 800, 600])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_financial(mock, {})
        assert bd.roe_positive == 1
        assert bd.delta_roe_pos == 1
        assert bd.no_dilution == 1
        assert bd.equity_positive == 1
        assert bd.delta_equity_pos == 0
        assert bd.eps_positive == 1
        assert bd.delta_eps_pos == 1
        assert bd.net_income_positive == 1
        assert bd.delta_net_income_pos == 1
        assert bd.score == 8
        assert bd.max_score == 9

    def test_zero_score(self):
        inc = _make_income_stmt(
            ni=[-100, -50, 150],
            revenue=[1000, 1200, 1000],
            gross_profit=[1000, 1200, 1000],
            diluted_eps=[-2.0, -1.0, 3.0],
            basic_shares=[60, 50, 50],
        )
        bs = _make_balance_sheet(
            total_assets=[50000, 45000, 40000],
            total_debt=[40000, 35000, 30000],
            current_assets=[10000, 9000, 8000],
            current_liabilities=[8000, 7500, 7000],
            equity=[-200, -100, 3500],
            ordinary_shares=[60, 50, 50],
        )
        cf = _make_cashflow(operating_cf=[-500, 800, 600])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_financial(mock, {})
        assert bd.roe_positive == 0
        assert bd.delta_roe_pos == 0
        assert bd.no_dilution == 0
        assert bd.equity_positive == 0
        assert bd.delta_equity_pos == 0
        assert bd.eps_positive == 0
        assert bd.delta_eps_pos == 0
        assert bd.net_income_positive == 0
        assert bd.delta_net_income_pos == 0
        assert bd.score == 0

    @pytest.mark.parametrize("basic_shares", ([0, 55, 55], [50, 0, 55]))
    def test_reported_zero_weighted_shares_never_fall_back_or_award_no_dilution(self, basic_shares):
        inc = _make_income_stmt(
            ni=[500, 400, 300],
            revenue=[2000, 1800, 1500],
            gross_profit=[2000, 1800, 1500],
            diluted_eps=[10.0, 8.0, 6.0],
            basic_shares=basic_shares,
        )
        bs = _make_balance_sheet(
            total_assets=[50000, 45000, 40000],
            total_debt=[30000, 28000, 25000],
            current_assets=[10000, 9000, 8000],
            current_liabilities=[8000, 7500, 7000],
            equity=[4500, 5000, 3500],
            ordinary_shares=[50, 55, 55],
        )
        ticker = _make_mock_ticker(inc, bs, _make_cashflow(operating_cf=[1000, 800, 600]))

        current = compute_fscore_financial(ticker, {})
        sma, scores, warning = compute_fscore_sma(ticker, "financial", {}, sma_periods=2)

        assert current.no_dilution == 0
        assert current.score == 7
        assert scores[0] == 7
        assert sma == round(sum(scores) / len(scores), 2)
        assert warning is None

    def test_missing_data(self):
        mock = _make_mock_ticker(pd.DataFrame(), pd.DataFrame(), pd.DataFrame())
        with pytest.raises(ScreeningDataUnavailable, match="annual periods"):
            compute_fscore_financial(mock, {})


class TestMomentum:
    def test_positive_momentum(self):
        values = np.array([10, 12, 15, 18, 22, 27, 33])
        score = compute_momentum_score(values)
        assert score is not None
        assert score > 0

    def test_declining_values(self):
        values = np.array([100, 90, 80, 70, 60, 50])
        score = compute_momentum_score(values)
        assert score is not None
        assert score < 0

    def test_too_few_values(self):
        assert compute_momentum_score(np.array([10, 20])) is None
        assert compute_momentum_score(None) is None

    def test_values_with_zeros(self):
        values = np.array([0, 5, 10, 15, 20])
        assert compute_momentum_score(values) is None

    def test_scale_invariance(self):
        values = np.array([1.0, 1.4, 1.8, 2.5, 3.2])
        assert compute_momentum_score(values) == compute_momentum_score(values * 100)

    def test_constant_series_returns_none_not_nan(self):
        values = np.array([2.5, 2.5, 2.5, 2.5, 2.5])
        score = compute_momentum_score(values)
        assert score is None


class TestCompositeScore:
    def test_perfect_quality(self):
        score = compute_composite_score(
            18,
            18,
            {
                "roic": 0.25,
                "debt_to_equity": 0.3,
                "current_ratio": 2.5,
                "revenue_growth_3y_cagr": 0.20,
                "gross_margin_trend": 0.03,
                "operating_margin_trend": 0.03,
            },
        )
        assert score > 85

    def test_poor_quality(self):
        score = compute_composite_score(
            3,
            18,
            {
                "roic": 0.03,
                "debt_to_equity": 3.0,
                "current_ratio": 0.8,
                "revenue_growth_3y_cagr": -0.05,
                "gross_margin_trend": -0.03,
                "operating_margin_trend": -0.03,
            },
        )
        assert score < 30

    def test_missing_weighted_metric_is_unavailable(self):
        complete = {
            "roic": 0.10,
            "debt_to_equity": 1.0,
            "current_ratio": 1.5,
            "revenue_growth_3y_cagr": 0.07,
            "gross_margin_trend": 0.0,
        }
        for key in complete:
            incomplete = {name: value for name, value in complete.items() if name != key}
            assert compute_composite_score(9, 18, incomplete) is None

    def test_mid_quality(self):
        score = compute_composite_score(
            9,
            18,
            {
                "roic": 0.10,
                "debt_to_equity": 1.0,
                "current_ratio": 1.5,
                "revenue_growth_3y_cagr": 0.07,
                "gross_margin_trend": 0.0,
                "operating_margin_trend": 0.0,
            },
        )
        assert 35 < score < 65


class TestQualityMetrics:
    def test_basic_metrics(self):
        inc = _make_income_stmt(
            ni=[100, 80, 60, 45],
            revenue=[1000, 900, 800, 700],
            gross_profit=[400, 350, 300, 280],
            operating_income=[200, 170, 140, 120],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600, 1400],
            total_debt=[300, 350, 400, 450],
            current_assets=[600, 550, 500, 450],
            current_liabilities=[200, 220, 240, 260],
            equity=[800, 700, 600, 500],
        )
        cf = _make_cashflow(
            operating_cf=[180, 150, 120, 100],
            free_cf=[120, 90, 70, 50],
        )
        mock = _make_mock_ticker(inc, bs, cf, info={"marketCap": 5000})

        metrics = compute_quality_metrics(mock, {"marketCap": 5000})

        assert "roe" in metrics
        assert metrics["roe"] == pytest.approx(100 / 800, abs=0.01)
        assert "debt_to_equity" in metrics
        assert metrics["debt_to_equity"] == pytest.approx(300 / 800, abs=0.01)
        assert "current_ratio" in metrics
        assert metrics["current_ratio"] == pytest.approx(600 / 200, abs=0.01)
        assert "revenue_growth_yoy" in metrics
        assert metrics["revenue_growth_yoy"] == pytest.approx((1000 - 900) / 900, abs=0.01)
        assert "gross_margin" in metrics
        assert metrics["gross_margin"] == pytest.approx(400 / 1000, abs=0.01)
        assert "operating_margin" in metrics
        assert "free_cash_flow_yield" in metrics

    def test_revenue_growth_3y_cagr(self):
        inc = _make_income_stmt(
            ni=[100, 80, 60, 45],
            revenue=[1000, 900, 800, 700],
            gross_profit=[400, 350, 300, 280],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600, 1400],
            total_debt=[300, 350, 400, 450],
            current_assets=[600, 550, 500, 450],
            current_liabilities=[200, 220, 240, 260],
            equity=[800, 700, 600, 500],
        )
        cf = _make_cashflow(operating_cf=[180, 150, 120, 100])
        mock = _make_mock_ticker(inc, bs, cf)

        metrics = compute_quality_metrics(mock)
        assert "revenue_growth_3y_cagr" in metrics
        expected = (1000 / 700) ** (1 / 3) - 1
        assert metrics["revenue_growth_3y_cagr"] == pytest.approx(expected, abs=0.01)

    def test_revenue_growth_3y_cagr_rejects_gap_beyond_valid_prefix(self):
        inc = _make_income_stmt(
            ni=[100, 80, 60, 45],
            revenue=[1000, 900, 800, 500],
            gross_profit=[400, 350, 300, 200],
        )
        inc.columns = pd.to_datetime(["2025-12-31", "2024-12-31", "2023-12-31", "2021-12-31"])
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600, 1400],
            total_debt=[300, 350, 400, 450],
            current_assets=[600, 550, 500, 450],
            current_liabilities=[200, 220, 240, 260],
        )
        cf = _make_cashflow(operating_cf=[180, 150, 120, 100])

        metrics = compute_quality_metrics(_make_mock_ticker(inc, bs, cf))

        assert "revenue_growth_3y_cagr" not in metrics

    def test_two_period_growth_and_margin_metrics_reject_skipped_fiscal_year(self):
        inc = _make_income_stmt(
            ni=[110, 100],
            revenue=[1100, 1000],
            gross_profit=[550, 400],
            operating_income=[220, 150],
            diluted_eps=[11, 10],
        )
        inc.columns = pd.to_datetime(["2025-12-31", "2023-12-31"])
        ticker = _make_mock_ticker(
            inc,
            _make_balance_sheet(
                total_assets=[2000, 1800],
                total_debt=[300, 350],
                current_assets=[600, 550],
                current_liabilities=[200, 220],
            ),
            _make_cashflow(operating_cf=[180, 150]),
        )

        metrics = compute_quality_metrics(ticker)

        assert stock_screening._get_eps_growth(ticker) is None
        assert "revenue_growth_yoy" not in metrics
        assert "gross_margin_trend" not in metrics
        assert "operating_margin_trend" not in metrics

    def test_zero_3y_cagr_does_not_fall_back_to_yoy(self):
        from server.features.stock_selection.stock_screening import compute_composite_score

        common = {
            "roic": 0.10,
            "debt_to_equity": 1.0,
            "current_ratio": 1.5,
            "gross_margin_trend": 0.0,
        }
        score_zero_cagr = compute_composite_score(
            f_score=0,
            f_score_max=1,
            metrics={**common, "revenue_growth_3y_cagr": 0.0, "revenue_growth_yoy": 0.10},
        )
        score_pos_cagr = compute_composite_score(
            f_score=0,
            f_score_max=1,
            metrics={**common, "revenue_growth_3y_cagr": 0.10, "revenue_growth_yoy": 0.0},
        )
        assert score_pos_cagr > score_zero_cagr


class TestScreeningEnginePhase6:
    def test_quality_batch_preserves_subcent_price_without_terminating_cohort(self, tmp_path):
        provider_price = 0.004

        def offline_ticker(symbol, price):
            class OfflineYFinanceTicker:
                info = {
                    "currency": "USD",
                    "longName": f"Synthetic {symbol}",
                    "quoteType": "ETF",
                }

                def history(self, **_query):
                    observed_at = pd.Timestamp.now(tz="UTC") - pd.Timedelta(minutes=1)
                    return pd.DataFrame({"Close": [price]}, index=pd.DatetimeIndex([observed_at]))

            ticker = TickerData(symbol)
            ticker._TickerData__yf = OfflineYFinanceTicker()
            return ticker

        cheap = offline_ticker("CHEAP", provider_price)
        regular = offline_ticker("REGULAR", 10.0)
        engine = ScreeningEngine(data_dir=str(tmp_path))
        engine._resolved_tickers = {
            "CHEAP": (cheap, cheap.info, "etf"),
            "REGULAR": (regular, regular.info, "etf"),
        }

        result = engine.run(["CHEAP", "REGULAR"], force_refresh=True)

        assert [row["price"] for row in result["results"]] == [provider_price, 10.0]
        assert result["meta"] == {"total": 2, "cache_hits": 0, "computed": 2}

    def test_financial_quality_batch_publishes_without_unused_cashflow(self, tmp_path):
        ticker = _financial_quality_ticker_without_cashflow()
        engine = ScreeningEngine(data_dir=str(tmp_path))
        engine._resolved_tickers["JPM"] = (ticker, ticker.info, "financial")

        result = engine.run(["JPM"], force_refresh=True)

        row = result["results"][0]
        assert row["f_score"] == row["f_score_max"] == 9
        assert "cashflow" not in row["data_provenance"]["observations"]
        assert (
            _read_cache(
                str(tmp_path),
                "JPM",
                identity=engine._cache_identity("JPM"),
            )
            is not None
        )

    def test_financial_quality_stream_publishes_without_unused_cashflow(self, tmp_path):
        ticker = _financial_quality_ticker_without_cashflow()
        engine = ScreeningEngine(data_dir=str(tmp_path))
        engine._resolved_tickers["JPM"] = (ticker, ticker.info, "financial")

        frames = list(engine.run_streaming(["JPM"], force_refresh=True))

        assert len(frames) == 1
        assert frames[0][2]["f_score"] == frames[0][2]["f_score_max"] == 9
        assert "cashflow" not in frames[0][2]["data_provenance"]["observations"]

    def test_rejects_non_string_success_name(self):
        result = _valid_cached_quality_result("AAPL", name={"provider": "object"}).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_malformed_provider_sector_fails_before_publication(self, tmp_path, monkeypatch):
        class DummyTicker:
            def history(self, period):
                return pd.DataFrame(
                    {"Close": [100.0]},
                    index=pd.DatetimeIndex([pd.Timestamp.now(tz="UTC")]),
                )

            def provenance(self):
                return {
                    "provider": "yfinance",
                    "ticker": "MOCK",
                    "denominations": {"price_currency": "USD", "statement_currency": "USD"},
                    "observations": {},
                }

        engine = ScreeningEngine(data_dir=str(tmp_path))
        monkeypatch.setattr(
            engine,
            "_resolve_ticker",
            lambda ticker: (
                DummyTicker(),
                {
                    "longName": "Mock Co",
                    "currency": "USD",
                    "sector": {"malformed": True},
                },
                "etf",
            ),
        )

        result = engine._screen_single("MOCK")

        assert result.error is not None
        assert result.sector is None

    def test_fii_market_freshness_includes_treasury_acquisition(self, tmp_path, monkeypatch):
        treasury_at = (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat(timespec="seconds")
        erp_at = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat(timespec="seconds")
        crp_at = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(timespec="seconds")
        monkeypatch.setattr(
            "server.features.stock_selection.valuation.fetch_us_risk_free_rate",
            lambda: SourcedFloat(
                0.04,
                source_fetched_at=treasury_at,
                sha256="a" * 64,
                observation_as_of=treasury_at,
            ),
        )
        monkeypatch.setattr(
            "server.features.stock_selection.valuation.fetch_us_erp",
            lambda _data_dir: SourcedFloat(0.05, source_fetched_at=erp_at, sha256="b" * 64),
        )
        monkeypatch.setattr(
            "server.features.stock_selection.valuation.fetch_br_country_risk",
            lambda _data_dir: SourcedFloat(0.03, source_fetched_at=crp_at, sha256="c" * 64),
        )
        monkeypatch.setattr("server.features.stock_selection.valuation.fetch_br_risk_free_rate", lambda: 0.1)

        params = stock_screening.fetch_fii_market_params(str(tmp_path))

        assert params.fetched_at == treasury_at

    def test_fii_quality_uses_selected_provider_dividends_not_auxiliary_yield(self, tmp_path, monkeypatch):
        class OfflineFII:
            info = {
                "longName": "Synthetic FII",
                "currency": "BRL",
                "beta": 0.5,
                "quoteType": "EQUITY",
                "sector": "Real Estate",
                "industry": "REIT—Diversified",
            }
            financials = pd.DataFrame()
            balance_sheet = pd.DataFrame()
            cashflow = pd.DataFrame()

            def get_dividends(self, period):
                return pd.Series(
                    [2.0, 2.0, 2.0, 2.0],
                    index=pd.DatetimeIndex(
                        [pd.Timestamp.now(tz="UTC") - pd.Timedelta(days=days) for days in (300, 200, 100, 10)]
                    ),
                )

            def history(self, **_query):
                observed_at = pd.Timestamp.now(tz="UTC") - pd.Timedelta(minutes=1)
                return pd.DataFrame({"Close": [100.0]}, index=pd.DatetimeIndex([observed_at]))

        ticker = TickerData("HGLG11.SA")
        ticker._TickerData__yf = OfflineFII()
        info = ticker.info
        funds = fund_fixture({"HGLG11.SA": fund_answer("HGLG11.SA")})
        engine = ScreeningEngine(data_dir=str(tmp_path), fund_provider=funds.provider(binding=FII_BINDING))
        engine._resolved_tickers["HGLG11.SA"] = (ticker, info, "fii")
        engine.set_fii_params(FIIMarketParams(coe_damo=0.12, perpetual_growth=0.05))
        monkeypatch.setattr(stock_screening, "_get_price_momentum", lambda _ticker, **_kwargs: None)

        result = engine._screen_single("HGLG11.SA")

        assert result.error is None
        assert result.valor_patrimonial == 166.41
        assert result.dy_12m == 0.50
        assert result.annual_dividend == 8.0
        assert result.pv_damo == 120.0
        assert result.p_pv_damo == 0.8333
        assert result.data_provenance["observations"]["dividends"]["status"] == "observed"
        validate_quality_result_dict(result.to_dict())

        funds.funds["HGLG11.SA"] = fund_answer(
            "HGLG11.SA", dy_12m=None, warnings=["FundsExplorer 12-month dividend yield is unavailable"]
        )
        without_display_yield = engine._screen_single("HGLG11.SA")

        assert without_display_yield.valor_patrimonial == 166.41
        assert without_display_yield.dy_12m is None
        assert without_display_yield.pv_damo == 120.0
        assert without_display_yield.p_pv_damo == 0.8333
        assert "FundsExplorer 12-month dividend yield is unavailable" in without_display_yield.warnings
        validate_quality_result_dict(without_display_yield.to_dict())

        funds.funds["HGLG11.SA"] = fund_answer(
            "HGLG11.SA",
            response_url=None,
            provider_ticker=None,
            valor_patrimonial=None,
            dy_12m=None,
            fetched_at=None,
            error="synthetic auxiliary outage",
        )
        without_auxiliary = engine._screen_single("HGLG11.SA")

        assert without_auxiliary.dy_12m is None
        assert without_auxiliary.pv_damo == 120.0
        assert without_auxiliary.p_pv_damo == 0.8333
        assert "FundsExplorer display data unavailable" in without_auxiliary.warnings
        unavailable = without_auxiliary.data_provenance["auxiliary"]["fii_fundamentals"]
        assert unavailable["status"] == "unavailable"
        assert unavailable["attempted_at"] is not None
        assert unavailable["source_fetched_at"] is None
        validate_quality_result_dict(without_auxiliary.to_dict())

        funds.fault = lambda *_args: RuntimeError("synthetic provider failure")
        thrown_auxiliary = engine._screen_single("HGLG11.SA")
        unavailable = thrown_auxiliary.data_provenance["auxiliary"]["fii_fundamentals"]

        assert unavailable["status"] == "unavailable"
        assert unavailable["attempted_at"] is not None
        assert unavailable["source_fetched_at"] is None
        assert thrown_auxiliary.valor_patrimonial is None
        validate_quality_result_dict(thrown_auxiliary.to_dict())

    def test_missing_price_currency_fails_closed(self, tmp_path, monkeypatch):
        class DummyTicker:
            info = {"longName": "MockCo"}

            def provenance(self):
                return {"provider": "yfinance", "ticker": "MOCK", "observations": {}}

        engine = ScreeningEngine(data_dir=str(tmp_path))
        monkeypatch.setattr(engine, "_make_ticker", lambda ticker: DummyTicker())

        result = engine._screen_single("MOCK")

        assert result.currency is None
        assert result.quality_score is None
        assert "Diagnostic ID:" in result.error

    def test_normalizes_before_deduping_brazil_tickers(self):
        assert _normalize_unique_tickers(["hglg11", "HGLG11.SA", "PETR4", "PETR4.SA"]) == [
            "HGLG11.SA",
            "PETR4.SA",
        ]

    def test_run_dedupes_normalized_tickers(self, tmp_path, monkeypatch):
        engine = ScreeningEngine(data_dir=str(tmp_path))
        calls = []

        def fake_screen(ticker):
            calls.append(ticker)
            return _valid_cached_quality_result(
                ticker,
                type="fii",
                f_score=None,
                f_score_max=None,
                f_breakdown=None,
            )

        monkeypatch.setattr(engine, "_screen_single", fake_screen)

        result = engine.run(["hglg11", "HGLG11.SA"], force_refresh=True)

        assert calls == ["HGLG11.SA"]
        assert [row["ticker"] for row in result["results"]] == ["HGLG11.SA"]
        assert result["meta"]["total"] == 1

    def test_stock_quality_score_is_populated(self, tmp_path, monkeypatch):
        class DummyTicker:
            info = {"longName": "MockCo", "currency": "USD"}

            def history(self, period):
                return pd.DataFrame(
                    {"Close": [100.0]},
                    index=pd.DatetimeIndex([pd.Timestamp.now(tz="UTC")]),
                )

        perfect = NonFinancialFScore(**{f.name: 1 for f in fields(NonFinancialFScore)})
        metrics = {
            "roic": 0.25,
            "debt_to_equity": 0.3,
            "current_ratio": 2.5,
            "revenue_growth_3y_cagr": 0.20,
            "gross_margin_trend": 0.03,
            "operating_margin_trend": 0.03,
        }
        engine = ScreeningEngine(data_dir=str(tmp_path))

        monkeypatch.setattr(engine, "_make_ticker", lambda ticker: DummyTicker())
        monkeypatch.setattr(stock_screening, "detect_asset_type", lambda ticker, info: "stock")
        monkeypatch.setattr(stock_screening, "compute_fscore_nonfinancial", lambda ticker, info: perfect)
        monkeypatch.setattr(stock_screening, "compute_quality_metrics", lambda ticker, info: metrics)
        monkeypatch.setattr(stock_screening, "compute_fscore_sma", lambda *args, **kwargs: (None, None, None))
        monkeypatch.setattr(stock_screening, "_get_eps_momentum", lambda ticker, **_kwargs: None)
        monkeypatch.setattr(stock_screening, "_get_price_momentum", lambda ticker, **_kwargs: None)

        result = engine._screen_single("MOCK")

        assert result.quality_score == compute_composite_score(
            perfect.score,
            perfect.max_score,
            metrics,
        )

    def test_screening_request_horizon_owns_every_quality_time_series(self, tmp_path, monkeypatch):
        class DummyTicker:
            def history(self, period):
                return pd.DataFrame(
                    {"Close": [100.0]},
                    index=pd.DatetimeIndex([pd.Timestamp.now(tz="UTC")]),
                )

        perfect = NonFinancialFScore(**{field.name: 1 for field in fields(NonFinancialFScore)})
        observed: dict[str, int] = {}
        engine = ScreeningEngine(data_dir=str(tmp_path), sma_periods=10)
        monkeypatch.setattr(
            engine,
            "_resolve_ticker",
            lambda _ticker: (
                DummyTicker(),
                {"longName": "MockCo", "currency": "USD", "financialCurrency": "USD"},
                "stock",
            ),
        )
        monkeypatch.setattr(stock_screening, "compute_fscore_nonfinancial", lambda *_args: perfect)
        monkeypatch.setattr(stock_screening, "compute_quality_metrics", lambda *_args: {})

        def fake_sma(*_args, sma_periods, **_kwargs):
            observed["sma"] = sma_periods
            return 10.0, [10] * sma_periods, None

        def fake_eps(_ticker, *, periods):
            observed["eps"] = periods
            return 1.0

        def fake_price(_ticker, *, years):
            observed["price"] = years
            return 1.0

        monkeypatch.setattr(stock_screening, "compute_fscore_sma", fake_sma)
        monkeypatch.setattr(stock_screening, "_get_eps_momentum", fake_eps)
        monkeypatch.setattr(stock_screening, "_get_price_momentum", fake_price)

        result = engine._screen_single("MOCK")

        assert result.error is None
        assert observed == {"sma": 10, "eps": 10, "price": 10}

    def test_gapped_eps_does_not_publish_provider_peg_fallback(self, tmp_path, monkeypatch):
        income = _make_income_stmt(
            ni=[110, 100],
            revenue=[1100, 1000],
            gross_profit=[550, 400],
            diluted_eps=[11, 10],
        )
        income.columns = pd.to_datetime(["2025-12-31", "2023-12-31"])

        class DummyTicker:
            financials = income
            balance_sheet = pd.DataFrame()
            cashflow = pd.DataFrame()

            def history(self, period):
                return pd.DataFrame(
                    {"Close": [100.0]},
                    index=pd.DatetimeIndex([pd.Timestamp.now(tz="UTC")]),
                )

            def provenance(self):
                return {"provider": "yfinance", "ticker": "MOCK", "observations": {}}

        perfect = NonFinancialFScore(**{field.name: 1 for field in fields(NonFinancialFScore)})
        engine = ScreeningEngine(data_dir=str(tmp_path))
        monkeypatch.setattr(
            engine,
            "_resolve_ticker",
            lambda _ticker: (
                DummyTicker(),
                {
                    "longName": "MockCo",
                    "currency": "USD",
                    "financialCurrency": "USD",
                    "trailingPE": 20.0,
                    "pegRatio": 0.5,
                },
                "stock",
            ),
        )
        monkeypatch.setattr(stock_screening, "compute_fscore_nonfinancial", lambda *_args: perfect)
        monkeypatch.setattr(stock_screening, "compute_quality_metrics", lambda *_args: {})
        monkeypatch.setattr(stock_screening, "compute_fscore_sma", lambda *_args, **_kwargs: (None, None, None))
        monkeypatch.setattr(stock_screening, "_get_eps_momentum", lambda _ticker, **_kwargs: None)
        monkeypatch.setattr(stock_screening, "_get_price_momentum", lambda _ticker, **_kwargs: None)

        result = engine._screen_single("MOCK")

        assert result.pe_ratio == 20.0
        assert result.peg_ratio is None

    def test_cross_currency_stock_keeps_statement_quality_but_suppresses_price_ratios(self, tmp_path, monkeypatch):
        perfect = NonFinancialFScore(**{field.name: 1 for field in fields(NonFinancialFScore)})
        observed_at = datetime.now(timezone.utc).isoformat()

        class DummyTicker:
            def history(self, period):
                return pd.DataFrame({"Close": [100.0]}, index=pd.DatetimeIndex([pd.Timestamp(observed_at)]))

            def provenance(self):
                return {
                    "provider": "yfinance",
                    "ticker": "ADR",
                    "denominations": {"price_currency": "USD", "statement_currency": "EUR"},
                    "observations": {},
                }

        engine = ScreeningEngine(data_dir=str(tmp_path))
        monkeypatch.setattr(
            engine,
            "_resolve_ticker",
            lambda _ticker: (
                DummyTicker(),
                {
                    "longName": "Synthetic ADR",
                    "currency": "USD",
                    "financialCurrency": "EUR",
                    "marketCap": 1_000_000.0,
                    "trailingPE": 12.0,
                },
                "stock",
            ),
        )
        monkeypatch.setattr(stock_screening, "compute_fscore_nonfinancial", lambda *_args: perfect)
        monkeypatch.setattr(
            stock_screening,
            "compute_quality_metrics",
            lambda _ticker, info: {"free_cash_flow_yield": 0.05} if info["marketCap"] else {},
        )
        monkeypatch.setattr(stock_screening, "compute_fscore_sma", lambda *_args, **_kwargs: (None, None, None))
        monkeypatch.setattr(stock_screening, "_get_eps_momentum", lambda _ticker, **_kwargs: 1.0)
        monkeypatch.setattr(stock_screening, "_get_price_momentum", lambda _ticker, **_kwargs: 1.0)

        result = engine._screen_single("ADR")

        assert result.error is None
        assert result.f_score == result.f_score_max == 18
        assert result.eps_momentum == 1.0
        assert result.pe_ratio is None
        assert result.peg_ratio is None
        assert result.free_cash_flow_yield is None
        assert any("statement and price currencies" in warning for warning in result.warnings)


def _valid_cached_quality_result(ticker, *, cached_at=None, **overrides):
    observed_at = cached_at or datetime.now(timezone.utc).isoformat()
    score = overrides.get("f_score", 10)
    breakdown = (
        {field.name: int(index < score) for index, field in enumerate(fields(NonFinancialFScore))}
        if isinstance(score, int) and not isinstance(score, bool)
        else None
    )
    values = {
        "ticker": ticker,
        "name": ticker,
        "type": "stock",
        "currency": "USD",
        "price": 100.0,
        "f_score": 10,
        "f_score_max": 18,
        "f_breakdown": breakdown,
        "cached_at": observed_at,
        "data_provenance": {
            "provider": "yfinance",
            "ticker": ticker,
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
    }
    values.update(overrides)
    if "statement_currency" not in overrides:
        values["statement_currency"] = None if values["type"] == "etf" else values["currency"]
    values["data_provenance"].setdefault(
        "denominations",
        {
            "price_currency": values["currency"],
            "statement_currency": values["statement_currency"],
        },
    )
    if is_brazilian_fii_candidate(ticker) and "asset_identity" not in values["data_provenance"]:
        values["data_provenance"]["asset_identity"] = {
            "schema_version": 1,
            "quote_type": "ETF" if values["type"] == "etf" else "EQUITY",
            "sector": "" if values["type"] == "etf" else "real estate",
            "industry": "" if values["type"] == "etf" else "reit—diversified",
        }
    if values["type"] == "fii" and "auxiliary" not in values["data_provenance"]:
        values["data_provenance"]["auxiliary"] = {
            "fii_fundamentals": {
                "source": f"https://www.fundsexplorer.com.br/funds/{ticker.removesuffix('.SA').lower()}",
                "retrieved_at": values["cached_at"],
                "attempted_at": values["cached_at"],
                "source_fetched_at": None,
                "sha256": None,
                "status": "unavailable",
            }
        }
    return QualityResult(**values)


def test_transient_auxiliary_outage_is_not_persisted_for_the_full_quality_ttl(tmp_path):
    result = _valid_cached_quality_result("AAPL")
    result.data_provenance["auxiliary"] = {
        "fii_fundamentals": {
            "source": "https://example.invalid/fundamentals",
            "retrieved_at": result.cached_at,
            "attempted_at": result.cached_at,
            "source_fetched_at": None,
            "sha256": None,
            "status": "unavailable",
        }
    }

    identity = _screening_cache_identity("AAPL")
    _write_cache(str(tmp_path), result, identity=identity)

    assert not (tmp_path / "cache" / "screening" / "yfinance" / "AAPL.json").exists()
    assert result.cache_identity == identity
    validate_quality_result_dict(result.to_dict(), expected_identity=identity)


def test_unavailable_auxiliary_provenance_still_requires_valid_nonfuture_timestamps():
    result = _valid_cached_quality_result("AAPL")
    future = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    result.data_provenance["auxiliary"] = {
        "fii_fundamentals": {
            "source": "https://example.invalid/fundamentals",
            "retrieved_at": future,
            "attempted_at": future,
            "source_fetched_at": None,
            "sha256": None,
            "status": "unavailable",
        }
    }

    with pytest.raises(ValueError, match="malformed quality row"):
        validate_quality_result_dict(result.to_dict())


def test_successful_fii_row_requires_exact_auxiliary_attempt_identity():
    fii_fields = {"type": "fii", "f_score": None, "f_score_max": None, "f_breakdown": None}
    missing = _valid_cached_quality_result("HGLG11.SA", **fii_fields)
    del missing.data_provenance["auxiliary"]
    with pytest.raises(ValueError, match="malformed quality row"):
        validate_quality_result_dict(missing.to_dict())

    mismatched = _valid_cached_quality_result("HGLG11.SA", **fii_fields)
    mismatched.data_provenance["auxiliary"]["fii_fundamentals"]["source"] = (
        "https://www.fundsexplorer.com.br/funds/knri11"
    )
    with pytest.raises(ValueError, match="malformed quality row"):
        validate_quality_result_dict(mismatched.to_dict())


def _valid_sharadar_quality_provenance(ticker: str, observed_at: str) -> dict:
    anchor = pd.Timestamp(observed_at).tz_convert("UTC").normalize().tz_localize(None)
    current_start = (anchor - pd.Timedelta(days=15)).date().isoformat()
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
    return {
        "provider": "sharadar",
        "ticker": ticker,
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
                "financials": "d",
                "balance_sheet": "e",
                "cashflow": "f",
            }.items()
        },
        "source_observation_schema_version": SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
        "source_observations": [
            {
                "source": "SHARADAR/TICKERS",
                "identity": metadata_identity,
                "source_fetched_at": observed_at,
                "sha256": "1" * 64,
            },
            {
                "source": "SHARADAR/SF1",
                "identity": sf1_identity,
                "source_fetched_at": observed_at,
                "sha256": "2" * 64,
            },
            {
                "source": "SHARADAR/SEP",
                "identity": price_identity,
                "source_fetched_at": observed_at,
                "sha256": "3" * 64,
            },
        ],
    }


class TestScreeningCache:
    def test_cross_currency_quality_suppresses_price_statement_metrics(self):
        result = _valid_cached_quality_result(
            "ADR",
            statement_currency="EUR",
            pe_ratio=None,
            peg_ratio=None,
            free_cash_flow_yield=None,
        ).to_dict()
        result["data_provenance"]["denominations"]["statement_currency"] = "EUR"

        validate_quality_result_dict(result)

        result["pe_ratio"] = 12.0
        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_provenance_binds_exact_statement_denomination(self):
        result = _valid_cached_quality_result("AAPL").to_dict()
        result["data_provenance"]["denominations"]["statement_currency"] = "EUR"

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_b3_candidate_provenance_requires_affirmative_asset_identity(self):
        result = _valid_cached_quality_result(
            "HGLG11.SA",
            type="fii",
            currency="BRL",
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
        ).to_dict()

        validate_quality_result_dict(result)

        del result["data_provenance"]["asset_identity"]
        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

        result["data_provenance"]["asset_identity"] = {
            "schema_version": 1,
            "quote_type": "EQUITY",
            "sector": "financial services",
            "industry": "banks—diversified",
        }
        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_ticker_data_publishes_bounded_b3_asset_identity(self):
        ticker = TickerData("HGLG11.SA")
        ticker._memo["info"] = {
            "quoteType": "EQUITY",
            "sector": "Real Estate",
            "industry": "REIT—Industrial",
        }

        assert ticker.provenance()["asset_identity"] == {
            "schema_version": 1,
            "quote_type": "EQUITY",
            "sector": "real estate",
            "industry": "reit—industrial",
        }

    def test_quality_result_requires_cashflow_for_nonfinancial_stock(self):
        result = _valid_cached_quality_result("AAPL").to_dict()
        del result["data_provenance"]["observations"]["cashflow"]

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    @pytest.mark.parametrize("required_observation", ["financials", "balance_sheet"])
    def test_financial_quality_result_requires_each_consumed_statement(self, required_observation):
        score = 5
        breakdown = {field.name: int(index < score) for index, field in enumerate(fields(FinancialFScore))}
        result = _valid_cached_quality_result(
            "JPM",
            type="financial",
            f_score=score,
            f_score_max=len(breakdown),
            f_breakdown=breakdown,
        ).to_dict()
        del result["data_provenance"]["observations"]["cashflow"]
        del result["data_provenance"]["observations"][required_observation]

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_accepts_safe_diagnostic_error_row(self):
        result = QualityResult(
            ticker="AAPL",
            error="Screening inputs are unavailable. Diagnostic ID: abc123def456.",
            diagnostic_id="abc123def456",
            cached_at=datetime.now(timezone.utc).isoformat(),
        ).to_dict()

        validate_quality_result_dict(result)

    def test_quality_result_rejects_raw_error_text_even_with_diagnostic_id(self):
        synthetic_path = "/Users/" + "example/private/provider.json"
        result = QualityResult(
            ticker="AAPL",
            error=f"{synthetic_path} failed. Diagnostic ID: abc123def456.",
            diagnostic_id="abc123def456",
            cached_at=datetime.now(timezone.utc).isoformat(),
        ).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_rejects_future_observation_as_of(self):
        result = _valid_cached_quality_result("AAPL").to_dict()
        result["data_provenance"]["observations"]["history"]["as_of"] = (
            datetime.now(timezone.utc) + timedelta(days=1)
        ).isoformat()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_rejects_current_price_after_seven_day_rollover(self):
        result = _valid_cached_quality_result(
            "AAPL",
            cached_at=(datetime.now(timezone.utc) - timedelta(hours=2)).isoformat(),
        ).to_dict()
        result["data_provenance"]["observations"]["history"]["as_of"] = (
            datetime.now(timezone.utc) - timedelta(days=7, hours=1)
        ).isoformat()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_allows_explicitly_unavailable_optional_history_only(self):
        result = _valid_cached_quality_result("AAPL").to_dict()
        result["data_provenance"]["observations"]["history:monthly"] = {
            "source": "yfinance",
            "retrieved_at": datetime.now(timezone.utc).isoformat(),
            "as_of": None,
            "sha256": "e" * 64,
            "rows": 0,
            "columns": 0,
            "status": "unavailable",
        }

        validate_quality_result_dict(result)

        result["data_provenance"]["observations"]["cashflow"] = dict(
            result["data_provenance"]["observations"]["history:monthly"]
        )
        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("sector", {"malformed": True}),
            ("segmento", "x" * 201),
            ("gestor", "Manager\nInjected"),
        ],
    )
    def test_quality_result_rejects_unsafe_display_metadata(self, field, value):
        result = _valid_cached_quality_result("AAPL", **{field: value}).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_confirmed_brazilian_etf_quality_row_is_valid(self):
        result = _valid_cached_quality_result(
            "ABCD11.SA",
            type="etf",
            currency="BRL",
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
            warnings=["ETFs skipped — no fundamental screening"],
        ).to_dict()

        validate_quality_result_dict(result)

    def test_confirmed_brazilian_etf_keeps_requested_provider(self):
        engine = ScreeningEngine.__new__(ScreeningEngine)
        engine._data_source = "sharadar"
        engine._provider = MagicMock(provider_id="sharadar")
        engine._provider.info.return_value = {"quoteType": "ETF"}
        engine._resolved_tickers = {}
        engine._provider_faults = {}

        ticker, info, asset_type = engine._resolve_ticker("ABCD11.SA")

        assert ticker.source == "sharadar"
        assert info["quoteType"] == "ETF"
        assert asset_type == "etf"
        assert engine._effective_source("ABCD11.SA") == "sharadar"

    def test_ambiguous_brazilian_suffix_fails_closed_without_provider_metadata(self):
        engine = ScreeningEngine.__new__(ScreeningEngine)
        engine._data_source = "yfinance"
        engine._provider = None
        engine._resolved_tickers = {}
        engine._provider_faults = {}
        ticker = MagicMock()
        ticker.info = {}
        engine._make_ticker = MagicMock(return_value=ticker)

        with pytest.raises(ScreeningDataUnavailable, match="metadata is unavailable"):
            engine._resolve_ticker("ABCD11.SA")

    def test_ambiguous_brazilian_suffix_fails_closed_with_incomplete_provider_metadata(self):
        engine = ScreeningEngine.__new__(ScreeningEngine)
        engine._data_source = "yfinance"
        engine._provider = None
        engine._resolved_tickers = {}
        engine._provider_faults = {}
        ticker = MagicMock()
        ticker.info = {"currency": "BRL"}
        engine._make_ticker = MagicMock(return_value=ticker)

        with pytest.raises(ScreeningDataUnavailable, match="Brazilian ticker classification"):
            engine._resolve_ticker("ABCD11.SA")

    def test_b3_unit_metadata_never_enters_the_fii_provider_exception(self):
        engine = ScreeningEngine.__new__(ScreeningEngine)
        engine._data_source = "sharadar"
        engine._provider = MagicMock(provider_id="sharadar")
        engine._provider.info.return_value = {"quoteType": "EQUITY"}
        engine._resolved_tickers = {}
        engine._provider_faults = {}
        fallback = MagicMock(source="yfinance")
        fallback.info = {"quoteType": "EQUITY", "sector": "Financial Services", "industry": "Banks—Diversified"}

        with (
            patch("server.features.stock_selection.stock_screening.TickerData", return_value=fallback),
            pytest.raises(ScreeningDataUnavailable, match="confirmed non-FII"),
        ):
            engine._resolve_ticker("BPAC11.SA")

    def test_quality_error_row_rejects_retained_success_values(self):
        result = QualityResult(
            ticker="AAPL",
            price=100.0,
            cached_at=datetime.now(timezone.utc).isoformat(),
            error="Screening inputs are unavailable. Diagnostic ID: abc123def456.",
            diagnostic_id="abc123def456",
        ).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_fii_row_rejects_non_positive_damodaran_value(self):
        result = _valid_cached_quality_result(
            "NEG11.SA",
            type="fii",
            currency="BRL",
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
            pv_damo=-100.0,
            p_pv_damo=-1.0,
        ).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_fii_row_rejects_inconsistent_damodaran_ratio(self):
        result = _valid_cached_quality_result(
            "HGLG11.SA",
            type="fii",
            currency="BRL",
            price=100.0,
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
            pv_damo=200.0,
            p_pv_damo=0.9,
        ).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    @pytest.mark.parametrize(
        ("suffix", "present_value", "ratio"),
        [("10y", 117.65, 0.8499), ("5y", 125.0, 0.7999), ("damo", 117.65, 0.8499)],
    )
    def test_fii_row_rejects_one_unit_published_ratio_mutations(self, suffix, present_value, ratio):
        result = _valid_cached_quality_result(
            "HGLG11.SA",
            type="fii",
            currency="BRL",
            price=100.0,
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
            **{f"pv_{suffix}": present_value, f"p_pv_{suffix}": ratio, "avg_p_pv": ratio},
        ).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_fii_row_rejects_an_average_ratio_unbound_from_published_methods(self):
        result = _valid_cached_quality_result(
            "HGLG11.SA",
            type="fii",
            currency="BRL",
            price=100.0,
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
            pv_damo=100.0,
            p_pv_damo=1.0,
            avg_p_pv=0.9999,
        ).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_write_read_cycle(self, tmp_path):
        result = _valid_cached_quality_result(
            "AAPL",
            name="Apple Inc.",
            f_score=14,
            f_score_max=18,
            quality_score=75.0,
        )
        _write_cache(str(tmp_path), result)
        loaded = _read_cache(str(tmp_path), "AAPL")
        assert loaded is not None
        assert loaded.ticker == "AAPL"
        assert loaded.f_score == 14
        assert loaded.f_score_max == 18
        assert loaded.quality_score == 75.0

    def test_cache_rejects_hash_valid_malformed_result(self, tmp_path):
        result = _valid_cached_quality_result("AAPL", f_score_sma=12.0)
        _write_cache(str(tmp_path), result)
        path = tmp_path / "cache" / "screening" / "yfinance" / "AAPL.json"
        envelope = json.loads(path.read_text())
        envelope["result"]["f_score_sma"] = {"malformed": True}
        serialized = json.dumps(envelope["result"], sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        envelope["result_sha256"] = hashlib.sha256(serialized).hexdigest()
        path.write_text(json.dumps(envelope))

        assert _read_cache(str(tmp_path), "AAPL") is None

    def test_cache_rejects_future_result_timestamp(self, tmp_path):
        future = (datetime.now(timezone.utc) + timedelta(days=3650)).isoformat()
        result = _valid_cached_quality_result("AAPL", cached_at=future)

        with pytest.raises(ValueError, match="malformed Stock Selection result"):
            _write_cache(str(tmp_path), result)

    def test_quality_result_rejects_boolean_fscore_breakdown(self):
        result = _valid_cached_quality_result("AAPL", f_breakdown={"positive_roa": True}).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_rejects_score_that_disagrees_with_breakdown(self):
        result = _valid_cached_quality_result("AAPL").to_dict()
        result["f_score"] = 11

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_rejects_cross_ticker_sharadar_provenance(self):
        observed_at = datetime.now(timezone.utc).isoformat()
        result = _valid_cached_quality_result(
            "AAPL",
            data_provenance={
                "provider": "sharadar",
                "ticker": "AAPL",
                "observations": {
                    key: {
                        "source": "sharadar",
                        "retrieved_at": observed_at,
                        "as_of": observed_at,
                        "sha256": digest * 64,
                    }
                    for key, digest in {
                        "history": "a",
                        "financials": "d",
                        "balance_sheet": "e",
                        "cashflow": "f",
                    }.items()
                },
                "source_observations": [
                    {
                        "source": "SHARADAR/SEP",
                        "identity": {
                            "provider": "sharadar",
                            "table": "SEP",
                            "ticker": "MSFT",
                        },
                        "source_fetched_at": observed_at,
                        "sha256": "b" * 64,
                    }
                ],
            },
        ).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_rejects_embedded_sa_alias_provenance(self):
        observed_at = datetime.now(timezone.utc).isoformat()
        result = _valid_cached_quality_result(
            "BRK.SA.B",
            data_provenance={
                "provider": "sharadar",
                "ticker": "BRK.SA.B",
                "observations": {
                    "history": {
                        "source": "sharadar",
                        "retrieved_at": observed_at,
                        "as_of": observed_at,
                        "sha256": "a" * 64,
                    }
                },
                "source_observations": [
                    {
                        "source": "SHARADAR/SEP",
                        "identity": {"provider": "sharadar", "table": "SEP", "ticker": "BRK.B"},
                        "source_fetched_at": observed_at,
                        "sha256": "b" * 64,
                    }
                ],
            },
        ).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_accepts_exact_bound_sharadar_provenance(self):
        observed_at = datetime.now(timezone.utc).isoformat()
        result = _valid_cached_quality_result(
            "AAPL",
            data_provenance=_valid_sharadar_quality_provenance("AAPL", observed_at),
        ).to_dict()

        validate_quality_result_dict(result)

    def test_quality_result_binds_sharadar_momentum_query_to_analysis_periods(self):
        observed_at = datetime.now(timezone.utc).isoformat()
        provenance = _valid_sharadar_quality_provenance("AAPL", observed_at)
        anchor = pd.Timestamp(observed_at).tz_convert("UTC").normalize().tz_localize(None)
        start = (anchor - pd.DateOffset(years=3) - pd.Timedelta(days=7)).date().isoformat()
        key = 'history:{"auto_adjust":false,"interval":"1mo","period":"3y","timeout":10}'
        metadata_identity = next(
            entry["identity"] for entry in provenance["source_observations"] if entry["identity"]["table"] == "TICKERS"
        )
        momentum_identity = {
            "provider": "sharadar",
            "table": "SEP",
            "ticker": "AAPL",
            "start": start,
        }
        provenance["observations"][key] = {
            "source": "sharadar",
            "retrieved_at": observed_at,
            "as_of": observed_at,
            "sha256": "6" * 64,
            "source_identities": [metadata_identity, momentum_identity],
        }
        provenance["source_observations"].append(
            {
                "source": "SHARADAR/SEP",
                "identity": momentum_identity,
                "source_fetched_at": observed_at,
                "sha256": "6" * 64,
            }
        )
        identity = _screening_cache_identity("AAPL", "sharadar", sma_periods=3)
        result = _valid_cached_quality_result(
            "AAPL",
            data_provenance=provenance,
            cache_identity=identity,
        ).to_dict()

        validate_quality_result_dict(result, expected_identity=identity)

        wrong_identity = _screening_cache_identity("AAPL", "sharadar", sma_periods=10)
        result["cache_identity"] = wrong_identity
        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result, expected_identity=wrong_identity)

    def test_quality_result_rejects_unbound_unused_sharadar_evidence(self):
        observed_at = datetime.now(timezone.utc).isoformat()
        provenance = _valid_sharadar_quality_provenance("AAPL", observed_at)
        provenance["source_observations"].append(
            {
                "source": "SHARADAR/SFP",
                "identity": {
                    "provider": "sharadar",
                    "table": "SFP",
                    "ticker": "SPY",
                    "start": "2019-01-01",
                },
                "source_fetched_at": observed_at,
                "sha256": "9" * 64,
            }
        )
        result = _valid_cached_quality_result("AAPL", data_provenance=provenance).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_quality_result_rejects_bound_unused_sharadar_beta_evidence(self):
        observed_at = datetime.now(timezone.utc).isoformat()
        provenance = _valid_sharadar_quality_provenance("AAPL", observed_at)
        anchor = pd.Timestamp(observed_at).tz_convert("UTC").normalize().tz_localize(None)
        beta_start = (anchor - pd.DateOffset(years=5, months=2)).date().isoformat()
        metadata_identity = next(
            entry["identity"] for entry in provenance["source_observations"] if entry["identity"]["table"] == "TICKERS"
        )
        sf1_identity = next(
            entry["identity"] for entry in provenance["source_observations"] if entry["identity"]["table"] == "SF1"
        )
        target_identity = {
            "provider": "sharadar",
            "table": "SEP",
            "ticker": "AAPL",
            "start": beta_start,
        }
        benchmark_identity = {
            "provider": "sharadar",
            "table": "SFP",
            "ticker": "SPY",
            "start": beta_start,
        }
        provenance["source_observations"].extend(
            [
                {
                    "source": "SHARADAR/SEP",
                    "identity": target_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "8" * 64,
                },
                {
                    "source": "SHARADAR/SFP",
                    "identity": benchmark_identity,
                    "source_fetched_at": observed_at,
                    "sha256": "9" * 64,
                },
            ]
        )
        provenance["observations"]["info"] = {
            "source": "sharadar",
            "retrieved_at": observed_at,
            "as_of": observed_at,
            "sha256": "7" * 64,
            "source_identities": [
                metadata_identity,
                sf1_identity,
                target_identity,
                benchmark_identity,
            ],
        }
        result = _valid_cached_quality_result("AAPL", data_provenance=provenance).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    @pytest.mark.parametrize(
        "mutation",
        ["missing_version", "missing_dimension", "missing_start", "missing_tickers", "missing_sf1", "missing_sep"],
    )
    def test_quality_result_rejects_incomplete_sharadar_query_lineage(self, mutation):
        observed_at = datetime.now(timezone.utc).isoformat()
        provenance = copy.deepcopy(_valid_sharadar_quality_provenance("AAPL", observed_at))
        if mutation == "missing_version":
            provenance.pop("source_observation_schema_version")
        elif mutation == "missing_dimension":
            next(entry for entry in provenance["source_observations"] if entry["identity"]["table"] == "SF1")[
                "identity"
            ].pop("dimension")
        elif mutation == "missing_start":
            next(entry for entry in provenance["source_observations"] if entry["identity"]["table"] == "SEP")[
                "identity"
            ].pop("start")
        else:
            table = mutation.removeprefix("missing_").upper()
            provenance["source_observations"] = [
                entry for entry in provenance["source_observations"] if entry["identity"]["table"] != table
            ]
        result = _valid_cached_quality_result("AAPL", data_provenance=provenance).to_dict()

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result)

    def test_expired_cache_returns_none(self, tmp_path):
        fresh_provenance = _valid_cached_quality_result("MSFT").data_provenance
        result = _valid_cached_quality_result(
            "MSFT",
            cached_at=(datetime.now(timezone.utc) - timedelta(days=10)).isoformat(),
            data_provenance=fresh_provenance,
        )
        _write_cache(str(tmp_path), result)
        loaded = _read_cache(str(tmp_path), "MSFT")
        assert loaded is None

    def test_corrupted_cache_returns_none(self, tmp_path):
        cache_dir = tmp_path / "cache" / "screening" / "yfinance"
        cache_dir.mkdir(parents=True)
        (cache_dir / "BAD.json").write_text("not valid json{{{")
        loaded = _read_cache(str(tmp_path), "BAD")
        assert loaded is None

    def test_cache_identity_includes_sma_and_stable_fii_inputs(self, tmp_path):
        params = FIIMarketParams(
            us_rf=0.04,
            us_erp=0.05,
            erp=0.03,
            beta_re=0.7,
            provenance={
                "us_rf": {
                    "source": "synthetic:^TNX",
                    "status": "observed",
                    "retrieved_at": "2026-08-06T10:00:00Z",
                }
            },
        )
        identity = _screening_cache_identity(
            "HGLG11.SA",
            sma_periods=3,
            fii_params=params,
        )
        result = _valid_cached_quality_result(
            "HGLG11.SA",
            type="fii",
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
        )
        result.valor_patrimonial = 100.0
        result.data_provenance["auxiliary"]["fii_fundamentals"].update(
            source_fetched_at=result.cached_at,
            sha256="f" * 64,
            status="observed",
        )
        _write_cache(str(tmp_path), result, identity=identity)

        assert _read_cache(str(tmp_path), "HGLG11.SA", identity=identity) is not None
        assert (
            _read_cache(
                str(tmp_path),
                "HGLG11.SA",
                identity=_screening_cache_identity("HGLG11.SA", sma_periods=4, fii_params=params),
            )
            is None
        )
        later = FIIMarketParams(
            us_rf=params.us_rf,
            us_erp=params.us_erp,
            erp=params.erp,
            beta_re=params.beta_re,
            provenance={
                "us_rf": {
                    "source": "synthetic:^TNX",
                    "status": "observed",
                    "retrieved_at": "2026-08-06T11:00:00Z",
                }
            },
        )
        assert identity == _screening_cache_identity("HGLG11.SA", sma_periods=3, fii_params=later)
        refreshed_source = FIIMarketParams(
            us_rf=params.us_rf,
            us_erp=params.us_erp,
            erp=params.erp,
            beta_re=params.beta_re,
            fetched_at="2026-08-07T10:00:00Z",
            provenance=params.provenance,
        )
        assert identity != _screening_cache_identity("HGLG11.SA", sma_periods=3, fii_params=refreshed_source)

    def test_failures_are_not_cached(self, tmp_path):
        result = QualityResult(
            ticker="AAPL",
            error="Screening inputs are unavailable.",
            cached_at=datetime.now(timezone.utc).isoformat(),
        )
        _write_cache(str(tmp_path), result)
        assert _read_cache(str(tmp_path), "AAPL") is None
        assert not (tmp_path / "cache" / "screening" / "yfinance" / "AAPL.json").exists()

    def test_cache_isolated_per_data_source(self, tmp_path):
        result = _valid_cached_quality_result(
            "AAPL",
            name="Apple Inc.",
            f_score=10,
            f_score_max=18,
            quality_score=55.0,
        )
        _write_cache(str(tmp_path), result, "yfinance")

        yf_loaded = _read_cache(str(tmp_path), "AAPL", "yfinance")
        assert yf_loaded is not None
        assert yf_loaded.f_score == 10

        sharadar_loaded = _read_cache(str(tmp_path), "AAPL", "sharadar")
        assert sharadar_loaded is None

    def test_cache_rejects_unknown_data_source(self, tmp_path):
        result = QualityResult(
            ticker="AAPL",
            cached_at=datetime.now(timezone.utc).isoformat(),
        )
        _write_cache(str(tmp_path), result, "bloomberg")
        assert _read_cache(str(tmp_path), "AAPL", "bloomberg") is None

    def test_cache_rejects_overlong_ticker(self, tmp_path):
        result = QualityResult(
            ticker="A" * 21,
            cached_at=datetime.now(timezone.utc).isoformat(),
        )
        _write_cache(str(tmp_path), result)
        assert _read_cache(str(tmp_path), "A" * 21) is None
        assert not (tmp_path / "cache" / "screening" / "yfinance" / f"{'A' * 21}.json").exists()


class TestFScoreSMA:
    def test_single_period_fallback(self):
        inc = _make_income_stmt(
            ni=[100, 80],
            revenue=[1000, 800],
            gross_profit=[400, 300],
            diluted_eps=[5.0, 4.0],
            ebitda=[200, 150],
            basic_shares=[100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[300, 350],
            long_term_debt=[200, 250],
            current_assets=[600, 500],
            current_liabilities=[200, 200],
            equity=[800, 700],
            ordinary_shares=[100, 100],
            cash=[100, 80],
            short_term_investments=[50, 30],
        )
        cf = _make_cashflow(operating_cf=[200, 150])
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "stock")
        assert sma is not None
        assert len(history) == 1
        assert sma == history[0]

    def test_incomplete_older_pair_fails_the_exact_requested_horizon(self):
        inc = _make_income_stmt(
            ni=[120, 100, 80],
            revenue=[1000, 900, 800],
            gross_profit=[400, 350, 300],
            diluted_eps=[6.0, 5.0, 4.0],
            ebitda=[250, 220, 200],
            basic_shares=[100, 100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1900, 1800],
            total_debt=[300, 320, 340],
            long_term_debt=[200, 210, 220],
            current_assets=[600, 550, 500],
            current_liabilities=[200, 200, 200],
            equity=[900, 850, 800],
            ordinary_shares=[100, 100, 100],
            cash=[150, 140, 130],
            short_term_investments=[50, 45, 40],
        )
        cf = _make_cashflow(operating_cf=[200, 180, 160]).astype(float)
        cf.loc["Operating Cash Flow", cf.columns[2]] = np.nan
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "stock", sma_periods=2)

        assert sma is None
        assert history == []
        assert warning == "F-SMA unavailable: only 1 of 2 requested period pairs were complete"

    def test_incomplete_current_pair_fails_exact_stock_horizon(self):
        inc = _make_income_stmt(
            ni=[120, 100, 80],
            revenue=[1000, 900, 800],
            gross_profit=[400, 350, 300],
            diluted_eps=[6.0, 5.0, 4.0],
            ebitda=[250, 220, 200],
            basic_shares=[100, 100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1900, 1800],
            total_debt=[300, 320, 340],
            long_term_debt=[200, 210, 220],
            current_assets=[600, 550, 500],
            current_liabilities=[200, 200, 200],
            equity=[900, 850, 800],
            ordinary_shares=[100, 100, 100],
            cash=[150, 140, 130],
            short_term_investments=[50, 45, 40],
        )
        cf = _make_cashflow(operating_cf=[200, 180, 160]).astype(float)
        cf.loc["Operating Cash Flow", cf.columns[0]] = np.nan
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "stock", sma_periods=2)

        assert sma is None
        assert history == []
        assert warning == "F-SMA unavailable: only 1 of 2 requested period pairs were complete"

    def test_incomplete_current_pair_fails_exact_financial_horizon(self):
        inc = _make_income_stmt(
            ni=[500, 400, 300],
            revenue=[2000, 1800, 1500],
            gross_profit=[2000, 1800, 1500],
            diluted_eps=[10.0, 8.0, 6.0],
            basic_shares=[50, 50, 50],
        ).astype(float)
        bs = _make_balance_sheet(
            total_assets=[50000, 45000, 40000],
            total_debt=[30000, 28000, 25000],
            current_assets=[10000, 9000, 8000],
            current_liabilities=[8000, 7500, 7000],
            equity=[4500, 4000, 3500],
            ordinary_shares=[50, 50, 50],
        ).astype(float)
        inc.loc["Net Income", inc.columns[0]] = np.nan
        inc.loc["Net Income Common Stockholders", inc.columns[0]] = np.nan
        mock = _make_mock_ticker(inc, bs, _make_cashflow(operating_cf=[1000, 800, 600]))

        sma, history, warning = compute_fscore_sma(mock, "financial", sma_periods=2)

        assert sma is None
        assert history == []
        assert warning == "F-SMA unavailable: only 1 of 2 requested period pairs were complete"

    def test_price_momentum_rejects_close_fallback_and_calendar_gaps(self):
        mock = MagicMock()
        dates = pd.to_datetime(
            ["2023-01-31", "2023-02-28", "2023-04-30"]
            + [f"2023-{month:02d}-28" for month in range(5, 13)]
            + ["2024-01-31"]
        )
        mock.history.return_value = pd.DataFrame(
            {"Adj Close": np.linspace(100, 130, len(dates)), "Close": np.linspace(99, 129, len(dates))},
            index=dates,
        )
        assert _get_price_momentum(mock, years=1) is None

        complete_dates = pd.date_range("2023-01-31", periods=12, freq="ME")
        mock.history.return_value = pd.DataFrame(
            {"Close": np.linspace(100, 130, 12)},
            index=complete_dates,
        )
        assert _get_price_momentum(mock, years=1) is None

    def test_price_momentum_excludes_incomplete_current_calendar_month(self):
        current_month = pd.Timestamp.now(tz="UTC").tz_localize(None).to_period("M")
        completed_periods = pd.period_range(end=current_month - 1, periods=12, freq="M")
        completed_dates = pd.DatetimeIndex([period.to_timestamp(how="end").normalize() for period in completed_periods])
        completed_prices = np.linspace(100.0, 120.0, 12)
        ticker_with_partial = MagicMock()
        ticker_with_partial.history.return_value = pd.DataFrame(
            {"Adj Close": [*completed_prices, 60.0]},
            index=completed_dates.append(pd.DatetimeIndex([current_month.to_timestamp()])),
        )
        ticker_completed_only = MagicMock()
        ticker_completed_only.history.return_value = pd.DataFrame(
            {"Adj Close": completed_prices},
            index=completed_dates,
        )

        expected = compute_momentum_score(completed_prices)

        assert expected is not None
        assert _get_price_momentum(ticker_completed_only, years=1) == expected
        assert _get_price_momentum(ticker_with_partial, years=1) == expected

        ticker_with_future = MagicMock()
        ticker_with_future.history.return_value = pd.DataFrame(
            {"Adj Close": [*completed_prices, 130.0]},
            index=completed_dates.append(pd.DatetimeIndex([(current_month + 1).to_timestamp()])),
        )
        assert _get_price_momentum(ticker_with_future, years=1) is None

    def test_price_momentum_uses_exact_requested_year_window(self):
        current_month = pd.Timestamp.now(tz="UTC").tz_localize(None).to_period("M")
        completed_periods = pd.period_range(end=current_month - 1, periods=37, freq="M")
        completed_dates = completed_periods.to_timestamp("M")
        consumed_prices = np.linspace(100.0, 150.0, 36)
        ticker = MagicMock()
        ticker.history.return_value = pd.DataFrame(
            {"Adj Close": [10_000.0, *consumed_prices]},
            index=completed_dates,
        )

        assert _get_price_momentum(ticker, years=3) == compute_momentum_score(consumed_prices)
        ticker.history.assert_called_once_with(period="3y", interval="1mo")

    def test_price_momentum_gets_every_month_when_yahoo_omits_the_month_of_the_start_date(self):
        current_month = pd.Timestamp.now(tz="UTC").tz_localize(None).normalize().replace(day=1)

        def yahoo_history(*, start=None, period=None, **_query):
            months = (
                pd.date_range(start, current_month, freq="MS")
                if start
                else pd.date_range(end=current_month, periods=12 * int(period.removesuffix("y")), freq="MS")
            )
            return pd.DataFrame({"Adj Close": np.geomspace(1.0, 2.0, len(months))}, index=months)

        ticker = TickerData("SYNTH", source="yfinance")
        ticker._TickerData__yf = MagicMock()
        ticker._TickerData__yf.history.side_effect = yahoo_history

        assert _get_price_momentum(ticker, years=3) is not None

    @pytest.mark.parametrize("timezone_name", ["Australia/Sydney", "America/New_York"])
    def test_price_momentum_preserves_provider_calendar_month_across_timezones(self, timezone_name):
        current_month = pd.Timestamp.now(tz=timezone_name).normalize().replace(day=1)
        completed_dates = pd.date_range(end=current_month - pd.offsets.MonthBegin(), periods=12, freq="MS")
        completed_prices = np.linspace(100.0, 120.0, 12)
        history = pd.DataFrame(
            {"Adj Close": [*completed_prices, 60.0]},
            index=completed_dates.append(pd.DatetimeIndex([current_month])),
        )
        completed_ticker = MagicMock()
        completed_ticker.history.return_value = history.iloc[:-1]
        partial_ticker = MagicMock()
        partial_ticker.history.return_value = history

        wrapped = TickerData("SYNTH", source="yfinance")
        wrapped._TickerData__yf = MagicMock()
        wrapped._TickerData__yf.history.return_value = history

        expected = _get_price_momentum(completed_ticker, years=1)

        assert expected is not None
        assert _get_price_momentum(partial_ticker, years=1) == expected
        assert wrapped.history(period="10y", interval="1mo").index.equals(history.index[:-1])

    def test_price_momentum_rejects_timezone_aware_future_month(self):
        timezone_name = "Australia/Sydney"
        current_month = pd.Timestamp.now(tz=timezone_name).normalize().replace(day=1)
        completed_dates = pd.date_range(end=current_month - pd.offsets.MonthBegin(), periods=12, freq="MS")
        ticker = MagicMock()
        ticker.history.return_value = pd.DataFrame(
            {"Adj Close": np.linspace(100.0, 130.0, 13)},
            index=completed_dates.append(pd.DatetimeIndex([current_month + pd.offsets.MonthBegin()])),
        )

        assert _get_price_momentum(ticker, years=1) is None

    def test_ticker_data_marks_empty_temporal_inputs_explicitly_unavailable(self):
        ticker = TickerData("SYNTH", source="yfinance")
        ticker._TickerData__yf = MagicMock()
        ticker._TickerData__yf.get_dividends.return_value = pd.Series(dtype=float)

        assert ticker.dividends.empty
        observation = ticker.provenance()["observations"]["dividends"]
        assert observation == {
            "source": "yfinance",
            "sha256": hashlib.sha256(b"").hexdigest(),
            "retrieved_at": observation["retrieved_at"],
            "rows": 0,
            "as_of": None,
            "status": "unavailable",
        }

    def test_yfinance_current_price_history_ends_at_the_last_complete_close(self):
        now = pd.Timestamp.now(tz="UTC")
        history = pd.DataFrame(
            {
                "Open": [100.0, np.nan],
                "Close": [100.0, np.nan],
                "Volume": [10, 12],
            },
            index=pd.DatetimeIndex([now - pd.Timedelta(hours=30), now - pd.Timedelta(hours=6)]),
        )
        ticker = TickerData("SYNTH", source="yfinance")
        ticker._TickerData__yf = MagicMock()
        ticker._TickerData__yf.history.return_value = history

        assert ticker.history(period="5d")["Close"].tolist() == [100.0]
        observation = next(iter(ticker.provenance()["observations"].values()))
        assert observation["as_of"] == history.index[0].isoformat()

    @pytest.mark.parametrize(
        ("closes", "ages_in_hours"),
        [
            ([100.0, np.nan, 102.0], [54, 30, 6]),
            ([100.0, np.nan, np.nan], [54, 30, 6]),
            ([np.nan], [6]),
            ([100.0, 0.0], [30, 6]),
            ([100.0, np.inf], [30, 6]),
            ([100.0, np.nan], [169, 6]),
            ([100.0, np.nan], [6, 30]),
            ([100.0, np.nan], [6, 6]),
            ([100.0, np.nan], [6, -30]),
        ],
    )
    def test_yfinance_current_price_history_rejects_other_incomplete_closes(self, closes, ages_in_hours):
        now = pd.Timestamp.now(tz="UTC")
        ticker = TickerData("SYNTH", source="yfinance")
        ticker._TickerData__yf = MagicMock()
        ticker._TickerData__yf.history.return_value = pd.DataFrame(
            {"Close": closes},
            index=pd.DatetimeIndex([now - pd.Timedelta(hours=age) for age in ages_in_hours]),
        )

        with pytest.raises(ValueError, match="incomplete|is stale|not unique and chronological|future observation"):
            ticker.history(period="5d")

        assert ticker.provenance()["observations"] == {}

    def test_yfinance_current_price_provenance_uses_the_latest_complete_close_timestamp(self):
        now = pd.Timestamp.now(tz="UTC")
        history = pd.DataFrame(
            {"Close": [100.0, 101.0]},
            index=pd.DatetimeIndex([now - pd.Timedelta(days=1), now - pd.Timedelta(minutes=5)]),
        )
        ticker = TickerData("SYNTH", source="yfinance")
        ticker._TickerData__yf = MagicMock()
        ticker._TickerData__yf.history.return_value = history

        ticker.history(period="5d")

        observation = next(iter(ticker.provenance()["observations"].values()))
        assert observation["as_of"] == history.index[-1].isoformat()

    def test_sharadar_ticker_data_binds_each_distinct_raw_query_to_its_observation(self, market_fixture):
        market = market_fixture(["AAPL"])
        ticker = TickerData("AAPL", source="sharadar", provider=market.provider())

        ticker.history(period="5d")
        ticker.history(period="3y", interval="1mo")
        provenance = ticker.provenance()

        starts = [body["start"] for operation, body in market.calls if operation == "prices"]
        bound = {
            key: [identity["start"] for identity in entry["source_identities"] if identity["table"] == "SEP"]
            for key, entry in provenance["observations"].items()
            if key.startswith("history:")
        }
        assert len(set(starts)) == 2
        assert sorted(start for starts_of_key in bound.values() for start in starts_of_key) == sorted(starts)
        assert all(len(starts_of_key) == 1 for starts_of_key in bound.values())
        assert {
            entry["identity"]["start"]
            for entry in provenance["source_observations"]
            if entry["identity"]["table"] == "SEP"
        } == set(starts)
        assert provenance["provider_plugin"] == market.plugin

    @pytest.mark.parametrize("malformation", ["future", "out_of_order"])
    def test_price_momentum_rejects_malformed_observation_time(self, malformation):
        now = pd.Timestamp.now(tz="UTC").tz_localize(None)
        dates = pd.date_range(end=now.to_period("M").start_time, periods=12, freq="MS")
        if malformation == "future":
            dates = dates[:-1].append(pd.DatetimeIndex([now + pd.Timedelta(days=1)]))
        else:
            dates = pd.DatetimeIndex([*dates[:-2], dates[-1], dates[-2]])
        ticker = MagicMock()
        ticker.history.return_value = pd.DataFrame(
            {"Adj Close": np.linspace(100, 120, len(dates))},
            index=dates,
        )

        assert _get_price_momentum(ticker, years=1) is None

    def test_statement_momentum_rejects_nonconsecutive_years(self):
        inc = _make_income_stmt(
            ni=[120, 100, 80],
            revenue=[1000, 900, 800],
            gross_profit=[400, 350, 300],
            basic_eps=[6.0, 5.0, 4.0],
        )
        inc.columns = pd.to_datetime([fiscal_year_end(), fiscal_year_end(2), fiscal_year_end(3)])
        mock = MagicMock()
        mock.financials = inc

        assert _get_eps_momentum(mock, periods=3) is None

    def test_statement_momentum_ignores_gap_beyond_three_year_window(self):
        inc = _make_income_stmt(
            ni=[160, 140, 120, 80],
            revenue=[1200, 1100, 1000, 800],
            gross_profit=[480, 440, 400, 320],
            basic_eps=[8.0, 7.0, 6.0, 4.0],
        )
        inc.columns = pd.to_datetime(["2025-12-31", "2024-12-31", "2023-12-31", "2021-12-31"])
        mock = MagicMock()
        mock.financials = inc

        assert _get_eps_momentum(mock, periods=3) == compute_momentum_score(np.array([6.0, 7.0, 8.0]))

    def test_statement_momentum_ignores_old_loss_outside_three_year_window(self):
        inc = _make_income_stmt(
            ni=[160, 140, 120, -80],
            revenue=[1200, 1100, 1000, 800],
            gross_profit=[480, 440, 400, 320],
            basic_eps=[8.0, 7.0, 6.0, -4.0],
        )
        mock = MagicMock()
        mock.financials = inc

        assert _get_eps_momentum(mock, periods=3) == compute_momentum_score(np.array([6.0, 7.0, 8.0]))

    def test_insufficient_data(self):
        inc = _make_income_stmt(ni=[100], revenue=[1000], gross_profit=[400])
        bs = _make_balance_sheet(
            total_assets=[2000],
            total_debt=[300],
            current_assets=[600],
            current_liabilities=[200],
        )
        cf = _make_cashflow(operating_cf=[200])
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "stock")
        assert sma is None
        assert history == []

    def test_financial_sma(self):
        inc = _make_income_stmt(
            ni=[500, 400, 300, 200],
            revenue=[2000, 1800, 1500, 1200],
            gross_profit=[2000, 1800, 1500, 1200],
            diluted_eps=[10.0, 8.0, 6.0, 4.0],
            basic_shares=[50, 50, 50, 50],
        )
        bs = _make_balance_sheet(
            total_assets=[50000, 45000, 40000, 35000],
            total_debt=[30000, 28000, 25000, 22000],
            current_assets=[10000, 9000, 8000, 7000],
            current_liabilities=[8000, 7500, 7000, 6500],
            equity=[4500, 4000, 3500, 3000],
            ordinary_shares=[50, 50, 50, 50],
        )
        cf = _make_cashflow(operating_cf=[1000, 800, 600, 400])
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "financial")
        assert sma is not None
        assert len(history) == 3
        assert all(0 <= s <= 9 for s in history)

    def test_reit_sma(self):
        inc = _make_income_stmt(
            ni=[50, 40, 30, 20],
            revenue=[200, 180, 150, 120],
            gross_profit=[200, 180, 150, 120],
            basic_eps=[2.0, 1.5, 1.2, 0.8],
            basic_shares=[25, 25, 25, 25],
        )
        bs = _make_balance_sheet(
            total_assets=[5000, 4500, 4000, 3500],
            total_debt=[2000, 1800, 1500, 1200],
            current_assets=[500, 450, 400, 350],
            current_liabilities=[300, 280, 250, 220],
            ordinary_shares=[25, 25, 25, 25],
        )
        cf = _make_cashflow(
            operating_cf=[150, 120, 100, 80],
            depreciation=[100, 80, 60, 50],
        )
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "fii")
        assert sma is None
        assert history == []
        assert warning is None

    def test_proxy_momentum_requires_consistent_cashflow_history(self):
        inc = _make_income_stmt(
            ni=[50, 40, 30, 20],
            revenue=[200, 180, 150, 120],
            gross_profit=[200, 180, 150, 120],
            basic_eps=[2.0, 1.5, 1.2, 0.8],
            basic_shares=[25, 25, 25, 25],
        )
        bs = _make_balance_sheet(
            total_assets=[5000, 4500, 4000, 3500],
            total_debt=[2000, 1800, 1500, 1200],
            current_assets=[500, 450, 400, 350],
            current_liabilities=[300, 280, 250, 220],
            ordinary_shares=[25, 25, 25, 25],
        )
        cf = _make_cashflow(
            operating_cf=[150, 120],
            depreciation=[100, 80],
        )
        mock = _make_mock_ticker(inc, bs, cf)

        assert _get_ffo_momentum(mock, periods=3) is None

    def test_sma_periods_cap(self):
        inc = _make_income_stmt(
            ni=[120, 100, 80, 60],
            revenue=[1000, 800, 600, 500],
            gross_profit=[400, 300, 250, 200],
            diluted_eps=[6.0, 4.5, 3.5, 2.5],
            ebitda=[250, 200, 150, 100],
            basic_shares=[100, 100, 100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800, 1600, 1400],
            total_debt=[300, 350, 400, 450],
            long_term_debt=[200, 250, 300, 350],
            current_assets=[600, 500, 400, 350],
            current_liabilities=[200, 200, 200, 200],
            equity=[900, 800, 700, 600],
            ordinary_shares=[100, 100, 100, 100],
            cash=[150, 100, 80, 60],
            short_term_investments=[50, 30, 20, 10],
        )
        cf = _make_cashflow(operating_cf=[200, 150, 100, 80])
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "stock", sma_periods=2)
        assert sma is not None
        assert len(history) == 2
        assert warning is None

    def test_ten_period_sma_requires_and_consumes_eleven_statements(self):
        periods = 11
        values = [float(value) for value in range(periods, 0, -1)]
        inc = _make_income_stmt(
            ni=values,
            revenue=[value * 100 for value in values],
            gross_profit=[value * 40 for value in values],
            diluted_eps=values,
            ebitda=[value * 20 for value in values],
            basic_shares=[100.0] * periods,
        )
        bs = _make_balance_sheet(
            total_assets=[value * 200 for value in values],
            total_debt=[value * 30 for value in values],
            long_term_debt=[value * 20 for value in values],
            current_assets=[value * 60 for value in values],
            current_liabilities=[value * 20 for value in values],
            equity=[value * 90 for value in values],
            ordinary_shares=[100.0] * periods,
            cash=[value * 15 for value in values],
            short_term_investments=[value * 5 for value in values],
        )
        cf = _make_cashflow(operating_cf=[value * 25 for value in values])
        ticker = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(ticker, "stock", sma_periods=10)

        assert sma is not None
        assert len(history) == 10
        assert warning is None

    def test_sma_periods_warning_insufficient(self):
        inc = _make_income_stmt(
            ni=[100, 80],
            revenue=[1000, 800],
            gross_profit=[400, 300],
            diluted_eps=[5.0, 4.0],
            ebitda=[200, 150],
            basic_shares=[100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[300, 350],
            long_term_debt=[200, 250],
            current_assets=[600, 500],
            current_liabilities=[200, 200],
            equity=[800, 700],
            ordinary_shares=[100, 100],
            cash=[100, 80],
            short_term_investments=[50, 30],
        )
        cf = _make_cashflow(operating_cf=[200, 150])
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "stock", sma_periods=3)
        assert sma is None
        assert history == []
        assert warning == "F-SMA unavailable: only 1 of 3 requested period pairs available"

    def test_sma_no_warning_when_no_periods_requested(self):
        inc = _make_income_stmt(
            ni=[100, 80],
            revenue=[1000, 800],
            gross_profit=[400, 300],
            diluted_eps=[5.0, 4.0],
            ebitda=[200, 150],
            basic_shares=[100, 100],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1800],
            total_debt=[300, 350],
            long_term_debt=[200, 250],
            current_assets=[600, 500],
            current_liabilities=[200, 200],
            equity=[800, 700],
            ordinary_shares=[100, 100],
            cash=[100, 80],
            short_term_investments=[50, 30],
        )
        cf = _make_cashflow(operating_cf=[200, 150])
        mock = _make_mock_ticker(inc, bs, cf)

        sma, history, warning = compute_fscore_sma(mock, "stock")
        assert warning is None

    def test_basic_eps_fallback_scores_eps_criteria(self):
        inc = _make_income_stmt(
            ni=[120, 100],
            revenue=[1000, 900],
            gross_profit=[400, 350],
            basic_eps=[6.0, 5.0],
            basic_shares=[100, 100],
            ebitda=[200, 180],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1900],
            total_debt=[300, 320],
            long_term_debt=[200, 210],
            current_assets=[600, 550],
            current_liabilities=[200, 200],
            equity=[800, 760],
            ordinary_shares=[100, 100],
            cash=[100, 90],
            short_term_investments=[50, 40],
        )
        cf = _make_cashflow(operating_cf=[200, 180])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock)

        assert bd.eps_positive == 1
        assert bd.delta_eps_pos == 1

    def test_zero_diluted_eps_does_not_fall_back_to_basic_eps(self):
        inc = _make_income_stmt(
            ni=[120, 100],
            revenue=[1000, 900],
            gross_profit=[400, 350],
            diluted_eps=[0.0, 0.0],
            basic_eps=[6.0, 5.0],
            basic_shares=[100, 100],
            ebitda=[200, 180],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1900],
            total_debt=[300, 320],
            long_term_debt=[200, 210],
            current_assets=[600, 550],
            current_liabilities=[200, 200],
            equity=[800, 760],
            ordinary_shares=[100, 100],
            cash=[100, 90],
            short_term_investments=[50, 40],
        )
        cf = _make_cashflow(operating_cf=[200, 180])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock)

        assert bd.eps_positive == 0
        assert bd.delta_eps_pos == 0

    def test_plain_net_income_fallback_scores_ni_criteria(self):
        inc = _make_income_stmt(
            ni=[120, 100],
            revenue=[1000, 900],
            gross_profit=[400, 350],
            diluted_eps=[6.0, 5.0],
            basic_shares=[100, 100],
            ebitda=[200, 180],
        ).drop(index=["Net Income Common Stockholders"])
        bs = _make_balance_sheet(
            total_assets=[2000, 1900],
            total_debt=[300, 320],
            long_term_debt=[200, 210],
            current_assets=[600, 550],
            current_liabilities=[200, 200],
            equity=[800, 760],
            ordinary_shares=[100, 100],
            cash=[100, 90],
            short_term_investments=[50, 40],
        )
        cf = _make_cashflow(operating_cf=[200, 180])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock)

        assert bd.roa_positive == 1
        assert bd.delta_roa_positive == 1
        assert bd.net_income_positive == 1
        assert bd.delta_net_income_pos == 1

    def test_zero_common_net_income_does_not_fall_back_to_plain_net_income(self):
        inc = _make_income_stmt(
            ni=[120, 100],
            ni_common=[0.0, 0.0],
            revenue=[1000, 900],
            gross_profit=[400, 350],
            diluted_eps=[6.0, 5.0],
            basic_shares=[100, 100],
            ebitda=[200, 180],
        )
        bs = _make_balance_sheet(
            total_assets=[2000, 1900],
            total_debt=[300, 320],
            long_term_debt=[200, 210],
            current_assets=[600, 550],
            current_liabilities=[200, 200],
            equity=[800, 760],
            ordinary_shares=[100, 100],
            cash=[100, 90],
            short_term_investments=[50, 40],
        )
        cf = _make_cashflow(operating_cf=[200, 180])
        mock = _make_mock_ticker(inc, bs, cf)

        bd = compute_fscore_nonfinancial(mock)

        assert bd.roa_positive == 0
        assert bd.delta_roa_positive == 0
        assert bd.net_income_positive == 0
        assert bd.delta_net_income_pos == 0


class TestFIIPV:
    def test_cash_dividend_gap_keeps_quality_fii_on_gordon_value(self):
        from server.features.stock_selection.valuation import calculate_dividend_metrics

        now = pd.Timestamp.now(tz="UTC").tz_localize(None)
        ticker = MagicMock()
        ticker.dividend_observation_kind = "cash_events"
        ticker.dividends = pd.Series(
            [1.0, 1.0, 4.0, 4.0, 2.0],
            index=pd.to_datetime(
                [
                    "2021-06-30",
                    "2022-06-30",
                    "2024-06-30",
                    "2025-06-30",
                    (now - pd.Timedelta(days=30)).date().isoformat(),
                ]
            ),
        )
        annual_dividend, dividend_growth = calculate_dividend_metrics(ticker)
        params = FIIMarketParams(coe_damo=0.15, perpetual_growth=0.05)

        result = compute_fii_pvs(
            price=100.0,
            annual_dividend=annual_dividend,
            params=params,
            dividend_growth=dividend_growth,
        )

        assert dividend_growth is None
        assert result["annual_dividend"] == 2.0
        assert result["pv_damo"] == 21.0
        assert result["p_pv_damo"] == 4.7619

    def test_basic_pv(self):
        params = FIIMarketParams(
            us_rf=0.0425,
            us_erp=0.055,
            erp=0.0324,
            beta_re=0.5,
            perpetual_growth=0.0227,
        )
        result = compute_fii_pvs(price=157.30, annual_dividend=13.18, params=params)

        assert "pv_damo" in result
        assert result["beta"] == 0.5
        assert result["coe_damo"] == pytest.approx(0.1024)
        assert "pv_10y" not in result
        assert "pv_5y" not in result
        assert result["pv_damo"] > 0
        assert "avg_p_pv" in result
        assert result["avg_p_pv"] > 0

    @pytest.mark.parametrize("beta", [float("nan"), True])
    def test_invalid_observed_beta_fails_closed(self, beta):
        params = FIIMarketParams(us_rf=0.04, us_erp=0.05, erp=0.03, perpetual_growth=0.03)

        with pytest.raises(ScreeningDataUnavailable, match="beta"):
            compute_fii_pvs(price=100.0, annual_dividend=8.0, params=params, beta=beta)

    def test_explicit_batch_beta_overrides_provider_beta(self):
        params = FIIMarketParams(
            us_rf=0.04,
            us_erp=0.05,
            erp=0.03,
            beta_re=0.5,
            perpetual_growth=0.03,
            provenance={"beta_re": {"status": "user_override"}},
        )

        result = compute_fii_pvs(
            price=100.0,
            annual_dividend=8.0,
            params=params,
            beta=1.5,
            dividend_growth=0.03,
        )

        assert result["beta"] == 0.5
        assert result["coe_damo"] == pytest.approx(0.095)
        assert params.to_dict()["beta_re"] == result["beta"]
        assert params.to_dict()["coe_damo"] == result["coe_damo"]

    def test_automatic_fii_uses_provider_beta(self):
        params = FIIMarketParams(
            us_rf=0.043,
            us_erp=0.055,
            erp=0.035,
            perpetual_growth=0.05,
        )

        result = compute_fii_pvs(
            price=100.0,
            annual_dividend=8.0,
            params=params,
            beta=0.71234,
            dividend_growth=0.05,
        )

        assert result["beta"] == 0.71234
        assert result["coe_damo"] == pytest.approx(0.117179)
        assert result["coe_damo"] == published_finite_value(
            params.us_rf + result["beta"] * params.us_erp + params.erp,
            6,
        )

    def test_fii_coe_half_boundary_uses_exact_cross_runtime_publication(self):
        params = FIIMarketParams(coe_damo=0.1234565, perpetual_growth=0.05)

        result = compute_fii_pvs(100.0, 8.0, params, dividend_growth=0.05)

        assert result["coe_damo"] == published_finite_value(0.1234565, 6) == 0.123457

    def test_fii_cache_publication_binds_beta_to_cost_of_equity(self, tmp_path):
        params = FIIMarketParams(
            us_rf=0.043,
            us_erp=0.055,
            erp=0.035,
            perpetual_growth=0.05,
        )
        pvs = compute_fii_pvs(
            price=100.0,
            annual_dividend=8.0,
            params=params,
            beta=0.71234,
            dividend_growth=0.05,
        )
        identity = _screening_cache_identity("HGLG11.SA", fii_params=params)
        result = _valid_cached_quality_result(
            "HGLG11.SA",
            type="fii",
            currency="BRL",
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
            **pvs,
        )
        observed_at = result.cached_at
        result.valor_patrimonial = 100.0
        result.data_provenance["auxiliary"]["fii_fundamentals"].update(
            source_fetched_at=observed_at,
            sha256="f" * 64,
            status="observed",
        )
        result.data_provenance["observations"]["dividends"] = {
            "source": "yfinance",
            "retrieved_at": observed_at,
            "as_of": observed_at,
            "sha256": "e" * 64,
        }

        _write_cache(str(tmp_path), result, identity=identity)
        assert _read_cache(str(tmp_path), "HGLG11.SA", identity=identity) is not None

        result.coe_damo += 0.000001
        with pytest.raises(ValueError, match="malformed Stock Selection result"):
            _write_cache(str(tmp_path), result, identity=identity)

    def test_fii_publication_rejects_omitted_calculable_value_and_wrong_coe(self):
        params = FIIMarketParams(
            us_rf=0.04,
            us_erp=0.05,
            erp=0.03,
            beta_re=0.5,
            perpetual_growth=0.05,
        )
        identity = _screening_cache_identity("HGLG11.SA", fii_params=params)
        result = _valid_cached_quality_result(
            "HGLG11.SA",
            type="fii",
            currency="BRL",
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
            cache_identity=identity,
            **compute_fii_pvs(100.0, 8.0, params, beta=0.5, dividend_growth=0.05),
        )
        observed_at = result.cached_at
        result.data_provenance["observations"]["dividends"] = {
            "source": "yfinance",
            "retrieved_at": observed_at,
            "as_of": observed_at,
            "sha256": "e" * 64,
        }
        for suffix in ("10y", "5y", "damo"):
            setattr(result, f"pv_{suffix}", None)
            setattr(result, f"p_pv_{suffix}", None)
        result.avg_p_pv = None
        result.coe_damo = 0.49

        with pytest.raises(ValueError, match="malformed quality row"):
            validate_quality_result_dict(result.to_dict(), expected_identity=identity)

    def test_fii_average_uses_scaled_published_ratios(self):
        result = compute_fii_pvs(
            100.0,
            8.0,
            FIIMarketParams(coe_10y=0.1172, coe_5y=0.117522, perpetual_growth=0.05),
            dividend_growth=0.05,
        )

        assert [result["p_pv_10y"], result["p_pv_5y"]] == [0.8, 0.8039]
        assert result["avg_p_pv"] == 0.802

    def test_exact_dividend_keeps_fii_pv_price_sensitive(self):
        params = FIIMarketParams(coe_damo=0.12, perpetual_growth=0.05)

        low_price = compute_fii_pvs(100.0, 8.0, params, dividend_growth=0.05)
        high_price = compute_fii_pvs(200.0, 8.0, params, dividend_growth=0.05)

        assert low_price["annual_dividend"] == high_price["annual_dividend"] == 8.0
        assert low_price["pv_damo"] == high_price["pv_damo"] == 120.0
        assert low_price["p_pv_damo"] == 0.8333
        assert high_price["p_pv_damo"] == 1.6667

    def test_quality_and_valuation_fii_share_exact_h_model_inputs(self):
        from server.features.stock_selection.valuation import MarketData, ValuationConfig, value_fii

        ticker = MagicMock()
        ticker.info = {
            "longName": "Synthetic FII",
            "currency": "BRL",
            "beta": 0.5,
            "quoteType": "EQUITY",
            "sector": "Real Estate",
            "industry": "REIT—Diversified",
        }
        ticker.history.return_value = pd.DataFrame(
            {"Close": [100.0]},
            index=pd.DatetimeIndex([pd.Timestamp.now(tz="UTC") - pd.Timedelta(minutes=1)]),
        )
        market = MarketData(us_risk_free_rate=0.04, us_erp=0.05, br_country_risk=0.03)
        cfg = ValuationConfig(tickers=["HGLG11.SA"], br_growth_rate=0.05, projection_years=5)
        params = FIIMarketParams(
            us_rf=market.us_risk_free_rate,
            us_erp=market.us_erp,
            erp=market.br_country_risk,
            beta_re=0.5,
            perpetual_growth=cfg.br_growth_rate,
        )

        with patch("server.features.stock_selection.valuation.calculate_dividend_metrics", return_value=(8.0, 0.04)):
            valuation = value_fii("HGLG11.SA", market, cfg, info=ticker.info, ticker_obj=ticker)
        quality = compute_fii_pvs(100.0, 8.0, params, dividend_growth=0.04)

        assert quality["annual_dividend"] == valuation.annual_dividend == 8.0
        assert quality["dividend_growth"] == valuation.dividend_growth == 0.04
        assert quality["coe_damo"] == valuation.cost_of_equity == 0.095
        assert quality["pv_damo"] == valuation.fair_value

    def test_quality_and_valuation_fii_share_half_up_dividend_growth(self):
        from server.features.stock_selection.valuation import MarketData, ValuationConfig, value_fii

        ticker = MagicMock()
        ticker.info = {
            "longName": "Synthetic FII",
            "currency": "BRL",
            "beta": 0.5,
            "quoteType": "EQUITY",
            "sector": "Real Estate",
            "industry": "REIT—Diversified",
        }
        ticker.history.return_value = pd.DataFrame(
            {"Close": [100.0]},
            index=pd.DatetimeIndex([pd.Timestamp.now(tz="UTC") - pd.Timedelta(minutes=1)]),
        )
        market = MarketData(us_risk_free_rate=0.04, us_erp=0.05, br_country_risk=0.03)
        cfg = ValuationConfig(tickers=["HGLG11.SA"], br_growth_rate=0.05, projection_years=5)
        params = FIIMarketParams(
            us_rf=market.us_risk_free_rate,
            us_erp=market.us_erp,
            erp=market.br_country_risk,
            beta_re=0.5,
            perpetual_growth=cfg.br_growth_rate,
        )

        with patch("server.features.stock_selection.valuation.calculate_dividend_metrics", return_value=(9.9, 0.03125)):
            valuation = value_fii("HGLG11.SA", market, cfg, info=ticker.info, ticker_obj=ticker)
        quality = compute_fii_pvs(100.0, 9.9, params, dividend_growth=0.03125)

        assert quality["dividend_growth"] == valuation.dividend_growth == 0.0313
        assert quality["pv_damo"] == valuation.fair_value
        assert quality["p_pv_damo"] == published_positive_ratio(valuation.price, valuation.fair_value, 4)

    def test_cache_rejects_rebound_fii_pv_that_disagrees_with_model_inputs(self, tmp_path):
        params = FIIMarketParams(coe_damo=0.12, perpetual_growth=0.05)
        pvs = compute_fii_pvs(100.0, 8.0, params, dividend_growth=0.05)
        identity = _screening_cache_identity("HGLG11.SA", fii_params=params)
        result = _valid_cached_quality_result(
            "HGLG11.SA",
            type="fii",
            currency="BRL",
            f_score=None,
            f_score_max=None,
            f_breakdown=None,
            **pvs,
        )
        observed_at = result.cached_at
        result.data_provenance["observations"]["dividends"] = {
            "source": "yfinance",
            "retrieved_at": observed_at,
            "as_of": observed_at,
            "sha256": "e" * 64,
        }
        result.pv_damo = 100.0
        result.p_pv_damo = 1.0
        result.avg_p_pv = 1.0

        with pytest.raises(ValueError, match="malformed Stock Selection result"):
            _write_cache(str(tmp_path), result, identity=identity)

    def test_no_dividend_returns_empty(self):
        result = compute_fii_pvs(price=100.0, annual_dividend=None)
        assert result == {}

        result = compute_fii_pvs(price=100.0, annual_dividend=0.0)
        assert result == {}

    def test_no_price_returns_empty(self):
        result = compute_fii_pvs(price=None, annual_dividend=8.0)
        assert result == {}

    def test_fii_market_params_to_dict(self):
        params = FIIMarketParams(
            us_rf=0.04,
            us_erp=0.05,
            selic=0.12,
            erp=0.03,
            beta_re=0.6,
            perpetual_growth=0.03,
        )
        d = params.to_dict()
        assert d["us_rf"] == 0.04
        assert d["us_erp"] == 0.05
        assert d["selic"] == 0.12
        assert d["erp"] == 0.03
        assert d["beta_re"] == 0.6
        assert d["perpetual_growth"] == 0.03
        expected_coe = 0.04 + 0.6 * 0.05 + 0.03
        assert d["coe_10y"] is None
        assert d["coe_5y"] is None
        assert abs(d["coe_damo"] - expected_coe) < 1e-9

    def test_fii_coe_matches_value_fii_convention(self):
        params = FIIMarketParams(us_rf=0.0425, us_erp=0.055, beta_re=0.7, erp=0.0324)
        expected = params.us_rf + params.beta_re * params.us_erp + params.erp
        assert params.get_coe_10y() is None
        assert params.get_coe_5y() is None
        assert abs(params.get_coe_damo() - expected) < 1e-9
        params_high_selic = FIIMarketParams(
            us_rf=params.us_rf,
            us_erp=params.us_erp,
            beta_re=params.beta_re,
            erp=params.erp,
            selic=0.99,
        )
        assert abs(params_high_selic.get_coe_damo() - expected) < 1e-9

    def test_fii_pv_uses_h_model_dividend_growth(self):
        params = FIIMarketParams(coe_10y=0.12, coe_5y=0.12, coe_damo=0.12, perpetual_growth=0.05)

        flat = compute_fii_pvs(price=100.0, annual_dividend=8.0, params=params, dividend_growth=None)
        h_model = compute_fii_pvs(price=100.0, annual_dividend=8.0, params=params, dividend_growth=0.10)

        assert h_model["pv_damo"] > flat["pv_damo"]
        assert h_model["p_pv_damo"] < flat["p_pv_damo"]

    def test_fii_pv_suppresses_non_positive_h_model_values(self):
        params = FIIMarketParams(coe_10y=0.10, coe_5y=0.10, coe_damo=0.10, perpetual_growth=0.05)

        result = compute_fii_pvs(
            price=100.0,
            annual_dividend=8.0,
            params=params,
            dividend_growth=-0.50,
            projection_years=6,
        )

        assert result["pv_10y"] is None
        assert result["pv_5y"] is None
        assert result["pv_damo"] is None
        assert "p_pv_10y" not in result
        assert "avg_p_pv" not in result

    def test_screening_fii_sharadar_route_requires_provider_classification_for_11f(self):
        engine = ScreeningEngine(data_source="sharadar", provider=MagicMock(provider_id="sharadar"))
        engine._provider.info = MagicMock(return_value={"quoteType": "EQUITY"})
        fallback = MagicMock(source="yfinance")
        fallback.info = {
            "quoteType": "EQUITY",
            "sector": "Real Estate",
            "industry": "REIT—Diversified",
        }
        engine._make_ticker = MagicMock(return_value=fallback)

        with patch("server.features.stock_selection.stock_screening.TickerData", return_value=fallback):
            ticker_data, info, asset_type = engine._resolve_ticker("HGLG11F.SA")

        assert ticker_data.source == "yfinance"
        assert info["quoteType"] == "EQUITY"
        assert asset_type == "fii"

    def test_fii_market_params_to_dict_with_overrides(self):
        params = FIIMarketParams(coe_10y=0.18, coe_5y=0.17, coe_damo=0.16)
        d = params.to_dict()
        assert d["coe_10y"] == 0.18
        assert d["coe_5y"] == 0.17
        assert d["coe_damo"] == 0.16

    def test_fii_perpetual_growth_matches_valuation_default(self):
        from server.features.stock_selection.valuation import DEFAULT_BR_GROWTH_RATE

        assert FIIMarketParams().perpetual_growth == DEFAULT_BR_GROWTH_RATE


class TestScreeningEngineDataSource:
    def test_sharadar_requires_api_key(self):
        with pytest.raises(ValueError, match="requires its configured provider"):
            ScreeningEngine(data_source="sharadar")

    def test_quality_metadata_does_not_initiate_optional_beta(self):
        engine = ScreeningEngine(data_source="sharadar", provider=MagicMock(provider_id="sharadar"))
        engine._provider.info = MagicMock(return_value={"quoteType": "EQUITY"})

        ticker = engine._make_ticker("AAPL")

        assert ticker.info == {"quoteType": "EQUITY"}
        engine._provider.info.assert_called_once_with("AAPL", beta=False)
