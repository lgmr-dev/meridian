import io
import json
import os
import runpy
import sys
import tempfile
import types
import urllib.request
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from server.features.retirement.engine import (
    CashFlowPhase,
    GlidePathConfig,
    GoalRetirement,
    GoalSavings,
    GuardrailConfig,
    MonteCarloEngine,
    SimulationConfig,
    TaxConfig,
    TickerWeight,
    build_weight_schedule,
    generate_bootstrap_index_matrix,
    load_data,
    strategy_projection_seed,
)
from server.features.stock_selection.ticker_validation import validate_ticker
from server.platform.market_data.downloads import (
    _atomic_publish_file,
    _download_url_to_file,
    _effective_ticker_data_source,
    _load_monthly_price_levels,
    _monthly_price_levels,
    _write_ticker_manifest,
    download_cpi,
    fetch_fx_rate,
)


def _write_price_manifest(path, ticker: str, data_source: str = "yfinance", currency: str = "USD") -> None:
    _write_ticker_manifest(str(path), ticker, data_source, "1990-01-01", currency)


def test_monthly_price_levels_exclude_the_in_progress_calendar_month():
    frame = pd.DataFrame(
        {
            "Date": ["2026-07-31", "2026-08-07"],
            "Adj Close": [100.0, 101.0],
        }
    )

    monthly = _monthly_price_levels(frame, "SPY", as_of=pd.Timestamp("2026-08-09"))

    assert monthly.index.tolist() == [pd.Timestamp("2026-07-31")]


def test_loaded_price_levels_do_not_share_state_between_calls(tmp_path):
    path = tmp_path / "SPY.csv"
    pd.DataFrame({"Date": ["2024-01-31", "2024-02-29"], "Adj Close": [100.0, 101.0]}).to_csv(path, index=False)

    first = _load_monthly_price_levels(str(path), "SPY")
    first.iloc[0, 0] = -1.0
    second = _load_monthly_price_levels(str(path), "SPY")

    assert second["Adj Close"].tolist() == [100.0, 101.0]


@pytest.mark.parametrize(
    ("base_seed", "expected"),
    [(0, 1), (42, 43), (2**32 - 1, 0)],
)
def test_strategy_projection_seed_is_shared_and_wraps_uint32(base_seed, expected):
    assert strategy_projection_seed(base_seed) == expected


def test_module_smoke_is_reproducible_and_offline(monkeypatch, tmp_path, capsys):
    def fail_provider(*_args, **_kwargs):
        raise AssertionError("Engine smoke attempted live provider acquisition")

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
    engine_path = Path(__file__).parents[1] / "server" / "features" / "retirement" / "engine.py"
    monkeypatch.setattr(sys, "argv", [str(engine_path)])

    runpy.run_path(str(engine_path), run_name="__main__")
    first_output = capsys.readouterr().out
    runpy.run_path(str(engine_path), run_name="__main__")
    second_output = capsys.readouterr().out

    assert first_output == second_output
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
            assert list(pd.read_csv(csv_path).columns) == ["Date", "Close", "Adj Close", "Dividends"]
        assert (run_dir / "cache" / "inflation" / "inflation.csv").is_file()


def test_fx_provider_exception_is_logged_but_response_is_sanitized(monkeypatch, caplog):
    private_detail = "provider URL contained a secret query value"
    fake_yfinance = types.ModuleType("yfinance")

    def fail_ticker(_pair):
        raise RuntimeError(private_detail)

    fake_yfinance.Ticker = fail_ticker
    monkeypatch.setitem(sys.modules, "yfinance", fake_yfinance)

    with caplog.at_level("WARNING", logger="server.platform.market_data.downloads"):
        result = fetch_fx_rate("EUR", "USD")

    assert result == {
        "valid": False,
        "error_code": "provider_unavailable",
        "error": "FX rate provider is unavailable. Retry later.",
    }
    assert private_detail not in json.dumps(result)
    assert private_detail not in caplog.text
    assert "RuntimeError" in caplog.text


@pytest.mark.parametrize(
    ("ticker", "requested", "expected"),
    [
        ("SPY", "sharadar", "sharadar"),
        ("HGLG11.SA", "sharadar", "yfinance"),
        ("XPML11B.SA", "sharadar", "yfinance"),
    ],
)
def test_effective_ticker_data_source_is_shared_provider_identity(ticker, requested, expected):
    assert _effective_ticker_data_source(ticker, requested) == expected


def test_effective_ticker_data_source_rejects_unknown_provider():
    with pytest.raises(ValueError, match="data_source"):
        _effective_ticker_data_source("SPY", "unknown")


class TestBootstrapIndexMatrix:
    def test_dtype_int32(self, rng):
        idx = generate_bootstrap_index_matrix(
            n_simulations=10,
            total_months=60,
            history_len=100,
            block_min=6,
            block_max=24,
            rng=rng,
        )
        assert idx.dtype == np.int32

    def test_seeded_draw_order_remains_compatible_across_simulations(self):
        idx = generate_bootstrap_index_matrix(
            n_simulations=3,
            total_months=8,
            history_len=7,
            block_min=2,
            block_max=4,
            rng=np.random.default_rng(123),
        )

        assert idx.tolist() == [
            [4, 5, 0, 1, 2, 1, 2, 3],
            [1, 2, 1, 2, 3, 5, 6, 0],
            [6, 0, 1, 1, 2, 3, 5, 6],
        ]

    @pytest.mark.parametrize(
        ("n_simulations", "total_months", "history_len", "block_min", "block_max"),
        [
            (40, 37, 11, 1, 30),
            (25, 181, 300, 30, 120),
            pytest.param(1500, 721, 300, 6, 24, id="more_than_one_draw_batch"),
        ],
    )
    def test_draws_match_one_block_at_a_time_reference(
        self, n_simulations, total_months, history_len, block_min, block_max
    ):
        def one_block_at_a_time(rng):
            idx = np.empty((n_simulations, total_months), dtype=np.int32)
            for sim in range(n_simulations):
                filled = 0
                while filled < total_months:
                    block_length = int(rng.integers(block_min, block_max + 1))
                    start = int(rng.integers(0, history_len))
                    take = min(block_length, total_months - filled)
                    idx[sim, filled : filled + take] = (start + np.arange(take)) % history_len
                    filled += take
            return idx

        reference_rng = np.random.default_rng(20261101)
        rng = np.random.default_rng(20261101)
        expected = one_block_at_a_time(reference_rng)
        idx = generate_bootstrap_index_matrix(n_simulations, total_months, history_len, block_min, block_max, rng)

        np.testing.assert_array_equal(idx, expected)
        np.testing.assert_array_equal(rng.random(8), reference_rng.random(8))

    def test_empty_history_rejected(self, rng):
        with pytest.raises(ValueError, match="history_len"):
            generate_bootstrap_index_matrix(
                n_simulations=1,
                total_months=12,
                history_len=0,
                block_min=1,
                block_max=1,
                rng=rng,
            )


class TestWeightSchedule:
    def test_no_glide_instant_switch(self):
        start_w = np.array([0.6, 0.2, 0.2])
        end_w = np.array([0.4, 0.3, 0.3])
        schedule = build_weight_schedule(
            n_tickers=3,
            total_months=120,
            retire_month=60,
            glide_months=0,
            start_w=start_w,
            end_w=end_w,
        )
        assert schedule.shape == (120, 3)
        np.testing.assert_allclose(schedule[0], start_w)
        np.testing.assert_allclose(schedule[59], start_w)
        np.testing.assert_allclose(schedule[60], end_w)
        np.testing.assert_allclose(schedule[119], end_w)

    def test_glide_interpolation(self):
        start_w = np.array([1.0, 0.0])
        end_w = np.array([0.0, 1.0])
        schedule = build_weight_schedule(
            n_tickers=2,
            total_months=120,
            retire_month=60,
            glide_months=60,
            start_w=start_w,
            end_w=end_w,
        )
        np.testing.assert_allclose(schedule[30], [0.5, 0.5], atol=0.02)
        np.testing.assert_allclose(schedule[60], end_w)

    def test_weights_sum_to_one(self):
        start_w = np.array([0.6, 0.2, 0.2])
        end_w = np.array([0.4, 0.3, 0.3])
        schedule = build_weight_schedule(
            n_tickers=3,
            total_months=120,
            retire_month=60,
            glide_months=30,
            start_w=start_w,
            end_w=end_w,
        )
        sums = schedule.sum(axis=1)
        np.testing.assert_allclose(sums, 1.0, atol=1e-10)


