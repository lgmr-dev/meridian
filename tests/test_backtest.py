import json
import runpy
import sys
import tempfile
import types
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from server.features.retirement.engine import TickerWeight, generate_bootstrap_index_matrix
from server.features.strategy.backtest import (
    BacktestConfig,
    BacktestEngine,
    BacktestInputError,
    _compute_rolling_stats,
    _compute_stats,
    _liquidate_to_target_leverage,
    _market_returns_from_cashflows,
    _mc_backtest,
    _mc_backtest_stream,
    _performance_drawdown,
    _rebalance_positions_with_costs,
    _rebalance_positions_with_spread,
    _simulate_paths,
    _simulate_portfolio,
    load_backtest_data,
)
from server.platform.market_data.downloads import _write_ticker_manifest


@pytest.fixture(autouse=True)
def _keep_backtest_engine_tests_offline(monkeypatch):
    monkeypatch.setattr("server.features.strategy.backtest.download_ticker", lambda *_args, **_kwargs: None)


def _run_engine(engine, cfg):
    for msg in engine.run(cfg):
        if msg.get("type") == "result":
            return msg["data"]
    raise RuntimeError("BacktestEngine.run() did not yield a result")


def _write_monthly_prices(data_dir, ticker: str, start: str, monthly_returns: np.ndarray) -> None:
    dates = pd.date_range(start, periods=len(monthly_returns) + 1, freq="ME")
    prices = 100.0 * np.cumprod(np.concatenate([[1.0], 1.0 + monthly_returns]))
    ticker_path = data_dir / f"{ticker}.csv"
    pd.DataFrame({"Date": dates, "Close": prices, "Adj Close": prices, "Dividends": 0.0}).to_csv(
        ticker_path,
        index=False,
    )
    _write_ticker_manifest(str(ticker_path), ticker, "yfinance", "1990-01-01", "USD")


def _write_price_manifest(path, ticker: str, data_source: str = "yfinance", currency: str = "USD") -> None:
    _write_ticker_manifest(str(path), ticker, data_source, "1990-01-01", currency)


def test_module_smoke_uses_canonical_offline_fixture(monkeypatch, tmp_path, capsys):
    import urllib.request

    def fail_provider(*_args, **_kwargs):
        raise AssertionError("Backtest smoke attempted live provider acquisition")

    fake_yfinance = types.ModuleType("yfinance")
    fake_yfinance.download = fail_provider
    fake_yfinance.Ticker = fail_provider
    fake_reader = types.ModuleType("pandas_datareader.data")
    fake_reader.DataReader = fail_provider
    fake_reader_package = types.ModuleType("pandas_datareader")
    fake_reader_package.__path__ = []
    fake_reader_package.data = fake_reader
    monkeypatch.setitem(sys.modules, "yfinance", fake_yfinance)
    monkeypatch.setitem(sys.modules, "pandas_datareader", fake_reader_package)
    monkeypatch.setitem(sys.modules, "pandas_datareader.data", fake_reader)
    monkeypatch.setattr(urllib.request, "urlopen", fail_provider)
    run_dirs = [tmp_path / "first", tmp_path / "second"]
    for run_dir in run_dirs:
        run_dir.mkdir()
    run_dir_iter = iter(run_dirs)
    monkeypatch.setattr(tempfile, "mkdtemp", lambda: str(next(run_dir_iter)))
    backtest_path = Path(__file__).parents[1] / "server" / "features" / "strategy" / "backtest.py"
    monkeypatch.setattr(sys, "argv", [str(backtest_path)])

    runpy.run_path(str(backtest_path), run_name="__main__")
    first_output = capsys.readouterr().out
    runpy.run_path(str(backtest_path), run_name="__main__")
    second_output = capsys.readouterr().out

    assert first_output == second_output
    assert "History: 1993-02-28 \u2192 2022-12-31" in first_output
    assert first_output.rstrip().endswith("OK")
    for run_dir in run_dirs:
        for ticker in ("SPY", "GLD", "EFA"):
            csv_path = run_dir / "cache" / "yahoo" / f"{ticker}.csv"
            manifest = json.loads(Path(f"{csv_path}.manifest.json").read_text(encoding="utf-8"))
            assert csv_path.is_file()
            assert manifest["schema_version"] == 2
            assert manifest["ticker"] == ticker
            assert manifest["data_source"] == "yfinance"
            assert manifest["requested_start"] == "1990-01-01"
            assert manifest["price_currency"] == "USD"
        assert (run_dir / "cache" / "inflation" / "inflation.csv").is_file()


class TestComputeStats:
    def _make_inputs(self, rets: np.ndarray, cpi: np.ndarray | None = None):
        n = len(rets)
        dates = pd.date_range("2010-01-31", periods=n, freq="ME")
        wealth = 1000 * np.cumprod(1 + rets)
        if cpi is None:
            cpi = np.zeros(n)
        return dates, wealth, rets, cpi

    def test_cagr_constant_returns(self):
        n = 120
        rets = np.full(n, 0.01)
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        expected = 1.01**12 - 1.0
        assert abs(stats["cagr"] - expected) < 1e-6

    def test_cagr_zero_returns(self):
        n = 60
        rets = np.zeros(n)
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        assert abs(stats["cagr"]) < 1e-6

    def test_sharpe_positive_excess(self):
        rng = np.random.default_rng(42)
        n = 120
        rets = rng.normal(0.01, 0.03, n)
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.04)
        assert stats["sharpe"] > 0

    def test_sortino_regression_hand_computed(self):
        excess = np.array([-0.02, 0.03, -0.01, 0.04, -0.03, 0.02])
        expected_semi_dev = np.sqrt(np.mean(np.minimum(excess, 0) ** 2))
        expected_sortino = (np.mean(excess) / expected_semi_dev) * np.sqrt(12)

        rets = excess
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        assert abs(stats["sortino"] - round(expected_sortino, 4)) < 0.01

    def test_sortino_uses_zero_mar_not_risk_free_rate(self):
        rets = np.array([-0.01, 0.02, 0.01, -0.005, 0.015, 0.0])
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats_rf0 = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        stats_rf12 = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.12)
        assert stats_rf0["sortino"] == stats_rf12["sortino"]
        assert stats_rf0["sharpe"] != stats_rf12["sharpe"]

    def test_max_drawdown_known_path(self):
        wealth = np.array([1000.0, 1200.0, 900.0, 1100.0, 1050.0])
        rets = np.diff(np.concatenate([[1000.0], wealth])) / np.concatenate([[1000.0], wealth[:-1]])
        dates = pd.date_range("2010-01-31", periods=5, freq="ME")
        cpi = np.zeros(5)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        assert abs(stats["max_drawdown"] - (-0.25)) < 0.001

    def test_max_drawdown_monotonic_up(self):
        n = 60
        wealth = np.linspace(1000, 2000, n)
        rets = np.diff(np.concatenate([[999.0], wealth])) / np.concatenate([[999.0], wealth[:-1]])
        dates = pd.date_range("2010-01-31", periods=n, freq="ME")
        cpi = np.zeros(n)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        assert stats["max_drawdown"] == 0.0
        assert stats["max_dd_start"] == ""
        assert stats["max_dd_end"] == ""
        assert stats["calmar"] is None

    def test_losing_portfolio_has_negative_calmar(self):
        rets = np.full(24, -0.02)
        dates, wealth, rets, cpi = self._make_inputs(rets)

        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)

        assert stats["cagr"] < 0
        assert stats["max_drawdown"] < 0
        assert stats["calmar"] == round(stats["cagr"] / abs(stats["max_drawdown"]), 4)
        assert stats["calmar"] < 0

    def test_best_worst_year(self):
        rng = np.random.default_rng(42)
        n = 60
        rets = rng.normal(0.005, 0.04, n)
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        assert stats["best_year"]["return"] >= stats["worst_year"]["return"]

    def test_partial_year_cannot_compete_as_best_or_worst(self):
        rets = np.concatenate([np.full(12, 0.01), np.full(6, 0.08)])
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)

        assert stats["best_year"] == {"year": 2010, "return": round(1.01**12 - 1.0, 6)}
        assert stats["worst_year"] == stats["best_year"]

    def test_no_complete_year_reports_best_and_worst_unavailable(self):
        rets = np.full(6, 0.01)
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)

        assert stats["best_year"] is None
        assert stats["worst_year"] is None

    def test_total_return_is_chain_linked_twr_with_initial_amount(self):
        rng = np.random.default_rng(42)
        n = 60
        rets = rng.normal(0.005, 0.03, n)
        dates, wealth, rets, cpi = self._make_inputs(rets)
        initial = 1000.0
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0, initial_amount=initial)
        expected = np.prod(1.0 + rets) - 1.0
        assert abs(stats["total_return"] - expected) < 5e-7

    def test_total_return_is_chain_linked_twr_without_initial_amount(self):
        rng = np.random.default_rng(42)
        n = 12
        rets = rng.normal(0.005, 0.02, n)
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        expected = np.prod(1.0 + rets) - 1.0
        assert abs(stats["total_return"] - expected) < 5e-7

    def test_first_month_loss_counts_from_opening_value(self):
        rets = np.array([-0.30, 0.0, 0.0])
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0, initial_amount=1000.0)

        assert stats["max_drawdown"] == -0.30
        assert stats["max_dd_start"] == "2009-12-31"
        assert stats["max_dd_end"] == "2010-01-31"

    def test_sortino_without_downside_is_unavailable_not_zero(self):
        rets = np.array([0.01, 0.02, 0.03])
        dates, wealth, rets, cpi = self._make_inputs(rets)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)

        assert stats["sortino"] is None

    def test_sharpe_handles_constant_returns_without_fp_blowup(self):
        n = 24
        dates = pd.date_range("2020-01-31", periods=n, freq="ME")
        rets = np.full(n, 0.01)
        wealth = 1000.0 * np.cumprod(1.0 + rets)
        cpi = np.zeros(n)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        assert stats["sharpe"] is None

    def test_drawdown_finite_when_wealth_all_zero(self):
        n = 12
        dates = pd.date_range("2020-01-31", periods=n, freq="ME")
        wealth = np.zeros(n)
        rets = np.full(n, -1.0)
        cpi = np.zeros(n)
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        assert np.isfinite(stats["max_drawdown"])
        assert np.isfinite(stats["total_return"])
        assert np.isfinite(stats["calmar"])
        assert np.isfinite(stats["cagr"])

    def test_cagr_finite_when_wealth_below_zero(self):
        n = 24
        rets = np.full(n, -0.10)
        rets = np.concatenate([np.full(12, -0.20), np.full(12, -0.05)])
        dates = pd.date_range("2010-01-31", periods=len(rets), freq="ME")
        wealth = 1000 * np.cumprod(1 + rets)
        cpi = np.zeros(len(rets))
        stats = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        assert isinstance(stats["cagr"], float)
        assert np.isfinite(stats["cagr"])
        assert isinstance(stats["real_cagr"], float)
        assert np.isfinite(stats["real_cagr"])


