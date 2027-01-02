import pytest

from server.features.retirement.realestate import (
    ClosingCosts,
    MortgageConfig,
    OngoingCosts,
    RealEstateConfig,
    RentalIncomeTax,
    SweepConfig,
    TaxOnSale,
    annuity_schedule,
    german_annuitat_schedule,
    positive_money_minor_units,
    price_schedule,
    real_estate_price_grid,
    real_estate_upfront_cash,
    sac_schedule,
)


class TestRealEstateMoneyPolicy:
    @pytest.mark.parametrize(("value", "expected_minor_units"), [(0.015, 1), (0.024, 2)])
    def test_minor_units_match_javascript_to_fixed(self, value, expected_minor_units):
        assert positive_money_minor_units(value) == expected_minor_units

    def test_upfront_cash_uses_canonical_left_to_right_formula(self):
        upfront = real_estate_upfront_cash(
            630_806.25,
            0.24,
            ClosingCosts(transfer_tax_pct=0.06, notary_pct=0.03, broker_pct=0.01),
        )

        assert upfront == 214_474.12499999997
        assert positive_money_minor_units(upfront) == 21_447_412

    def test_price_grid_uses_executable_half_even_whole_units(self):
        prices = real_estate_price_grid(1_170_019.5, 40)

        assert prices[1] == 30_000
        assert prices[-1] == 1_170_020


class TestAnnuitySchedule:
    def test_total_principal_equals_loan(self):
        principal = 400_000
        schedule = annuity_schedule(principal, 0.07, 30)
        total_princ = sum(mp.principal for mp in schedule)
        assert total_princ == pytest.approx(principal, rel=1e-4)

    def test_final_balance_is_zero(self):
        schedule = annuity_schedule(400_000, 0.07, 30)
        assert schedule[-1].balance == pytest.approx(0.0, abs=1.0)

    def test_constant_payment(self):
        schedule = annuity_schedule(400_000, 0.07, 30)
        payments = [mp.payment for mp in schedule]
        assert max(payments) == pytest.approx(min(payments), rel=1e-10)

    def test_pmt_formula(self):
        P = 400_000
        annual_rate = 0.07
        r = annual_rate / 12
        n = 30 * 12
        expected_pmt = P * r * (1 + r) ** n / ((1 + r) ** n - 1)
        schedule = annuity_schedule(P, annual_rate, 30)
        assert schedule[0].payment == pytest.approx(expected_pmt, rel=1e-6)

    def test_total_interest_plus_principal_equals_total_payments(self):
        schedule = annuity_schedule(400_000, 0.07, 30)
        total_interest = sum(mp.interest for mp in schedule)
        total_princ = sum(mp.principal for mp in schedule)
        total_pmt = sum(mp.payment for mp in schedule)
        assert total_interest + total_princ == pytest.approx(total_pmt, rel=1e-6)

    def test_correct_number_of_months(self):
        schedule = annuity_schedule(400_000, 0.07, 30)
        assert len(schedule) == 360

    def test_zero_interest(self):
        schedule = annuity_schedule(120_000, 0.0, 10)
        assert len(schedule) == 120
        expected_pmt = 120_000 / 120
        for mp in schedule:
            assert mp.payment == pytest.approx(expected_pmt, rel=1e-10)
            assert mp.interest == 0.0
        assert schedule[-1].balance == pytest.approx(0.0, abs=0.01)

    def test_zero_principal_returns_empty(self):
        schedule = annuity_schedule(0.0, 0.07, 30)
        assert schedule == []


class TestSACSchedule:
    def test_constant_principal_amortization(self):
        principal = 360_000
        n = 30 * 12
        schedule = sac_schedule(principal, 0.10, 30)
        expected_amort = principal / n
        for mp in schedule:
            assert mp.principal == pytest.approx(expected_amort, rel=1e-6)

    def test_decreasing_payments(self):
        schedule = sac_schedule(360_000, 0.10, 30)
        payments = [mp.payment for mp in schedule]
        for i in range(len(payments) - 1):
            assert payments[i] >= payments[i + 1] - 0.01

    def test_final_balance_is_zero(self):
        schedule = sac_schedule(360_000, 0.10, 30)
        assert schedule[-1].balance == pytest.approx(0.0, abs=1.0)

    def test_zero_principal_returns_empty(self):
        assert sac_schedule(0, 0.10, 30) == []


class TestGermanAnnuitatSchedule:
    def test_annual_payment_formula(self):
        P = 400_000
        rate = 0.035
        tilgung = 0.02
        expected_annual = P * (rate + tilgung)
        expected_monthly = expected_annual / 12.0
        schedule = german_annuitat_schedule(P, rate, tilgung, 15)
        assert schedule[0].payment == pytest.approx(expected_monthly, rel=1e-6)

    def test_balance_decreases_monotonically(self):
        schedule = german_annuitat_schedule(400_000, 0.035, 0.02, 15)
        balances = [mp.balance for mp in schedule]
        for i in range(len(balances) - 1):
            assert balances[i] >= balances[i + 1] - 0.01

    def test_sondertilgung_accelerates_payoff(self):
        s_without = german_annuitat_schedule(400_000, 0.035, 0.02, 30)
        s_with = german_annuitat_schedule(400_000, 0.035, 0.02, 30, sondertilgung_annual=20_000)
        assert len(s_with) < len(s_without)

    def test_sondertilgung_reduces_total_interest(self):
        i_without = sum(mp.interest for mp in german_annuitat_schedule(400_000, 0.035, 0.02, 30))
        i_with = sum(
            mp.interest for mp in german_annuitat_schedule(400_000, 0.035, 0.02, 30, sondertilgung_annual=20_000)
        )
        assert i_with < i_without

    def test_final_balance_zero_or_loan_repaid(self):
        schedule = german_annuitat_schedule(400_000, 0.035, 0.02, 30)
        assert schedule[-1].balance == pytest.approx(0.0, abs=1.0)

    def test_zero_principal_returns_empty(self):
        assert german_annuitat_schedule(0, 0.035, 0.02, 15) == []


class TestPriceSchedule:
    def test_matches_annuity(self):
        s1 = annuity_schedule(400_000, 0.10, 30)
        s2 = price_schedule(400_000, 0.10, 30)
        assert len(s1) == len(s2)
        for a, b in zip(s1, s2):
            assert a.payment == pytest.approx(b.payment, rel=1e-10)


