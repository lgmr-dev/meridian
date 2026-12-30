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
    _get_phase_at_month,
    _get_retire_month,
    _resolve_phases,
    _validate_phases,
)


def _make_engine(seed=42):
    dates = pd.date_range("2000-01-31", periods=120, freq="ME")
    rng = np.random.default_rng(seed)
    returns = pd.DataFrame(
        rng.normal(0.006, 0.04, (120, 2)),
        index=dates,
        columns=["SPY", "GLD"],
    )
    cpi = pd.Series(rng.normal(0.002, 0.001, 120), index=dates)
    engine = MonteCarloEngine.__new__(MonteCarloEngine)
    engine.nominal_returns = returns
    engine.cpi_monthly = cpi
    engine.tickers = ["SPY", "GLD"]
    engine._data_source = "yfinance"
    return engine


def _base_config(**overrides):
    cfg = SimulationConfig(
        initial_wealth=100_000,
        simulation_years=10,
        display_years=10,
        n_simulations=500,
        block_min_months=3,
        block_max_months=12,
        glide=GlidePathConfig(
            start_weights=[TickerWeight("SPY", 0.6), TickerWeight("GLD", 0.4)],
            end_weights=[TickerWeight("SPY", 0.4), TickerWeight("GLD", 0.6)],
            glide_years=3,
        ),
        tax=TaxConfig(capital_gains_rate=0.2638, dividend_rate=0.2638, dividend_yield_estimate=0.02),
    )
    for k, v in overrides.items():
        setattr(cfg, k, v)
    return cfg


class TestResolvePhases:
    def test_legacy_generates_two_phases(self):
        cfg = _base_config(
            savings=GoalSavings(monthly_contribution=2000, start_year=0),
            retirement=GoalRetirement(start_year=10, monthly_withdrawal=3000),
        )
        phases = _resolve_phases(cfg)
        assert len(phases) == 2
        assert phases[0].name == "Savings"
        assert phases[0].monthly_contribution == 2000
        assert phases[1].name == "Retirement"
        assert phases[1].monthly_withdrawal == 3000

    def test_explicit_phases_override_legacy(self):
        cfg = _base_config(
            phases=[
                CashFlowPhase(name="A", start_year=0, end_year=5, monthly_contribution=1000),
                CashFlowPhase(name="B", start_year=5, monthly_withdrawal=2000),
            ],
        )
        phases = _resolve_phases(cfg)
        assert len(phases) == 2
        assert phases[0].name == "A"

    def test_phases_sorted_by_start_year(self):
        cfg = _base_config(
            phases=[
                CashFlowPhase(name="Late", start_year=10),
                CashFlowPhase(name="Early", start_year=0, end_year=10),
            ],
        )
        phases = _resolve_phases(cfg)
        assert phases[0].name == "Early"
        assert phases[1].name == "Late"

    def test_legacy_savings_after_retirement_fails_closed(self):
        cfg = _base_config(
            savings=GoalSavings(monthly_contribution=2000, start_year=6),
            retirement=GoalRetirement(start_year=5, monthly_withdrawal=3000),
        )
        with pytest.raises(ValueError, match="savings.start_year"):
            _resolve_phases(cfg)


class TestGetPhaseAtMonth:
    def test_basic_lookup(self):
        phases = [
            CashFlowPhase(name="Save", start_year=0, end_year=5),
            CashFlowPhase(name="Retire", start_year=5),
        ]
        assert _get_phase_at_month(0, phases).name == "Save"
        assert _get_phase_at_month(59, phases).name == "Save"
        assert _get_phase_at_month(60, phases).name == "Retire"
        assert _get_phase_at_month(120, phases).name == "Retire"

    def test_gap_before_first_phase_is_idle(self):
        phases = [CashFlowPhase(name="Only", start_year=5)]
        gap = _get_phase_at_month(0, phases)
        assert gap.name == "Idle"
        assert gap.monthly_contribution == 0.0
        assert gap.monthly_withdrawal == 0.0


