from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Literal

import requests

_MONEY_CENT = Decimal("0.01")
_FOUR_DECIMAL_PLACES = Decimal("0.0001")


def positive_money_minor_units(value: float) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError("money value must be a non-negative finite number")
    try:
        rounded = Decimal.from_float(float(value)).quantize(_MONEY_CENT, rounding=ROUND_HALF_UP)
    except InvalidOperation as exc:
        raise ValueError("money value cannot be represented in minor units") from exc
    return int(rounded * 100)


def positive_money_exceeds(left: float, right: float) -> bool:
    return positive_money_minor_units(left) > positive_money_minor_units(right)


def positive_money_remainder(available: float, spent: float) -> float:
    available_minor_units = positive_money_minor_units(available)
    spent_minor_units = positive_money_minor_units(spent)
    if spent_minor_units > available_minor_units:
        raise ValueError("spent money must not exceed available money")
    return (available_minor_units - spent_minor_units) / 100.0


def round_to_four_decimals_like_javascript(value: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("fixed-decimal value must be finite")
    try:
        rounded_magnitude = Decimal.from_float(abs(float(value))).quantize(
            _FOUR_DECIMAL_PLACES,
            rounding=ROUND_HALF_UP,
        )
    except InvalidOperation as exc:
        raise ValueError("fixed-decimal value cannot be represented") from exc
    rounded = float(rounded_magnitude)
    return -rounded if math.copysign(1.0, float(value)) < 0 else rounded


def real_estate_upfront_cash(
    property_price: float,
    down_payment_pct: float,
    closing_costs: ClosingCosts,
) -> float:
    upfront_pct = down_payment_pct + closing_costs.transfer_tax_pct
    upfront_pct += closing_costs.notary_pct
    upfront_pct += closing_costs.broker_pct
    return property_price * upfront_pct


def real_estate_price_grid(max_price: float, price_steps: int) -> list[int]:
    if not isinstance(max_price, (int, float)) or isinstance(max_price, bool) or not math.isfinite(max_price):
        raise ValueError("max_price must be a finite number")
    if max_price < 0:
        raise ValueError("max_price must be non-negative")
    if type(price_steps) is not int or price_steps < 2:
        raise ValueError("price_steps must be an integer of at least 2")

    prices = [int(round(max_price * index / (price_steps - 1))) for index in range(price_steps)]
    prices[0] = 0
    prices[-1] = int(round(max_price))
    return sorted(set(prices))


def _annual_to_monthly(annual_rate: float) -> float:
    return (1.0 + annual_rate) ** (1.0 / 12.0) - 1.0


def _annual_nominal_appreciation_rate(cfg: RealEstateConfig) -> float:
    """Fisher (1930), "The Theory of Interest": (1 + inflation) * (1 + real) - 1."""
    if cfg.appreciation_mode == "inflation":
        return cfg.inflation_rate
    return (1.0 + cfg.inflation_rate) * (1.0 + cfg.fixed_appreciation_rate) - 1.0


def _validate_currency_context(cfg: RealEstateConfig) -> None:
    currency = cfg.analysis_currency
    if (
        type(currency) is not str
        or len(currency) != 3
        or not currency.isascii()
        or not currency.isalpha()
        or not currency.isupper()
    ):
        raise ValueError("analysis_currency must be a 3-uppercase-letter currency code")

    rate = cfg.brl_to_analysis_rate
    if cfg.country == "br":
        if isinstance(rate, bool) or not isinstance(rate, (int, float)) or not math.isfinite(rate) or rate <= 0:
            raise ValueError("Brazilian analysis requires a positive finite brl_to_analysis_rate")
    elif cfg.country == "de":
        if rate is not None:
            raise ValueError("brl_to_analysis_rate must be null for German analysis")
    else:
        raise ValueError(f"unsupported property-sale tax country: {cfg.country}")


@dataclass
class MonthlyPayment:
    month: int
    payment: float
    interest: float
    principal: float
    balance: float


@dataclass
class MortgageConfig:
    type: Literal["annuity", "german_annuitat", "sac", "price"] = "annuity"
    annual_rate: float = 0.035
    term_years: int = 30
    down_payment_pct: float = 0.20
    initial_tilgung_pct: float = 0.02
    sondertilgung_annual: float = 0.0


@dataclass
class ClosingCosts:
    transfer_tax_pct: float = 0.06
    notary_pct: float = 0.015
    broker_pct: float = 0.0357

    @property
    def total_pct(self) -> float:
        return self.transfer_tax_pct + self.notary_pct + self.broker_pct


@dataclass
class OngoingCosts:
    property_tax_annual_pct: float = 0.002
    insurance_annual: float = 600.0
    maintenance_pct: float = 0.01
    hoa_monthly: float = 250.0


@dataclass
class TaxOnSale:
    capital_gains_pct: float = 0.0
    holding_period_exempt_years: int = 10
    mortgage_interest_deductible: bool = False
    selling_cost_pct: float = 0.02
    tax_year: int = 2025
    depreciation_claimed_annual: float | None = None
    br_exemption: Literal["none", "unique_property", "residential_reinvestment"] = "none"
    br_reinvestment_pct: float = 0.0


@dataclass
class RentalIncomeTax:
    annual_rate: float = 0.0
    deductible_expenses_pct: float = 0.0


@dataclass
class RentalPipeline:
    gross_rent: float
    effective_rent: float
    mgmt_fee: float
    taxable_rent: float
    income_tax: float
    net_rent: float


@dataclass
class RealEstateConfig:
    property_price: float = 500_000.0
    mortgage: MortgageConfig = field(default_factory=MortgageConfig)
    closing_costs: ClosingCosts = field(default_factory=ClosingCosts)
    ongoing: OngoingCosts = field(default_factory=OngoingCosts)
    tax_on_sale: TaxOnSale = field(default_factory=TaxOnSale)

    monthly_rent: float = 1500.0
    rent_growth_annual_pct: float = 0.02

    investment_return_annual: float = 0.07
    inflation_rate: float = 0.02

    appreciation_mode: Literal["inflation", "fixed"] = "inflation"
    fixed_appreciation_rate: float = 0.0

    holding_years: int = 30
    initial_wealth: float = 600_000.0
    monthly_savings: float = 1500.0

    country: str = "de"
    analysis_currency: str = "EUR"
    brl_to_analysis_rate: float | None = None

    usage: Literal["primary", "investment"] = "primary"
    vacancy_rate: float = 0.05
    property_mgmt_pct: float = 0.0
    rental_income_tax: RentalIncomeTax = field(default_factory=RentalIncomeTax)


@dataclass
class SweepConfig:
    monthly_expenses: float = 5000.0
    fi_multiple: float = 30.0
    max_price: float = 0.0
    price_steps: int = 40
    max_months: int = 600


def annuity_schedule(principal: float, annual_rate: float, term_years: int) -> list[MonthlyPayment]:
    if principal <= 0:
        return []
    n = term_years * 12
    r = annual_rate / 12

    if r <= 0:
        pmt = principal / n
        schedule = []
        balance = principal
        for t in range(1, n + 1):
            interest = 0.0
            princ = min(pmt, balance)
            payment = interest + princ
            balance -= princ
            balance = max(balance, 0.0)
            schedule.append(MonthlyPayment(t, payment, interest, princ, balance))
        return schedule

    pmt = (principal * r * (1 + r) ** n) / ((1 + r) ** n - 1)
    schedule = []
    balance = principal
    for t in range(1, n + 1):
        interest = balance * r
        princ = pmt - interest
        if princ >= balance:
            princ = balance
            payment = interest + princ
            balance = 0.0
            schedule.append(MonthlyPayment(t, payment, interest, princ, balance))
            break
        balance -= princ
        balance = max(balance, 0.0)
        schedule.append(MonthlyPayment(t, pmt, interest, princ, balance))
    return schedule


def german_annuitat_schedule(
    principal: float,
    annual_rate: float,
    initial_tilgung_pct: float,
    term_years: int,
    sondertilgung_annual: float = 0.0,
) -> list[MonthlyPayment]:
    if principal <= 0:
        return []

    annual_payment = principal * (annual_rate + initial_tilgung_pct)
    monthly_payment = annual_payment / 12.0
    r = annual_rate / 12.0

    schedule = []
    balance = principal
    n = term_years * 12

    for t in range(1, n + 1):
        if balance <= 0:
            break
        interest = balance * r
        princ = monthly_payment - interest

        if princ >= balance:
            princ = balance
            pmt = interest + princ
            balance = 0.0
            schedule.append(MonthlyPayment(t, pmt, interest, princ, balance))
            break

        balance -= princ
        schedule.append(MonthlyPayment(t, monthly_payment, interest, princ, balance))

        if sondertilgung_annual > 0 and t % 12 == 0 and balance > 0:
            extra = min(sondertilgung_annual, balance)
            balance -= extra
            schedule[-1] = MonthlyPayment(
                t,
                schedule[-1].payment + extra,
                schedule[-1].interest,
                schedule[-1].principal + extra,
                balance,
            )

    return schedule


def sac_schedule(principal: float, annual_rate: float, term_years: int) -> list[MonthlyPayment]:
    if principal <= 0:
        return []
    n = term_years * 12
    r = annual_rate / 12
    monthly_amort = principal / n

    schedule = []
    balance = principal
    for t in range(1, n + 1):
        interest = balance * r
        princ = min(monthly_amort, balance)
        pmt = princ + interest
        balance -= princ
        balance = max(balance, 0.0)
        schedule.append(MonthlyPayment(t, pmt, interest, princ, balance))
    return schedule


def price_schedule(principal: float, annual_rate: float, term_years: int) -> list[MonthlyPayment]:
    return annuity_schedule(principal, annual_rate, term_years)


COUNTRY_PRESETS: dict[str, dict] = {
    "de": {
        "mortgage": {
            "type": "german_annuitat",
            "annual_rate": 0.035,
            "term_years": 15,
            "down_payment_pct": 0.20,
            "initial_tilgung_pct": 0.02,
            "sondertilgung_annual": 0.0,
        },
        "closing_costs": {
            "transfer_tax_pct": 0.06,
            "notary_pct": 0.015,
            "broker_pct": 0.0357,
        },
        "ongoing": {
            "property_tax_annual_pct": 0.002,
            "insurance_annual": 600.0,
            "maintenance_pct": 0.01,
            "hoa_monthly": 250.0,
        },
        "tax_on_sale": {
            "capital_gains_pct": 0.0,
            "holding_period_exempt_years": 10,
            "mortgage_interest_deductible": False,
            "selling_cost_pct": 0.02,
            "tax_year": 2025,
            "depreciation_claimed_annual": None,
            "br_exemption": "none",
            "br_reinvestment_pct": 0.0,
        },
        "rent_growth_annual_pct": 0.02,
        "inflation_rate": 0.02,
    },
    "br": {
        "mortgage": {
            "type": "sac",
            "annual_rate": 0.10,
            "term_years": 30,
            "down_payment_pct": 0.20,
            "initial_tilgung_pct": 0.02,
            "sondertilgung_annual": 0.0,
        },
        "closing_costs": {
            "transfer_tax_pct": 0.03,
            "notary_pct": 0.01,
            "broker_pct": 0.0,
        },
        "ongoing": {
            "property_tax_annual_pct": 0.01,
            "insurance_annual": 300.0,
            "maintenance_pct": 0.01,
            "hoa_monthly": 400.0,
        },
        "tax_on_sale": {
            "capital_gains_pct": 0.0,
            "holding_period_exempt_years": 0,
            "mortgage_interest_deductible": False,
            "selling_cost_pct": 0.06,
            "tax_year": 2025,
            "depreciation_claimed_annual": None,
            "br_exemption": "none",
            "br_reinvestment_pct": 0.0,
        },
        "rent_growth_annual_pct": 0.04,
        "inflation_rate": 0.05,
    },
}


def fetch_mortgage_rate(country: str) -> float | None:
    try:
        if country == "br":
            url = "https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados/ultimos/1?formato=json"
            resp = requests.get(url, timeout=5)
            if resp.status_code == 200:
                data = resp.json()
                if data:
                    selic = float(data[0]["valor"]) / 100.0
                    return round(selic + 0.02, 4)
        elif country == "de":
            return None
    except Exception:
        pass
    return None


class RealEstateEngine:
    def run(self, cfg: RealEstateConfig, *, cancel_check: Callable[[], None] | None = None) -> dict:
        if cancel_check is not None:
            cancel_check()
        _validate_currency_context(cfg)
        schedule = self._compute_mortgage_schedule(cfg)
        if cancel_check is not None:
            cancel_check()
        buy_path, rent_path = self._compute_wealth_paths(cfg, schedule, cancel_check=cancel_check)
        cashflows = self._compute_monthly_cashflows(cfg, schedule, cancel_check=cancel_check)
        breakeven = self._find_breakeven(
            buy_path,
            rent_path,
            cfg,
            cancel_check=cancel_check,
        )
        sensitivity = self._compute_sensitivity(cfg, cancel_check=cancel_check)
        if cancel_check is not None:
            cancel_check()
        summary = self._compute_summary(
            cfg,
            buy_path,
            rent_path,
            breakeven,
            schedule,
            cancel_check=cancel_check,
        )
        mortgage_summary = self._mortgage_schedule_summary(cfg, schedule)

        return {
            "schema_version": 1,
            "analysis_currency": cfg.analysis_currency,
            "buy_path": buy_path,
            "rent_path": rent_path,
            "monthly_cashflows": cashflows,
            "breakeven_month": breakeven,
            "sensitivity": sensitivity,
            "summary": summary,
            "mortgage_schedule_summary": mortgage_summary,
        }

    def _compute_mortgage_schedule(self, cfg: RealEstateConfig) -> list[MonthlyPayment]:
        down = cfg.property_price * cfg.mortgage.down_payment_pct
        principal = cfg.property_price - down

        if cfg.mortgage.type == "german_annuitat":
            schedule = german_annuitat_schedule(
                principal,
                cfg.mortgage.annual_rate,
                cfg.mortgage.initial_tilgung_pct,
                cfg.mortgage.term_years,
                cfg.mortgage.sondertilgung_annual,
            )
            restschuld = schedule[-1].balance if schedule else 0.0
            if restschuld > 1.0 and cfg.holding_years > cfg.mortgage.term_years:
                remaining_years = cfg.holding_years - cfg.mortgage.term_years
                refi = annuity_schedule(restschuld, cfg.mortgage.annual_rate, remaining_years)
                offset = cfg.mortgage.term_years * 12
                for mp in refi:
                    schedule.append(
                        MonthlyPayment(
                            month=mp.month + offset,
                            payment=mp.payment,
                            interest=mp.interest,
                            principal=mp.principal,
                            balance=mp.balance,
                        )
                    )
            return schedule
        elif cfg.mortgage.type == "sac":
            return sac_schedule(principal, cfg.mortgage.annual_rate, cfg.mortgage.term_years)
        elif cfg.mortgage.type == "price":
            return price_schedule(principal, cfg.mortgage.annual_rate, cfg.mortgage.term_years)
        elif cfg.mortgage.type == "annuity":
            return annuity_schedule(principal, cfg.mortgage.annual_rate, cfg.mortgage.term_years)
        else:
            raise ValueError(f"Unknown mortgage type: {cfg.mortgage.type!r}")

    def _rental_pipeline(self, cfg: RealEstateConfig, month: int) -> RentalPipeline:
        gross_rent = cfg.monthly_rent * (1 + cfg.rent_growth_annual_pct) ** (month / 12.0)
        effective_rent = gross_rent * (1.0 - cfg.vacancy_rate)
        mgmt_fee = effective_rent * cfg.property_mgmt_pct
        rit = cfg.rental_income_tax
        taxable_rent = (effective_rent - mgmt_fee) * max(0.0, 1.0 - rit.deductible_expenses_pct)
        income_tax = taxable_rent * rit.annual_rate
        net_rent = effective_rent - mgmt_fee - income_tax
        return RentalPipeline(
            gross_rent=gross_rent,
            effective_rent=effective_rent,
            mgmt_fee=mgmt_fee,
            taxable_rent=taxable_rent,
            income_tax=income_tax,
            net_rent=net_rent,
        )

    @staticmethod
    def _progressive_brazil_tax(taxable_gain: float, brl_to_analysis_rate: float) -> float:
        """Lei 13.259/2016 capital-gain brackets, calendar year 2025."""
        if (
            isinstance(brl_to_analysis_rate, bool)
            or not isinstance(brl_to_analysis_rate, (int, float))
            or not math.isfinite(brl_to_analysis_rate)
            or brl_to_analysis_rate <= 0
        ):
            raise ValueError("brl_to_analysis_rate must be positive and finite")
        remaining = max(taxable_gain, 0.0)
        tax = 0.0
        for statutory_width_brl, tax_rate in (
            (5_000_000.0, 0.15),
            (5_000_000.0, 0.175),
            (20_000_000.0, 0.20),
        ):
            width_analysis = statutory_width_brl * brl_to_analysis_rate
            slice_amount = min(remaining, width_analysis)
            tax += slice_amount * tax_rate
            remaining -= slice_amount
            if remaining <= 0:
                return tax
        return tax + remaining * 0.225

    def _sale_tax(self, cfg: RealEstateConfig, property_value: float, purchase_price: float, month: int) -> dict:
        """Calendar year 2025: § 23 EStG, BMF EStH 2025 Anhang 26, Lei 13.259/2016, Lei 9.250/1995 art. 23, Lei 11.196/2005 art. 39 and art. 40 § 1 II, Receita Federal IRPF 2026."""
        _validate_currency_context(cfg)
        policy = cfg.tax_on_sale
        if policy.tax_year != 2025:
            raise ValueError(f"unsupported property-sale tax year: {policy.tax_year}")

        selling_costs = property_value * policy.selling_cost_pct
        net_proceeds = property_value - selling_costs
        acquisition_basis = purchase_price * (1.0 + cfg.closing_costs.total_pct)
        held_years = month / 12.0

        if cfg.country == "de":
            source = "§23 EStG; BMF EStH 2025, Anhang 26"
            currency_trace = {
                "policy_currency": cfg.analysis_currency,
                "policy_to_analysis_rate": 1.0,
            }
            if cfg.usage == "primary":
                return {
                    "tax": 0.0,
                    "taxable_gain": 0.0,
                    "exemption": "owner_occupied",
                    "tax_year": policy.tax_year,
                    "source": source,
                    **currency_trace,
                }
            if policy.holding_period_exempt_years != 10:
                raise ValueError("German §23 EStG holding-period threshold must be 10 years")
            if month > policy.holding_period_exempt_years * 12:
                return {
                    "tax": 0.0,
                    "taxable_gain": 0.0,
                    "exemption": "holding_period_over_10_years",
                    "tax_year": policy.tax_year,
                    "source": source,
                    **currency_trace,
                }
            if policy.depreciation_claimed_annual is None:
                raise ValueError("German taxable investment sale requires depreciation_claimed_annual")
            if policy.capital_gains_pct <= 0:
                raise ValueError("German taxable investment sale requires a positive marginal tax rate")
            adjusted_basis = max(
                acquisition_basis - policy.depreciation_claimed_annual * held_years,
                0.0,
            )
            taxable_gain = max(net_proceeds - adjusted_basis, 0.0)
            return {
                "tax": taxable_gain * policy.capital_gains_pct,
                "taxable_gain": taxable_gain,
                "exemption": None,
                "tax_year": policy.tax_year,
                "source": source,
                **currency_trace,
            }

        if cfg.country == "br":
            if policy.holding_period_exempt_years != 0:
                raise ValueError("Brazilian property-sale policy does not use a holding-period exemption")
            if policy.capital_gains_pct != 0:
                raise ValueError("Brazilian property-sale tax uses statutory progressive brackets, not a flat rate")
            source = "Lei 13.259/2016; Lei 9.250/1995 art. 23; Lei 11.196/2005 art. 39 and art. 40; Receita Federal IRPF 2026"
            brl_to_analysis_rate = cfg.brl_to_analysis_rate
            if brl_to_analysis_rate is None:
                raise ValueError("Brazilian analysis requires brl_to_analysis_rate")
            calendar_months_held = month + 1
            taxable_gain = max(net_proceeds - acquisition_basis, 0.0) / 1.0035**calendar_months_held
            exemption = None
            unique_property_limit = 440_000.0 * brl_to_analysis_rate
            if policy.br_exemption == "unique_property":
                if property_value <= unique_property_limit:
                    taxable_gain = 0.0
                    exemption = "unique_property_up_to_440000"
            elif policy.br_exemption == "residential_reinvestment":
                taxable_gain *= 1.0 - policy.br_reinvestment_pct
                exemption = "residential_reinvestment"
            elif policy.br_exemption != "none":
                raise ValueError(f"unsupported Brazilian sale-tax exemption: {policy.br_exemption}")
            return {
                "tax": self._progressive_brazil_tax(taxable_gain, brl_to_analysis_rate),
                "taxable_gain": taxable_gain,
                "exemption": exemption,
                "tax_year": policy.tax_year,
                "source": source,
                "policy_currency": "BRL",
                "policy_to_analysis_rate": brl_to_analysis_rate,
            }

        raise ValueError(f"unsupported property-sale tax country: {cfg.country}")

    def _sale_adjusted_buy_net_worth(self, cfg: RealEstateConfig, row: dict) -> float:
        prop_value = row["property_value"]
        month = int(row.get("month", 0))
        selling_costs = prop_value * cfg.tax_on_sale.selling_cost_pct
        sale_tax = self._sale_tax(cfg, prop_value, cfg.property_price, month)
        return row["total_net_worth"] - selling_costs - sale_tax["tax"]

    def _compute_wealth_paths(
        self,
        cfg: RealEstateConfig,
        schedule: list[MonthlyPayment],
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> tuple[list[dict], list[dict]]:
        total_months = cfg.holding_years * 12

        inv_r = _annual_to_monthly(cfg.investment_return_annual)
        appr_monthly = _annual_to_monthly(_annual_nominal_appreciation_rate(cfg))

        mort_payments = {}
        for mp in schedule:
            mort_payments[mp.month] = mp

        down_payment = cfg.property_price * cfg.mortgage.down_payment_pct
        upfront_cash = real_estate_upfront_cash(
            cfg.property_price,
            cfg.mortgage.down_payment_pct,
            cfg.closing_costs,
        )
        loan_principal = cfg.property_price - down_payment

        prop_value = cfg.property_price
        mort_balance = loan_principal
        buy_portfolio = positive_money_remainder(cfg.initial_wealth, upfront_cash)

        initial_buy_row = {
            "month": 0,
            "property_value": round(prop_value, 2),
            "mortgage_balance": round(mort_balance, 2),
            "property_equity": round(prop_value - mort_balance, 2),
            "investment_portfolio": round(buy_portfolio, 2),
            "total_net_worth": round(prop_value - mort_balance + buy_portfolio, 2),
        }
        initial_buy_row["total_net_worth_after_sale"] = round(
            self._sale_adjusted_buy_net_worth(cfg, initial_buy_row), 2
        )
        buy_path = [initial_buy_row]

        rent_portfolio = cfg.initial_wealth
        rent_path = [
            {
                "month": 0,
                "investment_portfolio": round(rent_portfolio, 2),
                "total_net_worth": round(rent_portfolio, 2),
            }
        ]

        for t in range(1, total_months + 1):
            if cancel_check is not None:
                cancel_check()
            prop_value *= 1 + appr_monthly

            mp = mort_payments.get(t)
            if mp and mort_balance > 0:
                mortgage_pmt = mp.payment
                mort_princ = mp.principal
                mort_balance -= mort_princ
                mort_balance = max(mort_balance, 0.0)
            else:
                mortgage_pmt = 0.0

            prop_tax_mo = (prop_value * cfg.ongoing.property_tax_annual_pct) / 12.0
            insurance_mo = cfg.ongoing.insurance_annual / 12.0
            maintenance_mo = (prop_value * cfg.ongoing.maintenance_pct) / 12.0
            hoa_mo = cfg.ongoing.hoa_monthly

            total_housing_cost = mortgage_pmt + prop_tax_mo + insurance_mo + maintenance_mo + hoa_mo

            if cfg.usage == "investment":
                rental = self._rental_pipeline(cfg, t)
                buy_savings = cfg.monthly_savings + rental.net_rent - total_housing_cost
            else:
                rent_t = cfg.monthly_rent * (1 + cfg.rent_growth_annual_pct) ** (t / 12.0)
                buy_savings = cfg.monthly_savings + rent_t - total_housing_cost

            buy_portfolio *= 1 + inv_r
            buy_portfolio += buy_savings

            prop_equity = prop_value - mort_balance
            buy_nw = prop_equity + buy_portfolio

            buy_row = {
                "month": t,
                "property_value": round(prop_value, 2),
                "mortgage_balance": round(mort_balance, 2),
                "property_equity": round(prop_equity, 2),
                "investment_portfolio": round(buy_portfolio, 2),
                "total_net_worth": round(buy_nw, 2),
            }
            buy_row["total_net_worth_after_sale"] = round(self._sale_adjusted_buy_net_worth(cfg, buy_row), 2)
            buy_path.append(buy_row)

            rent_savings = cfg.monthly_savings

            rent_portfolio *= 1 + inv_r
            rent_portfolio += rent_savings

            rent_path.append(
                {
                    "month": t,
                    "investment_portfolio": round(rent_portfolio, 2),
                    "total_net_worth": round(rent_portfolio, 2),
                }
            )

        final_buy = buy_path[-1]
        final_prop_value = final_buy["property_value"]
        selling_costs = final_prop_value * cfg.tax_on_sale.selling_cost_pct

        sale_tax = self._sale_tax(cfg, final_prop_value, cfg.property_price, cfg.holding_years * 12)
        cap_gains_tax = sale_tax["tax"]

        sale_adjusted_nw = final_buy["total_net_worth"] - selling_costs - cap_gains_tax
        buy_path[-1] = {
            **final_buy,
            "selling_costs": round(selling_costs, 2),
            "capital_gains_tax": round(cap_gains_tax, 2),
            "capital_gains_taxable_gain": round(sale_tax["taxable_gain"], 2),
            "capital_gains_exemption": sale_tax["exemption"],
            "capital_gains_tax_year": sale_tax["tax_year"],
            "capital_gains_tax_source": sale_tax["source"],
            "capital_gains_tax_policy_currency": sale_tax["policy_currency"],
            "capital_gains_tax_policy_to_analysis_rate": sale_tax["policy_to_analysis_rate"],
            "total_net_worth_after_sale": round(sale_adjusted_nw, 2),
        }

        return buy_path, rent_path

    def _compute_monthly_cashflows(
        self,
        cfg: RealEstateConfig,
        schedule: list[MonthlyPayment],
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> list[dict]:
        total_months = cfg.holding_years * 12

        mort_payments = {}
        for mp in schedule:
            mort_payments[mp.month] = mp

        appr_monthly = _annual_to_monthly(_annual_nominal_appreciation_rate(cfg))

        cashflows = []
        prop_value = cfg.property_price
        cumulative_diff = 0.0
        is_investment = cfg.usage == "investment"

        for t in range(1, total_months + 1):
            if cancel_check is not None:
                cancel_check()
            prop_value *= 1 + appr_monthly

            mp = mort_payments.get(t)
            mortgage_pmt = mp.payment if mp else 0.0
            interest = mp.interest if mp else 0.0
            principal = mp.principal if mp else 0.0

            prop_tax = (prop_value * cfg.ongoing.property_tax_annual_pct) / 12.0
            insurance = cfg.ongoing.insurance_annual / 12.0
            maintenance = (prop_value * cfg.ongoing.maintenance_pct) / 12.0
            hoa = cfg.ongoing.hoa_monthly

            total_buy_cost = mortgage_pmt + prop_tax + insurance + maintenance + hoa

            rent = cfg.monthly_rent * (1 + cfg.rent_growth_annual_pct) ** (t / 12.0)

            row = {
                "month": t,
                "mortgage_payment": round(mortgage_pmt, 2),
                "interest": round(interest, 2),
                "principal": round(principal, 2),
                "property_tax": round(prop_tax, 2),
                "insurance": round(insurance, 2),
                "maintenance": round(maintenance, 2),
                "hoa": round(hoa, 2),
                "total_housing_cost": round(total_buy_cost, 2),
                "rent_equivalent": round(rent, 2),
            }

            if is_investment:
                rental = self._rental_pipeline(cfg, t)
                net_property_cf = rental.net_rent - total_buy_cost
                cumulative_diff += net_property_cf
                row.update(
                    {
                        "gross_rent": round(rental.gross_rent, 2),
                        "effective_rent": round(rental.effective_rent, 2),
                        "mgmt_fee": round(rental.mgmt_fee, 2),
                        "taxable_rent": round(rental.taxable_rent, 2),
                        "rental_income_tax": round(rental.income_tax, 2),
                        "net_rent": round(rental.net_rent, 2),
                        "net_property_cf": round(net_property_cf, 2),
                        "net_cashflow_diff": round(net_property_cf, 2),
                        "cumulative_diff": round(cumulative_diff, 2),
                    }
                )
            else:
                net_diff = rent - total_buy_cost
                cumulative_diff += net_diff
                row["net_cashflow_diff"] = round(net_diff, 2)
                row["cumulative_diff"] = round(cumulative_diff, 2)

            cashflows.append(row)

        return cashflows

    def _find_breakeven(
        self,
        buy_path: list[dict],
        rent_path: list[dict],
        cfg: RealEstateConfig | None = None,
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> int | None:
        for i in range(0, min(len(buy_path), len(rent_path))):
            if cancel_check is not None:
                cancel_check()
            buy_nw = (
                self._sale_adjusted_buy_net_worth(cfg, buy_path[i])
                if cfg is not None
                else buy_path[i].get("total_net_worth_after_sale", buy_path[i]["total_net_worth"])
            )
            if buy_nw >= rent_path[i]["total_net_worth"]:
                return i
        return None

    def _compute_sensitivity(
        self,
        cfg: RealEstateConfig,
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> list[dict]:
        deltas = [-0.01, 0.0, 0.01]
        results: list[dict] = []

        is_investment = cfg.usage == "investment"
        rental_deltas = [-0.05, 0.0, 0.05] if is_investment else deltas

        for appr_d in deltas:
            for mort_d in deltas:
                for third_d in rental_deltas:
                    if cancel_check is not None:
                        cancel_check()
                    if is_investment:
                        inv_d = 0.0
                        adj_vacancy = max(0.0, min(1.0, cfg.vacancy_rate + third_d))
                        adj_mgmt = max(0.0, min(1.0, cfg.property_mgmt_pct + third_d))
                    else:
                        inv_d = third_d
                        adj_vacancy = cfg.vacancy_rate
                        adj_mgmt = cfg.property_mgmt_pct

                    adj_mort_rate = (
                        cfg.mortgage.annual_rate if mort_d == 0 else max(0.0, cfg.mortgage.annual_rate + mort_d)
                    )
                    adj_inv_return = (
                        cfg.investment_return_annual if inv_d == 0 else max(-0.99, cfg.investment_return_annual + inv_d)
                    )
                    adj_cfg = RealEstateConfig(
                        property_price=cfg.property_price,
                        mortgage=MortgageConfig(
                            type=cfg.mortgage.type,
                            annual_rate=adj_mort_rate,
                            term_years=cfg.mortgage.term_years,
                            down_payment_pct=cfg.mortgage.down_payment_pct,
                            initial_tilgung_pct=cfg.mortgage.initial_tilgung_pct,
                            sondertilgung_annual=cfg.mortgage.sondertilgung_annual,
                        ),
                        closing_costs=cfg.closing_costs,
                        ongoing=cfg.ongoing,
                        tax_on_sale=cfg.tax_on_sale,
                        monthly_rent=cfg.monthly_rent,
                        rent_growth_annual_pct=cfg.rent_growth_annual_pct,
                        investment_return_annual=adj_inv_return,
                        inflation_rate=cfg.inflation_rate,
                        appreciation_mode="fixed" if appr_d != 0 else cfg.appreciation_mode,
                        fixed_appreciation_rate=(
                            (cfg.fixed_appreciation_rate if cfg.appreciation_mode == "fixed" else 0.0) + appr_d
                        ),
                        holding_years=cfg.holding_years,
                        initial_wealth=cfg.initial_wealth,
                        monthly_savings=cfg.monthly_savings,
                        country=cfg.country,
                        analysis_currency=cfg.analysis_currency,
                        brl_to_analysis_rate=cfg.brl_to_analysis_rate,
                        usage=cfg.usage,
                        vacancy_rate=adj_vacancy,
                        property_mgmt_pct=adj_mgmt,
                        rental_income_tax=cfg.rental_income_tax,
                    )
                    schedule = self._compute_mortgage_schedule(adj_cfg)
                    buy, rent = self._compute_wealth_paths(
                        adj_cfg,
                        schedule,
                        cancel_check=cancel_check,
                    )
                    be = self._find_breakeven(
                        buy,
                        rent,
                        adj_cfg,
                        cancel_check=cancel_check,
                    )

                    entry = {
                        "appreciation_delta": round(appr_d, 4),
                        "mortgage_rate_delta": round(mort_d, 4),
                        "mortgage_rate_delta_applied": round_to_four_decimals_like_javascript(
                            adj_mort_rate - cfg.mortgage.annual_rate
                        ),
                        "investment_return_delta": round(inv_d, 4),
                        "breakeven_month": be,
                    }
                    if is_investment:
                        entry["vacancy_delta"] = round(third_d, 4)
                        entry["mgmt_delta"] = round(third_d, 4)
                        entry["vacancy_delta_applied"] = round_to_four_decimals_like_javascript(
                            adj_vacancy - cfg.vacancy_rate
                        )
                        entry["mgmt_delta_applied"] = round_to_four_decimals_like_javascript(
                            adj_mgmt - cfg.property_mgmt_pct
                        )
                    results.append(entry)

        return results

    def _compute_summary(
        self,
        cfg: RealEstateConfig,
        buy_path: list[dict],
        rent_path: list[dict],
        breakeven: int | None,
        schedule: list[MonthlyPayment],
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> dict:
        total_months = cfg.holding_years * 12
        total_mortgage_interest = sum(mp.interest for mp in schedule if mp.month <= total_months)
        down_payment = cfg.property_price * cfg.mortgage.down_payment_pct
        closing_total = cfg.property_price * cfg.closing_costs.total_pct

        is_investment = cfg.usage == "investment"

        total_rent_paid = 0.0
        total_rent_gross = 0.0
        total_rent_net = 0.0
        total_rental_tax = 0.0

        for t in range(1, total_months + 1):
            if cancel_check is not None:
                cancel_check()
            rent_t = cfg.monthly_rent * (1 + cfg.rent_growth_annual_pct) ** (t / 12.0)
            if is_investment:
                rental = self._rental_pipeline(cfg, t)
                total_rent_gross += rental.gross_rent
                total_rent_net += rental.net_rent
                total_rental_tax += rental.income_tax
            else:
                total_rent_paid += rent_t

        final_buy = buy_path[-1]
        final_rent = rent_path[-1]

        buy_nw = final_buy.get("total_net_worth_after_sale", final_buy["total_net_worth"])
        rent_nw = final_rent["total_net_worth"]

        if cfg.holding_years <= 0:
            initial_payment = 0.0
            final_payment = 0.0
        else:
            initial_payment = schedule[0].payment if schedule else 0.0
            final_payment = schedule[-1].payment if schedule else 0.0

        out = {
            "usage": cfg.usage,
            "net_worth_buy_final": round(buy_nw, 2),
            "net_worth_rent_final": round(rent_nw, 2),
            "buy_advantage": round(buy_nw - rent_nw, 2),
            "breakeven_year": round(breakeven / 12.0, 1) if breakeven is not None else None,
            "closing_costs_total": round(closing_total, 2),
            "mortgage_interest_total": round(total_mortgage_interest, 2),
            "monthly_payment_initial": round(initial_payment, 2),
            "monthly_payment_final": round(final_payment, 2),
            "down_payment": round(down_payment, 2),
        }
        if is_investment:
            out["total_cost_rent"] = None
            out["total_rental_income_gross"] = round(total_rent_gross, 2)
            out["total_rental_income_net"] = round(total_rent_net, 2)
            out["total_rental_income_tax"] = round(total_rental_tax, 2)
        else:
            out["total_cost_rent"] = round(total_rent_paid, 2)
            out["total_rental_income_gross"] = None
            out["total_rental_income_net"] = None
            out["total_rental_income_tax"] = None
        return out

    def _mortgage_schedule_summary(self, cfg: RealEstateConfig, schedule: list[MonthlyPayment]) -> dict:
        if not schedule:
            return {
                "type": cfg.mortgage.type,
                "total_interest_paid": 0,
                "total_payments": 0,
                "payoff_month": 0,
                "initial_payment": 0,
                "final_payment": 0,
            }

        return {
            "type": cfg.mortgage.type,
            "total_interest_paid": round(sum(mp.interest for mp in schedule), 2),
            "total_payments": round(sum(mp.payment for mp in schedule), 2),
            "payoff_month": schedule[-1].month,
            "initial_payment": round(schedule[0].payment, 2),
            "final_payment": round(schedule[-1].payment, 2),
        }

    def _simulate_fi_month(
        self,
        initial_portfolio: float,
        purchase_price: float,
        schedule: list[MonthlyPayment] | None,
        cfg: RealEstateConfig,
        fi_target: float,
        max_months: int,
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> int | None:
        inv_r = _annual_to_monthly(cfg.investment_return_annual)
        appr_monthly = _annual_to_monthly(_annual_nominal_appreciation_rate(cfg))
        inflation_monthly = _annual_to_monthly(cfg.inflation_rate)

        mort_payments: dict[int, MonthlyPayment] = {}
        if schedule:
            for mp in schedule:
                mort_payments[mp.month] = mp

        portfolio = initial_portfolio
        prop_value = purchase_price
        mort_balance = purchase_price - purchase_price * cfg.mortgage.down_payment_pct if schedule else 0.0

        selling_costs = prop_value * cfg.tax_on_sale.selling_cost_pct
        sale_tax = self._sale_tax(cfg, prop_value, purchase_price, 0)
        total_nw = portfolio + prop_value - mort_balance - selling_costs - sale_tax["tax"]
        fi_target_at_month = fi_target
        if total_nw >= fi_target_at_month:
            return 0

        for t in range(1, max_months + 1):
            if cancel_check is not None:
                cancel_check()
            fi_target_at_month *= 1.0 + inflation_monthly
            prop_value *= 1 + appr_monthly

            mp = mort_payments.get(t)
            if mp and mort_balance > 0:
                mortgage_pmt = mp.payment
                mort_balance -= mp.principal
                mort_balance = max(mort_balance, 0.0)
            else:
                mortgage_pmt = 0.0

            prop_tax_mo = (prop_value * cfg.ongoing.property_tax_annual_pct) / 12.0
            insurance_mo = cfg.ongoing.insurance_annual / 12.0
            maintenance_mo = (prop_value * cfg.ongoing.maintenance_pct) / 12.0
            hoa_mo = cfg.ongoing.hoa_monthly
            ongoing = prop_tax_mo + insurance_mo + maintenance_mo + hoa_mo

            housing_cost = mortgage_pmt + ongoing

            portfolio *= 1 + inv_r
            if cfg.usage == "investment":
                rental = self._rental_pipeline(cfg, t)
                portfolio += cfg.monthly_savings + rental.net_rent - housing_cost
            else:
                rent_t = cfg.monthly_rent * (1 + cfg.rent_growth_annual_pct) ** (t / 12.0)
                portfolio += cfg.monthly_savings + rent_t - housing_cost

            selling_costs = prop_value * cfg.tax_on_sale.selling_cost_pct
            sale_tax = self._sale_tax(cfg, prop_value, purchase_price, t)
            cap_gains_tax = sale_tax["tax"]

            total_nw = portfolio + prop_value - mort_balance - selling_costs - cap_gains_tax
            if total_nw >= fi_target_at_month:
                return t

        return None

    def price_sweep(
        self,
        cfg: RealEstateConfig,
        sweep: SweepConfig,
        *,
        cancel_check: Callable[[], None] | None = None,
    ) -> dict:
        """§ 7 EStG: depreciation follows the acquisition cost, so it scales with each sweep price."""
        if cancel_check is not None:
            cancel_check()
        _validate_currency_context(cfg)
        depreciation_reference_price = cfg.property_price
        depreciation_rate = None
        if cfg.country == "de" and cfg.usage == "investment":
            annual_depreciation = cfg.tax_on_sale.depreciation_claimed_annual
            if depreciation_reference_price <= 0 or annual_depreciation is None:
                raise ValueError("German investment sweep requires a positive depreciation reference price")
            depreciation_rate = annual_depreciation / depreciation_reference_price
        fi_target = sweep.monthly_expenses * 12 * sweep.fi_multiple

        inv_r = _annual_to_monthly(cfg.investment_return_annual)
        inflation_monthly = _annual_to_monthly(cfg.inflation_rate)
        portfolio = cfg.initial_wealth
        rent_fi_month: int | None = None
        fi_target_at_month = fi_target
        if portfolio >= fi_target_at_month:
            rent_fi_month = 0

        if rent_fi_month is None:
            for t in range(1, sweep.max_months + 1):
                if cancel_check is not None:
                    cancel_check()
                fi_target_at_month *= 1.0 + inflation_monthly
                portfolio *= 1 + inv_r
                if cfg.usage == "investment":
                    portfolio += cfg.monthly_savings
                else:
                    portfolio += cfg.monthly_savings
                if portfolio >= fi_target_at_month:
                    rent_fi_month = t
                    break

        max_price = sweep.max_price if sweep.max_price > 0 else max(cfg.monthly_rent * 400, 1_000_000)
        prices = real_estate_price_grid(max_price, sweep.price_steps)

        scenario_keys = ["cash", "annuity", "sac", "german_annuitat"]
        scenarios: dict[str, list[int | None]] = {k: [] for k in scenario_keys}

        down_pct = cfg.mortgage.down_payment_pct

        for price in prices:
            if cancel_check is not None:
                cancel_check()
            candidate_tax = cfg.tax_on_sale
            if depreciation_rate is not None:
                candidate_tax = replace(
                    candidate_tax,
                    depreciation_claimed_annual=depreciation_rate * price,
                )
            candidate_cfg = replace(cfg, property_price=price, tax_on_sale=candidate_tax)
            cash_upfront = real_estate_upfront_cash(price, 1.0, cfg.closing_costs)

            if price == 0:
                scenarios["cash"].append(rent_fi_month)
            elif positive_money_exceeds(cash_upfront, cfg.initial_wealth):
                scenarios["cash"].append(None)
            else:
                init_port = positive_money_remainder(cfg.initial_wealth, cash_upfront)
                fi = self._simulate_fi_month(
                    init_port,
                    price,
                    None,
                    candidate_cfg,
                    fi_target,
                    sweep.max_months,
                    cancel_check=cancel_check,
                )
                scenarios["cash"].append(fi)

            down_payment = price * down_pct
            loan = price - down_payment
            upfront = real_estate_upfront_cash(price, down_pct, cfg.closing_costs)

            for mtype in ["annuity", "sac", "german_annuitat"]:
                if price == 0:
                    scenarios[mtype].append(rent_fi_month)
                    continue
                if positive_money_exceeds(upfront, cfg.initial_wealth):
                    scenarios[mtype].append(None)
                    continue

                rate = cfg.mortgage.annual_rate
                term = cfg.mortgage.term_years
                if mtype == "annuity":
                    sched = annuity_schedule(loan, rate, term)
                elif mtype == "sac":
                    sched = sac_schedule(loan, rate, term)
                else:
                    sched = german_annuitat_schedule(
                        loan,
                        rate,
                        cfg.mortgage.initial_tilgung_pct,
                        term,
                        cfg.mortgage.sondertilgung_annual,
                    )
                    if sched:
                        restschuld = sched[-1].balance
                        sweep_horizon_years = sweep.max_months / 12.0
                        if restschuld > 1.0 and sweep_horizon_years > term:
                            remaining_months = sweep.max_months - term * 12
                            remaining_years = math.ceil(remaining_months / 12)
                            refi = annuity_schedule(restschuld, rate, remaining_years)
                            offset = term * 12
                            for mp in refi:
                                sched.append(
                                    MonthlyPayment(
                                        month=mp.month + offset,
                                        payment=mp.payment,
                                        interest=mp.interest,
                                        principal=mp.principal,
                                        balance=mp.balance,
                                    )
                                )

                init_port = positive_money_remainder(cfg.initial_wealth, upfront)
                fi = self._simulate_fi_month(
                    init_port,
                    price,
                    sched,
                    candidate_cfg,
                    fi_target,
                    sweep.max_months,
                    cancel_check=cancel_check,
                )
                scenarios[mtype].append(fi)

        sweet_spots: dict[str, dict | None] = {}
        breakeven_prices: dict[str, float | None] = {}

        for key in scenario_keys:
            vals = scenarios[key]

            best_month = None
            best_price = None
            for i, fi in enumerate(vals):
                if fi is not None and prices[i] > 0 and (best_month is None or fi < best_month):
                    best_month = fi
                    best_price = prices[i]
            if best_month is not None and (rent_fi_month is None or best_month < rent_fi_month):
                sweet_spots[key] = {"price": best_price, "fi_month": best_month}
            else:
                sweet_spots[key] = None

            be = None
            if rent_fi_month is not None:
                for i in range(1, len(vals)):
                    prev = vals[i - 1]
                    curr = vals[i]
                    if (
                        (prev is not None and curr is not None and prev <= rent_fi_month and curr > rent_fi_month)
                        or prev is not None
                        and curr is None
                        and prev <= rent_fi_month
                    ):
                        be = prices[i]
                        break
            breakeven_prices[key] = be

        return {
            "schema_version": 1,
            "analysis_currency": cfg.analysis_currency,
            "prices": prices,
            "rent_fi_month": rent_fi_month,
            "scenarios": scenarios,
            "sweet_spots": sweet_spots,
            "breakeven_prices": breakeven_prices,
        }


if __name__ == "__main__":
    print("═══ Real Estate Engine Smoke Test ═══\n")

    engine = RealEstateEngine()

    for country in ["de", "br"]:
        preset = COUNTRY_PRESETS[country]
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(**preset["mortgage"]),
            closing_costs=ClosingCosts(**preset["closing_costs"]),
            ongoing=OngoingCosts(**preset["ongoing"]),
            tax_on_sale=TaxOnSale(**preset["tax_on_sale"]),
            monthly_rent=1500,
            rent_growth_annual_pct=preset["rent_growth_annual_pct"],
            investment_return_annual=0.07,
            inflation_rate=preset["inflation_rate"],
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=2000,
            country=country,
            analysis_currency="BRL" if country == "br" else "EUR",
            brl_to_analysis_rate=1.0 if country == "br" else None,
        )

        result = engine.run(cfg)
        s = result["summary"]
        ms = result["mortgage_schedule_summary"]

        print(f"── {country.upper()} ──")
        print(f"  Mortgage type:     {ms['type']}")
        print(f"  Initial payment:   €{ms['initial_payment']:,.0f}/mo")
        print(f"  Final payment:     €{ms['final_payment']:,.0f}/mo")
        print(f"  Total interest:    €{ms['total_interest_paid']:,.0f}")
        print(f"  Payoff month:      {ms['payoff_month']}")
        print(f"  Closing costs:     €{s['closing_costs_total']:,.0f}")
        print(f"  Break-even year:   {s['breakeven_year']}")
        print(f"  Buy NW final:      €{s['net_worth_buy_final']:,.0f}")
        print(f"  Rent NW final:     €{s['net_worth_rent_final']:,.0f}")
        print(f"  Buy advantage:     €{s['buy_advantage']:,.0f}")
        print(f"  Sensitivity pts:   {len(result['sensitivity'])}")
        print()

    print("── Amortization Verification ──")

    s1 = annuity_schedule(400_000, 0.07, 30)
    print(f"  Annuity 30yr: {len(s1)} months, pmt=€{s1[0].payment:,.2f}, final bal=€{s1[-1].balance:,.2f}")

    s2 = german_annuitat_schedule(400_000, 0.035, 0.02, 15)
    print(f"  DE annuität: {len(s2)} months, pmt=€{s2[0].payment:,.2f}, final bal=€{s2[-1].balance:,.2f}")

    s3 = german_annuitat_schedule(400_000, 0.035, 0.02, 15, sondertilgung_annual=20_000)
    print(f"  DE +Sondertilg: {len(s3)} months, pmt varies, final bal=€{s3[-1].balance:,.2f}")

    s4 = sac_schedule(400_000, 0.10, 30)
    print(f"  BR SAC: {len(s4)} months, first=€{s4[0].payment:,.2f}, last=€{s4[-1].payment:,.2f}")

    print("\n── Price Sweep ──")
    for country in ["de", "br"]:
        preset = COUNTRY_PRESETS[country]
        cfg = RealEstateConfig(
            property_price=500_000,
            mortgage=MortgageConfig(**preset["mortgage"]),
            closing_costs=ClosingCosts(**preset["closing_costs"]),
            ongoing=OngoingCosts(**preset["ongoing"]),
            tax_on_sale=TaxOnSale(**preset["tax_on_sale"]),
            monthly_rent=1500,
            rent_growth_annual_pct=preset["rent_growth_annual_pct"],
            investment_return_annual=0.07,
            inflation_rate=preset["inflation_rate"],
            holding_years=30,
            initial_wealth=600_000,
            monthly_savings=4000,
            country=country,
            analysis_currency="BRL" if country == "br" else "EUR",
            brl_to_analysis_rate=1.0 if country == "br" else None,
        )
        sweep_cfg = SweepConfig(monthly_expenses=3000, fi_multiple=25)
        sw = engine.price_sweep(cfg, sweep_cfg)
        print(f"  {country.upper()}: rent FI={sw['rent_fi_month']}mo, {len(sw['prices'])} prices")
        for key in ["cash", "annuity", "sac", "german_annuitat"]:
            sp = sw["sweet_spots"][key]
            be = sw["breakeven_prices"][key]
            sp_str = f"€{sp['price']:,.0f} ({sp['fi_month']}mo)" if sp else "none"
            be_str = f"€{be:,.0f}" if be else "none"
            print(f"    {key:18s} sweet={sp_str:>22s}  break-even={be_str}")

    print("\nOK")