class TestWealthPaths:
    def test_buy_initial_portfolio(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        buy_path = result["buy_path"]

        down = cfg.property_price * cfg.mortgage.down_payment_pct
        closing = cfg.property_price * cfg.closing_costs.total_pct
        expected_portfolio = cfg.initial_wealth - down - closing
        assert buy_path[0]["investment_portfolio"] == pytest.approx(expected_portfolio, rel=1e-4)

    @pytest.mark.parametrize("mortgage_type", ["annuity", "price", "sac", "german_annuitat"])
    def test_buy_initial_portfolio_uses_accepted_displayed_cents(self, default_re_config, re_engine, mortgage_type):
        cfg = default_re_config
        cfg.property_price = 630_806.25
        cfg.initial_wealth = 214_474.12
        cfg.holding_years = 1
        cfg.mortgage = MortgageConfig(
            type=mortgage_type,
            annual_rate=0.0,
            term_years=1,
            down_payment_pct=0.24,
        )
        cfg.closing_costs = ClosingCosts(transfer_tax_pct=0.06, notary_pct=0.03, broker_pct=0.01)

        result = re_engine.run(cfg)
        assert result["buy_path"][0]["investment_portfolio"] == 0.0

        cfg.initial_wealth = 214_474.11
        with pytest.raises(ValueError, match="spent money must not exceed available money"):
            re_engine.run(cfg)

    def test_rent_initial_portfolio(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        rent_path = result["rent_path"]
        assert rent_path[0]["investment_portfolio"] == pytest.approx(cfg.initial_wealth, rel=1e-6)

    def test_property_appreciation(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        buy_path = result["buy_path"]

        appr_monthly = (1 + cfg.inflation_rate) ** (1 / 12) - 1
        expected_12 = cfg.property_price * (1 + appr_monthly) ** 12
        assert buy_path[12]["property_value"] == pytest.approx(expected_12, rel=1e-4)

    def test_buy_net_worth_components(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        buy_path = result["buy_path"]

        for entry in buy_path[:-1]:
            equity = entry["property_equity"]
            portfolio = entry["investment_portfolio"]
            expected_nw = equity + portfolio
            assert entry["total_net_worth"] == pytest.approx(expected_nw, rel=1e-4)

    def test_mortgage_balance_decreases(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        buy_path = result["buy_path"]

        balances = [bp["mortgage_balance"] for bp in buy_path]
        for i in range(len(balances) - 1):
            assert balances[i] >= balances[i + 1] - 0.01


class TestFixedRealAppreciation:
    @staticmethod
    def _config(*, property_tax_annual_pct=0.0):
        return RealEstateConfig(
            property_price=100.0,
            mortgage=MortgageConfig(annual_rate=0.0, term_years=1, down_payment_pct=1.0),
            closing_costs=ClosingCosts(transfer_tax_pct=0.0, notary_pct=0.0, broker_pct=0.0),
            ongoing=OngoingCosts(
                property_tax_annual_pct=property_tax_annual_pct,
                insurance_annual=0.0,
                maintenance_pct=0.0,
                hoa_monthly=0.0,
            ),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.0,
                holding_period_exempt_years=0,
                selling_cost_pct=0.0,
            ),
            monthly_rent=0.0,
            rent_growth_annual_pct=0.0,
            investment_return_annual=0.0,
            inflation_rate=0.10,
            appreciation_mode="fixed",
            fixed_appreciation_rate=0.10,
            holding_years=1,
            initial_wealth=100.0,
            monthly_savings=0.0,
        )

    def test_wealth_path_compounds_real_appreciation_with_inflation(self, re_engine):
        buy_path, _ = re_engine._compute_wealth_paths(self._config(), [])

        assert buy_path[12]["property_value"] == pytest.approx(121.0)

    def test_cashflow_path_uses_same_multiplicative_appreciation(self, re_engine):
        cashflows = re_engine._compute_monthly_cashflows(self._config(property_tax_annual_pct=0.12), [])

        assert cashflows[11]["property_tax"] == pytest.approx(1.21)

    def test_fire_sweep_uses_same_multiplicative_appreciation(self, re_engine):
        fi_month = re_engine._simulate_fi_month(
            initial_portfolio=0.0,
            purchase_price=100.0,
            schedule=None,
            cfg=self._config(),
            fi_target=109.99,
            max_months=12,
        )

        assert fi_month == 12

    def test_fire_sweep_does_not_abandon_recovering_property_equity(self, re_engine):
        cfg = RealEstateConfig(
            property_price=300.0,
            mortgage=MortgageConfig(annual_rate=0.0, term_years=1, down_payment_pct=0.0),
            closing_costs=ClosingCosts(transfer_tax_pct=0.0, notary_pct=0.0, broker_pct=0.0),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.0,
                insurance_annual=0.0,
                maintenance_pct=0.0,
                hoa_monthly=0.0,
            ),
            tax_on_sale=TaxOnSale(selling_cost_pct=0.0),
            monthly_rent=0.0,
            rent_growth_annual_pct=0.0,
            investment_return_annual=0.0,
            inflation_rate=0.0,
            appreciation_mode="fixed",
            fixed_appreciation_rate=0.40,
            initial_wealth=0.0,
            monthly_savings=0.0,
        )
        schedule = annuity_schedule(300.0, 0.0, 1)

        fi_month = re_engine._simulate_fi_month(
            initial_portfolio=0.0,
            purchase_price=300.0,
            schedule=schedule,
            cfg=cfg,
            fi_target=100.0,
            max_months=12,
        )

        assert fi_month == 11


class TestCashFlowTable:
    def test_monthly_costs_sum(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        cashflows = result["monthly_cashflows"]

        for cf in cashflows[:12]:
            expected = cf["mortgage_payment"] + cf["property_tax"] + cf["insurance"] + cf["maintenance"] + cf["hoa"]
            assert cf["total_housing_cost"] == pytest.approx(expected, abs=0.02)

    def test_net_diff(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        cashflows = result["monthly_cashflows"]

        for cf in cashflows[:12]:
            expected = cf["rent_equivalent"] - cf["total_housing_cost"]
            assert cf["net_cashflow_diff"] == pytest.approx(expected, abs=0.02)

    def test_cumulative_diff_is_running_sum(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        cashflows = result["monthly_cashflows"]

        running = 0.0
        for cf in cashflows:
            running += cf["net_cashflow_diff"]
            assert cf["cumulative_diff"] == pytest.approx(running, abs=1.0)

    def test_correct_number_of_entries(self, default_re_config, re_engine):
        cfg = default_re_config
        result = re_engine.run(cfg)
        assert len(result["monthly_cashflows"]) == cfg.holding_years * 12


class TestBreakEven:
    def test_breakeven_can_be_month_zero(self, re_engine):
        buy_path = [{"total_net_worth": 100.0}, {"total_net_worth": 90.0}]
        rent_path = [{"total_net_worth": 100.0}, {"total_net_worth": 95.0}]

        assert re_engine._find_breakeven(buy_path, rent_path) == 0

    def test_breakeven_loop_observes_cancellation(self, re_engine):
        buy_path = [{"total_net_worth": 0.0}] * 12
        rent_path = [{"total_net_worth": 1.0}] * 12
        calls = 0

        def cancel():
            nonlocal calls
            calls += 1
            if calls == 2:
                raise RuntimeError("cancelled")

        with pytest.raises(RuntimeError, match="cancelled"):
            re_engine._find_breakeven(buy_path, rent_path, cancel_check=cancel)

        assert calls == 2

    def test_favorable_buy_has_breakeven(self, re_engine):
        cfg = RealEstateConfig(
            property_price=200_000,
            mortgage=MortgageConfig(type="annuity", annual_rate=0.03, term_years=30, down_payment_pct=0.20),
            closing_costs=ClosingCosts(transfer_tax_pct=0.02, notary_pct=0.01, broker_pct=0.0),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.001, insurance_annual=300, maintenance_pct=0.005, hoa_monthly=100
            ),
            tax_on_sale=TaxOnSale(capital_gains_pct=0.0, holding_period_exempt_years=10),
            monthly_rent=2000.0,
            rent_growth_annual_pct=0.03,
            investment_return_annual=0.07,
            inflation_rate=0.02,
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=3000,
        )
        result = re_engine.run(cfg)
        assert result["breakeven_month"] is not None
        assert result["breakeven_month"] > 0

    def test_unfavorable_buy_no_breakeven(self, re_engine):
        cfg = RealEstateConfig(
            property_price=1_500_000,
            mortgage=MortgageConfig(type="annuity", annual_rate=0.08, term_years=30, down_payment_pct=0.20),
            closing_costs=ClosingCosts(transfer_tax_pct=0.06, notary_pct=0.02, broker_pct=0.05),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.01, insurance_annual=2000, maintenance_pct=0.02, hoa_monthly=500
            ),
            tax_on_sale=TaxOnSale(capital_gains_pct=0.15, holding_period_exempt_years=0),
            monthly_rent=500.0,
            rent_growth_annual_pct=0.01,
            investment_return_annual=0.10,
            inflation_rate=0.02,
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=3000,
        )
        result = re_engine.run(cfg)
        assert result["breakeven_month"] is None

    def test_breakeven_is_first_crossing(self, re_engine, default_re_config):
        result = re_engine.run(default_re_config)
        be = result["breakeven_month"]
        if be is not None:
            buy_path = result["buy_path"]
            rent_path = result["rent_path"]
            assert buy_path[be]["total_net_worth_after_sale"] >= rent_path[be]["total_net_worth"]
            if be > 1:
                assert buy_path[be - 1]["total_net_worth_after_sale"] < rent_path[be - 1]["total_net_worth"]

    def test_breakeven_uses_terminal_sale_costs(self, re_engine, default_re_config):
        cfg = default_re_config
        cfg.tax_on_sale.selling_cost_pct = 0.10
        cfg.tax_on_sale.capital_gains_pct = 0.0
        buy_path = [
            {"month": 0, "property_value": 1_000.0, "total_net_worth": 1_000.0},
            {"month": 1, "property_value": 1_000.0, "total_net_worth": 1_100.0},
        ]
        rent_path = [
            {"month": 0, "total_net_worth": 950.0},
            {"month": 1, "total_net_worth": 950.0},
        ]

        assert re_engine._find_breakeven(buy_path, rent_path, cfg) == 1


class TestPrimaryResidenceAdditiveSavings:
    def _cfg(self) -> RealEstateConfig:
        return RealEstateConfig(
            property_price=1_000,
            mortgage=MortgageConfig(type="annuity", annual_rate=0, term_years=1, down_payment_pct=1),
            closing_costs=ClosingCosts(0, 0, 0),
            ongoing=OngoingCosts(0, 0, 0, 0),
            tax_on_sale=TaxOnSale(capital_gains_pct=0, holding_period_exempt_years=10, selling_cost_pct=0),
            monthly_rent=100,
            rent_growth_annual_pct=0,
            investment_return_annual=0,
            inflation_rate=0,
            holding_years=1,
            initial_wealth=10_000,
            monthly_savings=1_000,
            country="de",
            usage="primary",
        )

    def test_paths_treat_savings_as_after_current_housing_costs(self, re_engine):
        result = re_engine.run(self._cfg())

        assert result["rent_path"][1]["investment_portfolio"] - result["rent_path"][0]["investment_portfolio"] == 1_000
        assert result["buy_path"][1]["investment_portfolio"] - result["buy_path"][0]["investment_portfolio"] == 1_100

    def test_price_sweep_renter_fi_month_uses_additive_savings(self, re_engine):
        cfg = self._cfg()
        cfg.initial_wealth = 0
        sweep = SweepConfig(monthly_expenses=100, fi_multiple=10, max_price=1_000, price_steps=10, max_months=120)

        result = re_engine.price_sweep(cfg, sweep)

        assert result["rent_fi_month"] == 12


class TestInflationIndexedFITarget:
    @staticmethod
    def _cfg(*, inflation_rate: float, investment_return_annual: float, monthly_savings: float) -> RealEstateConfig:
        return RealEstateConfig(
            property_price=90.0,
            mortgage=MortgageConfig(type="annuity", annual_rate=0.0, term_years=1, down_payment_pct=1.0),
            closing_costs=ClosingCosts(0.0, 0.0, 0.0),
            ongoing=OngoingCosts(0.0, 0.0, 0.0, 0.0),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.0,
                holding_period_exempt_years=10,
                selling_cost_pct=0.0,
            ),
            monthly_rent=0.0,
            rent_growth_annual_pct=0.0,
            investment_return_annual=investment_return_annual,
            inflation_rate=inflation_rate,
            holding_years=1,
            initial_wealth=90.0,
            monthly_savings=monthly_savings,
            country="de",
            analysis_currency="EUR",
            usage="primary",
        )

    @staticmethod
    def _sweep() -> SweepConfig:
        return SweepConfig(monthly_expenses=100.0 / 12.0, fi_multiple=1.0, max_price=90.0, price_steps=2, max_months=12)

    def test_zero_inflation_target_is_fixed_for_renter_and_all_buyer_paths(self, re_engine):
        result = re_engine.price_sweep(
            self._cfg(inflation_rate=0.0, investment_return_annual=0.0, monthly_savings=10.0),
            self._sweep(),
        )

        assert result["rent_fi_month"] == 1
        assert all(result["scenarios"][key][1] == 1 for key in ("cash", "annuity", "sac", "german_annuitat"))

    def test_nonzero_inflation_indexes_target_for_renter_and_all_buyer_paths(self, re_engine):
        result = re_engine.price_sweep(
            self._cfg(inflation_rate=0.12, investment_return_annual=0.12, monthly_savings=0.0),
            self._sweep(),
        )

        assert result["rent_fi_month"] is None
        assert all(result["scenarios"][key][1] is None for key in ("cash", "annuity", "sac", "german_annuitat"))


class TestTaxOnSale:
    @pytest.mark.parametrize(
        "cfg",
        [
            RealEstateConfig(country="br", analysis_currency="EUR", brl_to_analysis_rate=None),
            RealEstateConfig(country="br", analysis_currency="EUR", brl_to_analysis_rate=float("nan")),
            RealEstateConfig(country="de", analysis_currency="EUR", brl_to_analysis_rate=0.20),
            RealEstateConfig(country="de", analysis_currency="eur", brl_to_analysis_rate=None),
        ],
    )
    def test_engine_currency_context_fails_closed(self, re_engine, cfg):
        with pytest.raises(ValueError, match="analysis_currency|brl_to_analysis_rate"):
            re_engine.run(cfg)

    def test_gain_with_short_hold_has_tax(self, re_engine):
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(type="annuity", annual_rate=0.03, term_years=30, down_payment_pct=0.20),
            closing_costs=ClosingCosts(transfer_tax_pct=0.03, notary_pct=0.01, broker_pct=0.0),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.001, insurance_annual=300, maintenance_pct=0.005, hoa_monthly=100
            ),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.30,
                holding_period_exempt_years=10,
                selling_cost_pct=0.02,
                depreciation_claimed_annual=10_000,
            ),
            monthly_rent=1500,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.03,
            holding_years=5,
            initial_wealth=600_000,
            monthly_savings=2000,
            country="de",
            usage="investment",
        )
        result = re_engine.run(cfg)
        final_buy = result["buy_path"][-1]
        assert "capital_gains_tax" in final_buy
        assert final_buy["capital_gains_tax"] > 0
        expected_basis = 500_000 * 1.04 - 10_000 * 5
        expected_gain = max(final_buy["property_value"] * 0.98 - expected_basis, 0)
        assert final_buy["capital_gains_taxable_gain"] == pytest.approx(expected_gain, abs=0.02)
        assert final_buy["capital_gains_tax"] == pytest.approx(expected_gain * 0.30, abs=0.02)
        assert final_buy["capital_gains_tax_year"] == 2025
        assert "§23 EStG" in final_buy["capital_gains_tax_source"]

    def test_long_hold_no_tax(self, re_engine):
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(type="annuity", annual_rate=0.03, term_years=30, down_payment_pct=0.20),
            closing_costs=ClosingCosts(transfer_tax_pct=0.03, notary_pct=0.01, broker_pct=0.0),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.001, insurance_annual=300, maintenance_pct=0.005, hoa_monthly=100
            ),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.30,
                holding_period_exempt_years=10,
                selling_cost_pct=0.02,
                depreciation_claimed_annual=10_000,
            ),
            monthly_rent=1500,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.03,
            holding_years=15,
            initial_wealth=600_000,
            monthly_savings=2000,
            country="de",
            usage="investment",
        )
        result = re_engine.run(cfg)
        final_buy = result["buy_path"][-1]
        assert final_buy["capital_gains_tax"] == pytest.approx(0.0)
        assert final_buy["capital_gains_exemption"] == "holding_period_over_10_years"

    def test_german_owner_occupied_sale_is_exempt_inside_ten_years(self, re_engine):
        cfg = RealEstateConfig(
            property_price=100_000,
            mortgage=MortgageConfig(down_payment_pct=1.0, annual_rate=0.0, term_years=1),
            closing_costs=ClosingCosts(transfer_tax_pct=0.06, notary_pct=0.015, broker_pct=0.0),
            ongoing=OngoingCosts(property_tax_annual_pct=0, insurance_annual=0, maintenance_pct=0, hoa_monthly=0),
            tax_on_sale=TaxOnSale(capital_gains_pct=0, holding_period_exempt_years=10, selling_cost_pct=0),
            inflation_rate=0.10,
            holding_years=1,
            initial_wealth=200_000,
            country="de",
            usage="primary",
        )

        final_buy = re_engine.run(cfg)["buy_path"][-1]

        assert final_buy["capital_gains_tax"] == 0
        assert final_buy["capital_gains_exemption"] == "owner_occupied"

    def test_selling_costs_applied(self, re_engine, default_re_config):
        result = re_engine.run(default_re_config)
        final_buy = result["buy_path"][-1]
        assert "selling_costs" in final_buy
        assert final_buy["selling_costs"] > 0
        assert final_buy["total_net_worth_after_sale"] < final_buy["total_net_worth"]

    def test_brazil_progressive_tax_uses_net_proceeds_and_acquisition_basis(self, re_engine):
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(type="sac", annual_rate=0.10, term_years=30, down_payment_pct=0.20),
            closing_costs=ClosingCosts(transfer_tax_pct=0.03, notary_pct=0.01, broker_pct=0.06),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.01, insurance_annual=0, maintenance_pct=0.005, hoa_monthly=0
            ),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.0,
                holding_period_exempt_years=0,
                selling_cost_pct=0.02,
                br_exemption="none",
            ),
            monthly_rent=2000,
            rent_growth_annual_pct=0.04,
            investment_return_annual=0.07,
            inflation_rate=0.04,
            holding_years=20,
            initial_wealth=600_000,
            monthly_savings=2000,
            country="br",
            analysis_currency="BRL",
            brl_to_analysis_rate=1.0,
        )
        result = re_engine.run(cfg)
        final_buy = result["buy_path"][-1]
        expected_basis = 500_000 * 1.10
        expected_gain = max(final_buy["property_value"] * 0.98 - expected_basis, 0) / 1.0035**241
        assert final_buy["capital_gains_taxable_gain"] == pytest.approx(expected_gain, abs=0.02)
        assert final_buy["capital_gains_tax"] == pytest.approx(expected_gain * 0.15, abs=0.02)

    def test_brazil_progressive_brackets_and_exemptions(self, re_engine):
        cfg = RealEstateConfig(
            property_price=100_000,
            closing_costs=ClosingCosts(0, 0, 0),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0,
                holding_period_exempt_years=0,
                selling_cost_pct=0,
                br_exemption="none",
            ),
            country="br",
            analysis_currency="BRL",
            brl_to_analysis_rate=1.0,
        )
        reduction = 1.0035**13
        taxable = re_engine._sale_tax(cfg, 100_000 + 20_000_000 * reduction, 100_000, 12)
        assert taxable["taxable_gain"] == pytest.approx(20_000_000)
        assert taxable["tax"] == pytest.approx(5_000_000 * 0.15 + 5_000_000 * 0.175 + 10_000_000 * 0.20)

        cfg.tax_on_sale.br_exemption = "unique_property"
        unique = re_engine._sale_tax(cfg, 440_000, 100_000, 12)
        assert unique["tax"] == 0
        assert unique["exemption"] == "unique_property_up_to_440000"

        cfg.tax_on_sale.br_exemption = "residential_reinvestment"
        cfg.tax_on_sale.br_reinvestment_pct = 0.75
        reinvested = re_engine._sale_tax(cfg, 500_000, 100_000, 12)
        assert reinvested["taxable_gain"] == pytest.approx(100_000 / reduction)
        assert reinvested["tax"] == pytest.approx(15_000 / reduction)

    def test_brazil_thresholds_convert_from_brl_into_analysis_currency(self, re_engine):
        cfg = RealEstateConfig(
            property_price=100_000,
            closing_costs=ClosingCosts(0, 0, 0),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0,
                holding_period_exempt_years=0,
                selling_cost_pct=0,
                br_exemption="none",
            ),
            country="br",
            analysis_currency="EUR",
            brl_to_analysis_rate=0.20,
        )

        taxable = re_engine._sale_tax(cfg, 100_000 + 4_000_000 * 1.0035**13, 100_000, 12)
        assert taxable["taxable_gain"] == pytest.approx(4_000_000)
        assert taxable["tax"] == pytest.approx(1_000_000 * 0.15 + 1_000_000 * 0.175 + 2_000_000 * 0.20)
        assert taxable["policy_currency"] == "BRL"
        assert taxable["policy_to_analysis_rate"] == 0.20

        cfg.tax_on_sale.br_exemption = "unique_property"
        eligible = re_engine._sale_tax(cfg, 88_000, 50_000, 12)
        ineligible = re_engine._sale_tax(cfg, 88_000.01, 50_000, 12)
        assert eligible["tax"] == 0
        assert eligible["exemption"] == "unique_property_up_to_440000"
        assert ineligible["tax"] > 0
        assert ineligible["exemption"] is None

    def test_main_result_carries_currency_schema_and_terminal_tax_trace(self, re_engine):
        cfg = RealEstateConfig(
            property_price=100_000,
            mortgage=MortgageConfig(type="sac", annual_rate=0.0, term_years=1, down_payment_pct=1.0),
            closing_costs=ClosingCosts(0, 0, 0),
            ongoing=OngoingCosts(0, 0, 0, 0),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0,
                holding_period_exempt_years=0,
                selling_cost_pct=0,
            ),
            monthly_rent=0,
            investment_return_annual=0,
            inflation_rate=0,
            holding_years=1,
            initial_wealth=100_000,
            monthly_savings=0,
            country="br",
            analysis_currency="EUR",
            brl_to_analysis_rate=0.20,
        )

        result = re_engine.run(cfg)
        final_buy = result["buy_path"][-1]

        assert result["schema_version"] == 1
        assert result["analysis_currency"] == "EUR"
        assert final_buy["capital_gains_tax_policy_currency"] == "BRL"
        assert final_buy["capital_gains_tax_policy_to_analysis_rate"] == 0.20