class TestEngineRun:
    @staticmethod
    def _one_year_config(*, initial_wealth=0.0, phases=None, order_cost=0.0, order_cost_pct=0.0):
        return SimulationConfig(
            initial_wealth=initial_wealth,
            simulation_years=1,
            display_years=1,
            n_simulations=1,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("CASH", 1.0)],
                end_weights=[TickerWeight("CASH", 1.0)],
                glide_years=0,
            ),
            phases=phases or [CashFlowPhase(name="Idle", start_year=0.0)],
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            milestones_equity=[],
            milestones_withdrawal=[],
            order_cost=order_cost,
            order_cost_pct=order_cost_pct,
        )

    @staticmethod
    def _deterministic_engine(monthly_return=0.0):
        dates = pd.date_range("2024-01-31", periods=12, freq="ME")
        returns = pd.DataFrame({"CASH": np.full(12, monthly_return)}, index=dates)
        cpi = pd.Series(np.zeros(12), index=dates, name="CPI")
        return _make_engine(returns, cpi)

    def test_one_year_response_includes_month_zero_and_twelve_transitions(self):
        engine = self._deterministic_engine()
        cfg = self._one_year_config(phases=[CashFlowPhase(name="Save", start_year=0.0, monthly_contribution=100.0)])

        result = engine.run(cfg, seed=1)

        assert result["schema_version"] == 5
        assert result["display_months"] == 12
        assert result["months"] == list(range(13))
        assert result["percentiles"]["p50"][-1] == pytest.approx(1200.0)

    def test_milestones_use_full_simulation_horizon_while_display_paths_stay_bounded(self):
        engine = self._deterministic_engine()
        cfg = self._one_year_config(phases=[CashFlowPhase(name="Save", start_year=0.0, monthly_contribution=100.0)])
        cfg.simulation_years = 2
        cfg.display_years = 1
        cfg.milestones_equity = [0, 1800]
        cfg.milestones_withdrawal = [0, 5]
        cfg.withdrawal_multiplier = 360.0

        result = engine.run(cfg, seed=1)

        assert result["display_months"] == 12
        assert len(result["months"]) == 13
        assert len(result["percentiles"]["p50"]) == 13
        assert len(result["sample_paths"][0]) == 13
        assert result["milestones"]["equity"]["0"]["p50_months"] == 0
        assert result["milestones"]["equity"]["1800"]["probability"] == 1.0
        assert result["milestones"]["equity"]["1800"]["p50_months"] == 18
        assert result["milestones"]["withdrawal"]["0"]["p50_months"] == 0
        assert result["milestones"]["withdrawal"]["5"]["probability"] == 1.0
        assert result["milestones"]["withdrawal"]["5"]["p50_months"] == 18

    @staticmethod
    def _rare_milestone_case(*, n_simulations: int, seed: int) -> dict:
        dates = pd.date_range("1925-01-31", periods=1200, freq="ME")
        monthly_returns = np.zeros(1200)
        monthly_returns[0] = 1.0
        engine = _make_engine(
            pd.DataFrame({"CASH": monthly_returns}, index=dates),
            pd.Series(np.zeros(1200), index=dates, name="CPI"),
        )
        cfg = TestEngineRun._one_year_config(initial_wealth=100.0)
        cfg.n_simulations = n_simulations
        cfg.block_min_months = 12
        cfg.block_max_months = 12
        cfg.milestones_equity = [150, 300]
        cfg.milestones_withdrawal = [150, 300]
        cfg.withdrawal_multiplier = 1.0
        return engine.run(cfg, seed=seed)

    def test_milestone_contract_emits_zero_and_sub_one_percent_probabilities(self):
        result = self._rare_milestone_case(n_simulations=200, seed=1)

        assert result["milestones"]["equity"] == {
            "150": {
                "probability": 0.005,
                "never_pct": 0.995,
                "p90_months": 4,
                "p50_months": 4,
                "p10_months": 4,
            },
            "300": {
                "probability": 0.0,
                "never_pct": 1.0,
                "p90_months": None,
                "p50_months": None,
                "p10_months": None,
            },
        }
        assert result["milestones"]["withdrawal"] == {
            "150": {
                "probability": 0.005,
                "never_pct": 0.995,
                "portfolio_needed": 150.0,
                "p90_months": 4,
                "p50_months": 4,
                "p10_months": 4,
            },
            "300": {
                "probability": 0.0,
                "never_pct": 1.0,
                "portfolio_needed": 300.0,
                "p90_months": None,
                "p50_months": None,
                "p10_months": None,
            },
        }

    def test_milestone_contract_preserves_exact_one_percent_boundary_and_percentiles(self):
        result = self._rare_milestone_case(n_simulations=100, seed=0)

        for kind in ("equity", "withdrawal"):
            milestone = result["milestones"][kind]["150"]
            assert milestone["probability"] == 0.01
            assert milestone["never_pct"] == 0.99
            assert milestone["p90_months"] == 5
            assert milestone["p50_months"] == 5
            assert milestone["p10_months"] == 5

    @pytest.mark.parametrize(
        ("field_name", "invalid_value"),
        [
            ("milestones_equity", [-1]),
            ("milestones_equity", [1.5]),
            ("milestones_equity", [1, 1]),
            ("milestones_withdrawal", [float("nan")]),
            ("withdrawal_multiplier", 0.0),
        ],
    )
    def test_milestone_numeric_boundaries_fail_closed(self, field_name, invalid_value):
        engine = self._deterministic_engine()
        cfg = self._one_year_config()
        setattr(cfg, field_name, invalid_value)

        with pytest.raises(ValueError, match="milestone|withdrawal_multiplier"):
            engine.run(cfg, seed=1)

    def test_one_year_consumes_all_twelve_return_transitions(self):
        engine = self._deterministic_engine(monthly_return=0.01)
        cfg = self._one_year_config(initial_wealth=100.0)

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][-1] == pytest.approx(100.0 * 1.01**12)

    def test_extreme_finite_deflation_uses_the_exact_positive_price_level(self):
        dates = pd.date_range("2024-01-31", periods=12, freq="ME")
        returns = pd.DataFrame({"CASH": np.zeros(12)}, index=dates)
        cpi = pd.Series(np.full(12, -0.99), index=dates, name="CPI")
        engine = _make_engine(returns, cpi)
        cfg = self._one_year_config(initial_wealth=100.0)

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][-1] == pytest.approx(100.0 / (0.01**12))

    def test_one_year_applies_all_twelve_withdrawal_transitions(self):
        engine = self._deterministic_engine()
        cfg = self._one_year_config(
            initial_wealth=1200.0,
            phases=[CashFlowPhase(name="Retire", start_year=0.0, monthly_withdrawal=100.0)],
        )

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][-1] == pytest.approx(0.0)

    def test_one_year_applies_anniversary_cost_at_month_twelve(self):
        engine = self._deterministic_engine()
        cfg = self._one_year_config(initial_wealth=1000.0, order_cost=100.0)

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][11] == pytest.approx(1000.0)
        assert result["percentiles"]["p50"][12] == pytest.approx(900.0)

    def test_finite_200_year_overflow_fails_at_first_arithmetic_boundary_without_warning(self):
        engine = self._deterministic_engine(monthly_return=0.50)
        cfg = self._one_year_config(initial_wealth=100.0)
        cfg.simulation_years = 200

        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            with pytest.raises(ValueError, match=r"Non-finite simulation arithmetic.*market.*month"):
                engine.run(cfg, seed=1)

        assert caught == []

    def test_pct_portfolio_zero_rate_ignores_stale_fixed_amount_everywhere(self):
        engine = self._deterministic_engine()
        cfg = self._one_year_config(
            initial_wealth=1000.0,
            phases=[
                CashFlowPhase(
                    name="Dormant percentage withdrawal",
                    start_year=0.0,
                    withdrawal_method="pct_portfolio",
                    withdrawal_rate=0.0,
                    monthly_withdrawal=500.0,
                )
            ],
        )

        result = engine.run(cfg, seed=1)

        assert result["retire_month"] == 999999
        assert result["phases"] == [{"name": "Dormant percentage withdrawal", "start_month": 0, "type": "saving"}]
        assert result["percentiles"]["p50"] == pytest.approx([1000.0] * 13)

    def test_negative_adjusted_market_multiplier_settles_before_costs_and_contribution(self):
        engine = self._deterministic_engine(monthly_return=-0.99)
        cfg = self._one_year_config(
            initial_wealth=100.0,
            phases=[CashFlowPhase(name="Save", start_year=0.0, monthly_contribution=10.0)],
            order_cost=7.0,
            order_cost_pct=0.10,
        )
        cfg.tax.dividend_yield_estimate = 0.48
        cfg.tax.dividend_rate = 0.50

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][1] == pytest.approx(10.0), (
            "a 2% monthly dividend-tax drag on a -99% return gives a market multiplier of -0.01"
        )
        assert result["percentiles"]["p50"][12] == pytest.approx(10.0)

    def test_negative_adjusted_market_multiplier_preserves_contribution_from_zero_wealth(self):
        engine = self._deterministic_engine(monthly_return=-0.99)
        cfg = self._one_year_config(
            initial_wealth=0.0,
            phases=[CashFlowPhase(name="Save", start_year=0.0, monthly_contribution=10.0)],
        )
        cfg.tax.dividend_yield_estimate = 0.48
        cfg.tax.dividend_rate = 0.50

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][0] == pytest.approx(0.0)
        assert result["percentiles"]["p50"][1] == pytest.approx(10.0)

    def test_ordinary_dividend_drag_and_contribution_arithmetic_is_unchanged(self):
        engine = self._deterministic_engine(monthly_return=0.01)
        cfg = self._one_year_config(
            initial_wealth=100.0,
            phases=[CashFlowPhase(name="Save", start_year=0.0, monthly_contribution=10.0)],
        )
        cfg.tax.dividend_yield_estimate = 0.12
        cfg.tax.dividend_rate = 0.50

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][1] == pytest.approx(100.0 * 1.005 + 10.0), (
            "a 0.5% monthly drag settles the market at 100 * 1.005 before the contribution"
        )

    def test_closed_savings_phase_owns_twelve_transitions_before_retirement(self):
        engine = self._deterministic_engine()
        cfg = self._one_year_config(
            initial_wealth=0.0,
            phases=[
                CashFlowPhase(name="Save", start_year=0.0, end_year=1.0, monthly_contribution=100.0),
                CashFlowPhase(name="Retire", start_year=1.0, monthly_withdrawal=100.0),
            ],
        )
        cfg.simulation_years = 2
        cfg.display_years = 2

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][12] == pytest.approx(1200.0)
        assert result["percentiles"]["p50"][13] == pytest.approx(1100.0)

    def test_outputs_are_deflated_to_real_wealth(self):
        dates = pd.date_range("2024-01-31", periods=24, freq="ME")
        returns = pd.DataFrame({"CASH": np.zeros(len(dates))}, index=dates)
        cpi = pd.Series(np.full(len(dates), 0.10), index=dates, name="CPI")
        engine = _make_engine(returns, cpi)

        cfg = SimulationConfig(
            initial_wealth=1000.0,
            simulation_years=2,
            display_years=2,
            n_simulations=10,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("CASH", 1.0)],
                end_weights=[TickerWeight("CASH", 1.0)],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(start_year=10.0),
            tax=TaxConfig(dividend_yield_estimate=0.0),
            milestones_equity=[950],
            milestones_withdrawal=[],
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=123)

        assert result["percentiles"]["p50"][0] == pytest.approx(1000.0)
        assert result["percentiles"]["p50"][1] == pytest.approx(1000.0 / 1.10)
        assert result["sample_paths"][0][1] == pytest.approx(1000.0 / 1.10)
        assert result["milestones"]["equity"]["950"]["p50_months"] == 0

    def test_survival_uses_real_wealth_threshold(self):
        dates = pd.date_range("2024-01-31", periods=24, freq="ME")
        returns = pd.DataFrame({"CASH": np.zeros(len(dates))}, index=dates)
        cpi = pd.Series(np.full(len(dates), 0.10), index=dates, name="CPI")
        engine = _make_engine(returns, cpi)

        cfg = SimulationConfig(
            initial_wealth=1.05,
            simulation_years=2,
            display_years=2,
            n_simulations=10,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("CASH", 1.0)],
                end_weights=[TickerWeight("CASH", 1.0)],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="pct_portfolio",
                monthly_withdrawal=0.0,
                withdrawal_rate=0.000001,
                start_year=0.0,
            ),
            tax=TaxConfig(dividend_yield_estimate=0.0),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=123)

        assert result["survival"][0] == pytest.approx(1.0)
        assert result["survival"][1] == pytest.approx(0.0)
        assert result["ruin_rate"] == pytest.approx(1.0)

    @pytest.mark.parametrize(
        ("initial_wealth", "expected_ruin_rate"),
        [(0.99, 1.0), (1.0, 0.0)],
    )
    def test_month_zero_retirement_records_opening_ruin_before_recovery(
        self,
        initial_wealth,
        expected_ruin_rate,
    ):
        engine = self._deterministic_engine()
        cfg = self._one_year_config(
            initial_wealth=initial_wealth,
            phases=[
                CashFlowPhase(
                    name="Retire",
                    start_year=0.0,
                    monthly_contribution=100.0,
                    withdrawal_method="pct_portfolio",
                    withdrawal_rate=0.01,
                )
            ],
        )

        result = engine.run(cfg, seed=1)

        assert result["percentiles"]["p50"][1] > 1.0
        assert result["ruin_rate"] == pytest.approx(expected_ruin_rate)
        assert result["survival"][-1] == pytest.approx(1.0)
        assert result["cumulative_survival_retire_plus_30"] == pytest.approx(1.0 - expected_ruin_rate)

    def test_percentile_ordering(self, synthetic_returns, synthetic_cpi, default_sim_config):
        engine = MonteCarloEngine.__new__(MonteCarloEngine)
        engine.nominal_returns = synthetic_returns
        engine.cpi_monthly = synthetic_cpi
        engine.tickers = list(synthetic_returns.columns)

        results = engine.run(default_sim_config)

        p5 = np.array(results["percentiles"]["p5"])
        p10 = np.array(results["percentiles"]["p10"])
        p50 = np.array(results["percentiles"]["p50"])
        p90 = np.array(results["percentiles"]["p90"])
        p95 = np.array(results["percentiles"]["p95"])

        assert np.all(p5 <= p10 + 1e-6)
        assert np.all(p10 <= p50 + 1e-6)
        assert np.all(p50 <= p90 + 1e-6)
        assert np.all(p90 <= p95 + 1e-6)

    def test_initial_wealth_at_t0(self, synthetic_returns, synthetic_cpi, default_sim_config):
        engine = MonteCarloEngine.__new__(MonteCarloEngine)
        engine.nominal_returns = synthetic_returns
        engine.cpi_monthly = synthetic_cpi
        engine.tickers = list(synthetic_returns.columns)

        results = engine.run(default_sim_config)

        for key in ["p5", "p10", "p25", "p50", "p75", "p90", "p95"]:
            assert results["percentiles"][key][0] == pytest.approx(default_sim_config.initial_wealth)

    def test_phase_gap_before_savings_is_idle_not_retirement(self):
        dates = pd.date_range("2024-01-31", periods=180, freq="ME")
        returns = pd.DataFrame({"CASH": np.zeros(len(dates))}, index=dates)
        cpi = pd.Series(np.zeros(len(dates)), index=dates, name="CPI")
        engine = _make_engine(returns, cpi)
        cfg = SimulationConfig(
            initial_wealth=100_000.0,
            simulation_years=15,
            display_years=15,
            n_simulations=20,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("CASH", 1.0)],
                end_weights=[TickerWeight("CASH", 1.0)],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=1_000.0, start_year=2.0),
            retirement=GoalRetirement(monthly_withdrawal=3_000.0, start_year=10.0),
            tax=TaxConfig(dividend_yield_estimate=0.0),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=123)

        assert result["percentiles"]["p50"][23] == pytest.approx(100_000.0)
        assert result["percentiles"]["p50"][24] == pytest.approx(100_000.0)
        assert result["percentiles"]["p50"][25] == pytest.approx(101_000.0)

    def test_result_structure(self, synthetic_returns, synthetic_cpi, default_sim_config):
        engine = MonteCarloEngine.__new__(MonteCarloEngine)
        engine.nominal_returns = synthetic_returns
        engine.cpi_monthly = synthetic_cpi
        engine.tickers = list(synthetic_returns.columns)

        results = engine.run(default_sim_config)

        assert "percentiles" in results
        assert "ruin_rate" in results
        assert "survival" in results
        assert "sample_paths" in results
        assert len(results["sample_paths"]) == min(32, default_sim_config.n_simulations)
        assert set(results["extreme_paths"]) == {"best", "worst"}
        assert results["extreme_paths"]["best"][-1] >= results["percentiles"]["p95"][-1]
        assert results["extreme_paths"]["worst"][-1] <= results["percentiles"]["p5"][-1]
        assert results["vulnerability_progression"][0] == 0.0
        assert results["vulnerability_progression"][-1] == results["vulnerability_score"]
        for key in ["p5", "p10", "p25", "p50", "p75", "p90", "p95"]:
            assert key in results["percentiles"]

    def test_survival_retire_plus_30_flags_truncated_horizon(self, synthetic_returns, synthetic_cpi):
        engine = _make_engine(synthetic_returns, synthetic_cpi)
        cfg = SimulationConfig(
            initial_wealth=100_000.0,
            simulation_years=5,
            display_years=5,
            n_simulations=20,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("SPY", 1.0)],
                end_weights=[TickerWeight("SPY", 1.0)],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(monthly_withdrawal=1.0, start_year=2.0),
            tax=TaxConfig(dividend_yield_estimate=0.0),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=123)

        assert result["survival_retire_plus_30_clipped"] is True
        assert result["survival_retire_plus_30_month"] == len(result["survival"]) - 1
        assert 0.0 <= result["cumulative_survival_retire_plus_30"] <= 1.0