class TestStatsWithCashflows:
    def _make(self, n: int, market_rate: float, cf_per_month: float, initial: float = 1000.0):
        dates = pd.date_range("2010-01-31", periods=n, freq="ME")
        cpi = np.zeros(n)
        wealth = np.zeros(n)
        monthly_rets = np.zeros(n)
        cashflows = np.full(n, cf_per_month)
        prev = initial
        for t in range(n):
            after_market = prev * (1.0 + market_rate)
            wealth_end = after_market + cf_per_month
            monthly_rets[t] = (wealth_end - prev) / prev if prev > 0 else 0.0
            wealth[t] = wealth_end
            prev = wealth_end
        return dates, wealth, monthly_rets, cpi, cashflows

    def test_zero_cashflows_collapse_to_old_behavior(self):
        n = 60
        dates, wealth, rets, cpi, _ = self._make(n, market_rate=0.01, cf_per_month=0.0)
        stats_old = _compute_stats(dates, wealth, rets, cpi, risk_free_rate=0.0)
        stats_new = _compute_stats(
            dates,
            wealth,
            rets,
            cpi,
            risk_free_rate=0.0,
            monthly_cashflows=np.zeros(n),
            initial_amount=1000.0,
        )
        assert abs(stats_old["cagr"] - stats_new["cagr"]) < 1e-8
        assert stats_old["sharpe"] == stats_new["sharpe"]
        assert "xirr" not in stats_new
        assert stats_new["return_basis"] == "twr"

    def test_cagr_recovers_market_rate_with_cashflows(self):
        n = 60
        market_rate = 0.01
        dates, wealth, rets, cpi, cf = self._make(n, market_rate, cf_per_month=10.0)
        stats = _compute_stats(
            dates,
            wealth,
            rets,
            cpi,
            risk_free_rate=0.0,
            monthly_cashflows=cf,
            initial_amount=1000.0,
        )
        expected_cagr = (1.0 + market_rate) ** 12 - 1.0
        assert abs(stats["cagr"] - expected_cagr) < 1e-4
        assert stats["return_basis"] == "twr_with_xirr"
        assert stats["net_contributions"] == 60.0 * 10.0

    def test_total_return_and_drawdown_use_cashflow_neutral_twr(self):
        market_rets = np.array([0.20, -0.30, 0.10, -0.25, 0.15, 0.05])
        dates = pd.date_range("2020-01-31", periods=len(market_rets), freq="ME")
        wealth = np.zeros(len(market_rets))
        raw_rets = np.zeros(len(market_rets))
        cashflows = np.full(len(market_rets), 500.0)
        previous = 1000.0
        for idx, market_ret in enumerate(market_rets):
            wealth[idx] = previous * (1.0 + market_ret) + cashflows[idx]
            raw_rets[idx] = wealth[idx] / previous - 1.0
            previous = wealth[idx]

        stats = _compute_stats(
            dates,
            wealth,
            raw_rets,
            np.zeros(len(market_rets)),
            risk_free_rate=0.0,
            monthly_cashflows=cashflows,
            initial_amount=1000.0,
        )
        _, canonical_dd = _performance_drawdown(market_rets)

        assert stats["total_return"] == round(float(np.prod(1.0 + market_rets) - 1.0), 6)
        assert stats["max_drawdown"] == round(float(canonical_dd.min()), 6)
        assert stats["calmar"] == round(stats["cagr"] / abs(stats["max_drawdown"]), 4)

    @pytest.mark.parametrize("loss_index", [0, 7])
    def test_contributions_preserve_flat_drawdown_first_trough(self, loss_index):
        n = 12
        total_returns = np.zeros((n, 1))
        total_returns[loss_index, 0] = -0.10
        dates = pd.date_range("2025-01-31", periods=n, freq="ME")
        wealth, raw_returns, _, _, _, cashflows = _simulate_portfolio(
            total_returns,
            total_returns,
            np.zeros(n),
            np.array([1.0]),
            100.0,
            "none",
            "contribute",
            10.0,
            False,
        )

        market_returns, _ = _market_returns_from_cashflows(wealth, raw_returns, cashflows, 100.0)
        expected_returns = np.zeros(n)
        expected_returns[loss_index] = -0.10
        np.testing.assert_allclose(market_returns, expected_returns, rtol=0.0, atol=1e-15)

        stats = _compute_stats(
            dates,
            wealth,
            raw_returns,
            np.zeros(n),
            risk_free_rate=0.0,
            monthly_cashflows=cashflows,
            initial_amount=100.0,
        )
        assert stats["max_dd_end"] == str(dates[loss_index].date())

    def test_drawdown_period_uses_first_numerically_equal_trough(self):
        dates = pd.date_range("2025-01-31", periods=3, freq="ME")
        market_returns = np.array([-0.10, -5e-13, 0.0])
        wealth = 100.0 * np.cumprod(1.0 + market_returns)

        stats = _compute_stats(
            dates,
            wealth,
            market_returns,
            np.zeros(3),
            risk_free_rate=0.0,
        )

        assert stats["max_dd_end"] == "2025-01-31"

    def test_xirr_initial_outflow_is_one_period_before_first_month_end(self):
        from server.features.strategy.returns import xirr

        n = 24
        initial = 1000.0
        dates, wealth, rets, cpi, cf = self._make(n, market_rate=0.01, cf_per_month=25.0, initial=initial)
        stats = _compute_stats(
            dates,
            wealth,
            rets,
            cpi,
            risk_free_rate=0.0,
            monthly_cashflows=cf,
            initial_amount=initial,
        )

        flows = [((dates[0] - pd.offsets.MonthEnd(1)).date(), -initial)]
        flows.extend((dates[i].date(), -float(cf[i])) for i in range(n))
        flows.append((dates[-1].date(), float(wealth[-1])))
        expected = xirr(flows)

        assert expected is not None
        assert stats["xirr"] == round(expected, 6)

    def test_xirr_publication_is_independent_of_monetary_scale(self) -> None:
        initial = 1e-9
        dates, wealth, rets, cpi, cf = self._make(12, 1.07 ** (1 / 12) - 1, 0.0, initial)
        cf[-1] = initial / 10
        wealth[-1] += cf[-1]
        rets[-1] += cf[-1] / wealth[-2]

        published = [
            _compute_stats(
                dates,
                wealth * scale,
                rets,
                cpi,
                risk_free_rate=0.0,
                monthly_cashflows=cf * scale,
                initial_amount=initial * scale,
            )["xirr"]
            for scale in (1, 1e12)
        ]

        assert published == [0.07, 0.07]

    def test_sharpe_uses_market_returns_not_inflated(self):
        rng = np.random.default_rng(seed=7)
        n = 120
        market_rets = rng.normal(0.005, 0.03, n)
        cf = 30.0
        dates = pd.date_range("2010-01-31", periods=n, freq="ME")
        cpi = np.zeros(n)
        wealth = np.zeros(n)
        monthly_rets = np.zeros(n)
        cashflows = np.full(n, cf)
        prev = 1000.0
        for t in range(n):
            after_market = prev * (1.0 + market_rets[t])
            wealth_end = after_market + cf
            monthly_rets[t] = (wealth_end - prev) / prev if prev > 0 else 0.0
            wealth[t] = wealth_end
            prev = wealth_end

        stats_pre = _compute_stats(dates, wealth, monthly_rets, cpi, risk_free_rate=0.0)
        stats_post = _compute_stats(
            dates,
            wealth,
            monthly_rets,
            cpi,
            risk_free_rate=0.0,
            monthly_cashflows=cashflows,
            initial_amount=1000.0,
        )
        assert stats_pre["sharpe"] > stats_post["sharpe"] + 0.3
        excess = market_rets
        expected_post = float(np.mean(excess) / np.std(excess, ddof=1) * np.sqrt(12))
        assert abs(stats_post["sharpe"] - expected_post) < 0.01

    def test_initial_amount_required_with_cashflows(self):
        n = 12
        dates, wealth, rets, cpi, cf = self._make(n, market_rate=0.01, cf_per_month=10.0)
        try:
            _compute_stats(
                dates,
                wealth,
                rets,
                cpi,
                risk_free_rate=0.0,
                monthly_cashflows=cf,
                initial_amount=None,
            )
        except ValueError as e:
            assert "initial_amount required" in str(e)
            return
        raise AssertionError("expected ValueError for missing initial_amount")

    def test_cashflows_must_align_with_every_wealth_month(self):
        n = 12
        dates, wealth, rets, cpi, cf = self._make(n, market_rate=0.01, cf_per_month=10.0)

        with pytest.raises(ValueError, match="align one-to-one"):
            _compute_stats(
                dates,
                wealth,
                rets,
                cpi,
                risk_free_rate=0.0,
                monthly_cashflows=cf[:-1],
                initial_amount=1000.0,
            )


class TestRollingStats:
    def _make_inputs(self, rets: np.ndarray, cpi: np.ndarray | None = None):
        n = len(rets)
        dates = pd.date_range("2010-01-31", periods=n, freq="ME")
        wealth = 1000 * np.cumprod(1 + rets)
        if cpi is None:
            cpi = np.zeros(n)
        return dates, wealth, rets, cpi

    def test_array_lengths_include_first_complete_window(self):
        n = 120
        rets = np.full(n, 0.005)
        dates, wealth, rets_arr, cpi = self._make_inputs(rets)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=36)
        assert out["window_months"] == 36
        assert len(out["dates"]) == n - 36 + 1
        assert len(out["sharpe"]) == n - 36 + 1
        assert len(out["real_cagr"]) == n - 36 + 1
        assert len(out["max_drawdown"]) == n - 36 + 1

    def test_exact_window_returns_one_observation(self):
        rets = np.full(12, 0.01)
        dates, wealth, rets_arr, cpi = self._make_inputs(rets)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=12)

        assert out["dates"] == [str(dates[-1].date())]
        assert out["real_cagr"] == [round(1.01**12 - 1.0, 6)]
        assert out["sharpe"] == [None]

    def test_window_larger_than_series_returns_empty(self):
        n = 24
        rets = np.full(n, 0.01)
        dates, wealth, rets_arr, cpi = self._make_inputs(rets)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=60)
        assert out["dates"] == []
        assert out["sharpe"] == []
        assert out["real_cagr"] == []
        assert out["max_drawdown"] == []

    def test_constant_returns_zero_drawdown(self):
        n = 60
        rets = np.full(n, 0.005)
        dates, wealth, rets_arr, cpi = self._make_inputs(rets)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=12)
        assert all(dd == 0.0 for dd in out["max_drawdown"])

    def test_constant_returns_consistent_real_cagr(self):
        n = 60
        rets = np.full(n, 0.01)
        dates, wealth, rets_arr, cpi = self._make_inputs(rets)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=12)
        expected = (1.01) ** 12 - 1
        for cagr in out["real_cagr"]:
            assert abs(cagr - expected) < 1e-3

    def test_inflation_lowers_real_cagr(self):
        n = 60
        rets = np.full(n, 0.01)
        cpi = np.full(n, 0.003)
        dates, wealth, rets_arr, _ = self._make_inputs(rets, cpi)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=12)
        nominal_expected = (1.01) ** 12 - 1
        for cagr in out["real_cagr"]:
            assert cagr < nominal_expected

    def test_drawdown_negative_during_decline(self):
        rets = np.concatenate([np.full(30, 0.01), np.full(30, -0.02)])
        dates, wealth, rets_arr, cpi = self._make_inputs(rets)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=24)
        assert out["max_drawdown"][-1] < -0.3

    def test_sharpe_positive_with_positive_returns(self):
        rng = np.random.default_rng(seed=42)
        n = 96
        rets = rng.normal(0.01, 0.03, n)
        dates, wealth, rets_arr, cpi = self._make_inputs(rets)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=36)
        positive = sum(1 for s in out["sharpe"] if s > 0)
        assert positive >= len(out["sharpe"]) * 0.8

    def test_dates_match_window_endpoints(self):
        n = 48
        rets = np.full(n, 0.005)
        dates, wealth, rets_arr, cpi = self._make_inputs(rets)
        out = _compute_rolling_stats(dates, wealth, rets_arr, cpi, 0.0, window_months=12)
        assert out["dates"][0] == str(dates[11].date())
        assert out["dates"][-1] == str(dates[-1].date())

    def test_cashflow_windows_use_twr_not_deposit_growth(self):
        n = 48
        dates = pd.date_range("2010-01-31", periods=n, freq="ME")
        initial = 1000.0
        cashflows = np.full(n, 100.0)
        wealth = initial + np.cumsum(cashflows)
        wealth_before = np.concatenate([[initial], wealth[:-1]])
        monthly_returns = (wealth - wealth_before) / wealth_before
        cpi = np.zeros(n)

        out = _compute_rolling_stats(
            dates,
            wealth,
            monthly_returns,
            cpi,
            0.0,
            window_months=12,
            monthly_cashflows=cashflows,
            initial_amount=initial,
        )

        assert all(abs(v) < 1e-12 for v in out["real_cagr"])
        assert all(v is None for v in out["sharpe"])