class TestSensitivity:
    def test_result_is_27_entries(self, default_re_config, re_engine):
        result = re_engine.run(default_re_config)
        assert len(result["sensitivity"]) == 27

    def test_center_cell_matches_base_case(self, default_re_config, re_engine):
        result = re_engine.run(default_re_config)
        base_be = result["breakeven_month"]

        center = [
            s
            for s in result["sensitivity"]
            if s["appreciation_delta"] == 0.0
            and s["mortgage_rate_delta"] == 0.0
            and s["investment_return_delta"] == 0.0
        ]
        assert len(center) == 1
        assert center[0]["breakeven_month"] == base_be


class TestPriceSweep:
    def _make_sweep_cfg(self):
        from server.features.retirement.realestate import SweepConfig

        return SweepConfig(monthly_expenses=3000, fi_multiple=25, price_steps=20, max_months=600)

    def test_prices_sorted_ascending(self, default_re_config, re_engine):
        sweep = self._make_sweep_cfg()
        result = re_engine.price_sweep(default_re_config, sweep)
        prices = result["prices"]
        assert prices == sorted(prices)

    def test_rent_fi_month_consistent(self, default_re_config, re_engine):
        sweep1 = self._make_sweep_cfg()
        sweep2 = self._make_sweep_cfg()
        sweep2.price_steps = 10
        r1 = re_engine.price_sweep(default_re_config, sweep1)
        r2 = re_engine.price_sweep(default_re_config, sweep2)
        assert r1["rent_fi_month"] == r2["rent_fi_month"]

    def test_sweet_spot_is_first_positive_price_minimum_when_renting_never_reaches_fi(self, re_engine):
        cfg = RealEstateConfig(
            property_price=100.0,
            mortgage=MortgageConfig(type="annuity", annual_rate=0.0, term_years=1, down_payment_pct=1.0),
            closing_costs=ClosingCosts(0.0, 0.0, 0.0),
            ongoing=OngoingCosts(0.0, 0.0, 0.0, 0.0),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.0,
                holding_period_exempt_years=10,
                selling_cost_pct=0.0,
            ),
            monthly_rent=0.0,
            rent_growth_annual_pct=0.0,
            investment_return_annual=0.0,
            inflation_rate=0.0,
            appreciation_mode="fixed",
            fixed_appreciation_rate=0.12,
            holding_years=1,
            initial_wealth=100.0,
            monthly_savings=0.0,
            country="de",
            analysis_currency="EUR",
            usage="primary",
        )
        sweep = SweepConfig(
            monthly_expenses=10.0,
            fi_multiple=1.0,
            max_price=100.0,
            price_steps=2,
            max_months=120,
        )

        result = re_engine.price_sweep(cfg, sweep)

        assert result["rent_fi_month"] is None
        for scenario in ("cash", "annuity", "sac", "german_annuitat"):
            assert result["scenarios"][scenario] == [None, 20]
            assert result["sweet_spots"][scenario] == {"price": 100, "fi_month": 20}

    def test_price_grid_includes_positive_max_when_max_price_smaller_than_steps(self, default_re_config, re_engine):
        sweep = SweepConfig(monthly_expenses=3000, fi_multiple=25, max_price=1, price_steps=20, max_months=120)

        result = re_engine.price_sweep(default_re_config, sweep)

        assert result["prices"] == [0, 1]