class TestGetRetireMonth:
    def test_withdrawal_phase(self):
        phases = [
            CashFlowPhase(name="Save", start_year=0, end_year=10),
            CashFlowPhase(name="Retire", start_year=10, monthly_withdrawal=3000),
        ]
        assert _get_retire_month(phases) == 120

    def test_pct_portfolio_phase(self):
        phases = [
            CashFlowPhase(name="Save", start_year=0, end_year=10),
            CashFlowPhase(name="Retire", start_year=10, withdrawal_method="pct_portfolio", withdrawal_rate=0.04),
        ]
        assert _get_retire_month(phases) == 120

    def test_no_retirement(self):
        phases = [CashFlowPhase(name="SaveForever", start_year=0, monthly_contribution=2000)]
        assert _get_retire_month(phases) == 999999


class TestBackwardCompat:
    def test_legacy_matches_explicit_phases(self):
        engine = _make_engine()

        legacy_cfg = _base_config(
            savings=GoalSavings(monthly_contribution=2000, start_year=0),
            retirement=GoalRetirement(start_year=5, monthly_withdrawal=3000),
        )
        result_legacy = engine.run(legacy_cfg, seed=42)

        explicit_cfg = _base_config(
            savings=GoalSavings(monthly_contribution=2000, start_year=0),
            retirement=GoalRetirement(start_year=5, monthly_withdrawal=3000),
            phases=[
                CashFlowPhase(name="Save", start_year=0, end_year=5, monthly_contribution=2000),
                CashFlowPhase(name="Retire", start_year=5, monthly_withdrawal=3000),
            ],
        )
        result_explicit = engine.run(explicit_cfg, seed=42)

        np.testing.assert_allclose(
            result_legacy["percentiles"]["p50"],
            result_explicit["percentiles"]["p50"],
            rtol=1e-10,
        )
        assert result_legacy["ruin_rate"] == result_explicit["ruin_rate"]


class TestMultiPhase:
    def test_three_phases_reduced_contribution(self):
        engine = _make_engine()

        straight_cfg = _base_config(
            phases=[
                CashFlowPhase(name="Save", start_year=0, end_year=8, monthly_contribution=2000),
                CashFlowPhase(name="Retire", start_year=8, monthly_withdrawal=2000),
            ],
        )
        result_straight = engine.run(straight_cfg, seed=42)

        leave_cfg = _base_config(
            phases=[
                CashFlowPhase(name="Save", start_year=0, end_year=3, monthly_contribution=2000),
                CashFlowPhase(name="Leave", start_year=3, end_year=5, monthly_contribution=500),
                CashFlowPhase(name="BackToWork", start_year=5, end_year=8, monthly_contribution=2000),
                CashFlowPhase(name="Retire", start_year=8, monthly_withdrawal=2000),
            ],
        )
        result_leave = engine.run(leave_cfg, seed=42)

        p50_straight = result_straight["percentiles"]["p50"][-1]
        p50_leave = result_leave["percentiles"]["p50"][-1]
        assert p50_leave < p50_straight