class TestSimulatePortfolio:
    def test_short_weights_raise_until_short_accounting_exists(self):
        n = 3
        rets = np.zeros((n, 2))
        cpi = np.zeros(n)
        weights = np.array([1.2, -0.3])
        with pytest.raises(ValueError, match="short positions"):
            _simulate_portfolio(
                rets,
                rets,
                cpi,
                weights,
                1000.0,
                "none",
                "none",
                0.0,
                False,
                borrow_rate=0.05,
            )

    def test_exposure_within_tolerance_is_normalized_to_one(self):
        wealth, rets, _, _, lev_info, _ = _simulate_portfolio(
            np.zeros((1, 2)),
            np.zeros((1, 2)),
            np.zeros(1),
            np.array([0.50000025, 0.50000025]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.05,
        )

        assert wealth[0] == 100_000.0
        assert rets[0] == 0.0
        assert lev_info["transaction_costs"] == 0.0
        assert lev_info["transaction_order_count"] == 2
        assert "leverage_history" not in lev_info

    def test_exposure_above_tolerance_uses_leverage_accounting(self):
        _, _, _, _, lev_info, _ = _simulate_portfolio(
            np.zeros((1, 2)),
            np.zeros((1, 2)),
            np.zeros(1),
            np.array([0.50025, 0.50025]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.05,
        )

        assert lev_info
        assert lev_info["cumulative_interest"] > 0

    def test_multi_asset_weighted_return(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        weights = np.array([0.6, 0.2, 0.2])
        wealth, rets, dd, income, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "none",
            "none",
            0.0,
            False,
        )
        expected_ret = np.sum(total_df.values[0] * weights)
        assert abs(rets[0] - expected_ret) < 1e-6

    def test_dividend_income_tracking(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        weights = np.array([1.0, 0.0, 0.0])
        wealth, rets, dd, income, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "none",
            "none",
            0.0,
            False,
        )
        assert np.all(income >= -1e-10)
        assert np.sum(income > 0) > 0

    def test_dca_cashflows_nominal(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        weights = np.array([0.6, 0.2, 0.2])
        wealth_no_cf, _, _, _, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "annual",
            "none",
            0.0,
            False,
        )
        wealth_cf, _, _, _, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "annual",
            "contribute",
            100.0,
            False,
        )
        assert wealth_cf[-1] > wealth_no_cf[-1]

    def test_dca_cashflows_inflation_adjusted(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        weights = np.array([0.6, 0.2, 0.2])
        wealth_nom, _, _, _, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "annual",
            "contribute",
            100.0,
            False,
        )
        wealth_inf, _, _, _, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "annual",
            "contribute",
            100.0,
            True,
        )
        assert wealth_inf[-1] > wealth_nom[-1]

    def test_zero_initial_amount(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        weights = np.array([0.6, 0.2, 0.2])
        wealth, rets, dd, income, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            0.0,
            "annual",
            "contribute",
            500.0,
            False,
        )
        assert wealth[-1] > 0

    def test_output_shapes(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        n_months = len(total_df)
        weights = np.array([0.6, 0.2, 0.2])
        wealth, rets, dd, income, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "annual",
            "none",
            0.0,
            False,
        )
        assert len(wealth) == n_months
        assert len(rets) == n_months
        assert len(dd) == n_months
        assert len(income) == n_months

    def test_drawdown_non_positive(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        weights = np.array([0.6, 0.2, 0.2])
        wealth, rets, dd, income, _, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "annual",
            "none",
            0.0,
            False,
        )
        assert np.all(dd <= 1e-10)