def test_load_data_rejects_non_positive_adjusted_price(tmp_path):
    data_dir = tmp_path
    dates = pd.date_range("2024-01-31", periods=4, freq="ME")
    pd.DataFrame({"Date": dates, "CPI": [100.0, 101.0, 102.0, 103.0]}).to_csv(data_dir / "inflation.csv", index=False)
    pd.DataFrame(
        {
            "Date": dates,
            "Adj Close": [100.0, 0.0, 110.0, 121.0],
            "Dividends": 0.0,
        }
    ).to_csv(data_dir / "SPY.csv", index=False)
    _write_price_manifest(data_dir / "SPY.csv", "SPY")

    with pytest.raises(ValueError, match="Non-positive adjusted price for SPY at 2024-02-29"):
        load_data(str(data_dir), ["SPY"])


def test_load_data_rejects_empty_finite_overlap(tmp_path):
    data_dir = tmp_path
    dates = pd.date_range("2024-01-31", periods=1, freq="ME")
    pd.DataFrame({"Date": dates, "CPI": [100.0]}).to_csv(data_dir / "inflation.csv", index=False)
    pd.DataFrame({"Date": dates, "Adj Close": [100.0], "Dividends": 0.0}).to_csv(data_dir / "SPY.csv", index=False)
    _write_price_manifest(data_dir / "SPY.csv", "SPY")

    with pytest.raises(ValueError, match="No overlapping finite monthly return/CPI history"):
        load_data(str(data_dir), ["SPY"])


def test_load_data_accepts_adjusted_only_official_history(tmp_path):
    dates = pd.date_range("2024-01-31", periods=4, freq="ME")
    pd.DataFrame({"Date": dates, "CPI": [100.0, 101.0, 102.0, 103.0]}).to_csv(tmp_path / "inflation.csv", index=False)
    pd.DataFrame({"Date": dates, "Adj Close": [100.0, 101.0, 102.0, 103.0], "Dividends": 0.0}).to_csv(
        tmp_path / "SPY.csv", index=False
    )
    _write_price_manifest(tmp_path / "SPY.csv", "SPY")

    returns, _cpi = load_data(str(tmp_path), ["SPY"])

    assert len(returns) == 3
    assert np.isfinite(returns.to_numpy()).all()


def test_load_data_rejects_close_only_history(tmp_path):
    dates = pd.date_range("2024-01-31", periods=3, freq="ME")
    pd.DataFrame({"Date": dates, "CPI": [100.0, 101.0, 102.0]}).to_csv(tmp_path / "inflation.csv", index=False)
    pd.DataFrame({"Date": dates, "Close": [100.0, 101.0, 102.0], "Dividends": 0.0}).to_csv(
        tmp_path / "SPY.csv", index=False
    )
    _write_price_manifest(tmp_path / "SPY.csv", "SPY")

    with pytest.raises(ValueError, match="official 'Adj Close' column; found none"):
        load_data(str(tmp_path), ["SPY"])


def test_load_data_rejects_missing_price_month(tmp_path):
    dates = pd.to_datetime(["2024-01-31", "2024-03-31", "2024-04-30"])
    pd.DataFrame(
        {"Date": pd.date_range("2024-01-31", periods=4, freq="ME"), "CPI": [100.0, 101.0, 102.0, 103.0]}
    ).to_csv(tmp_path / "inflation.csv", index=False)
    pd.DataFrame({"Date": dates, "Adj Close": [100.0, 102.0, 103.0], "Dividends": 0.0}).to_csv(
        tmp_path / "SPY.csv", index=False
    )
    _write_price_manifest(tmp_path / "SPY.csv", "SPY")

    with pytest.raises(ValueError, match="Missing SPY price observation at 2024-02"):
        load_data(str(tmp_path), ["SPY"])