class TestEdgeCases:
    def test_engine_rejects_fractional_month_and_converted_overlap(self):
        with pytest.raises(ValueError, match="whole-month boundary"):
            _validate_phases([CashFlowPhase(name="bad", start_year=0.1)], total_months=120)
        with pytest.raises(ValueError, match="overlap"):
            _validate_phases(
                [
                    CashFlowPhase(name="a", start_year=0.0, end_year=1.0),
                    CashFlowPhase(name="b", start_year=11 / 12, end_year=2.0),
                ],
                total_months=120,
            )

    def test_engine_allocation_boundary_rejects_wrong_sum_without_normalizing(self):
        engine = _make_engine()
        with pytest.raises(ValueError, match="sum to 1.0"):
            engine._resolve_weight_list([TickerWeight("SPY", 0.6), TickerWeight("GLD", 0.3)])

        weights = engine._resolve_weight_list([TickerWeight("SPY", 0.60000025), TickerWeight("GLD", 0.40000025)])
        np.testing.assert_array_equal(weights, np.array([0.60000025, 0.40000025]))

    def test_guyton_klinger_reanchors_after_intervening_fixed_phase(self):
        dates = pd.date_range("2000-01-31", periods=60, freq="ME")
        engine = MonteCarloEngine.__new__(MonteCarloEngine)
        engine.nominal_returns = pd.DataFrame({"SPY": np.zeros(60)}, index=dates)
        engine.cpi_monthly = pd.Series(np.zeros(60), index=dates)
        engine.tickers = ["SPY"]
        guardrails = GuardrailConfig(initial_rate=0.04, no_cut_last_years=100)
        cfg = SimulationConfig(
            initial_wealth=1_000_000.0,
            simulation_years=4,
            display_years=4,
            n_simulations=1,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("SPY", 1.0)],
                end_weights=[TickerWeight("SPY", 1.0)],
                glide_years=0,
            ),
            phases=[
                CashFlowPhase(
                    name="First GK",
                    start_year=0.0,
                    end_year=1.0,
                    withdrawal_method="guyton_klinger",
                    guardrails=guardrails,
                ),
                CashFlowPhase(name="Pause", start_year=1.0, end_year=2.0),
                CashFlowPhase(
                    name="Second GK",
                    start_year=2.0,
                    withdrawal_method="guyton_klinger",
                    guardrails=guardrails,
                ),
            ],
            tax=TaxConfig(capital_gains_rate=0.0, dividend_yield_estimate=0.0),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=1)
        before_second_gk = result["percentiles"]["p50"][24]
        after_second_gk_entry = result["percentiles"]["p50"][25]

        assert after_second_gk_entry == pytest.approx(before_second_gk * (1.0 - 0.04 / 12.0))

    def test_guyton_klinger_reanchors_at_direct_gk_phase_transition(self):
        dates = pd.date_range("2000-01-31", periods=36, freq="ME")
        engine = MonteCarloEngine.__new__(MonteCarloEngine)
        engine.nominal_returns = pd.DataFrame({"SPY": np.zeros(36)}, index=dates)
        engine.cpi_monthly = pd.Series(np.zeros(36), index=dates)
        engine.tickers = ["SPY"]
        cfg = SimulationConfig(
            initial_wealth=1_000_000.0,
            simulation_years=3,
            display_years=3,
            n_simulations=1,
            block_min_months=1,
            block_max_months=1,
            glide=GlidePathConfig(
                start_weights=[TickerWeight("SPY", 1.0)],
                end_weights=[TickerWeight("SPY", 1.0)],
                glide_years=0,
            ),
            phases=[
                CashFlowPhase(
                    name="Conservative GK",
                    start_year=0.0,
                    end_year=1.0,
                    withdrawal_method="guyton_klinger",
                    guardrails=GuardrailConfig(initial_rate=0.04, no_cut_last_years=100),
                ),
                CashFlowPhase(
                    name="Higher GK",
                    start_year=1.0,
                    withdrawal_method="guyton_klinger",
                    guardrails=GuardrailConfig(initial_rate=0.08, no_cut_last_years=100),
                ),
            ],
            tax=TaxConfig(capital_gains_rate=0.0, dividend_yield_estimate=0.0),
            order_cost=0.0,
            order_cost_pct=0.0,
        )

        result = engine.run(cfg, seed=1)
        before_second_gk = result["percentiles"]["p50"][12]
        after_second_gk_entry = result["percentiles"]["p50"][13]

        assert after_second_gk_entry == pytest.approx(before_second_gk * (1.0 - 0.08 / 12.0))

    def test_phase_boundaries_in_results(self):
        engine = _make_engine()
        cfg = _base_config(
            phases=[
                CashFlowPhase(name="Save", start_year=0, end_year=5, monthly_contribution=2000),
                CashFlowPhase(name="Retire", start_year=5, monthly_withdrawal=2000),
            ],
        )
        result = engine.run(cfg, seed=42)
        assert "phases" in result
        assert len(result["phases"]) == 2
        assert result["phases"][0]["name"] == "Save"
        assert result["phases"][1]["start_month"] == 60