class TestMCBacktest:
    def test_sample_paths_include_non_divisible_terminal_month(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        result = _mc_backtest(
            total_df.values,
            price_df.values,
            cpi.values,
            np.array([0.6, 0.2, 0.2]),
            10000.0,
            "annual",
            "none",
            0.0,
            False,
            n_simulations=1,
            simulation_months=12,
            block_min=6,
            block_max=12,
            seed=7,
        )

        assert result["sample_path_months"] == [0, 5, 10, 12]
        assert result["sample_paths"][0][-1] == result["percentiles"]["p50"][-1]

    def test_sample_paths_do_not_duplicate_divisible_terminal_month(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        result = _mc_backtest(
            total_df.values,
            price_df.values,
            cpi.values,
            np.array([0.6, 0.2, 0.2]),
            10000.0,
            "annual",
            "none",
            0.0,
            False,
            n_simulations=1,
            simulation_months=60,
            block_min=6,
            block_max=12,
            seed=7,
        )

        assert result["sample_path_months"] == list(range(0, 61, 5))
        assert len(result["sample_paths"][0]) == 13
        assert result["sample_paths"][0][-1] == result["percentiles"]["p50"][-1]

    def test_real_cumulative_contribution_baseline_aligns_with_percentiles(self):
        result = _mc_backtest(
            np.zeros((12, 1)),
            np.zeros((12, 1)),
            np.full(12, 0.01),
            np.array([1.0]),
            100.0,
            "none",
            "contribute",
            10.0,
            True,
            n_simulations=3,
            simulation_months=12,
            block_min=6,
            block_max=6,
            seed=7,
        )

        assert result["median_cumulative_contributions_real"] == [
            100.0,
            110.0,
            120.0,
            130.0,
            140.0,
            150.0,
            160.0,
            170.0,
            180.0,
            190.0,
            200.0,
            210.0,
            220.0,
        ]
        assert len(result["median_cumulative_contributions_real"]) == len(result["percentiles"]["p50"])

    def test_seed_makes_distribution_reproducible(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        args = (
            total_df.values,
            price_df.values,
            cpi.values,
            np.array([0.6, 0.2, 0.2]),
            10_000.0,
            "annual",
            "none",
            0.0,
            False,
        )
        first = _mc_backtest(*args, n_simulations=25, simulation_months=36, block_min=6, block_max=12, seed=7)
        second = _mc_backtest(*args, n_simulations=25, simulation_months=36, block_min=6, block_max=12, seed=7)
        different = _mc_backtest(*args, n_simulations=25, simulation_months=36, block_min=6, block_max=12, seed=8)

        assert first == second
        assert first["percentiles"] != different["percentiles"]


def _mc_equality_history(n_tickers: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    rng = np.random.default_rng(20 + n_tickers)
    months = 240
    price = 0.006 + 0.05 * rng.standard_normal((months, n_tickers))
    price[rng.choice(months, size=24, replace=False)] -= 0.18
    total = price + rng.uniform(0.0005, 0.002, size=(months, n_tickers))
    cpi = rng.normal(0.002, 0.002, months)
    return total, price, cpi


def _per_path_monte_carlo(
    total_returns: np.ndarray,
    price_returns: np.ndarray,
    cpi_series: np.ndarray,
    weights: np.ndarray,
    initial_amount: float,
    rebalance: str,
    cashflow_mode: str,
    cashflow_monthly: float,
    cashflow_inflate: bool,
    n_simulations: int,
    simulation_months: int,
    block_min: int,
    block_max: int,
    seed: int,
    **simulation_kwargs,
) -> dict:
    rng = np.random.default_rng(seed)
    idx_matrix = generate_bootstrap_index_matrix(
        n_simulations, simulation_months, len(total_returns), block_min, block_max, rng
    )
    wealth_all = np.zeros((n_simulations, simulation_months + 1))
    margin_calls, max_leverage, costs, orders = [], [], [], []
    for sim in range(n_simulations):
        rows = idx_matrix[sim]
        wealth, _, _, _, info, _ = _simulate_portfolio(
            total_returns[rows],
            price_returns[rows],
            cpi_series[rows],
            weights,
            initial_amount,
            rebalance,
            cashflow_mode,
            cashflow_monthly,
            cashflow_inflate,
            **simulation_kwargs,
        )
        wealth_all[sim, 0] = initial_amount
        wealth_all[sim, 1:] = wealth
        if "margin_call_count" in info:
            margin_calls.append(info["margin_call_count"])
            max_leverage.append(info["max_month_end_leverage_reached"])
        costs.append(float(info["transaction_costs"]))
        orders.append(int(info["transaction_order_count"]))

    cum_cpi = np.cumprod(1.0 + cpi_series[idx_matrix], axis=1)
    cum_cpi_full = np.ones((n_simulations, simulation_months + 1))
    cum_cpi_full[:, 1:] = cum_cpi
    wealth_real = wealth_all / cum_cpi_full
    if cashflow_mode == "contribute" and cashflow_monthly > 0:
        monthly = np.full_like(cum_cpi, cashflow_monthly) if cashflow_inflate else cashflow_monthly / cum_cpi
        contributions = np.empty_like(cum_cpi_full)
        contributions[:, 0] = initial_amount
        contributions[:, 1:] = initial_amount + np.cumsum(monthly, axis=1)
        median_contributions = np.percentile(contributions, 50, axis=0)
    else:
        median_contributions = np.full(simulation_months + 1, initial_amount)
    sample_path_months = list(range(0, simulation_months + 1, 5))
    if sample_path_months[-1] != simulation_months:
        sample_path_months.append(simulation_months)
    sample_indices = rng.choice(n_simulations, size=min(15, n_simulations), replace=False)
    result = {
        "percentiles": {
            f"p{p}": [round(float(v), 2) for v in np.percentile(wealth_real, p, axis=0)]
            for p in [5, 10, 25, 50, 75, 90, 95]
        },
        "sample_paths": [[round(float(wealth_real[i][m]), 2) for m in sample_path_months] for i in sample_indices],
        "sample_path_months": sample_path_months,
        "median_cumulative_contributions_real": [round(float(v), 2) for v in median_contributions],
        "n_simulations": n_simulations,
        "simulation_months": simulation_months,
        "seed": seed,
        "transaction_cost_summary": {
            "mean": round(float(np.mean(costs)), 2),
            "p10": round(float(np.percentile(costs, 10)), 2),
            "p50": round(float(np.percentile(costs, 50)), 2),
            "p90": round(float(np.percentile(costs, 90)), 2),
            "mean_order_count": round(float(np.mean(orders)), 2),
        },
    }
    if margin_calls:
        calls = np.array(margin_calls)
        result["mc_leverage_stats"] = {
            "margin_call_probability": round(float(np.mean(calls > 0)), 4),
            "mean_margin_calls": round(float(np.mean(calls)), 2),
            "max_margin_calls": int(np.max(calls)),
            "max_leverage_reached": round(float(np.max(max_leverage)), 4),
        }
    return result


def _mc_equality_case(
    n_tickers: int,
    leverage: float,
    rebalance: str,
    cashflow: str,
    spread: float,
    fixed: float,
    proxy: bool,
    action: str,
) -> tuple[tuple, dict]:
    total, price, cpi = _mc_equality_history(n_tickers)
    weights = np.linspace(1.0, 2.0, n_tickers)
    weights = weights / weights.sum() * leverage
    args = (
        total,
        price,
        cpi,
        weights,
        50_000.0,
        rebalance,
        "none" if cashflow == "none" else "contribute",
        400.0,
        cashflow == "inflated",
        40,
        120,
        6,
        24,
    )
    kwargs = {
        "seed": 7,
        "borrow_rate": 0.04 if leverage > 1.0 else 0.0,
        "maintenance_margin": 0.3,
        "margin_call_action": action,
        "rebalance_spread_pct": spread,
        "transaction_cost_fixed": fixed,
        "rebalance_threshold": 0.05,
        "intra_month_proxy": proxy,
        "intra_month_multiplier": 1.5,
    }
    return args, kwargs


class TestMonteCarloMatchesPerPathSimulation:
    @pytest.mark.parametrize(
        ("n_tickers", "leverage", "rebalance", "cashflow", "spread", "fixed", "proxy", "action"),
        [
            (3, 1.0, "annual", "none", 0.001, 0.0, False, "deleverage"),
            (9, 1.0, "threshold", "inflated", 0.002, 1.5, False, "deleverage"),
            (3, 1.0, "quarterly", "nominal", 0.0, 1.0, False, "deleverage"),
            (3, 1.0, "none", "none", 0.0, 0.0, False, "deleverage"),
            (3, 1.6, "annual", "nominal", 0.002, 1.5, True, "deleverage"),
            (9, 2.4, "threshold", "none", 0.001, 0.0, True, "partial"),
            (3, 2.4, "quarterly", "inflated", 0.001, 0.0, False, "deleverage"),
            (9, 2.0, "none", "nominal", 0.0, 1.5, True, "partial"),
        ],
    )
    def test_every_output_equals_the_per_path_loop(
        self, n_tickers, leverage, rebalance, cashflow, spread, fixed, proxy, action
    ):
        args, kwargs = _mc_equality_case(n_tickers, leverage, rebalance, cashflow, spread, fixed, proxy, action)

        expected = _per_path_monte_carlo(*args, **kwargs)

        assert _mc_backtest(*args, **kwargs) == expected
        if leverage > 1.0:
            assert expected["mc_leverage_stats"]["margin_call_probability"] > 0

    def test_mixed_fee_errors_report_the_first_failing_path(self):
        args, kwargs = _mc_equality_case(3, 2.4, "annual", "none", 0.0, 1.5, True, "deleverage")

        with pytest.raises(BacktestInputError) as expected:
            _per_path_monte_carlo(*args, **kwargs)
        with pytest.raises(BacktestInputError) as actual:
            _mc_backtest(*args, **kwargs)

        assert str(actual.value) == str(expected.value)


class TestBacktestEngine:
    def test_full_pipeline(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            rebalance="annual",
            risk_free_rate=0.04,
        )
        engine = BacktestEngine(temp_data_dir)
        result = _run_engine(engine, cfg)
        assert "stats" in result
        assert "dates" in result
        assert "wealth_nominal" in result
        assert "wealth_real" in result
        assert "drawdown" in result
        assert len(result["dates"]) > 0
        assert result["initial_amount"] == cfg.initial_amount
        assert all({"months", "is_partial"} <= record.keys() for record in result["annual_returns"])

    def test_leverage_result_serializes_explicit_timing_series(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[TickerWeight("SPY", 0.75), TickerWeight("GLD", 0.75)],
            rebalance="none",
            cashflow_mode="contribute",
            cashflow_monthly=1_000.0,
            leverage_enabled=True,
            max_leverage=1.5,
            borrow_rate=0.12,
        )

        result = _run_engine(BacktestEngine(temp_data_dir), cfg)
        leverage = result["leverage_stats"]

        assert leverage["leverage_history"] == leverage["pre_action_leverage_history"]
        assert len(leverage["month_end_leverage_history"]) == len(result["dates"]) + 1
        assert leverage["month_end_leverage_history"] != leverage["pre_action_leverage_history"]

    def test_compare_spy(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            compare_spy=True,
            rebalance_spread_pct=0.0,
            transaction_cost_fixed=0.0,
        )
        engine = BacktestEngine(temp_data_dir)
        result = _run_engine(engine, cfg)
        assert "SPY" in result["comparisons"]
        assert "stats" in result["comparisons"]["SPY"]
        assert result["transaction_costs"] == 0.0
        assert result["transaction_order_count"] > 0
        assert result["comparisons"]["SPY"]["transaction_costs"] == 0.0
        assert result["comparisons"]["SPY"]["transaction_order_count"] > 0

    def test_identical_spy_comparison_receives_identical_contributions(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[TickerWeight("SPY", 1.0)],
            compare_spy=True,
            cashflow_mode="contribute",
            cashflow_monthly=1_000.0,
            cashflow_inflate=True,
        )
        result = _run_engine(BacktestEngine(temp_data_dir), cfg)
        comparison = result["comparisons"]["SPY"]

        assert comparison["wealth_nominal"] == result["wealth_nominal"]
        assert comparison["wealth_real"] == result["wealth_real"]
        assert comparison["drawdown"] == result["drawdown"]
        assert comparison["stats"] == result["stats"]
        assert comparison["transaction_costs"] == result["transaction_costs"]
        assert comparison["transaction_cost_breakdown"] == result["transaction_cost_breakdown"]

    def test_requested_spy_without_overlap_fails_loudly(self, tmp_path):
        _write_monthly_prices(tmp_path, "GLD", "1980-01-31", np.full(36, 0.01))
        _write_monthly_prices(tmp_path, "EFA", "1980-01-31", np.full(36, 0.005))
        _write_monthly_prices(tmp_path, "SPY", "1990-01-31", np.full(12, 0.007))
        dates = pd.date_range("1980-01-31", periods=133, freq="ME")
        pd.DataFrame({"Date": dates, "CPI": np.full(len(dates), 100.0)}).to_csv(
            tmp_path / "inflation.csv",
            index=False,
        )
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[TickerWeight("GLD", 0.5), TickerWeight("EFA", 0.5)],
            compare_spy=True,
        )

        with pytest.raises(
            ValueError, match="Requested SPY comparison has fewer than 2 overlapping monthly observations"
        ):
            _run_engine(BacktestEngine(str(tmp_path)), cfg)

    @pytest.mark.parametrize(
        ("last_month", "estimated"), [("2025-12-31", ["2025-10"]), ("2025-11-30", ["2025-10"]), ("2025-09-30", [])]
    )
    def test_result_names_the_estimated_cpi_months_of_its_window(self, tmp_path, last_month, estimated):
        dates = pd.date_range("2024-12-31", last_month, freq="ME")
        _write_monthly_prices(tmp_path, "GLD", "2024-12-31", np.full(len(dates) - 1, 0.01))
        cpi_dates = pd.date_range("2024-12-31", "2025-12-31", freq="ME")
        pd.DataFrame({"Date": cpi_dates, "CPI": 100.0, "Estimated": cpi_dates.strftime("%Y-%m") == "2025-10"}).to_csv(
            tmp_path / "inflation.csv", index=False
        )
        cfg = BacktestConfig(initial_amount=100_000, weights=[TickerWeight("GLD", 1.0)], compare_spy=False)

        result = _run_engine(BacktestEngine(str(tmp_path)), cfg)

        assert result["history_end"] == last_month
        assert result["estimated_cpi_months"] == estimated

    def test_later_starting_spy_comparison_echoes_actual_history(self, tmp_path):
        _write_monthly_prices(tmp_path, "GLD", "1980-01-31", np.full(36, 0.01))
        _write_monthly_prices(tmp_path, "EFA", "1980-01-31", np.full(36, 0.005))
        _write_monthly_prices(tmp_path, "SPY", "1981-01-31", np.full(24, 0.007))
        cpi_dates = pd.date_range("1980-01-31", periods=37, freq="ME")
        cpi_levels = 100.0 * np.power(1.01, np.arange(len(cpi_dates)))
        pd.DataFrame({"Date": cpi_dates, "CPI": cpi_levels}).to_csv(tmp_path / "inflation.csv", index=False)
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[TickerWeight("GLD", 0.5), TickerWeight("EFA", 0.5)],
            compare_spy=True,
        )

        result = _run_engine(BacktestEngine(str(tmp_path)), cfg)
        spy = result["comparisons"]["SPY"]

        assert result["history_start"] == "1980-02-29"
        assert result["history_end"] == "1983-01-31"
        assert spy["history_start"] == "1981-02-28"
        assert spy["history_end"] == "1983-01-31"
        assert spy["wealth_nominal"][:12] == [None] * 12
        assert all(value is not None for value in spy["wealth_nominal"][12:])
        expected_deflator = cpi_levels[13] / cpi_levels[0]
        assert spy["wealth_real"][12] == pytest.approx(
            spy["wealth_nominal"][12] / expected_deflator,
            abs=0.01,
        )

    def test_compare_spy_total_return_is_cumulative_twr(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            compare_spy=True,
        )
        engine = BacktestEngine(temp_data_dir)
        result = _run_engine(engine, cfg)
        spy = result["comparisons"]["SPY"]
        expected = spy["wealth_nominal"][-1] / cfg.initial_amount - 1.0
        assert spy["stats"]["total_return"] == round(expected, 6)

    def test_compare_equal(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            compare_equal=True,
        )
        engine = BacktestEngine(temp_data_dir)
        result = _run_engine(engine, cfg)
        assert "Equal Weight" in result["comparisons"]
        comparison = result["comparisons"]["Equal Weight"]
        assert comparison["history_start"] == result["history_start"]
        assert comparison["history_end"] == result["history_end"]

    def test_identical_equal_weight_comparison_uses_submitted_threshold(self, tmp_path):
        _write_monthly_prices(tmp_path, "AAA", "2010-01-31", np.full(48, 0.04))
        _write_monthly_prices(tmp_path, "BBB", "2010-01-31", np.full(48, -0.01))
        cpi_dates = pd.date_range("2009-12-31", periods=50, freq="ME")
        pd.DataFrame({"Date": cpi_dates, "CPI": np.full(50, 100.0)}).to_csv(tmp_path / "inflation.csv", index=False)
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[TickerWeight("AAA", 0.5), TickerWeight("BBB", 0.5)],
            compare_equal=True,
            rebalance="threshold",
            rebalance_threshold=0.02,
            rebalance_spread_pct=0.0,
        )
        result = _run_engine(BacktestEngine(str(tmp_path)), cfg)
        comparison = result["comparisons"]["Equal Weight"]

        assert comparison["wealth_nominal"] == result["wealth_nominal"]
        assert comparison["drawdown"] == result["drawdown"]
        assert comparison["stats"] == result["stats"]

    def test_compare_equal_pays_rebalance_spread_cost(self, temp_data_dir):
        base = dict(
            initial_amount=100_000,
            weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            compare_equal=True,
            rebalance="annual",
        )
        free = _run_engine(BacktestEngine(temp_data_dir), BacktestConfig(**base, rebalance_spread_pct=0.0))
        costly = _run_engine(BacktestEngine(temp_data_dir), BacktestConfig(**base, rebalance_spread_pct=0.01))
        assert (
            costly["comparisons"]["Equal Weight"]["wealth_nominal"][-1]
            < free["comparisons"]["Equal Weight"]["wealth_nominal"][-1]
        )

    def test_date_range_filter(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=100_000,
            weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            start_year=2000,
            end_year=2010,
        )
        engine = BacktestEngine(temp_data_dir)
        result = _run_engine(engine, cfg)
        for d in result["dates"]:
            year = int(d[:4])
            assert 2000 <= year <= 2010

    def test_spread_cost_applies_unleveraged(self, temp_data_dir):
        weights = [TickerWeight("SPY", 0.6), TickerWeight("GLD", 0.2), TickerWeight("EFA", 0.2)]

        cfg_with_cost = BacktestConfig(
            initial_amount=100_000,
            weights=weights,
            rebalance="annual",
            risk_free_rate=0.04,
            leverage_enabled=False,
            rebalance_spread_pct=0.01,
        )
        cfg_no_cost = BacktestConfig(
            initial_amount=100_000,
            weights=weights,
            rebalance="annual",
            risk_free_rate=0.04,
            leverage_enabled=False,
            rebalance_spread_pct=0.0,
        )

        engine = BacktestEngine(temp_data_dir)
        result_cost = _run_engine(engine, cfg_with_cost)
        result_no_cost = _run_engine(engine, cfg_no_cost)

        assert result_cost["wealth_nominal"][-1] < result_no_cost["wealth_nominal"][-1]

    def test_loader_rejects_non_finite_returns(self, tmp_path):
        dates = pd.date_range("2020-01-31", periods=4, freq="ME")
        pd.DataFrame(
            {
                "Date": dates,
                "Close": [100.0, 0.0, 100.0, 101.0],
                "Adj Close": [100.0, 0.0, 100.0, 101.0],
                "Dividends": 0.0,
            }
        ).to_csv(tmp_path / "SPY.csv", index=False)
        _write_price_manifest(tmp_path / "SPY.csv", "SPY")
        pd.DataFrame({"Date": dates, "CPI": [100.0, 100.0, 100.0, 100.0]}).to_csv(
            tmp_path / "inflation.csv",
            index=False,
        )

        with pytest.raises(ValueError, match="Non-positive adjusted price for SPY at 2020-02-29"):
            load_backtest_data(str(tmp_path), ["SPY"])

    def test_loader_zeroes_unresolvable_negative_dividend_from_published_quote_precision(self, tmp_path):
        (tmp_path / "SPY.csv").write_text(
            "Date,Close,Adj Close\n"
            "2020-01-31,20.000,20.000\n"
            "2020-02-29,20.100,20.099\n"
            "2020-03-31,20.200000,20.199000\n",
            encoding="utf-8",
        )
        _write_price_manifest(tmp_path / "SPY.csv", "SPY", data_source="sharadar")
        (tmp_path / "inflation.csv").write_text(
            "Date,CPI\n2020-01-31,100.0\n2020-02-29,100.1\n2020-03-31,100.2\n",
            encoding="utf-8",
        )

        total, price, _ = load_backtest_data(str(tmp_path), ["SPY"], data_source="sharadar")

        assert price["SPY"].iloc[0] == pytest.approx(total["SPY"].iloc[0], abs=1e-15)
        assert (total["SPY"] - price["SPY"] >= 0.0).all()

    def test_loader_concatenates_tickers_with_distinct_per_observation_quote_precision(self, tmp_path):
        (tmp_path / "SPY.csv").write_text(
            "Date,Close,Adj Close\n"
            "2020-01-31,20.000,20.000\n"
            "2020-02-29,20.100,20.099\n"
            "2020-03-31,20.200000,20.199000\n",
            encoding="utf-8",
        )
        (tmp_path / "AGG.csv").write_text(
            "Date,Close,Adj Close\n"
            "2020-01-31,100.000000,100.000000\n"
            "2020-02-29,100.100000,100.100000\n"
            "2020-03-31,100.200000,100.200000\n",
            encoding="utf-8",
        )
        for ticker in ("SPY", "AGG"):
            _write_price_manifest(tmp_path / f"{ticker}.csv", ticker, data_source="sharadar")
        (tmp_path / "inflation.csv").write_text(
            "Date,CPI\n2020-01-31,100.0\n2020-02-29,100.1\n2020-03-31,100.2\n",
            encoding="utf-8",
        )

        total, price, _ = load_backtest_data(str(tmp_path), ["SPY", "AGG"], data_source="sharadar")

        assert list(total.columns) == ["SPY", "AGG"]
        assert list(price.columns) == ["SPY", "AGG"]
        assert np.isfinite(total.to_numpy()).all()
        assert np.isfinite(price.to_numpy()).all()

    def test_loader_rejects_provably_negative_dividend_beyond_quote_precision(self, tmp_path):
        (tmp_path / "SPY.csv").write_text(
            "Date,Close,Adj Close\n"
            "2020-01-31,100.000000,100.000000\n"
            "2020-02-29,101.000000,100.900000\n"
            "2020-03-31,102.000000,101.800000\n",
            encoding="utf-8",
        )
        _write_price_manifest(tmp_path / "SPY.csv", "SPY", data_source="sharadar")
        (tmp_path / "inflation.csv").write_text(
            "Date,CPI\n2020-01-31,100.0\n2020-02-29,100.1\n2020-03-31,100.2\n",
            encoding="utf-8",
        )

        with pytest.raises(BacktestInputError, match="histories are inconsistent for SPY at 2020-02"):
            load_backtest_data(str(tmp_path), ["SPY"], data_source="sharadar")

    def test_loader_rejects_adjusted_only_history_for_price_accounting(self, tmp_path):
        dates = pd.date_range("2020-01-31", periods=3, freq="ME")
        pd.DataFrame({"Date": dates, "Adj Close": [100.0, 101.0, 102.0], "Dividends": 0.0}).to_csv(
            tmp_path / "SPY.csv", index=False
        )
        _write_price_manifest(tmp_path / "SPY.csv", "SPY")
        pd.DataFrame({"Date": dates, "CPI": [100.0, 100.0, 100.0]}).to_csv(tmp_path / "inflation.csv", index=False)

        with pytest.raises(ValueError, match="official 'Close' column; found none"):
            load_backtest_data(str(tmp_path), ["SPY"])

    def test_loader_rejects_close_only_history_for_total_return(self, tmp_path):
        dates = pd.date_range("2020-01-31", periods=3, freq="ME")
        pd.DataFrame({"Date": dates, "Close": [100.0, 101.0, 102.0], "Dividends": 0.0}).to_csv(
            tmp_path / "SPY.csv", index=False
        )
        _write_price_manifest(tmp_path / "SPY.csv", "SPY")
        pd.DataFrame({"Date": dates, "CPI": [100.0, 100.0, 100.0]}).to_csv(tmp_path / "inflation.csv", index=False)

        with pytest.raises(ValueError, match="official 'Adj Close' column; found none"):
            load_backtest_data(str(tmp_path), ["SPY"])

    def test_loader_rejects_missing_price_month(self, tmp_path):
        dates = pd.to_datetime(["2020-01-31", "2020-03-31", "2020-04-30"])
        pd.DataFrame(
            {"Date": dates, "Close": [100.0, 102.0, 103.0], "Adj Close": [100.0, 102.0, 103.0], "Dividends": 0.0}
        ).to_csv(tmp_path / "SPY.csv", index=False)
        _write_price_manifest(tmp_path / "SPY.csv", "SPY")
        cpi_dates = pd.date_range("2020-01-31", periods=4, freq="ME")
        pd.DataFrame({"Date": cpi_dates, "CPI": [100.0, 100.0, 100.0, 100.0]}).to_csv(
            tmp_path / "inflation.csv", index=False
        )

        with pytest.raises(ValueError, match="Missing SPY price observation at 2020-02"):
            load_backtest_data(str(tmp_path), ["SPY"])

    def test_loader_rejects_non_finite_price_only_level(self, tmp_path):
        dates = pd.date_range("2020-01-31", periods=3, freq="ME")
        pd.DataFrame(
            {"Date": dates, "Close": [100.0, np.nan, 102.0], "Adj Close": [100.0, 101.0, 102.0], "Dividends": 0.0}
        ).to_csv(tmp_path / "SPY.csv", index=False)
        _write_price_manifest(tmp_path / "SPY.csv", "SPY")
        pd.DataFrame({"Date": dates, "CPI": [100.0, 100.0, 100.0]}).to_csv(tmp_path / "inflation.csv", index=False)

        with pytest.raises(ValueError, match="Non-finite price-only level for SPY at 2020-02-29"):
            load_backtest_data(str(tmp_path), ["SPY"])

    def test_loader_rejects_brl_fii_without_historical_brl_to_usd_fx(self, tmp_path):
        dates = pd.date_range("2020-01-31", periods=4, freq="ME")
        yahoo_dir = tmp_path / "cache" / "yahoo"
        yahoo_dir.mkdir(parents=True)
        pd.DataFrame(
            {
                "Date": dates,
                "Close": [100.0, 101.0, 102.0, 103.0],
                "Adj Close": [100.0, 101.5, 103.0, 104.5],
                "Dividends": 0.5,
            }
        ).to_csv(yahoo_dir / "HGLG11.SA.csv", index=False)
        _write_price_manifest(yahoo_dir / "HGLG11.SA.csv", "HGLG11.SA", currency="BRL")
        pd.DataFrame({"Date": dates, "CPI": [100.0, 100.0, 100.0, 100.0]}).to_csv(
            tmp_path / "inflation.csv", index=False
        )

        with pytest.raises(ValueError, match="HGLG11\\.SA.*BRL"):
            load_backtest_data(str(tmp_path), ["HGLG11.SA"], data_source="sharadar")

    def test_loader_rejects_missing_cpi_month_instead_of_inventing_zero(self, tmp_path):
        price_dates = pd.date_range("2020-01-31", periods=5, freq="ME")
        pd.DataFrame(
            {
                "Date": price_dates,
                "Close": [100, 101, 102, 103, 104],
                "Adj Close": [100, 101, 102, 103, 104],
                "Dividends": 0.0,
            }
        ).to_csv(tmp_path / "SPY.csv", index=False)
        _write_price_manifest(tmp_path / "SPY.csv", "SPY")
        pd.DataFrame(
            {
                "Date": pd.to_datetime(["2020-01-31", "2020-02-29", "2020-04-30", "2020-05-31"]),
                "CPI": [100.0, 101.0, 103.0, 104.0],
            }
        ).to_csv(tmp_path / "inflation.csv", index=False)

        with pytest.raises(ValueError, match="Missing or non-finite CPI level at 2020-03-31"):
            load_backtest_data(str(tmp_path), ["SPY"])

    @pytest.mark.parametrize(
        ("dates", "levels", "error"),
        [
            (
                ["2020-01-01", "2020-01-31", "2020-02-01", "2020-03-01", "2020-04-01"],
                [100.0, 999.0, 101.0, 102.0, 103.0],
                "duplicate monthly observation at 2020-01",
            ),
            (
                ["2020-01-01", "2020-03-01", "2020-02-01", "2020-04-01"],
                [100.0, 102.0, 101.0, 103.0],
                "chronological order",
            ),
        ],
        ids=["conflicting-duplicate-month", "out-of-order"],
    )
    def test_loader_rejects_malformed_raw_cpi_before_resampling(self, tmp_path, dates, levels, error):
        price_dates = pd.date_range("2020-01-31", periods=4, freq="ME")
        pd.DataFrame(
            {
                "Date": price_dates,
                "Close": [100.0, 101.0, 102.0, 103.0],
                "Adj Close": [100.0, 101.0, 102.0, 103.0],
                "Dividends": 0.0,
            }
        ).to_csv(tmp_path / "SPY.csv", index=False)
        _write_price_manifest(tmp_path / "SPY.csv", "SPY")
        pd.DataFrame({"Date": dates, "CPI": levels}).to_csv(tmp_path / "inflation.csv", index=False)

        with pytest.raises(ValueError, match=error):
            load_backtest_data(str(tmp_path), ["SPY"])


class TestLeverageDynamic:
    def test_interest_on_actual_debt(self):
        n = 12
        total_rets = np.full((n, 3), 0.01)
        price_rets = np.full((n, 3), 0.01)
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])
        initial = 600_000.0

        wealth, _, _, _, lev_info, _ = _simulate_portfolio(
            total_rets,
            price_rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
        )
        expected = 607_500.0
        assert abs(wealth[0] - expected) < 1.0, f"Expected {expected}, got {wealth[0]}"

    def test_leverage_drifts(self):
        n = 1
        weights = np.array([0.75, 0.375, 0.375])
        initial = 600_000.0

        up_rets = np.full((n, 3), 0.10)
        cpi = np.zeros(n)
        _, _, _, _, lev_up, _ = _simulate_portfolio(
            up_rets,
            up_rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
        )
        down_rets = np.full((n, 3), -0.10)
        _, _, _, _, lev_down, _ = _simulate_portfolio(
            down_rets,
            down_rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
        )
        assert lev_up["leverage_history"][1] < 1.5
        assert lev_down["leverage_history"][1] > 1.5

    def test_contributions_separate_pre_action_and_final_month_end_leverage(self):
        returns = np.zeros((2, 2))
        wealth, _, _, _, lev_info, cashflows = _simulate_portfolio(
            returns,
            returns,
            np.zeros(2),
            np.array([0.75, 0.75]),
            100.0,
            "none",
            "contribute",
            100.0,
            False,
            borrow_rate=0.12,
        )

        np.testing.assert_allclose(wealth, [199.5, 299.0])
        np.testing.assert_allclose(cashflows, [100.0, 100.0])
        np.testing.assert_allclose(
            lev_info["pre_action_leverage_history"],
            [1.5, 1.5025125628140703, 1.2512562814070352],
        )
        np.testing.assert_allclose(
            lev_info["month_end_leverage_history"],
            [1.5, 1.25062656641604, 1.1672240802675586],
        )
        np.testing.assert_array_equal(
            lev_info["leverage_history"],
            lev_info["pre_action_leverage_history"],
        )

    def test_annual_rebalance_has_distinct_final_month_end_leverage(self):
        returns = np.full((12, 2), 0.01)
        _, _, _, _, lev_info, _ = _simulate_portfolio(
            returns,
            returns,
            np.zeros(12),
            np.array([0.75, 0.75]),
            100.0,
            "annual",
            "none",
            0.0,
            False,
            borrow_rate=0.12,
        )

        assert lev_info["pre_action_leverage_history"][12] != pytest.approx(1.5)
        assert lev_info["month_end_leverage_history"][12] == pytest.approx(1.5)

    def test_threshold_rebalance_has_distinct_final_month_end_leverage(self):
        returns = np.full((1, 2), 0.20)
        _, _, _, _, lev_info, _ = _simulate_portfolio(
            returns,
            returns,
            np.zeros(1),
            np.array([0.75, 0.75]),
            100.0,
            "threshold",
            "none",
            0.0,
            False,
            borrow_rate=0.12,
            rebalance_threshold=0.01,
        )

        assert lev_info["pre_action_leverage_history"][1] != pytest.approx(1.5)
        assert lev_info["month_end_leverage_history"][1] == pytest.approx(1.5)

    @pytest.mark.parametrize("target", [1.0, 1.5])
    def test_forced_liquidation_preserves_composition_and_charges_spread(self, target):
        before = np.array([120.0, 80.0])
        after, debt, equity, gross, sold, cost = _liquidate_to_target_leverage(
            before,
            debt=120.0,
            target_leverage=target,
            spread_pct=0.01,
        )

        assert after[0] / after[1] == pytest.approx(before[0] / before[1], abs=1e-12)
        assert sold > 0
        assert cost == pytest.approx(sold * 0.01, abs=1e-12)
        assert gross == pytest.approx(np.sum(after), abs=1e-12)
        assert equity == pytest.approx(gross - debt, abs=1e-12)
        assert gross / equity == pytest.approx(target, abs=1e-12)

    def test_scheduled_rebalance_cost_reconciles_to_executable_turnover(self):
        current = np.array([910.0, 210.0])
        positions, cost = _rebalance_positions_with_spread(
            current,
            equity=1120.0,
            target_weights=np.array([0.7, 0.3]),
            spread_pct=0.01,
        )

        assert np.sum(positions) == pytest.approx(1120.0 - cost, abs=1e-10)
        assert cost == pytest.approx(0.01 * np.sum(np.abs(positions - current)), abs=1e-10)
        assert cost == pytest.approx(2.5301204819277108, abs=1e-10)

    def test_scheduled_rebalance_zero_target_is_warning_free_and_self_financing(self):
        current = np.array([910.0, 210.0])

        with warnings.catch_warnings():
            warnings.simplefilter("error", RuntimeWarning)
            positions, cost = _rebalance_positions_with_spread(
                current,
                equity=1120.0,
                target_weights=np.array([1.0, 0.0]),
                spread_pct=0.01,
            )

        assert positions[1] == 0.0
        assert np.sum(positions) == pytest.approx(1120.0 - cost, abs=1e-10)
        assert cost == pytest.approx(0.01 * np.sum(np.abs(positions - current)), abs=1e-10)
        assert cost == pytest.approx(4.158415841584159, abs=1e-10)

    def test_partial_margin_call_never_exceeds_configured_target(self):
        _, _, _, _, accounting, _ = _simulate_portfolio(
            np.array([[-0.60]]),
            np.array([[-0.60]]),
            np.zeros(1),
            np.array([1.5]),
            100.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=1e-12,
            maintenance_margin=0.25,
            margin_call_action="partial",
            intra_month_proxy=False,
        )

        assert accounting["margin_call_count"] == 1
        assert accounting["month_end_leverage_history"][1] == pytest.approx(1.5, abs=1e-10)

    def test_proxy_floor_cannot_create_a_second_debt_free_margin_call(self):
        wealth, _, _, _, accounting, _ = _simulate_portfolio(
            np.array([[-0.30], [-0.90]]),
            np.array([[-0.30], [-0.90]]),
            np.zeros(2),
            np.array([2.0]),
            100.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=1e-12,
            maintenance_margin=0.25,
            margin_call_action="deleverage",
            intra_month_proxy=True,
            intra_month_multiplier=2.0,
        )

        assert accounting["margin_call_count"] == 1
        assert np.all(np.asarray(wealth) >= 0.0)

    def test_negative_implied_dividend_fails_loudly(self):
        with pytest.raises(ValueError, match="implied dividend return is negative"):
            _simulate_portfolio(
                np.array([[0.00]]),
                np.array([[0.01]]),
                np.zeros(1),
                np.array([1.0]),
                100.0,
                "none",
                "none",
                0.0,
                False,
            )

    def test_transaction_cost_breakdown_covers_contributions_interest_and_forced_sales(self):
        contributed_wealth, _, _, _, contribution_accounting, _ = _simulate_portfolio(
            np.zeros((1, 1)),
            np.zeros((1, 1)),
            np.zeros(1),
            np.array([1.0]),
            100.0,
            "none",
            "contribute",
            100.0,
            False,
            rebalance_spread_pct=0.01,
        )
        assert contributed_wealth[0] == pytest.approx(200.0 / 1.01, abs=1e-10)
        assert contribution_accounting["transaction_cost_breakdown"]["initial_purchases"] == pytest.approx(
            0.99,
            abs=0.01,
        )
        assert contribution_accounting["transaction_cost_breakdown"]["contributions"] == pytest.approx(0.99, abs=0.01)

        _, _, _, _, leveraged_accounting, _ = _simulate_portfolio(
            np.array([[-0.40]]),
            np.array([[-0.40]]),
            np.zeros(1),
            np.array([2.0]),
            100.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.12,
            maintenance_margin=0.25,
            margin_call_action="deleverage",
            rebalance_spread_pct=0.01,
            intra_month_proxy=False,
        )
        breakdown = leveraged_accounting["transaction_cost_breakdown"]
        assert breakdown["interest_funded_sales"] > 0
        assert breakdown["forced_liquidations"] > 0
        assert leveraged_accounting["transaction_costs"] == pytest.approx(sum(breakdown.values()), abs=0.02)

    @pytest.mark.parametrize(
        ("spread_pct", "fixed_fee", "expected_cost", "expected_orders"),
        [
            (0.0, 0.0, 0.0, 2),
            (0.01, 0.0, 2.9702970297, 2),
            (0.0, 2.0, 4.0, 2),
            (0.01, 2.0, 6.9306930693, 2),
        ],
    )
    def test_rebalance_hybrid_cost_model_matches_hand_oracle(
        self,
        spread_pct,
        fixed_fee,
        expected_cost,
        expected_orders,
    ):
        positions, cost, details = _rebalance_positions_with_costs(
            np.array([100.0, 0.0]),
            200.0,
            np.array([0.0, 1.0]),
            spread_pct,
            fixed_fee,
        )

        assert cost == pytest.approx(expected_cost, abs=1e-9)
        assert details["order_count"] == expected_orders
        assert details["fixed"] == pytest.approx(fixed_fee * expected_orders, abs=1e-12)
        assert details["spread"] + details["fixed"] == pytest.approx(cost, abs=1e-12)
        assert positions.sum() == pytest.approx(200.0 - cost, abs=1e-9)

    def test_fixed_fee_charges_initial_asset_orders_but_no_synthetic_terminal_sale(self):
        wealth, _, _, _, accounting, _ = _simulate_portfolio(
            np.zeros((12, 2)),
            np.zeros((12, 2)),
            np.zeros(12),
            np.array([0.5, 0.5]),
            100.0,
            "none",
            "none",
            0.0,
            False,
            transaction_cost_fixed=2.0,
        )

        assert wealth[-1] == pytest.approx(96.0, abs=1e-10)
        assert accounting["transaction_costs"] == 4.0
        assert accounting["transaction_cost_breakdown"] == {
            "initial_purchases": 4.0,
            "scheduled_rebalances": 0.0,
            "threshold_rebalances": 0.0,
            "forced_liquidations": 0.0,
            "contributions": 0.0,
            "interest_funded_sales": 0.0,
        }
        assert accounting["transaction_order_count"] == 2
        assert accounting["transaction_cost_components"] == {"spread": 0.0, "fixed": 4.0}

    def test_zero_cost_rebalances_preserve_true_executed_order_counts(self):
        returns = np.zeros((12, 2))
        returns[:, 0] = 0.10

        _, _, _, _, accounting, _ = _simulate_portfolio(
            returns,
            returns,
            np.zeros(12),
            np.array([0.5, 0.5]),
            100.0,
            "annual",
            "none",
            0.0,
            False,
            rebalance_spread_pct=0.0,
            transaction_cost_fixed=0.0,
        )

        assert accounting["transaction_costs"] == 0.0
        assert accounting["transaction_order_breakdown"]["initial_purchases"] == 2
        assert accounting["transaction_order_breakdown"]["scheduled_rebalances"] == 2
        assert accounting["transaction_order_count"] == 4

    def test_transaction_accounting_reconciles_exactly_at_currency_precision(self):
        _, _, _, _, accounting, _ = _simulate_portfolio(
            np.zeros((1, 2)),
            np.zeros((1, 2)),
            np.zeros(1),
            np.array([0.5, 0.5]),
            100.0,
            "none",
            "contribute",
            100.0,
            False,
            rebalance_spread_pct=0.003,
            transaction_cost_fixed=0.01,
        )

        assert accounting["transaction_cost_minor_units"] == sum(
            accounting["transaction_cost_breakdown_minor_units"].values()
        )
        assert accounting["transaction_cost_minor_units"] == sum(
            accounting["transaction_cost_components_minor_units"].values()
        )
        assert accounting["transaction_order_count"] == sum(accounting["transaction_order_breakdown"].values())

    def test_monte_carlo_reports_cost_distribution_instead_of_discarding_it(self):
        result = _mc_backtest(
            np.zeros((12, 1)),
            np.zeros((12, 1)),
            np.zeros(12),
            np.array([1.0]),
            100.0,
            "none",
            "none",
            0.0,
            False,
            5,
            12,
            6,
            6,
            transaction_cost_fixed=2.0,
            seed=42,
        )

        assert result["transaction_cost_summary"] == {
            "mean": 2.0,
            "p10": 2.0,
            "p50": 2.0,
            "p90": 2.0,
            "mean_order_count": 1.0,
        }

    def test_monte_carlo_preserves_order_counts_when_modeled_cost_is_zero(self):
        result = _mc_backtest(
            np.zeros((12, 1)),
            np.zeros((12, 1)),
            np.zeros(12),
            np.array([1.0]),
            100.0,
            "none",
            "none",
            0.0,
            False,
            5,
            12,
            6,
            6,
            transaction_cost_fixed=0.0,
            rebalance_spread_pct=0.0,
            seed=42,
        )

        assert result["transaction_cost_summary"]["mean"] == 0.0
        assert result["transaction_cost_summary"]["mean_order_count"] == 1.0

    def test_monte_carlo_stream_reports_real_throttled_completed_path_progress(self):
        stream = _mc_backtest_stream(
            np.zeros((12, 1)),
            np.zeros((12, 1)),
            np.zeros(12),
            np.array([1.0]),
            100.0,
            "none",
            "none",
            0.0,
            False,
            2_501,
            12,
            6,
            6,
            seed=42,
        )
        progress = []
        while True:
            try:
                progress.append(next(stream))
            except StopIteration as completed:
                result = completed.value
                break

        current = [frame["current"] for frame in progress]
        assert progress[0] == {
            "type": "progress",
            "phase": "montecarlo",
            "current": 0,
            "total": 2_501,
        }
        assert current == sorted(set(current))
        assert current[-1] == 2_501
        assert 0 < current[1] < 2_501
        assert len(progress) <= 52
        assert result["n_simulations"] == 2_501

    def test_interest_sale_cost_is_capped_at_executable_gross(self):
        _, _, _, _, accounting, _ = _simulate_portfolio(
            np.array([[-0.999]]),
            np.array([[-0.999]]),
            np.zeros(1),
            np.array([2.0]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.20,
            rebalance_spread_pct=0.01,
            intra_month_proxy=False,
        )

        assert accounting["transaction_cost_breakdown"]["interest_funded_sales"] == 1.96

    def test_no_margin_call_unleveraged(self, backtest_data):
        total_df, price_df, cpi = backtest_data
        weights = np.array([0.6, 0.2, 0.2])
        _, _, _, _, lev_info, _ = _simulate_portfolio(
            total_df.values,
            price_df.values,
            cpi.values,
            weights,
            10000.0,
            "annual",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
        )
        assert lev_info["transaction_costs"] == 0.0
        assert lev_info["transaction_order_count"] > 0
        assert "margin_call_count" not in lev_info

    def test_wipeout_on_total_loss(self):
        n = 4
        rets = np.array(
            [
                [-0.999, -0.999, -0.999],
                [0.10, 0.10, 0.10],
                [0.10, 0.10, 0.10],
                [0.10, 0.10, 0.10],
            ]
        )
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])

        wealth, _, _, _, lev_info, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            600_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            maintenance_margin=0.25,
        )
        assert wealth[1] == 0.0, "Wealth must be 0 after wipeout"
        assert wealth[2] == 0.0, "Wiped-out portfolio must not resurrect"
        assert wealth[3] == 0.0, "Wiped-out portfolio must not resurrect"

    @pytest.mark.parametrize("margin_call_action", ["deleverage", "partial"])
    @pytest.mark.parametrize("intra_month_proxy", [False, True])
    def test_external_contributions_recapitalize_wipeout_without_resurrecting_twr(
        self,
        margin_call_action,
        intra_month_proxy,
    ):
        wealth, monthly_rets, drawdown, _, _, cashflows = _simulate_portfolio(
            np.array([[-0.60], [0.0]]),
            np.array([[-0.60], [0.0]]),
            np.zeros(2),
            np.array([2.0]),
            100.0,
            "none",
            "contribute",
            10.0,
            False,
            borrow_rate=1e-12,
            maintenance_margin=0.25,
            margin_call_action=margin_call_action,
            intra_month_proxy=intra_month_proxy,
            intra_month_multiplier=1.5,
        )

        np.testing.assert_allclose(wealth, [10.0, 20.0], atol=1e-9)
        np.testing.assert_allclose(cashflows, [10.0, 10.0], atol=1e-12)
        market_returns, has_cashflows = _market_returns_from_cashflows(
            wealth,
            monthly_rets,
            cashflows,
            100.0,
        )
        assert has_cashflows is True
        np.testing.assert_allclose(market_returns, [-1.0, 0.0], atol=1e-9)
        np.testing.assert_allclose(drawdown, [-1.0, -1.0], atol=1e-9)

    def test_total_liquidated_deleverage(self):
        n = 2
        rets = np.array([[-0.60, -0.60, -0.60], [0.0, 0.0, 0.0]])
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])
        initial = 600_000.0

        _, _, _, _, lev_info, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            margin_call_action="deleverage",
            maintenance_margin=0.25,
        )
        assert lev_info["margin_call_count"] == 1
        assert lev_info["total_liquidated"] > 0
        assert lev_info["total_liquidated"] > 200_000

    def test_first_month_proxy_ignores_purchase_costs(self):
        def run(intra_month_proxy):
            return _simulate_portfolio(
                np.array([[-0.019], [0.0], [0.0]]),
                np.array([[-0.019], [0.0], [0.0]]),
                np.zeros(3),
                np.array([2.4]),
                100_000.0,
                "none",
                "none",
                0.0,
                False,
                borrow_rate=0.01,
                maintenance_margin=0.4,
                rebalance_spread_pct=0.002,
                intra_month_proxy=intra_month_proxy,
            )

        wealth, _, _, _, lev_info, _ = run(True)
        unproxied_wealth, _, _, _, _, _ = run(False)

        assert lev_info["margin_call_count"] == 0
        np.testing.assert_array_equal(wealth, unproxied_wealth)

    @pytest.mark.parametrize("first_month", [-0.019, -0.021])
    @pytest.mark.parametrize(("spread", "fixed"), [(0.002, 0.0), (0.004, 2.0)])
    def test_both_kernels_apply_the_same_first_month_proxy_rule(self, first_month, spread, fixed):
        returns = np.array([[first_month], [0.0], [0.0]])
        options = {
            "borrow_rate": 0.01,
            "maintenance_margin": 0.4,
            "rebalance_spread_pct": spread,
            "transaction_cost_fixed": fixed,
            "intra_month_proxy": True,
        }
        wealth, _, _, _, lev_info, _ = _simulate_portfolio(
            returns, returns.copy(), np.zeros(3), np.array([2.4]), 100_000.0, "none", "none", 0.0, False, **options
        )
        paths = _simulate_paths(
            returns,
            np.zeros(3),
            np.arange(3)[None, :],
            np.array([2.4]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            **options,
        )

        np.testing.assert_array_equal(paths.wealth[0, 1:], wealth)
        assert paths.margin_call_count[0] == lev_info["margin_call_count"]
        assert round(float(paths.total_liquidated[0]), 2) == lev_info["total_liquidated"]

    def test_intra_month_liquidation_uses_trough_notional(self):
        _, _, _, _, lev_info, _ = _simulate_portfolio(
            np.array([[-0.30]]),
            np.array([[-0.30]]),
            np.array([0.0]),
            np.array([2.0]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=1e-12,
            maintenance_margin=0.25,
            margin_call_action="deleverage",
            intra_month_proxy=True,
            intra_month_multiplier=1.5,
        )

        assert lev_info["margin_call_count"] == 1
        assert lev_info["total_liquidated"] == 100_000.0

    @pytest.mark.parametrize(
        ("action", "expected_equity", "expected_gross", "expected_debt", "expected_leverage", "liquidated"),
        [
            ("deleverage", 140_000.0 / 11.0, 140_000.0 / 11.0, 0.0, 1.0, 100_000.0),
            ("partial", 170_000.0 / 11.0, 280_000.0 / 11.0, 10_000.0, 28.0 / 17.0, 90_000.0),
        ],
    )
    def test_intra_month_liquidation_recovers_surviving_book_to_close(
        self,
        action,
        expected_equity,
        expected_gross,
        expected_debt,
        expected_leverage,
        liquidated,
    ):
        wealth, _, _, _, lev_info, _ = _simulate_portfolio(
            np.array([[-0.30]]),
            np.array([[-0.30]]),
            np.array([0.0]),
            np.array([2.0]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=1e-12,
            maintenance_margin=0.25,
            margin_call_action=action,
            intra_month_proxy=True,
            intra_month_multiplier=1.5,
        )

        leverage = lev_info["leverage_history"][1]
        gross = wealth[0] * leverage
        debt = gross - wealth[0]
        assert wealth[0] == pytest.approx(expected_equity, abs=1e-6)
        assert gross == pytest.approx(expected_gross, abs=1e-6)
        assert debt == pytest.approx(expected_debt, abs=1e-6)
        assert leverage == pytest.approx(expected_leverage, abs=1e-10)
        assert lev_info["total_liquidated"] == liquidated
        assert lev_info["margin_call_count"] == 1

    def test_intra_month_wipeout_does_not_participate_in_recovery(self):
        wealth, _, _, _, lev_info, _ = _simulate_portfolio(
            np.array([[-0.40], [1.00]]),
            np.array([[-0.40], [1.00]]),
            np.zeros(2),
            np.array([2.0]),
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=1e-12,
            maintenance_margin=0.25,
            margin_call_action="partial",
            intra_month_proxy=True,
            intra_month_multiplier=1.5,
        )

        np.testing.assert_array_equal(wealth, [0.0, 0.0])
        assert lev_info["leverage_history"][1] == 0.0
        assert lev_info["margin_call_count"] == 1

    def test_total_liquidated_partial(self):
        n = 2
        rets = np.array([[-0.60, -0.60, -0.60], [0.0, 0.0, 0.0]])
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])
        initial = 600_000.0

        _, _, _, _, lev_delev, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            margin_call_action="deleverage",
            maintenance_margin=0.25,
        )
        _, _, _, _, lev_partial, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            margin_call_action="partial",
            maintenance_margin=0.25,
        )
        assert lev_partial["total_liquidated"] < lev_delev["total_liquidated"], (
            "Partial should liquidate less than full deleverage"
        )

    def test_partial_vs_deleverage(self):
        n = 2
        crash_rets = np.array([[-0.60, -0.60, -0.60], [0.02, 0.02, 0.02]])
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])
        initial = 600_000.0

        _, _, _, _, lev_delev, _ = _simulate_portfolio(
            crash_rets,
            crash_rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            margin_call_action="deleverage",
            maintenance_margin=0.25,
        )
        _, _, _, _, lev_partial, _ = _simulate_portfolio(
            crash_rets,
            crash_rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            margin_call_action="partial",
            maintenance_margin=0.25,
        )
        assert lev_delev["margin_call_count"] > 0, "Deleverage should trigger margin call"
        assert lev_partial["margin_call_count"] > 0, "Partial should trigger margin call"
        assert lev_delev["leverage_history"][1] <= 1.001 or lev_delev["leverage_history"][1] == 0.0
        assert lev_partial["leverage_history"][1] > 1.001, (
            "Partial margin call should leave leverage > 1.0 (still has debt)"
        )

    def test_rebalance_cost_deducted(self):
        n = 12
        rets = np.zeros((n, 3))
        rets[:, 0] = 0.05
        rets[:, 1] = 0.00
        rets[:, 2] = -0.02
        cpi = np.zeros(n)
        weights = np.array([0.5, 0.25, 0.25])
        initial = 100_000.0

        wealth_cost, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            initial,
            "annual",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
            rebalance_spread_pct=0.01,
        )
        wealth_no_cost, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            initial,
            "annual",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
            rebalance_spread_pct=0.0,
        )
        assert wealth_cost[-1] < wealth_no_cost[-1]

    def test_threshold_no_trigger(self):
        n = 2
        rets = np.full((n, 3), 0.001)
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])

        wealth_thresh, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            600_000.0,
            "threshold",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            rebalance_threshold=0.10,
        )
        wealth_none, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            600_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
        )
        np.testing.assert_allclose(wealth_thresh, wealth_none, rtol=1e-6)