def test_load_data_rejects_non_finite_adjusted_price(tmp_path):
    dates = pd.date_range("2024-01-31", periods=3, freq="ME")
    pd.DataFrame({"Date": dates, "CPI": [100.0, 101.0, 102.0]}).to_csv(tmp_path / "inflation.csv", index=False)
    pd.DataFrame({"Date": dates, "Adj Close": [100.0, np.nan, 102.0], "Dividends": 0.0}).to_csv(
        tmp_path / "SPY.csv", index=False
    )
    _write_price_manifest(tmp_path / "SPY.csv", "SPY")

    with pytest.raises(ValueError, match="Non-finite adjusted price for SPY at 2024-02-29"):
        load_data(str(tmp_path), ["SPY"])


@pytest.mark.parametrize(
    ("dates", "levels", "error"),
    [
        (
            ["2024-01-01", "2024-01-31", "2024-02-01", "2024-03-01", "2024-04-01"],
            [100.0, 999.0, 101.0, 102.0, 103.0],
            "duplicate monthly observation at 2024-01",
        ),
        (
            ["2024-01-01", "2024-03-01", "2024-02-01", "2024-04-01"],
            [100.0, 102.0, 101.0, 103.0],
            "chronological order",
        ),
    ],
    ids=["conflicting-duplicate-month", "out-of-order"],
)
def test_load_data_rejects_malformed_raw_cpi_before_resampling(tmp_path, dates, levels, error):
    price_dates = pd.date_range("2024-01-31", periods=4, freq="ME")
    pd.DataFrame({"Date": price_dates, "Adj Close": [100.0, 101.0, 102.0, 103.0], "Dividends": 0.0}).to_csv(
        tmp_path / "SPY.csv", index=False
    )
    _write_price_manifest(tmp_path / "SPY.csv", "SPY")
    pd.DataFrame({"Date": dates, "CPI": levels}).to_csv(tmp_path / "inflation.csv", index=False)

    with pytest.raises(ValueError, match=error):
        load_data(str(tmp_path), ["SPY"])


def test_load_data_rejects_brl_fii_without_historical_brl_to_usd_fx(tmp_path):
    dates = pd.date_range("2024-01-31", periods=4, freq="ME")
    pd.DataFrame({"Date": dates, "CPI": [100.0, 101.0, 102.0, 103.0]}).to_csv(tmp_path / "inflation.csv", index=False)
    yahoo_dir = tmp_path / "cache" / "yahoo"
    yahoo_dir.mkdir(parents=True)
    pd.DataFrame({"Date": dates, "Adj Close": [100.0, 101.0, 102.0, 103.0], "Dividends": 0.0}).to_csv(
        yahoo_dir / "HGLG11.SA.csv", index=False
    )
    _write_price_manifest(yahoo_dir / "HGLG11.SA.csv", "HGLG11.SA", currency="BRL")

    with pytest.raises(ValueError, match="HGLG11\\.SA.*BRL"):
        load_data(str(tmp_path), ["HGLG11.SA"], data_source="sharadar")


@pytest.mark.parametrize(
    "cached_text",
    [
        "Date,CPI\n2024-01-01,100.0\n2024-03-01,102.0\n",
        "Date,CPI\n2024-01-01,100.0\n",
    ],
    ids=["missing-month", "single-level"],
)
def test_download_cpi_refreshes_fresh_invalid_cache(tmp_path, monkeypatch, cached_text):
    cache_path = tmp_path / "cache" / "inflation" / "inflation.csv"
    cache_path.parent.mkdir(parents=True)
    cache_path.write_text(cached_text, encoding="utf-8")
    calls = 0

    def download(_url, path):
        nonlocal calls
        calls += 1
        pd.DataFrame({"DATE": ["2024-01-01", "2024-02-01", "2024-03-01"], "CPIAUCSL": [100.0, 101.0, 102.0]}).to_csv(
            path, index=False
        )

    monkeypatch.setattr("server.platform.market_data.downloads._download_url_to_file", download)

    path = download_cpi(str(tmp_path))

    assert calls == 1
    assert path == str(cache_path)
    assert pd.read_csv(path)["CPI"].tolist() == [100.0, 101.0, 102.0]


def test_atomic_publish_closes_temp_descriptor_when_source_open_fails(tmp_path, monkeypatch):
    import server.platform.market_data.downloads as downloads_mod

    created = []
    real_mkstemp = downloads_mod.tempfile.mkstemp

    def tracked_mkstemp(*args, **kwargs):
        fd, path = real_mkstemp(*args, **kwargs)
        created.append((fd, path))
        return fd, path

    monkeypatch.setattr(downloads_mod.tempfile, "mkstemp", tracked_mkstemp)

    with pytest.raises(FileNotFoundError):
        _atomic_publish_file(tmp_path / "missing.csv", tmp_path / "published.csv")

    assert len(created) == 1
    fd, temp_path = created[0]
    try:
        with pytest.raises(OSError):
            os.fstat(fd)
    finally:
        try:
            os.close(fd)
        except OSError:
            pass
    assert not os.path.exists(temp_path)


def _fred_cpi_download(rows):
    def download(_url, path):
        pd.DataFrame(rows, columns=["observation_date", "CPIAUCSL"]).to_csv(path, index=False)

    return download


def test_download_cpi_estimates_only_the_month_that_bls_never_published(tmp_path, monkeypatch):
    rows = [("2025-09-01", 324.245), ("2025-10-01", None), ("2025-11-01", 325.063), ("2025-12-01", 326.031)]
    monkeypatch.setattr("server.platform.market_data.downloads._download_url_to_file", _fred_cpi_download(rows))

    published = pd.read_csv(download_cpi(str(tmp_path), max_age_hours=-1))

    assert published["Date"].tolist() == [date for date, _ in rows]
    assert published["Estimated"].tolist() == [False, True, False, False]
    october = published["CPI"][1]
    assert october / 324.245 == pytest.approx(325.063 / october, rel=1e-12)

    rows[1] = ("2025-10-01", 324.9)
    published = pd.read_csv(download_cpi(str(tmp_path), max_age_hours=-1))
    assert published["CPI"].tolist() == [324.245, 324.9, 325.063, 326.031]
    assert not published["Estimated"].any()


def test_download_cpi_ends_before_the_unpublished_month_without_a_later_value(tmp_path, monkeypatch):
    rows = [("2025-08-01", 323.291), ("2025-09-01", 324.245), ("2025-10-01", None), ("2025-11-01", None)]
    monkeypatch.setattr("server.platform.market_data.downloads._download_url_to_file", _fred_cpi_download(rows))

    published = pd.read_csv(download_cpi(str(tmp_path), max_age_hours=-1))

    assert published["Date"].tolist() == ["2025-08-01", "2025-09-01"]


def test_download_cpi_publishes_longest_complete_observed_prefix(tmp_path, monkeypatch):
    def download(_url, path):
        pd.DataFrame(
            {
                "DATE": ["2024-01-01", "2024-02-01", "2024-03-01", "2024-04-01"],
                "CPIAUCSL": [200.0, 201.0, ".", 203.0],
            }
        ).to_csv(path, index=False)

    monkeypatch.setattr("server.platform.market_data.downloads._download_url_to_file", download)

    path = download_cpi(str(tmp_path), max_age_hours=-1)

    published = pd.read_csv(path)
    assert published["CPI"].tolist() == [200.0, 201.0]
    assert published["Date"].tolist() == ["2024-01-01", "2024-02-01"]


def test_download_cpi_publishes_prefix_before_an_omitted_month(tmp_path, monkeypatch):
    def download(_url, path):
        pd.DataFrame(
            {
                "DATE": ["2024-01-01", "2024-02-01", "2024-04-01"],
                "CPIAUCSL": [200.0, 201.0, 203.0],
            }
        ).to_csv(path, index=False)

    monkeypatch.setattr("server.platform.market_data.downloads._download_url_to_file", download)

    path = download_cpi(str(tmp_path), max_age_hours=-1)

    published = pd.read_csv(path)
    assert published["CPI"].tolist() == [200.0, 201.0]
    assert published["Date"].tolist() == ["2024-01-01", "2024-02-01"]


def test_download_cpi_replaces_stale_cache_with_newer_prefix_before_omitted_month(tmp_path, monkeypatch):
    cache_path = tmp_path / "cache" / "inflation" / "inflation.csv"
    cache_path.parent.mkdir(parents=True)
    cache_path.write_text("Date,CPI\n2023-01-01,100.0\n2023-02-01,101.0\n", encoding="utf-8")

    def download(_url, path):
        pd.DataFrame(
            {
                "DATE": ["2024-01-01", "2024-02-01", "2024-04-01"],
                "CPIAUCSL": [200.0, 201.0, 203.0],
            }
        ).to_csv(path, index=False)

    monkeypatch.setattr("server.platform.market_data.downloads._download_url_to_file", download)

    assert download_cpi(str(tmp_path), max_age_hours=-1) == str(cache_path)
    assert pd.read_csv(cache_path)["CPI"].tolist() == [200.0, 201.0]


def test_strategy_network_download_uses_a_bounded_timeout(tmp_path, monkeypatch):
    captured = {}

    def open_url(url, *, timeout):
        captured.update(url=url, timeout=timeout)
        return io.BytesIO(b"bounded response")

    monkeypatch.setattr("server.platform.market_data.downloads.urllib.request.urlopen", open_url)
    destination = tmp_path / "downloaded.txt"

    _download_url_to_file("https://example.invalid/data", destination)

    assert captured == {"url": "https://example.invalid/data", "timeout": 30}
    assert destination.read_bytes() == b"bounded response"