class TestGermanMortgageRestschuld:
    def test_restschuld_refinanced_to_zero(self, re_engine):
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(
                type="german_annuitat",
                annual_rate=0.035,
                term_years=15,
                down_payment_pct=0.20,
                initial_tilgung_pct=0.02,
            ),
            closing_costs=ClosingCosts(transfer_tax_pct=0.06, notary_pct=0.015, broker_pct=0.0357),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.002, insurance_annual=600, maintenance_pct=0.01, hoa_monthly=250
            ),
            tax_on_sale=TaxOnSale(),
            monthly_rent=1500,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.02,
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=2000,
        )
        result = re_engine.run(cfg)
        buy_path = result["buy_path"]

        final_balance = buy_path[-1]["mortgage_balance"]
        assert final_balance == pytest.approx(0.0, abs=1.0)

    def test_restschuld_payments_continue(self, re_engine):
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(
                type="german_annuitat",
                annual_rate=0.035,
                term_years=15,
                down_payment_pct=0.20,
                initial_tilgung_pct=0.02,
            ),
            closing_costs=ClosingCosts(transfer_tax_pct=0.06, notary_pct=0.015, broker_pct=0.0357),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.002, insurance_annual=600, maintenance_pct=0.01, hoa_monthly=250
            ),
            tax_on_sale=TaxOnSale(),
            monthly_rent=1500,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.02,
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=2000,
        )
        result = re_engine.run(cfg)
        cashflows = result["monthly_cashflows"]

        month_181 = cashflows[180]
        assert month_181["mortgage_payment"] > 0

    def test_no_restschuld_when_fully_amortized(self, re_engine):
        cfg = RealEstateConfig(
            property_price=200_000,
            mortgage=MortgageConfig(
                type="german_annuitat",
                annual_rate=0.035,
                term_years=30,
                down_payment_pct=0.20,
                initial_tilgung_pct=0.04,
            ),
            closing_costs=ClosingCosts(transfer_tax_pct=0.03, notary_pct=0.01, broker_pct=0.0),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.001, insurance_annual=300, maintenance_pct=0.005, hoa_monthly=100
            ),
            tax_on_sale=TaxOnSale(),
            monthly_rent=1000,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.02,
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=2000,
        )
        result = re_engine.run(cfg)
        schedule_summary = result["mortgage_schedule_summary"]

        assert schedule_summary["payoff_month"] < 360

    def test_holding_equals_term_no_refinancing(self, re_engine):
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(
                type="german_annuitat",
                annual_rate=0.035,
                term_years=15,
                down_payment_pct=0.20,
                initial_tilgung_pct=0.02,
            ),
            closing_costs=ClosingCosts(transfer_tax_pct=0.06, notary_pct=0.015, broker_pct=0.0357),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.002, insurance_annual=600, maintenance_pct=0.01, hoa_monthly=250
            ),
            tax_on_sale=TaxOnSale(),
            monthly_rent=1500,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.02,
            holding_years=15,
            initial_wealth=600_000,
            monthly_savings=2000,
        )
        result = re_engine.run(cfg)
        schedule_summary = result["mortgage_schedule_summary"]

        assert schedule_summary["payoff_month"] == 180