class TestBugFixes:
    def test_no_relever_after_margin_call(self):
        n = 13
        rets = np.zeros((n, 3))
        rets[11] = [-0.55, -0.55, -0.55]
        rets[12] = [0.05, 0.05, 0.05]
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])
        initial = 600_000.0

        wealth, _, _, _, lev_info, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            initial,
            "annual",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            maintenance_margin=0.25,
        )
        assert lev_info["margin_call_count"] >= 1
        lev_at_12 = lev_info["leverage_history"][12]
        assert lev_at_12 <= 1.001 or lev_at_12 == 0.0, (
            f"Leverage at month 12 should be ≤1 after margin call, got {lev_at_12}"
        )

    def test_relever_next_annual_rebalance(self):
        n = 14
        rets = np.full((n, 3), 0.02)
        rets[2] = [-0.60, -0.60, -0.60]
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])
        initial = 600_000.0

        wealth, _, _, _, lev_info, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            initial,
            "annual",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            maintenance_margin=0.25,
        )
        assert lev_info["margin_call_count"] >= 1
        lev_at_13 = lev_info["leverage_history"][13]
        if wealth[12] > 0:
            assert lev_at_13 > 1.001, f"Leverage at month 13 should be >1 (re-levered at month 12), got {lev_at_13}"

    def test_port_ret_uses_actual_gross(self):
        n = 6
        rets = np.zeros((n, 3))
        rets[0:4] = 0.10
        rets[4] = [-0.30, -0.30, -0.30]
        rets[5] = [0.01, 0.01, 0.01]
        cpi = np.zeros(n)
        weights = np.array([0.75, 0.375, 0.375])
        initial = 600_000.0

        wealth, _, _, _, lev_info, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            initial,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.06,
            maintenance_margin=0.25,
            intra_month_proxy=True,
            intra_month_multiplier=2.0,
        )
        assert len(wealth) == n
        assert wealth[3] > initial
        assert lev_info["margin_call_count"] == 0, (
            "No margin call expected — leverage drifted to ~1.25× before the crash"
        )