@pytest.mark.parametrize(
    ("csv_text", "_error"),
    [
        (
            "DATE,CPIAUCSL\n2024-01-01,100.0\n2024-01-31,999.0\n2024-02-01,101.0\n",
            "duplicate monthly observation at 2024-01",
        ),
        (
            "DATE,CPIAUCSL\n2024-01-01,100.0\n2024-03-01,102.0\n2024-02-01,101.0\n",
            "chronological order",
        ),
        (
            "DATE,CPIAUCSL\n2024-01-01,100.0\n",
            "requires at least two complete monthly levels",
        ),
    ],
    ids=["conflicting-duplicate-month", "out-of-order", "single-level"],
)
def test_download_cpi_retains_valid_stale_cache_when_refresh_is_malformed(tmp_path, monkeypatch, csv_text, _error: str):
    cache_path = tmp_path / "cache" / "inflation" / "inflation.csv"
    cache_path.parent.mkdir(parents=True)
    previous = "Date,CPI\n2023-01-01,100.0\n2023-02-01,101.0\n"
    cache_path.write_text(previous, encoding="utf-8")

    def download(_url, path):
        from pathlib import Path

        Path(path).write_text(csv_text, encoding="utf-8")

    monkeypatch.setattr("server.platform.market_data.downloads._download_url_to_file", download)

    assert download_cpi(str(tmp_path), max_age_hours=-1) == str(cache_path)

    assert cache_path.read_text(encoding="utf-8") == previous


def test_validate_ticker_11f_fii_bypasses_sharadar(monkeypatch):
    provider_called = False

    class Provider:
        def validate(self, _ticker):
            nonlocal provider_called
            provider_called = True
            return {"valid": False, "name": "wrong provider"}

    class FakeTicker:
        info = {
            "shortName": "FII",
            "quoteType": "EQUITY",
            "sector": "Real Estate",
            "industry": "REIT—Industrial",
        }

        def __init__(self, ticker):
            self.ticker = ticker

        def history(self, period):
            assert self.ticker == "HGLG11F.SA"
            assert period == "5d"
            return pd.DataFrame({"Close": [100.0]}, index=pd.date_range("2024-01-01", periods=1))

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=FakeTicker))

    result = validate_ticker("HGLG11F.SA", data_source="sharadar", provider=Provider())

    assert result == {"valid": True, "name": "FII"}
    assert provider_called is False


@pytest.mark.parametrize("canonical, provider", [("BRK.B", "BRK-B"), ("7203.T", "7203.T")])
def test_validate_ticker_uses_exact_yfinance_boundary_identity(monkeypatch, canonical, provider):
    seen = []

    class FakeTicker:
        info = {"shortName": "Berkshire Hathaway Inc."}

        def __init__(self, ticker):
            seen.append(ticker)

        def history(self, period):
            assert period == "5d"
            return pd.DataFrame({"Close": [500.0]}, index=pd.date_range("2024-01-01", periods=1))

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=FakeTicker))

    result = validate_ticker(canonical)

    assert seen == [provider]
    assert result == {"valid": True, "name": "Berkshire Hathaway Inc."}


@pytest.mark.parametrize(
    "info",
    [
        {"quoteType": "EQUITY", "sector": "Financial Services", "industry": "Banks—Diversified"},
        {"quoteType": "EQUITY", "sector": "Basic Materials", "industry": "Paper & Paper Products"},
    ],
)
def test_validate_ticker_rejects_ambiguous_b3_unit_candidates(monkeypatch, info):
    class FakeTicker:
        def __init__(self, _ticker):
            self.info = info

        def history(self, period):
            assert period == "5d"
            return pd.DataFrame({"Close": [100.0]}, index=pd.date_range("2024-01-01", periods=1))

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=FakeTicker))

    assert validate_ticker("BPAC11.SA") == {"valid": False, "name": None}


def test_validate_ticker_rejects_ambiguous_brazilian_suffix_metadata(monkeypatch):
    class FakeTicker:
        info = {"shortName": "Ambiguous", "currency": "BRL"}

        def __init__(self, _ticker):
            pass

        def history(self, _period):
            return pd.DataFrame({"Close": [100.0]}, index=pd.date_range("2024-01-01", periods=1))

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=FakeTicker))

    assert validate_ticker("ABCD11.SA") == {"valid": False, "name": None}


def test_validate_ticker_accepts_provider_confirmed_brazilian_etf(monkeypatch):
    class FakeTicker:
        info = {"shortName": "Synthetic ETF", "quoteType": "ETF"}

        def __init__(self, _ticker):
            pass

        def history(self, period):
            assert period == "5d"
            return pd.DataFrame({"Close": [100.0]}, index=pd.date_range("2024-01-01", periods=1))

    monkeypatch.setitem(sys.modules, "yfinance", types.SimpleNamespace(Ticker=FakeTicker))

    assert validate_ticker("ABCD11.SA") == {"valid": True, "name": "Synthetic ETF"}


def _make_engine(synthetic_returns, synthetic_cpi):
    engine = MonteCarloEngine.__new__(MonteCarloEngine)
    engine.nominal_returns = synthetic_returns
    engine.cpi_monthly = synthetic_cpi
    engine.tickers = list(synthetic_returns.columns)
    return engine


class TestWithdrawalTax:
    def _make_config(self, cap_gains_rate, gain_fraction, **overrides):
        return SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=200,
            block_min_months=6,
            block_max_months=24,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="fixed_real",
                monthly_withdrawal=5000.0,
                start_year=0.0,
            ),
            tax=TaxConfig(
                capital_gains_rate=cap_gains_rate,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=gain_fraction,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
            **overrides,
        )

    def test_tax_reduces_final_wealth(self, synthetic_returns, synthetic_cpi):
        engine = _make_engine(synthetic_returns, synthetic_cpi)

        np.random.seed(42)
        r_tax = engine.run(self._make_config(0.2638, 0.85))
        np.random.seed(42)
        r_notax = engine.run(self._make_config(0.0, 0.0))

        p50_tax = r_tax["percentiles"]["p50"][-1]
        p50_notax = r_notax["percentiles"]["p50"][-1]
        assert p50_tax < p50_notax

    def test_pct_portfolio_unaffected_by_gain_fraction(self):
        n_months = 60
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        ret_data = np.full((n_months, 3), 0.005)
        returns = pd.DataFrame(ret_data, index=dates, columns=["SPY", "GLD", "EFA"])
        cpi_data = np.full(n_months, 0.002)
        cpi = pd.Series(cpi_data, index=dates, name="CPI")

        engine = _make_engine(returns, cpi)

        base_kwargs = dict(
            initial_wealth=600_000.0,
            simulation_years=5,
            display_years=5,
            n_simulations=10,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.34),
                    TickerWeight("GLD", 0.33),
                    TickerWeight("EFA", 0.33),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.34),
                    TickerWeight("GLD", 0.33),
                    TickerWeight("EFA", 0.33),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="pct_portfolio",
                withdrawal_rate=0.04,
                start_year=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        cfg_tax = SimulationConfig(
            **base_kwargs,
            tax=TaxConfig(
                capital_gains_rate=0.2638,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.85,
            ),
        )
        cfg_notax = SimulationConfig(
            **base_kwargs,
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
        )

        r1 = engine.run(cfg_tax)
        r2 = engine.run(cfg_notax)

        np.testing.assert_allclose(
            r1["percentiles"]["p50"],
            r2["percentiles"]["p50"],
            rtol=1e-6,
        )


class TestDividendDrag:
    def test_drag_magnitude(self, synthetic_returns, synthetic_cpi):
        engine = _make_engine(synthetic_returns, synthetic_cpi)

        cfg_drag = SimulationConfig(
            initial_wealth=1_000_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=500,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(start_year=100.0),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.2638,
                dividend_yield_estimate=0.02,
                withdrawal_gain_fraction=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        cfg_no = SimulationConfig(
            initial_wealth=1_000_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=500,
            glide=cfg_drag.glide,
            savings=cfg_drag.savings,
            retirement=cfg_drag.retirement,
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        r_drag = engine.run(cfg_drag, seed=42)
        r_no = engine.run(cfg_no, seed=42)

        ratio = r_drag["percentiles"]["p50"][-1] / r_no["percentiles"]["p50"][-1]
        assert 0.88 < ratio < 0.99, (
            f"a 0.53%/yr drag over 10 years on the same paths gives (1 - 0.0053)**10 ≈ 0.948, got {ratio:.3f}"
        )


class TestTradingCosts:
    def test_costs_reduce_wealth(self, synthetic_returns, synthetic_cpi):
        engine = _make_engine(synthetic_returns, synthetic_cpi)

        cfg_base = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=500,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(start_year=100.0),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
            ),
            order_cost=100.0,
            order_cost_pct=0.005,
        )

        cfg_free = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=500,
            glide=cfg_base.glide,
            savings=cfg_base.savings,
            retirement=cfg_base.retirement,
            tax=cfg_base.tax,
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        same_paths_seed = 123
        r_cost = engine.run(cfg_base, seed=same_paths_seed)
        r_free = engine.run(cfg_free, seed=same_paths_seed)

        assert r_cost["percentiles"]["p50"][-1] < r_free["percentiles"]["p50"][-1], (
            "on the same random paths, trading costs are the only difference"
        )


class TestMilestoneProbability:
    def test_crossing_time_ordering(self, synthetic_returns, synthetic_cpi):
        engine = _make_engine(synthetic_returns, synthetic_cpi)

        cfg = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=500,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=2000.0, start_year=0.0),
            retirement=GoalRetirement(start_year=100.0),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
            ),
            milestones_equity=[500_000, 1_000_000],
            milestones_withdrawal=[],
        )

        results = engine.run(cfg)
        for _key, ms in results["milestones"]["equity"].items():
            if ms["p90_months"] is not None and ms["p10_months"] is not None:
                assert ms["p90_months"] <= ms["p50_months"]
                assert ms["p50_months"] <= ms["p10_months"]


class TestRuinDetectionPctPortfolio:
    def test_pct_portfolio_ruin_detected(self):
        n_months = 60
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        ret_data = np.full((n_months, 3), -0.05)
        returns = pd.DataFrame(ret_data, index=dates, columns=["SPY", "GLD", "EFA"])
        cpi_data = np.full(n_months, 0.002)
        cpi = pd.Series(cpi_data, index=dates, name="CPI")

        engine = _make_engine(returns, cpi)

        cfg = SimulationConfig(
            initial_wealth=100.0,
            simulation_years=5,
            display_years=5,
            n_simulations=50,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.34),
                    TickerWeight("GLD", 0.33),
                    TickerWeight("EFA", 0.33),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.34),
                    TickerWeight("GLD", 0.33),
                    TickerWeight("EFA", 0.33),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="pct_portfolio",
                withdrawal_rate=2.0,
                start_year=0.0,
            ),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        results = engine.run(cfg)
        assert results["ruin_rate"] > 0.0