class TestGermanSweepRestschuld:
    def test_german_sweep_not_unrealistically_better_than_annuity(self, re_engine):
        from server.features.retirement.realestate import SweepConfig

        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(
                type="german_annuitat",
                annual_rate=0.035,
                term_years=15,
                down_payment_pct=0.20,
                initial_tilgung_pct=0.02,
                sondertilgung_annual=0.0,
            ),
            closing_costs=ClosingCosts(transfer_tax_pct=0.06, notary_pct=0.015, broker_pct=0.0357),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.002, insurance_annual=600, maintenance_pct=0.01, hoa_monthly=250
            ),
            tax_on_sale=TaxOnSale(),
            monthly_rent=1500,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.02,
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=2000,
        )
        sweep = SweepConfig(monthly_expenses=3000, fi_multiple=25, price_steps=20, max_months=600)
        result = re_engine.price_sweep(cfg, sweep)

        german_vals = result["scenarios"]["german_annuitat"]
        annuity_vals = result["scenarios"]["annuity"]

        for i, price in enumerate(result["prices"]):
            g = german_vals[i]
            a = annuity_vals[i]
            if g is not None and a is not None and 200_000 <= price <= 600_000:
                assert a - g < 60, (
                    f"At price={price}: annuity FI={a}, german FI={g}, "
                    f"gap={a - g} months — German is unrealistically better "
                    f"(likely missing Restschuld refinancing)"
                )