class TestRateStress:
    def test_higher_rate_lower_wealth(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=600_000,
            weights=[
                TickerWeight("SPY", 0.75),
                TickerWeight("GLD", 0.375),
                TickerWeight("EFA", 0.375),
            ],
            rebalance="annual",
            leverage_enabled=True,
            borrow_rate=0.06,
            rate_stress=True,
        )
        engine = BacktestEngine(temp_data_dir)
        result = _run_engine(engine, cfg)
        stress = result["rate_stress"]
        assert set(stress) == {"base", "+200bps", "+400bps"}
        assert stress["+400bps"]["final"] <= stress["base"]["final"]

    def test_rate_stress_total_return_anchors_initial_amount(self, temp_data_dir):
        cfg = BacktestConfig(
            initial_amount=600_000,
            weights=[
                TickerWeight("SPY", 0.75),
                TickerWeight("GLD", 0.375),
                TickerWeight("EFA", 0.375),
            ],
            rebalance="annual",
            leverage_enabled=True,
            borrow_rate=0.06,
            rate_stress=True,
        )
        result = _run_engine(BacktestEngine(temp_data_dir), cfg)
        base = result["rate_stress"]["base"]
        expected = base["final"] / cfg.initial_amount - 1.0
        assert base["stats"]["total_return"] == round(expected, 6)