class TestFixedRealRuinStillWorks:
    def test_fixed_real_ruin_detected(self):
        n_months = 60
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        ret_data = np.full((n_months, 3), 0.001)
        returns = pd.DataFrame(ret_data, index=dates, columns=["SPY", "GLD", "EFA"])
        cpi_data = np.full(n_months, 0.002)
        cpi = pd.Series(cpi_data, index=dates, name="CPI")

        engine = _make_engine(returns, cpi)

        cfg = SimulationConfig(
            initial_wealth=10_000.0,
            simulation_years=5,
            display_years=5,
            n_simulations=50,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.34),
                    TickerWeight("GLD", 0.33),
                    TickerWeight("EFA", 0.33),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.34),
                    TickerWeight("GLD", 0.33),
                    TickerWeight("EFA", 0.33),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="fixed_real",
                monthly_withdrawal=5000.0,
                start_year=0.0,
            ),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        results = engine.run(cfg)
        assert results["ruin_rate"] == pytest.approx(1.0)


class TestEdgeCases:
    def test_single_simulation(self, synthetic_returns, synthetic_cpi):
        engine = _make_engine(synthetic_returns, synthetic_cpi)

        cfg = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=5,
            display_years=5,
            n_simulations=1,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(start_year=100.0),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        results = engine.run(cfg)
        np.testing.assert_allclose(
            results["percentiles"]["p10"],
            results["percentiles"]["p90"],
            rtol=1e-10,
        )

    def test_effective_tax_guard(self):
        n_months = 60
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        ret_data = np.full((n_months, 3), 0.005)
        returns = pd.DataFrame(ret_data, index=dates, columns=["SPY", "GLD", "EFA"])
        cpi_data = np.full(n_months, 0.002)
        cpi = pd.Series(cpi_data, index=dates, name="CPI")

        engine = _make_engine(returns, cpi)

        cfg = SimulationConfig(
            initial_wealth=100_000.0,
            simulation_years=5,
            display_years=5,
            n_simulations=10,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.34),
                    TickerWeight("GLD", 0.33),
                    TickerWeight("EFA", 0.33),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.34),
                    TickerWeight("GLD", 0.33),
                    TickerWeight("EFA", 0.33),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="fixed_real",
                monthly_withdrawal=1000.0,
                start_year=0.0,
            ),
            tax=TaxConfig(
                capital_gains_rate=1.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=1.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        with pytest.raises(ValueError, match="effective withdrawal tax"):
            engine.run(cfg)

    def test_no_retirement_phase(self, synthetic_returns, synthetic_cpi):
        engine = _make_engine(synthetic_returns, synthetic_cpi)

        cfg = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=100,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=1500.0, start_year=0.0),
            retirement=GoalRetirement(start_year=100.0),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        results = engine.run(cfg)
        assert results["ruin_rate"] == pytest.approx(0.0)
        assert results["survival_retire_plus_30_month"] is None
        assert results["survival_retire_plus_30_clipped"] is False
        assert results["cumulative_survival_retire_plus_30"] is None
        assert results["vulnerability_score"] is None
        assert results["percentiles"]["p50"][-1] > 600_000

    def test_total_cagr_uses_resolved_glide_schedule(self):
        dates = pd.date_range("2020-01-31", periods=24, freq="ME")
        returns = pd.DataFrame({"A": np.full(24, 0.01), "B": np.zeros(24)}, index=dates)
        cpi = pd.Series(np.zeros(24), index=dates, name="CPI")
        engine = _make_engine(returns, cpi)

        cfg = SimulationConfig(
            initial_wealth=100_000.0,
            simulation_years=1,
            display_years=1,
            n_simulations=5,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("A", 1.0)],
                end_weights=[TickerWeight("B", 1.0)],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="pct_portfolio",
                withdrawal_rate=0.000001,
                monthly_withdrawal=0.0,
                start_year=0.0,
            ),
            tax=TaxConfig(dividend_yield_estimate=0.0),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=1)

        assert result["total_cagr"] == pytest.approx(0.0, abs=1e-12)


class TestFetchMarginRate:
    MOCK_CSV = "DATE,ECBDFR\n2025-03-01,2.5\n2025-03-15,2.5\n"

    def _mock_urlretrieve(self, csv_content):
        def _retrieve(url, path):
            with open(path, "w") as f:
                f.write(csv_content)

        return _retrieve

    def test_returns_expected_keys(self):
        from unittest.mock import patch

        from server.platform.market_data.downloads import fetch_margin_rate

        with patch(
            "server.platform.market_data.downloads._download_url_to_file",
            side_effect=self._mock_urlretrieve(self.MOCK_CSV),
        ):
            result = fetch_margin_rate("EUR", 0.01)
        for key in ("benchmark", "spread", "total", "source", "as_of", "currency"):
            assert key in result, f"Missing key: {key}"
        assert result["currency"] == "EUR"
        assert result["spread"] == 0.01
        assert result["source"] == "FRED ECBDFR"

    def test_total_equals_benchmark_plus_spread(self):
        from unittest.mock import patch

        from server.platform.market_data.downloads import fetch_margin_rate

        mock_csv = "DATE,FEDFUNDS\n2025-03-01,4.5\n"
        with patch(
            "server.platform.market_data.downloads._download_url_to_file", side_effect=self._mock_urlretrieve(mock_csv)
        ):
            result = fetch_margin_rate("USD", 0.015)
        assert result["benchmark"] == 0.045
        assert abs(result["total"] - (result["benchmark"] + result["spread"])) < 1e-4

    def test_download_failure_raises_unavailable(self):
        from unittest.mock import patch

        from server.platform.market_data.downloads import MarginRateUnavailable, fetch_margin_rate

        with (
            patch("server.platform.market_data.downloads._download_url_to_file", side_effect=OSError("no network")),
            pytest.raises(MarginRateUnavailable),
        ):
            fetch_margin_rate("EUR", 0.01)

    def test_unknown_currency_is_rejected_before_download(self):
        from unittest.mock import patch

        from server.platform.market_data.downloads import fetch_margin_rate

        with (
            patch("server.platform.market_data.downloads._download_url_to_file") as download,
            pytest.raises(ValueError),
        ):
            fetch_margin_rate("XYZ", 0.01)
        download.assert_not_called()


def _make_gk_engine(returns, cpi):
    engine = MonteCarloEngine.__new__(MonteCarloEngine)
    engine.nominal_returns = returns
    engine.cpi_monthly = cpi
    engine.tickers = list(returns.columns)
    return engine


def _gk_config(
    *,
    method: str,
    n_sims: int = 200,
    years: int = 30,
    initial_wealth: float = 1_000_000.0,
    monthly_withdrawal: float = 4000.0,
    initial_rate: float = 0.04,
    no_cut_last_years: int = 15,
):
    return SimulationConfig(
        initial_wealth=initial_wealth,
        simulation_years=years,
        display_years=years,
        n_simulations=n_sims,
        block_min_months=6,
        block_max_months=24,
        glide=GlidePathConfig(
            start_weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            end_weights=[
                TickerWeight("SPY", 0.6),
                TickerWeight("GLD", 0.2),
                TickerWeight("EFA", 0.2),
            ],
            glide_years=0,
        ),
        savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
        retirement=GoalRetirement(
            withdrawal_method=method,
            monthly_withdrawal=monthly_withdrawal,
            withdrawal_rate=initial_rate,
            start_year=0.0,
            guardrails=GuardrailConfig(
                initial_rate=initial_rate,
                no_cut_last_years=no_cut_last_years,
            )
            if method == "guyton_klinger"
            else None,
        ),
        tax=TaxConfig(
            capital_gains_rate=0.0,
            dividend_rate=0.0,
            dividend_yield_estimate=0.0,
            withdrawal_gain_fraction=0.0,
        ),
        order_cost=0.0,
        order_cost_pct=0.0,
    )