class TestInvestmentReturnConversion:
    def test_compound_conversion_is_exact(self):
        from server.features.retirement.realestate import _annual_to_monthly

        annual_rate = 0.07
        monthly = _annual_to_monthly(annual_rate)
        effective_annual = (1 + monthly) ** 12 - 1
        assert effective_annual == pytest.approx(annual_rate, rel=1e-10)

    def test_both_paths_use_compound_conversion(self, re_engine):
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(type="annuity", annual_rate=0.035, term_years=30, down_payment_pct=0.20),
            closing_costs=ClosingCosts(transfer_tax_pct=0.03, notary_pct=0.01, broker_pct=0.0),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.001, insurance_annual=300, maintenance_pct=0.005, hoa_monthly=100
            ),
            tax_on_sale=TaxOnSale(),
            monthly_rent=1500,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.02,
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=2000,
        )
        result = re_engine.run(cfg)

        inv_r = (1 + 0.07) ** (1 / 12) - 1
        portfolio = 600_000.0
        for _t in range(1, 361):
            portfolio *= 1 + inv_r
            portfolio += 2000

        assert result["rent_path"][-1]["total_net_worth"] == pytest.approx(portfolio, rel=1e-4)


class TestInvestmentPropertyMode:
    def _cfg(self, **overrides) -> RealEstateConfig:
        base = dict(
            property_price=300_000.0,
            mortgage=MortgageConfig(
                type="annuity",
                annual_rate=0.04,
                term_years=30,
                down_payment_pct=0.20,
            ),
            closing_costs=ClosingCosts(
                transfer_tax_pct=0.06,
                notary_pct=0.015,
                broker_pct=0.0357,
            ),
            ongoing=OngoingCosts(
                property_tax_annual_pct=0.001,
                insurance_annual=600.0,
                maintenance_pct=0.005,
                hoa_monthly=100.0,
            ),
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.30,
                holding_period_exempt_years=10,
                mortgage_interest_deductible=False,
                selling_cost_pct=0.02,
                depreciation_claimed_annual=0.0,
            ),
            monthly_rent=2000.0,
            rent_growth_annual_pct=0.02,
            investment_return_annual=0.07,
            inflation_rate=0.02,
            appreciation_mode="inflation",
            holding_years=20,
            initial_wealth=200_000.0,
            monthly_savings=2000.0,
            country="de",
            usage="investment",
            vacancy_rate=0.05,
            property_mgmt_pct=0.0,
        )
        base.update(overrides)
        return RealEstateConfig(**base)

    def test_high_rent_beats_invest(self, re_engine):
        cfg = self._cfg(monthly_rent=4000.0)
        result = re_engine.run(cfg)
        buy_terminal = result["buy_path"][-1]["total_net_worth_after_sale"]
        invest_terminal = result["rent_path"][-1]["total_net_worth"]
        assert buy_terminal > invest_terminal

    def test_low_rent_loses_to_invest(self, re_engine):
        cfg = self._cfg(monthly_rent=500.0)
        result = re_engine.run(cfg)
        buy_terminal = result["buy_path"][-1]["total_net_worth_after_sale"]
        invest_terminal = result["rent_path"][-1]["total_net_worth"]
        assert buy_terminal < invest_terminal

    def test_vacancy_reduces_buy_wealth(self, re_engine):
        low_vacancy = re_engine.run(self._cfg(vacancy_rate=0.0))
        high_vacancy = re_engine.run(self._cfg(vacancy_rate=0.30))
        assert (
            low_vacancy["buy_path"][-1]["total_net_worth_after_sale"]
            > high_vacancy["buy_path"][-1]["total_net_worth_after_sale"]
        )

    def test_management_fee_reduces_buy_wealth(self, re_engine):
        no_mgmt = re_engine.run(self._cfg(property_mgmt_pct=0.0))
        with_mgmt = re_engine.run(self._cfg(property_mgmt_pct=0.10))
        assert (
            no_mgmt["buy_path"][-1]["total_net_worth_after_sale"]
            > with_mgmt["buy_path"][-1]["total_net_worth_after_sale"]
        )

    def test_invest_path_has_no_housing_cost(self, re_engine):
        a = re_engine.run(self._cfg(monthly_rent=500.0))
        b = re_engine.run(self._cfg(monthly_rent=5000.0))
        assert a["rent_path"][-1]["total_net_worth"] == pytest.approx(b["rent_path"][-1]["total_net_worth"], rel=1e-9)

    def test_primary_mode_unchanged(self, re_engine, default_re_config):
        assert default_re_config.usage == "primary"
        result = re_engine.run(default_re_config)
        assert len(result["buy_path"]) == default_re_config.holding_years * 12 + 1
        assert len(result["rent_path"]) == default_re_config.holding_years * 12 + 1

    def test_rental_income_tax_reduces_buy_wealth(self, re_engine):
        no_tax = re_engine.run(self._cfg(monthly_rent=2000.0))
        with_tax = re_engine.run(
            self._cfg(
                monthly_rent=2000.0,
                rental_income_tax=RentalIncomeTax(annual_rate=0.30, deductible_expenses_pct=0.0),
            )
        )
        nt_terminal = no_tax["buy_path"][-1]["total_net_worth_after_sale"]
        wt_terminal = with_tax["buy_path"][-1]["total_net_worth_after_sale"]
        assert wt_terminal < nt_terminal, (
            f"30% rental tax must reduce buy terminal wealth ({wt_terminal:.0f} vs {nt_terminal:.0f})"
        )

    def test_rental_tax_zero_is_no_op(self, re_engine):
        a = re_engine.run(self._cfg(monthly_rent=2000.0))
        b = re_engine.run(
            self._cfg(
                monthly_rent=2000.0,
                rental_income_tax=RentalIncomeTax(annual_rate=0.0),
            )
        )
        c = re_engine.run(
            self._cfg(
                monthly_rent=2000.0,
                rental_income_tax=RentalIncomeTax(annual_rate=0.45, deductible_expenses_pct=1.0),
            )
        )
        assert a["buy_path"][-1]["total_net_worth_after_sale"] == pytest.approx(
            b["buy_path"][-1]["total_net_worth_after_sale"], rel=1e-9
        )
        assert a["buy_path"][-1]["total_net_worth_after_sale"] == pytest.approx(
            c["buy_path"][-1]["total_net_worth_after_sale"], rel=1e-9
        )

    def test_rental_tax_deductible_softens_impact(self, re_engine):
        no_deduct = re_engine.run(
            self._cfg(
                monthly_rent=2000.0,
                rental_income_tax=RentalIncomeTax(annual_rate=0.30, deductible_expenses_pct=0.0),
            )
        )
        with_deduct = re_engine.run(
            self._cfg(
                monthly_rent=2000.0,
                rental_income_tax=RentalIncomeTax(annual_rate=0.30, deductible_expenses_pct=0.50),
            )
        )
        nd = no_deduct["buy_path"][-1]["total_net_worth_after_sale"]
        wd = with_deduct["buy_path"][-1]["total_net_worth_after_sale"]
        assert wd > nd, "50% deductible should preserve more wealth than 0%"

    def test_investment_cashflows_have_rental_columns(self, re_engine):
        cfg = self._cfg(
            monthly_rent=2000.0,
            rental_income_tax=RentalIncomeTax(annual_rate=0.30, deductible_expenses_pct=0.20),
        )
        result = re_engine.run(cfg)
        first = result["monthly_cashflows"][0]
        for k in [
            "gross_rent",
            "effective_rent",
            "mgmt_fee",
            "taxable_rent",
            "rental_income_tax",
            "net_rent",
            "net_property_cf",
        ]:
            assert k in first, f"investment cashflow missing key: {k}"
        assert first["effective_rent"] < first["gross_rent"]

    def test_primary_cashflows_lack_rental_columns(self, re_engine, default_re_config):
        result = re_engine.run(default_re_config)
        first = result["monthly_cashflows"][0]
        for k in ["gross_rent", "net_property_cf", "rental_income_tax"]:
            assert k not in first, f"primary cashflow should not include {k}"

    def test_investment_summary_emits_rental_aggregates(self, re_engine):
        cfg = self._cfg(
            monthly_rent=2000.0,
            rental_income_tax=RentalIncomeTax(annual_rate=0.30, deductible_expenses_pct=0.20),
        )
        s = re_engine.run(cfg)["summary"]
        assert s["usage"] == "investment"
        assert s["total_cost_rent"] is None
        assert s["total_rental_income_gross"] is not None
        assert s["total_rental_income_net"] is not None
        assert s["total_rental_income_tax"] is not None
        assert s["total_rental_income_tax"] > 0
        assert s["total_rental_income_net"] < s["total_rental_income_gross"]

    def test_summary_mortgage_interest_is_holding_period_only(self, re_engine):
        cfg = self._cfg(holding_years=10)
        result = re_engine.run(cfg)
        expected = sum(mp.interest for mp in re_engine._compute_mortgage_schedule(cfg) if mp.month <= 120)

        assert result["summary"]["mortgage_interest_total"] == pytest.approx(expected, abs=0.01)
        assert result["mortgage_schedule_summary"]["total_interest_paid"] > result["summary"]["mortgage_interest_total"]

    def test_summary_rent_loop_observes_cancellation(self, re_engine, default_re_config):
        calls = 0

        def cancel():
            nonlocal calls
            calls += 1
            raise RuntimeError("cancelled")

        with pytest.raises(RuntimeError, match="cancelled"):
            re_engine._compute_summary(
                default_re_config,
                [],
                [],
                None,
                [],
                cancel_check=cancel,
            )

        assert calls == 1

    def test_investment_price_sweep_credits_rental_income(self, re_engine):
        cfg = self._cfg(
            initial_wealth=150_000.0,
            monthly_savings=0.0,
            monthly_rent=8_000.0,
            vacancy_rate=0.0,
            property_mgmt_pct=0.0,
            rental_income_tax=RentalIncomeTax(annual_rate=0.0),
        )
        sweep = SweepConfig(
            monthly_expenses=2_000.0, fi_multiple=10.0, max_price=100_000.0, price_steps=10, max_months=120
        )

        high_rent = re_engine.price_sweep(cfg, sweep)
        low_rent = re_engine.price_sweep(
            self._cfg(initial_wealth=150_000.0, monthly_savings=0.0, monthly_rent=0.0), sweep
        )
        high_cash = [fi for fi in high_rent["scenarios"]["cash"][1:] if fi is not None]
        low_cash = [fi for fi in low_rent["scenarios"]["cash"][1:] if fi is not None]

        assert high_rent["rent_fi_month"] == low_rent["rent_fi_month"]
        assert high_cash
        assert not low_cash or min(high_cash) < min(low_cash)

    def test_price_sweep_affordability_uses_cents_for_cash_and_every_mortgage(self, re_engine):
        sweep = SweepConfig(
            monthly_expenses=0.0,
            fi_multiple=1.0,
            max_price=100.0,
            price_steps=2,
            max_months=120,
        )
        cash_accepted = re_engine.price_sweep(
            self._cfg(
                initial_wealth=120.0,
                monthly_savings=0.0,
                monthly_rent=0.0,
                closing_costs=ClosingCosts(transfer_tax_pct=0.20004, notary_pct=0.0, broker_pct=0.0),
            ),
            sweep,
        )
        assert cash_accepted["scenarios"]["cash"][-1] == 0

        cash_rejected = re_engine.price_sweep(
            self._cfg(
                initial_wealth=120.0,
                monthly_savings=0.0,
                monthly_rent=0.0,
                closing_costs=ClosingCosts(transfer_tax_pct=0.2001, notary_pct=0.0, broker_pct=0.0),
            ),
            sweep,
        )
        assert cash_rejected["scenarios"]["cash"][-1] is None

        mortgaged_accepted = re_engine.price_sweep(
            self._cfg(
                initial_wealth=30.0,
                monthly_savings=0.0,
                monthly_rent=0.0,
                mortgage=MortgageConfig(down_payment_pct=0.1),
                closing_costs=ClosingCosts(transfer_tax_pct=0.20004, notary_pct=0.0, broker_pct=0.0),
            ),
            sweep,
        )
        mortgaged_rejected = re_engine.price_sweep(
            self._cfg(
                initial_wealth=30.0,
                monthly_savings=0.0,
                monthly_rent=0.0,
                mortgage=MortgageConfig(down_payment_pct=0.1),
                closing_costs=ClosingCosts(transfer_tax_pct=0.2001, notary_pct=0.0, broker_pct=0.0),
            ),
            sweep,
        )
        for financing_method in ["annuity", "sac", "german_annuitat"]:
            assert mortgaged_accepted["scenarios"][financing_method][-1] == 0
            assert mortgaged_rejected["scenarios"][financing_method][-1] is None

    def test_price_sweep_affordability_uses_rounded_executable_grid_price(self, re_engine):
        sweep = SweepConfig(
            monthly_expenses=0.0,
            fi_multiple=1.0,
            max_price=1_170_019.5,
            price_steps=40,
            max_months=120,
        )
        base = dict(
            monthly_savings=0.0,
            monthly_rent=0.0,
            mortgage=MortgageConfig(down_payment_pct=1.0),
            closing_costs=ClosingCosts(transfer_tax_pct=0.0, notary_pct=0.0, broker_pct=0.0),
        )

        accepted = re_engine.price_sweep(self._cfg(initial_wealth=30_000.4, **base), sweep)
        rejected = re_engine.price_sweep(self._cfg(initial_wealth=29_999.99, **base), sweep)

        assert accepted["prices"][1] == 30_000
        for financing_method in ["cash", "annuity", "sac", "german_annuitat"]:
            assert accepted["scenarios"][financing_method][1] == 0
            assert rejected["scenarios"][financing_method][1] is None

    def test_german_investment_sweep_scales_depreciation_with_candidate_price(self, re_engine):
        common = dict(
            initial_wealth=100_000.0,
            monthly_savings=0.0,
            monthly_rent=0.0,
            investment_return_annual=0.0,
            inflation_rate=0.0,
            fixed_appreciation_rate=0.10,
            appreciation_mode="fixed",
            mortgage=MortgageConfig(down_payment_pct=1.0, annual_rate=0.0, term_years=1),
            closing_costs=ClosingCosts(0.0, 0.0, 0.0),
            ongoing=OngoingCosts(0.0, 0.0, 0.0, 0.0),
        )
        reference = self._cfg(
            **common,
            property_price=500_000.0,
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.50,
                holding_period_exempt_years=10,
                selling_cost_pct=0.0,
                depreciation_claimed_annual=10_000.0,
            ),
        )
        equivalent = self._cfg(
            **common,
            property_price=100_000.0,
            tax_on_sale=TaxOnSale(
                capital_gains_pct=0.50,
                holding_period_exempt_years=10,
                selling_cost_pct=0.0,
                depreciation_claimed_annual=2_000.0,
            ),
        )
        sweep = SweepConfig(
            monthly_expenses=103_000.0 / 12.0,
            fi_multiple=1.0,
            max_price=100_000.0,
            price_steps=2,
            max_months=12,
        )

        reference_result = re_engine.price_sweep(reference, sweep)
        equivalent_result = re_engine.price_sweep(equivalent, sweep)

        assert reference_result["scenarios"] == equivalent_result["scenarios"]
        assert reference_result["scenarios"]["cash"][1] is not None

    def test_primary_summary_keeps_rent_field(self, re_engine, default_re_config):
        s = re_engine.run(default_re_config)["summary"]
        assert s["usage"] == "primary"
        assert s["total_cost_rent"] is not None
        assert s["total_cost_rent"] > 0
        assert s["total_rental_income_gross"] is None

    def test_investment_sensitivity_includes_rental_axis(self, re_engine):
        cfg = self._cfg(monthly_rent=2000.0)
        result = re_engine.run(cfg)
        sens = result["sensitivity"]
        assert len(sens) == 27
        for entry in sens:
            assert "vacancy_delta" in entry
            assert "mgmt_delta" in entry
        assert {e["vacancy_delta"] for e in sens} == {-0.05, 0.0, 0.05}

    def test_investment_sensitivity_emits_applied_deltas(self, re_engine):
        cfg = self._cfg(monthly_rent=2000.0, property_mgmt_pct=0.0)
        result = re_engine.run(cfg)
        sens = result["sensitivity"]
        for entry in sens:
            assert "mortgage_rate_delta_applied" in entry
            assert "vacancy_delta_applied" in entry
            assert "mgmt_delta_applied" in entry
            if entry["mgmt_delta"] == -0.05:
                assert entry["mgmt_delta_applied"] == 0.0

    def test_investment_sensitivity_applied_deltas_match_javascript_to_fixed(self, re_engine):
        cfg = self._cfg(
            monthly_rent=2000.0,
            vacancy_rate=0.03125,
            property_mgmt_pct=0.03125,
        )

        negative = [entry for entry in re_engine.run(cfg)["sensitivity"] if entry["vacancy_delta"] == -0.05]

        assert negative
        assert {entry["vacancy_delta_applied"] for entry in negative} == {-0.0313}
        assert {entry["mgmt_delta_applied"] for entry in negative} == {-0.0313}

        upper_cfg = self._cfg(
            monthly_rent=2000.0,
            vacancy_rate=0.96875,
            property_mgmt_pct=0.26875,
        )
        positive = [entry for entry in re_engine.run(upper_cfg)["sensitivity"] if entry["vacancy_delta"] == 0.05]

        assert positive
        assert {entry["vacancy_delta_applied"] for entry in positive} == {0.0313}

    def test_sensitivity_reports_clamped_mortgage_delta(self, re_engine):
        cfg = self._cfg(monthly_rent=2000.0)
        cfg.mortgage.annual_rate = 0.002

        sens = re_engine.run(cfg)["sensitivity"]

        negative = [entry for entry in sens if entry["mortgage_rate_delta"] == -0.01]
        assert negative
        assert {entry["mortgage_rate_delta_applied"] for entry in negative} == {-0.002}

    def test_high_vacancy_stress_accepted(self, re_engine):
        cfg = self._cfg(monthly_rent=2000.0, vacancy_rate=0.90)
        result = re_engine.run(cfg)
        assert result["summary"]["total_rental_income_gross"] > 0
        assert result["summary"]["total_rental_income_net"] >= 0

    def test_primary_sensitivity_lacks_rental_axis(self, re_engine, default_re_config):
        result = re_engine.run(default_re_config)
        sens = result["sensitivity"]
        for entry in sens:
            assert "vacancy_delta" not in entry, "primary-mode sensitivity should not emit vacancy_delta"