class TestRebalanceModes:
    def _drift_returns(self, n: int) -> np.ndarray:
        rets = np.zeros((n, 3))
        rets[:, 0] = 0.03
        rets[:, 1] = 0.00
        rets[:, 2] = -0.01
        return rets

    def test_quarterly_unleveraged(self):
        n = 24
        rets = self._drift_returns(n)
        cpi = np.zeros(n)
        weights = np.array([0.5, 0.3, 0.2])

        wealth_q, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            100_000.0,
            "quarterly",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
        )
        wealth_a, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            100_000.0,
            "annual",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
        )
        assert wealth_q[5] != wealth_a[5]

    def test_threshold_unleveraged_weight_band(self):
        n = 24
        rets = self._drift_returns(n)
        cpi = np.zeros(n)
        weights = np.array([0.5, 0.3, 0.2])
        wealth_thresh, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            100_000.0,
            "threshold",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
            rebalance_threshold=0.05,
            rebalance_spread_pct=0.005,
        )
        wealth_none, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
            rebalance_spread_pct=0.005,
        )
        assert wealth_thresh[-1] < wealth_none[-1]

    def test_threshold_unleveraged_below_band_no_rebalance(self):
        n = 24
        rets = np.full((n, 3), 0.005)
        cpi = np.zeros(n)
        weights = np.array([0.5, 0.3, 0.2])

        wealth_thresh, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            100_000.0,
            "threshold",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
            rebalance_threshold=0.10,
            rebalance_spread_pct=0.005,
        )
        wealth_none, _, _, _, _, _ = _simulate_portfolio(
            rets,
            rets,
            cpi,
            weights,
            100_000.0,
            "none",
            "none",
            0.0,
            False,
            borrow_rate=0.0,
            rebalance_spread_pct=0.005,
        )
        np.testing.assert_allclose(wealth_thresh, wealth_none, rtol=1e-10)


class TestRealWealthDeflator:
    def test_terminal_wealth_real_matches_compute_stats(self):
        n = 36
        initial = 100_000.0
        rng = np.random.default_rng(seed=42)
        rets = rng.normal(0.005, 0.02, n)
        cpi_arr = rng.normal(0.0015, 0.001, n)

        wealth = initial * np.cumprod(1 + rets)
        cum_cpi = np.cumprod(1.0 + cpi_arr)
        wealth_real = wealth / cum_cpi

        dates = pd.date_range("2010-01-31", periods=n, freq="ME")
        stats = _compute_stats(dates, wealth, rets, cpi_arr, 0.04)
        years = n / 12.0
        expected_terminal_real = initial * (1.0 + stats["real_cagr"]) ** years
        np.testing.assert_allclose(wealth_real[-1], expected_terminal_real, rtol=1e-4)