class TestGuytonKlinger:
    def test_first_month_withdrawal_matches_initial_rate(self, synthetic_cpi):
        n_months = 60
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        returns = pd.DataFrame(np.zeros((n_months, 3)), index=dates, columns=["SPY", "GLD", "EFA"])
        cpi = pd.Series(np.zeros(n_months), index=dates, name="CPI")

        engine = _make_gk_engine(returns, cpi)
        cfg = _gk_config(
            method="guyton_klinger",
            years=5,
            n_sims=10,
            initial_wealth=1_000_000.0,
            initial_rate=0.04,
        )
        results = engine.run(cfg)
        wealth_at_t1 = results["percentiles"]["p50"][1]
        expected_withdrawal = 1_000_000.0 * 0.04 / 12.0
        np.testing.assert_allclose(wealth_at_t1, 1_000_000.0 - expected_withdrawal, rtol=1e-6)

    @pytest.mark.parametrize("phase_start_month", [0, 120])
    def test_first_adjustment_uses_completed_twelve_transition_boundary(self, phase_start_month):
        dates = pd.date_range("2010-01-31", periods=24, freq="ME")
        returns = pd.DataFrame({"CASH": np.zeros(len(dates))}, index=dates)
        cpi = pd.Series(np.zeros(len(dates)), index=dates, name="CPI")
        engine = _make_gk_engine(returns, cpi)

        phase_start_year = phase_start_month / 12.0
        phases = []
        if phase_start_month:
            phases.append(CashFlowPhase(name="Idle", start_year=0.0, end_year=phase_start_year))
        phases.append(
            CashFlowPhase(
                name="Retire",
                start_year=phase_start_year,
                withdrawal_method="guyton_klinger",
                guardrails=GuardrailConfig(
                    initial_rate=0.08,
                    upper_guard_pct=0.0825,
                    cut_pct=0.10,
                    no_cut_last_years=0,
                ),
            )
        )
        cfg = SimulationConfig(
            initial_wealth=1_000_000.0,
            simulation_years=phase_start_month // 12 + 2,
            display_years=phase_start_month // 12 + 2,
            n_simulations=1,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("CASH", 1.0)],
                end_weights=[TickerWeight("CASH", 1.0)],
                glide_years=0,
            ),
            phases=phases,
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            milestones_equity=[],
            milestones_withdrawal=[],
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=1)

        path = result["percentiles"]["p50"]
        first_year_anchor = 1_000_000.0 * 0.08 / 12.0
        for payment_number in range(1, 13):
            assert path[phase_start_month + payment_number] == pytest.approx(
                1_000_000.0 - first_year_anchor * payment_number
            )
        assert path[phase_start_month + 13] == pytest.approx(
            1_000_000.0 - first_year_anchor * 12 - first_year_anchor * 0.90
        )

    def test_consecutive_gk_phase_resets_anchor_at_phase_entry(self):
        dates = pd.date_range("2010-01-31", periods=24, freq="ME")
        returns = pd.DataFrame({"CASH": np.zeros(len(dates))}, index=dates)
        cpi = pd.Series(np.zeros(len(dates)), index=dates, name="CPI")
        engine = _make_gk_engine(returns, cpi)
        cfg = SimulationConfig(
            initial_wealth=1_000_000.0,
            simulation_years=2,
            display_years=2,
            n_simulations=1,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("CASH", 1.0)],
                end_weights=[TickerWeight("CASH", 1.0)],
                glide_years=0,
            ),
            phases=[
                CashFlowPhase(
                    name="First retirement policy",
                    start_year=0.0,
                    end_year=1.0,
                    withdrawal_method="guyton_klinger",
                    guardrails=GuardrailConfig(initial_rate=0.12, upper_guard_pct=1.0, no_cut_last_years=0),
                ),
                CashFlowPhase(
                    name="Second retirement policy",
                    start_year=1.0,
                    withdrawal_method="guyton_klinger",
                    guardrails=GuardrailConfig(initial_rate=0.06, upper_guard_pct=1.0, no_cut_last_years=0),
                ),
            ],
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            milestones_equity=[],
            milestones_withdrawal=[],
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=1)

        second_phase_entry_wealth = 1_000_000.0 * (1.0 - 0.12)
        second_phase_anchor = second_phase_entry_wealth * 0.06 / 12.0
        assert result["percentiles"]["p50"][12] == pytest.approx(second_phase_entry_wealth)
        assert result["percentiles"]["p50"][13] == pytest.approx(second_phase_entry_wealth - second_phase_anchor)

    def test_upper_breach_cuts_anchor(self):
        n_months = 60
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        returns = pd.DataFrame(np.zeros((n_months, 3)), index=dates, columns=["SPY", "GLD", "EFA"])
        cpi = pd.Series(np.zeros(n_months), index=dates, name="CPI")

        engine = _make_gk_engine(returns, cpi)
        cfg_gk = _gk_config(
            method="guyton_klinger",
            years=5,
            n_sims=5,
            initial_wealth=1_000_000.0,
            initial_rate=0.08,
            no_cut_last_years=0,
        )
        cfg_fr = _gk_config(
            method="fixed_real",
            years=5,
            n_sims=5,
            initial_wealth=1_000_000.0,
            monthly_withdrawal=1_000_000.0 * 0.08 / 12.0,
        )
        results_gk = engine.run(cfg_gk)
        results_fr = engine.run(cfg_fr)

        gk_terminal = results_gk["percentiles"]["p50"][-1]
        fr_terminal = results_fr["percentiles"]["p50"][-1]
        assert gk_terminal > fr_terminal, (
            f"GK guardrails should preserve more wealth at high rate (gk={gk_terminal:.0f} vs fr={fr_terminal:.0f})"
        )

    def test_lower_breach_raises_anchor(self):
        n_months = 60
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        returns = pd.DataFrame(np.full((n_months, 3), 0.01), index=dates, columns=["SPY", "GLD", "EFA"])
        cpi = pd.Series(np.zeros(n_months), index=dates, name="CPI")

        engine = _make_gk_engine(returns, cpi)
        cfg_gk = _gk_config(
            method="guyton_klinger",
            years=5,
            n_sims=5,
            initial_wealth=1_000_000.0,
            initial_rate=0.04,
        )
        cfg_fr = _gk_config(
            method="fixed_real",
            years=5,
            n_sims=5,
            initial_wealth=1_000_000.0,
            monthly_withdrawal=1_000_000.0 * 0.04 / 12.0,
        )
        results_gk = engine.run(cfg_gk)
        results_fr = engine.run(cfg_fr)
        gk_terminal = results_gk["percentiles"]["p50"][-1]
        fr_terminal = results_fr["percentiles"]["p50"][-1]
        assert gk_terminal < fr_terminal, (
            f"GK guardrails should spend more after a boom (gk={gk_terminal:.0f} vs fr={fr_terminal:.0f})"
        )

    def test_no_cut_window_disables_cuts(self):
        n_months = 60
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        returns = pd.DataFrame(np.zeros((n_months, 3)), index=dates, columns=["SPY", "GLD", "EFA"])
        cpi = pd.Series(np.zeros(n_months), index=dates, name="CPI")

        engine = _make_gk_engine(returns, cpi)
        cfg_gk = _gk_config(
            method="guyton_klinger",
            years=5,
            n_sims=5,
            initial_wealth=1_000_000.0,
            initial_rate=0.08,
            no_cut_last_years=10,
        )
        cfg_fr = _gk_config(
            method="fixed_real",
            years=5,
            n_sims=5,
            initial_wealth=1_000_000.0,
            monthly_withdrawal=1_000_000.0 * 0.08 / 12.0,
        )
        results_gk = engine.run(cfg_gk)
        results_fr = engine.run(cfg_fr)
        np.testing.assert_allclose(
            results_gk["percentiles"]["p50"][-1],
            results_fr["percentiles"]["p50"][-1],
            rtol=1e-4,
        )

    @pytest.mark.parametrize(
        ("simulation_years", "payment_13"),
        [
            pytest.param(16, 10_000.0, id="exactly_15_years_remain_cuts_disabled"),
            pytest.param(17, 9_000.0, id="16_years_remain_cuts_enabled"),
        ],
    )
    def test_no_cut_window_includes_the_exact_final_year_boundary(self, simulation_years, payment_13):
        n_months = simulation_years * 12
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        returns = pd.DataFrame(np.zeros((n_months, 3)), index=dates, columns=["SPY", "GLD", "EFA"])
        cpi = pd.Series(np.zeros(n_months), index=dates, name="CPI")

        engine = _make_gk_engine(returns, cpi)
        cfg = _gk_config(
            method="guyton_klinger",
            years=simulation_years,
            n_sims=1,
            initial_wealth=1_000_000.0,
            initial_rate=0.12,
            no_cut_last_years=15,
        )
        cfg.retirement.guardrails.upper_guard_pct = 0.0
        cfg.retirement.guardrails.cut_pct = 0.10

        path = engine.run(cfg, seed=1)["percentiles"]["p50"]

        assert path[12] == pytest.approx(880_000.0)
        assert path[13] == pytest.approx(880_000.0 - payment_13)

    def test_no_cut_window_boundary_holds_for_a_later_phase(self):
        phase_start_month = 120
        total_months = 26 * 12
        dates = pd.date_range("2010-01-31", periods=total_months, freq="ME")
        returns = pd.DataFrame({"CASH": np.zeros(total_months)}, index=dates)
        cpi = pd.Series(np.zeros(total_months), index=dates, name="CPI")
        engine = _make_gk_engine(returns, cpi)
        cfg = SimulationConfig(
            initial_wealth=1_000_000.0,
            simulation_years=26,
            display_years=26,
            n_simulations=1,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("CASH", 1.0)],
                end_weights=[TickerWeight("CASH", 1.0)],
                glide_years=0,
            ),
            phases=[
                CashFlowPhase(name="Idle", start_year=0.0, end_year=10.0),
                CashFlowPhase(
                    name="Retire",
                    start_year=10.0,
                    withdrawal_method="guyton_klinger",
                    guardrails=GuardrailConfig(
                        initial_rate=0.12,
                        upper_guard_pct=0.0,
                        cut_pct=0.10,
                        no_cut_last_years=15,
                    ),
                ),
            ],
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            milestones_equity=[],
            milestones_withdrawal=[],
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        path = engine.run(cfg, seed=1)["percentiles"]["p50"]

        assert path[phase_start_month + 12] == pytest.approx(880_000.0)
        assert path[phase_start_month + 13] == pytest.approx(870_000.0)

    def test_guardrails_reduce_ruin_rate(self, synthetic_returns, synthetic_cpi):
        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg_gk = _gk_config(
            method="guyton_klinger",
            years=10,
            n_sims=300,
            initial_wealth=600_000.0,
            initial_rate=0.06,
            no_cut_last_years=0,
        )
        cfg_fr = _gk_config(
            method="fixed_real",
            years=10,
            n_sims=300,
            initial_wealth=600_000.0,
            monthly_withdrawal=600_000.0 * 0.06 / 12.0,
        )
        np.random.seed(42)
        r_gk = engine.run(cfg_gk)
        np.random.seed(42)
        r_fr = engine.run(cfg_fr)
        assert r_gk["ruin_rate"] <= r_fr["ruin_rate"], (
            f"GK ruin {r_gk['ruin_rate']:.3f} should be <= fixed_real ruin {r_fr['ruin_rate']:.3f}"
        )


class TestVulnerabilityScore:
    def test_high_withdrawal_increases_vulnerability(self, synthetic_returns, synthetic_cpi):
        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg_low = _gk_config(method="fixed_real", years=10, n_sims=300, monthly_withdrawal=500.0)
        cfg_high = _gk_config(method="fixed_real", years=10, n_sims=300, monthly_withdrawal=8000.0)
        np.random.seed(42)
        r_low = engine.run(cfg_low)
        np.random.seed(42)
        r_high = engine.run(cfg_high)
        assert r_high["vulnerability_score"] > r_low["vulnerability_score"]

    def test_returns_none_when_retire_beyond_display(self, synthetic_returns, synthetic_cpi):
        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=20,
            display_years=10,
            n_simulations=10,
            block_min_months=6,
            block_max_months=24,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="fixed_real",
                monthly_withdrawal=3000.0,
                start_year=15.0,
            ),
            tax=TaxConfig(),
        )
        result = engine.run(cfg)
        assert result["vulnerability_score"] is None
        assert result["vulnerability_horizon_months_actual"] is None
        assert result["vulnerability_horizon_clipped"] is False

    def test_vulnerability_compares_to_retirement_entry_wealth(self):
        n_months = 96
        dates = pd.date_range("2020-01-31", periods=n_months, freq="ME")
        returns = pd.DataFrame({"CASH": np.zeros(n_months)}, index=dates)
        cpi = pd.Series(np.zeros(n_months), index=dates, name="CPI")
        engine = _make_engine(returns, cpi)

        cfg = SimulationConfig(
            initial_wealth=100.0,
            simulation_years=7,
            display_years=7,
            n_simulations=20,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("CASH", 1.0)],
                end_weights=[TickerWeight("CASH", 1.0)],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=10.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="fixed_real",
                monthly_withdrawal=1.5,
                start_year=1.0,
            ),
            tax=TaxConfig(dividend_yield_estimate=0.0),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=123)

        assert result["vulnerability_score"] == pytest.approx(1.0)

    def test_vulnerability_reports_clipped_actual_horizon(self, synthetic_returns, synthetic_cpi):
        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg = _gk_config(
            method="fixed_real",
            years=5,
            n_sims=20,
            initial_wealth=500_000.0,
            monthly_withdrawal=1000.0,
        )
        cfg.retirement.start_year = 2.0

        result = engine.run(cfg, seed=123)

        assert result["vulnerability_horizon_months"] == 60
        assert result["vulnerability_horizon_clipped"] is True
        assert result["vulnerability_target_month"] == 60
        assert result["vulnerability_horizon_months_actual"] == 36

    def test_per_path_deflator_reflects_path_inflation(self):
        n_months = 240
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        ret_data = np.full((n_months, 3), 0.005)

        engine_low = _make_gk_engine(
            pd.DataFrame(ret_data, index=dates, columns=["SPY", "GLD", "EFA"]),
            pd.Series(np.full(n_months, 0.001), index=dates, name="CPI"),
        )
        engine_high = _make_gk_engine(
            pd.DataFrame(ret_data, index=dates, columns=["SPY", "GLD", "EFA"]),
            pd.Series(np.full(n_months, 0.005), index=dates, name="CPI"),
        )

        cfg = _gk_config(
            method="fixed_real",
            years=10,
            n_sims=50,
            initial_wealth=1_000_000.0,
            monthly_withdrawal=2000.0,
        )
        v_low = engine_low.run(cfg)["vulnerability_score"]
        v_high = engine_high.run(cfg)["vulnerability_score"]
        assert v_high > v_low, f"high-CPI vulnerability {v_high} should exceed low-CPI {v_low}"


class TestGuytonKlingerRealAnchor:
    def test_first_gk_withdrawal_real_at_high_inflation(self):
        n_months = 240
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        ret = pd.DataFrame(np.zeros((n_months, 3)), index=dates, columns=["SPY", "GLD", "EFA"])
        cpi_rate = 0.005
        cpi = pd.Series(np.full(n_months, cpi_rate), index=dates, name="CPI")

        engine = _make_gk_engine(ret, cpi)

        cfg = SimulationConfig(
            initial_wealth=1_000_000.0,
            simulation_years=15,
            display_years=15,
            n_simulations=5,
            block_min_months=6,
            block_max_months=24,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(
                withdrawal_method="guyton_klinger",
                monthly_withdrawal=0.0,
                start_year=10.0,
                guardrails=GuardrailConfig(initial_rate=0.04, no_cut_last_years=0),
            ),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )
        result = engine.run(cfg)
        assert result["percentiles"]["p50"][120] == pytest.approx(1_000_000.0 / ((1.0 + cpi_rate) ** 120))
        wealth_at_121 = result["percentiles"]["p50"][121]
        first_nominal_withdrawal = (0.04 * 1_000_000.0 / 12.0) * (1.0 + cpi_rate)
        nominal_after_withdrawal = 1_000_000.0 - first_nominal_withdrawal
        expected_real_wealth = nominal_after_withdrawal / ((1.0 + cpi_rate) ** 121)
        np.testing.assert_allclose(wealth_at_121, expected_real_wealth, rtol=1e-6)


class TestGuytonKlingerGuardrailsRequired:
    def test_engine_raises_when_guardrails_none(self, synthetic_returns, synthetic_cpi):
        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=10,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            retirement=GoalRetirement(
                withdrawal_method="guyton_klinger",
                guardrails=None,
                start_year=0.0,
            ),
        )
        with pytest.raises(ValueError, match="guyton_klinger"):
            engine.run(cfg)

    def test_engine_raises_when_phase_gk_lacks_guardrails(self, synthetic_returns, synthetic_cpi):
        from server.features.retirement.engine import CashFlowPhase

        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=10,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            phases=[
                CashFlowPhase(
                    name="GK retirement",
                    start_year=0.0,
                    withdrawal_method="guyton_klinger",
                ),
            ],
        )
        with pytest.raises(ValueError, match="guyton_klinger"):
            engine.run(cfg)

    def test_engine_raises_on_unknown_method(self, synthetic_returns, synthetic_cpi):
        from server.features.retirement.engine import CashFlowPhase

        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg = SimulationConfig(
            initial_wealth=600_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=10,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            phases=[
                CashFlowPhase(
                    name="bad",
                    start_year=0.0,
                    withdrawal_method="bogus_method",
                ),
            ],
        )
        with pytest.raises(ValueError, match="unknown withdrawal_method"):
            engine.run(cfg)


class TestPerPhaseWeights:
    def test_negative_phase_weight_rejected(self, synthetic_returns, synthetic_cpi):
        from server.features.retirement.engine import CashFlowPhase

        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg = SimulationConfig(
            initial_wealth=100_000.0,
            simulation_years=5,
            display_years=5,
            n_simulations=5,
            glide=GlidePathConfig(
                start_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                end_weights=[
                    TickerWeight("SPY", 0.6),
                    TickerWeight("GLD", 0.2),
                    TickerWeight("EFA", 0.2),
                ],
                glide_years=0,
            ),
            phases=[
                CashFlowPhase(
                    name="bad weights",
                    start_year=0.0,
                    portfolio_weights=[
                        TickerWeight("SPY", 1.5),
                        TickerWeight("GLD", -0.5),
                        TickerWeight("EFA", 0.0),
                    ],
                ),
            ],
        )
        with pytest.raises(ValueError, match="long-only"):
            engine.run(cfg)

    def test_phase_weights_override_glide(self):
        from server.features.retirement.engine import CashFlowPhase

        n_months = 240
        dates = pd.date_range("2010-01-31", periods=n_months, freq="ME")
        ret = np.zeros((n_months, 3))
        ret[:, 0] = 0.01
        ret[:, 1] = 0.001
        ret[:, 2] = 0.005
        returns = pd.DataFrame(ret, index=dates, columns=["SPY", "GLD", "EFA"])
        cpi = pd.Series(np.zeros(n_months), index=dates, name="CPI")

        engine = _make_gk_engine(returns, cpi)
        base_glide = GlidePathConfig(
            start_weights=[
                TickerWeight("SPY", 1.0),
                TickerWeight("GLD", 0.0),
                TickerWeight("EFA", 0.0),
            ],
            end_weights=[
                TickerWeight("SPY", 1.0),
                TickerWeight("GLD", 0.0),
                TickerWeight("EFA", 0.0),
            ],
            glide_years=0,
        )

        cfg_a = SimulationConfig(
            initial_wealth=100_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=5,
            glide=base_glide,
            savings=GoalSavings(monthly_contribution=0.0, start_year=0.0),
            retirement=GoalRetirement(start_year=999),
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        cfg_b = SimulationConfig(
            initial_wealth=100_000.0,
            simulation_years=10,
            display_years=10,
            n_simulations=5,
            glide=base_glide,
            phases=[
                CashFlowPhase(
                    name="GLD years",
                    start_year=0.0,
                    end_year=5.0,
                    portfolio_weights=[
                        TickerWeight("SPY", 0.0),
                        TickerWeight("GLD", 1.0),
                        TickerWeight("EFA", 0.0),
                    ],
                ),
                CashFlowPhase(
                    name="SPY years",
                    start_year=5.0,
                    portfolio_weights=[
                        TickerWeight("SPY", 1.0),
                        TickerWeight("GLD", 0.0),
                        TickerWeight("EFA", 0.0),
                    ],
                ),
            ],
            tax=TaxConfig(
                capital_gains_rate=0.0,
                dividend_rate=0.0,
                dividend_yield_estimate=0.0,
                withdrawal_gain_fraction=0.0,
            ),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        a = engine.run(cfg_a)["percentiles"]["p50"][-1]
        b = engine.run(cfg_b)["percentiles"]["p50"][-1]
        assert b < a * 0.7, f"phase override should reduce wealth (a={a:.0f}, b={b:.0f})"


class TestPhaseBoundaryType:
    def test_gk_phase_marked_withdrawal(self, synthetic_returns, synthetic_cpi):
        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg = _gk_config(method="guyton_klinger", years=10, n_sims=5)
        result = engine.run(cfg)
        retire_phase = result["phases"][-1]
        assert retire_phase["type"] == "withdrawal"

    def test_pct_portfolio_phase_marked_withdrawal(self, synthetic_returns, synthetic_cpi):
        engine = _make_gk_engine(synthetic_returns, synthetic_cpi)
        cfg = _gk_config(method="pct_portfolio", years=10, n_sims=5, monthly_withdrawal=0)
        result = engine.run(cfg)
        retire_phase = result["phases"][-1]
        assert retire_phase["type"] == "withdrawal"
