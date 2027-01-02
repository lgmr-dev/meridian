import { describe, expect, it, vi } from "vitest";
import {
  buildRealEstateRequestPlan,
  findInvalidFxRate,
  isCompleteRealEstateResultEnvelope,
  isRealEstateMainResultForRequest,
  isRealEstateSweepResultForRequest,
  realEstateResultMatchesPlan,
} from "../features/retirement/realEstateRequestPlan";
import { validateRealEstateSweepRequest } from "../features/retirement/inputValidation";
import { realEstateMainResult, realEstateSweepResult } from "./retirementRealEstateFixtures";

const reCfg = {
  countries: ["de", "br"],
  baseCurrency: "EUR",
  usePortfolioCagr: true,
  usage: "primary",
  marker: "display",
};
const simulationCfg = {
  denomination: "USD",
  fire: { monthlyExpenses: 3000, monthlySavings: 2000, fiMultiple: 30 },
  savings: { monthlyContribution: 9000 },
  retirement: { monthlyWithdrawal: 8000 },
};

function taxPolicy(country, patch = {}) {
  return {
    tax_year: 2025,
    capital_gains_pct: 0,
    holding_period_exempt_years: country === "de" ? 10 : 0,
    mortgage_interest_deductible: false,
    selling_cost_pct: country === "de" ? 0.02 : 0.06,
    depreciation_claimed_annual: null,
    br_exemption: "none",
    br_reinvestment_pct: 0,
    ...patch,
  };
}

function requestFor(country, cagr, monthlySavings, convert, patch = {}) {
  const request = {
    country,
    analysis_currency: "EUR",
    brl_to_analysis_rate: country === "br" ? 0.2 : null,
    property_price: convert(country === "de" ? 500000 : 800000, "BRL", "EUR"),
    holding_years: 30,
    initial_wealth: 100000,
    usage: "primary",
    mortgage: {
      type: country === "de" ? "german_annuitat" : "sac",
      annual_rate: country === "de" ? 0.035 : 0.1,
      term_years: 30,
      down_payment_pct: 0.2,
      initial_tilgung_pct: 0.02,
      sondertilgung_annual: 0,
    },
    closing_costs: {
      transfer_tax_pct: country === "de" ? 0.06 : 0.03,
      notary_pct: country === "de" ? 0.015 : 0.01,
      broker_pct: country === "de" ? 0.0357 : 0.06,
    },
    ongoing: {
      property_tax_annual_pct: 0.002,
      insurance_annual: 600,
      maintenance_pct: 0.01,
      hoa_monthly: 250,
    },
    tax_on_sale: taxPolicy(country),
    monthly_rent: 1500,
    rent_growth_annual_pct: 0.02,
    monthly_savings: monthlySavings,
    investment_return_annual: cagr,
    inflation_rate: 0.02,
    appreciation_mode: "inflation",
    fixed_appreciation_rate: 0,
    vacancy_rate: 0.05,
    property_mgmt_pct: 0,
    rental_income_tax: { annual_rate: 0, deductible_expenses_pct: 0 },
  };
  return {
    ...request,
    ...patch,
    mortgage: { ...request.mortgage, ...patch.mortgage },
    closing_costs: { ...request.closing_costs, ...patch.closing_costs },
    ongoing: { ...request.ongoing, ...patch.ongoing },
    tax_on_sale: { ...request.tax_on_sale, ...patch.tax_on_sale },
    rental_income_tax: { ...request.rental_income_tax, ...patch.rental_income_tax },
  };
}

function buildPlan(overrides = {}) {
  const reToApi = vi.fn((country, cagr, monthlySavings, convert) =>
    requestFor(country, cagr, monthlySavings, convert)
  );
  const convert = (amount, from, to) => {
    if (from === to) return amount;
    if (from === "BRL" && to === "EUR") return amount * 0.2;
    if (from === "USD" && to === "EUR") return amount * 0.9;
    return Number.NaN;
  };
  return buildRealEstateRequestPlan({
    reCfg,
    simulationCfg,
    simulationResultKey: "simulation-key",
    portfolioCagr: 0.07,
    portfolioCagrDenomination: "EUR",
    reToApi,
    convert,
    fxRates: { "BRL/EUR": 0.2, "USD/EUR": 0.9 },
    ...overrides,
  });
}

describe("real-estate request plan identity", () => {
  it("executes from country payloads carrying explicit FIRE and FX-derived inputs", () => {
    const plan = buildPlan();

    expect(plan.requests).toHaveLength(2);
    expect(plan.requests[0]).toMatchObject({
      country: "de",
      main: {
        property_price: 100000,
        holding_years: 30,
        monthly_savings: 1800,
        analysis_currency: "EUR",
        brl_to_analysis_rate: null,
      },
      sweep: {
        monthly_expenses: 2700,
        fi_multiple: 30,
        max_price: 0,
        price_steps: 40,
        max_months: 600,
        analysis_currency: "EUR",
        brl_to_analysis_rate: null,
      },
    });
    expect(plan.requests[1]).toMatchObject({
      country: "br",
      main: { analysis_currency: "EUR", brl_to_analysis_rate: 0.2 },
      sweep: { analysis_currency: "EUR", brl_to_analysis_rate: 0.2 },
    });
    expect(plan.requests[0].sweep).not.toHaveProperty("property_price");
    expect(plan.requests[0].sweep).not.toHaveProperty("holding_years");
    expect(plan.requestSnapshot).toMatchObject({
      fx: {
        baseCurrency: "EUR",
        fireCurrency: "USD",
        rates: { "BRL/EUR": 0.2, "USD/EUR": 0.9 },
      },
      portfolioCagr: {
        enabled: true,
        value: 0.07,
        denomination: "EUR",
        simulationResultKey: "simulation-key",
      },
    });
  });

  it("rejects API-invalid sweep expenses after the exact request-plan FX conversion", () => {
    const euroFire = (monthlyExpenses) => ({
      ...simulationCfg,
      denomination: "EUR",
      fire: { ...simulationCfg.fire, monthlyExpenses },
    });
    expect(buildPlan({ simulationCfg: euroFire(1e8) }).requests[0].sweep.monthly_expenses).toBe(
      1e8
    );
    expect(() => buildPlan({ simulationCfg: euroFire(100_000_001) })).toThrow(TypeError);

    const convert = (amount, from, to) => {
      if (from === to) return amount;
      if (from === "BRL" && to === "EUR") return amount * 0.2;
      if (from === "USD" && to === "EUR") return amount * 2;
      return Number.NaN;
    };
    const usdFire = (monthlyExpenses) => ({
      ...simulationCfg,
      fire: { ...simulationCfg.fire, monthlyExpenses },
    });
    expect(
      buildPlan({
        simulationCfg: usdFire(50_000_000),
        convert,
        fxRates: { "BRL/EUR": 0.2, "USD/EUR": 2 },
      }).requests[0].sweep.monthly_expenses
    ).toBe(1e8);
    expect(() =>
      buildPlan({
        simulationCfg: usdFire(50_000_000.5),
        convert,
        fxRates: { "BRL/EUR": 0.2, "USD/EUR": 2 },
      })
    ).toThrow(TypeError);
  });

  it.each([
    ["monthly_expenses", 0, -1, 1e8, 100_000_001],
    ["fi_multiple", 0.01, 0, 1000, 1000.01],
    ["max_price", 0, -1, 1e10, 10_000_000_001],
    ["price_steps", 10, 9, 200, 201],
    ["max_months", 120, 119, 1200, 1201],
  ])(
    "mirrors both SweepRequest bounds for %s",
    (field, acceptedLow, rejectedLow, acceptedHigh, rejectedHigh) => {
      const sweep = {
        ...buildPlan({ reCfg: { ...reCfg, countries: ["de"] } }).requests[0].sweep,
        initial_wealth: 1e12,
      };

      expect(validateRealEstateSweepRequest({ ...sweep, [field]: acceptedLow }).valid).toBe(true);
      expect(validateRealEstateSweepRequest({ ...sweep, [field]: acceptedHigh }).valid).toBe(true);
      for (const rejected of [rejectedLow, rejectedHigh]) {
        expect(
          validateRealEstateSweepRequest({ ...sweep, [field]: rejected }).errors
        ).toContainEqual(expect.objectContaining({ path: field }));
      }
    }
  );

  it("validates common and nested SweepRequest fields through the same strict projection gate", () => {
    const baseSweep = buildPlan({ reCfg: { ...reCfg, countries: ["de"] } }).requests[0].sweep;
    const sweep = {
      ...baseSweep,
      initial_wealth: 1e12,
      monthly_savings: 1e8,
      mortgage: { ...baseSweep.mortgage, annual_rate: 0.5 },
    };
    expect(validateRealEstateSweepRequest(sweep).valid).toBe(true);
    expect(
      validateRealEstateSweepRequest({
        ...sweep,
        mortgage: { ...sweep.mortgage, annual_rate: 0.5001 },
      }).errors
    ).toContainEqual(expect.objectContaining({ path: "mortgage.annual_rate" }));
  });

  it("changes identity for country, FX, sweep, CAGR, and display-config changes", () => {
    const base = buildPlan();
    expect(buildPlan({ reCfg: { ...reCfg, countries: ["de"] } }).key).not.toBe(base.key);
    expect(buildPlan({ fxRates: { "BRL/EUR": 0.21, "USD/EUR": 0.9 } }).key).not.toBe(base.key);
    expect(
      buildPlan({
        simulationCfg: {
          ...simulationCfg,
          fire: { ...simulationCfg.fire, monthlyExpenses: 3100 },
        },
      }).key
    ).not.toBe(base.key);
    expect(buildPlan({ portfolioCagr: 0.08 }).key).not.toBe(base.key);
    expect(buildPlan({ reCfg: { ...reCfg, marker: "changed" } }).key).not.toBe(base.key);
  });

  it("rejects a portfolio CAGR denominated differently from the analysis currency", () => {
    expect(() => buildPlan({ portfolioCagrDenomination: "USD" })).toThrow(TypeError);
  });

  it("requires stored key/config provenance and supports exact restore", () => {
    const plan = buildPlan();
    const resultsByCountry = Object.fromEntries(
      plan.requests.map(({ country, main }) => [country, realEstateMainResult(main, "shared-id")])
    );
    const sweepResults = Object.fromEntries(
      plan.requests.map(({ country, sweep }) => [
        country,
        realEstateSweepResult(sweep, "shared-id"),
      ])
    );
    const stored = {
      resultsByCountry,
      sweepResults,
      resultCurrency: plan.resultCurrency,
      realEstateResultKey: plan.key,
      realEstateRequestPlan: plan.requestSnapshot,
      realEstateResultConfig: plan.displayConfig,
      realEstateResultRetirementConfig: plan.simulationConfig,
      realEstateResultCurrency: plan.resultCurrency,
    };

    expect(isCompleteRealEstateResultEnvelope(stored)).toBe(true);
    expect(realEstateResultMatchesPlan(stored, plan)).toBe(true);
    expect(realEstateResultMatchesPlan(stored, buildPlan({ portfolioCagr: 0.08 }))).toBe(false);
    expect(realEstateResultMatchesPlan(stored, plan)).toBe(true);
    expect(realEstateResultMatchesPlan({ ...stored, realEstateResultConfig: null }, plan)).toBe(
      false
    );
    expect(
      realEstateResultMatchesPlan({ ...stored, sweepResults: { de: stored.sweepResults.de } }, plan)
    ).toBe(false);
    expect(
      realEstateResultMatchesPlan(
        { ...stored, resultsByCountry: { de: stored.resultsByCountry.de } },
        plan
      )
    ).toBe(false);
    expect(
      isCompleteRealEstateResultEnvelope({
        ...stored,
        sweepResults: {
          ...stored.sweepResults,
          br: { ...stored.sweepResults.br, request_id: "different-id" },
        },
      })
    ).toBe(false);
    expect(
      isCompleteRealEstateResultEnvelope({
        ...stored,
        resultsByCountry: { de: { value: 1 }, br: { value: 2 } },
      })
    ).toBe(false);
  });

  it("validates versioned main and sweep results against their exact request contracts", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0];
    const main = realEstateMainResult(request.main, "request-id");
    const sweep = realEstateSweepResult(request.sweep, "request-id");

    expect(isRealEstateMainResultForRequest(main, request.main, "request-id")).toBe(true);
    expect(isRealEstateSweepResultForRequest(sweep, request.sweep, "request-id")).toBe(true);
    expect(
      isRealEstateMainResultForRequest(
        { ...main, analysis_currency: "USD" },
        request.main,
        "request-id"
      )
    ).toBe(false);
    expect(
      isRealEstateMainResultForRequest(
        { ...main, buy_path: main.buy_path.slice(1) },
        request.main,
        "request-id"
      )
    ).toBe(false);
    expect(
      isRealEstateMainResultForRequest(
        {
          ...main,
          buy_path: main.buy_path.map((row, index) =>
            index === main.buy_path.length - 1
              ? { ...row, capital_gains_tax_policy_to_analysis_rate: 1 }
              : row
          ),
        },
        request.main,
        "request-id"
      )
    ).toBe(false);
    expect(
      isRealEstateSweepResultForRequest(
        { ...sweep, prices: [0, 100, 50] },
        request.sweep,
        "request-id"
      )
    ).toBe(false);
    expect(
      isRealEstateSweepResultForRequest(
        { ...sweep, scenarios: { ...sweep.scenarios, fabricated: [1, 2] } },
        request.sweep,
        "request-id"
      )
    ).toBe(false);
  });

  it.each([
    [
      "property and mortgage opening",
      (result, request) => {
        result.buy_path[0].property_value += 100;
        result.buy_path[0].mortgage_balance += 100;
        result.buy_path[0].total_net_worth_after_sale -= 100 * request.tax_on_sale.selling_cost_pct;
      },
    ],
    [
      "mortgage balance and equity opening",
      (result) => {
        result.buy_path[0].mortgage_balance += 100;
        result.buy_path[0].property_equity -= 100;
        result.buy_path[0].total_net_worth -= 100;
        result.buy_path[0].total_net_worth_after_sale -= 100;
      },
    ],
    [
      "buyer portfolio opening",
      (result) => {
        result.buy_path[0].investment_portfolio += 100;
        result.buy_path[0].total_net_worth += 100;
        result.buy_path[0].total_net_worth_after_sale += 100;
      },
    ],
    [
      "renter portfolio opening",
      (result) => {
        result.rent_path[0].investment_portfolio += 100;
        result.rent_path[0].total_net_worth += 100;
      },
    ],
  ])("rejects a request-unbound %s state despite internal reconciliation", (_label, mutate) => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].main;
    const result = realEstateMainResult(request, "request-id");

    mutate(result, request);

    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("authenticates a Brazilian sale gain after the monthly reduction factor", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].main;
    const result = realEstateMainResult(request, "request-id", request.property_price * 2);
    const zeroDelta = result.sensitivity.find(
      (cell) =>
        cell.appreciation_delta === 0 &&
        cell.mortgage_rate_delta === 0 &&
        cell.investment_return_delta === 0
    );
    zeroDelta.breakeven_month = result.breakeven_month;

    expect(result.buy_path.at(-1).capital_gains_taxable_gain).toBeGreaterThan(0);
    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(true);
  });

  it("rejects an unauthenticated intermediate sale-adjusted wealth value", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].main;
    const result = realEstateMainResult(request, "request-id");
    result.buy_path[1].total_net_worth_after_sale += 100;

    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("authenticates taxable investment-sale wealth before the German exemption horizon", () => {
    const baseRequest = buildPlan({ reCfg: { ...reCfg, countries: ["de"] } }).requests[0].main;
    const request = {
      ...baseRequest,
      holding_years: 5,
      usage: "investment",
      tax_on_sale: {
        ...baseRequest.tax_on_sale,
        capital_gains_pct: 0.42,
        depreciation_claimed_annual: 20_000,
      },
    };
    const result = realEstateMainResult(request, "request-id");
    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(true);

    result.buy_path[12].total_net_worth_after_sale += 1;
    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("rejects a terminal sale-tax trace that only self-reconciles", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].main;
    const result = realEstateMainResult(request, "request-id");
    result.buy_path.at(-1).capital_gains_tax += 1;
    result.buy_path.at(-1).total_net_worth_after_sale -= 1;
    result.summary.net_worth_buy_final -= 1;
    result.summary.buy_advantage -= 1;

    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("rejects a broken cumulative cashflow recurrence", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].main;
    const result = realEstateMainResult(request, "request-id");
    result.monthly_cashflows[1].cumulative_diff += 1;

    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(false);
  });

  it.each(["primary", "investment"])(
    "binds the %s zero-delta sensitivity cell to the authenticated main break-even",
    (usage) => {
      const baseRequest = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].main;
      const request = { ...baseRequest, usage };
      const result = realEstateMainResult(request, "request-id");
      const center = result.sensitivity.find(
        (entry) =>
          entry.appreciation_delta === 0 &&
          entry.mortgage_rate_delta === 0 &&
          (usage === "investment" ? entry.vacancy_delta === 0 : entry.investment_return_delta === 0)
      );

      expect(center).toBeDefined();
      expect(center.breakeven_month).toBe(result.breakeven_month);
      center.breakeven_month = result.breakeven_month === null ? 1 : null;

      expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(false);
    }
  );

  it("rejects sensitivity applied deltas that do not match request clamping", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].main;
    request.mortgage.annual_rate = 0.002;
    const result = realEstateMainResult(request, "request-id");
    const negative = result.sensitivity.find((entry) => entry.mortgage_rate_delta === -0.01);
    negative.mortgage_rate_delta_applied = -0.01;

    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("rejects a self-consistent summary that reports the wrong first breakeven", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].main;
    const result = realEstateMainResult(request, "request-id");
    result.breakeven_month = 1;
    result.summary.breakeven_year = 0.1;

    expect(isRealEstateMainResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("rejects a monotonic sweep grid that was not generated by the request", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].sweep;
    const result = realEstateSweepResult(request, "request-id");
    result.prices[1] += 1;

    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("mirrors the engine's exact explicit and automatic price-grid rounding", () => {
    const baseRequest = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].sweep;
    const explicitRequest = { ...baseRequest, max_price: 40.5, price_steps: 10 };
    const explicitResult = realEstateSweepResult(explicitRequest, "request-id");
    expect(explicitResult.prices).toEqual([0, 4, 9, 14, 18, 22, 27, 32, 36, 40]);
    expect(isRealEstateSweepResultForRequest(explicitResult, explicitRequest, "request-id")).toBe(
      true
    );

    const automaticRequest = {
      ...baseRequest,
      max_price: 0,
      monthly_rent: 5000,
      price_steps: 10,
    };
    const automaticResult = realEstateSweepResult(automaticRequest, "request-id");
    expect(automaticResult.prices.at(-1)).toBe(2_000_000);
    expect(isRealEstateSweepResultForRequest(automaticResult, automaticRequest, "request-id")).toBe(
      true
    );
  });

  it("rejects a sweep scenario whose zero-price lane diverges from renting", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].sweep;
    const result = realEstateSweepResult(request, "request-id");
    result.scenarios.annuity[0] += 1;

    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("authenticates the first minimum as the only valid sweep sweet spot", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].sweep;
    const result = realEstateSweepResult(request, "request-id");
    result.scenarios.cash[1] = result.rent_fi_month - 1;
    result.scenarios.cash[2] = result.rent_fi_month - 2;
    result.sweet_spots.cash = {
      price: result.prices[2],
      fi_month: result.scenarios.cash[2],
    };
    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(true);

    result.sweet_spots.cash = {
      price: result.prices[1],
      fi_month: result.scenarios.cash[1],
    };
    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("authenticates the first finite positive-price minimum when renting is unavailable", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].sweep;
    const result = realEstateSweepResult(request, "request-id");
    result.rent_fi_month = null;
    for (const values of Object.values(result.scenarios)) values.fill(null);
    result.scenarios.cash[1] = 11;
    result.scenarios.cash[2] = 10;
    result.sweet_spots.cash = { price: result.prices[2], fi_month: 10 };

    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(true);

    result.sweet_spots.cash = { price: result.prices[1], fi_month: 11 };
    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(false);

    result.sweet_spots.cash = null;
    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(false);
  });

  it("authenticates the first worse-than-rent sweep transition as break-even", () => {
    const request = buildPlan({ reCfg: { ...reCfg, countries: ["br"] } }).requests[0].sweep;
    const result = realEstateSweepResult(request, "request-id");
    result.scenarios.annuity[2] = result.rent_fi_month + 1;
    result.breakeven_prices.annuity = result.prices[2];
    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(true);

    result.breakeven_prices.annuity = result.prices[3];
    expect(isRealEstateSweepResultForRequest(result, request, "request-id")).toBe(false);

    const unavailableResult = realEstateSweepResult(request, "request-id");
    unavailableResult.scenarios.annuity[1] = unavailableResult.rent_fi_month - 1;
    unavailableResult.scenarios.annuity[2] = null;
    unavailableResult.sweet_spots.annuity = {
      price: unavailableResult.prices[1],
      fi_month: unavailableResult.scenarios.annuity[1],
    };
    unavailableResult.breakeven_prices.annuity = unavailableResult.prices[2];
    expect(isRealEstateSweepResultForRequest(unavailableResult, request, "request-id")).toBe(true);
  });

  it("accepts the exact upfront-cash boundary", () => {
    const reToApi = vi.fn((selectedCountry, cagr, monthlySavings, convert) =>
      requestFor(selectedCountry, cagr, monthlySavings, convert, {
        property_price: 100000,
        initial_wealth: 30000,
        mortgage: { down_payment_pct: 0.2 },
        closing_costs: {
          transfer_tax_pct: 0.03,
          notary_pct: 0.01,
          broker_pct: 0.06,
        },
      })
    );

    expect(buildPlan({ reCfg: { ...reCfg, countries: ["de"] }, reToApi })).toBeDefined();
  });

  it("rejects a one-cent upfront-cash excess", () => {
    const reToApi = vi.fn((selectedCountry, cagr, monthlySavings, convert) =>
      requestFor(selectedCountry, cagr, monthlySavings, convert, {
        property_price: 100000,
        initial_wealth: 29999.99,
        mortgage: { down_payment_pct: 0.2 },
        closing_costs: {
          transfer_tax_pct: 0.03,
          notary_pct: 0.01,
          broker_pct: 0.06,
        },
      })
    );

    expect(() => buildPlan({ reCfg: { ...reCfg, countries: ["de"] }, reToApi })).toThrow(
      /must not exceed initial wealth/
    );
  });

  it("gates the automatic sweep at its exact floor-price affordability boundary", () => {
    const firstPositivePrice = 25_641;
    const requestAt = (initialWealth) =>
      vi.fn((country, cagr, monthlySavings, convert) =>
        requestFor(country, cagr, monthlySavings, convert, {
          property_price: firstPositivePrice,
          monthly_rent: 0,
          initial_wealth: initialWealth,
          mortgage: { down_payment_pct: 0.2 },
          closing_costs: { transfer_tax_pct: 0.03, notary_pct: 0.01, broker_pct: 0.06 },
        })
      );
    const exactUpfront = firstPositivePrice * 0.3;

    expect(
      buildPlan({ reCfg: { ...reCfg, countries: ["de"] }, reToApi: requestAt(exactUpfront) })
    ).toBeDefined();
    expect(() =>
      buildPlan({
        reCfg: { ...reCfg, countries: ["de"] },
        reToApi: requestAt(exactUpfront - 0.01),
      })
    ).toThrow(/must not exceed initial wealth/);
  });

  it("validates affordability after mixed-currency conversion", () => {
    const mixedCurrencyRequest = (initialWealthInUsd) =>
      vi.fn((country, cagr, monthlySavings, convert) =>
        requestFor(country, cagr, monthlySavings, convert, {
          property_price: convert(500000, "BRL", "EUR"),
          initial_wealth: convert(initialWealthInUsd, "USD", "EUR"),
          mortgage: { down_payment_pct: 0.2 },
          closing_costs: { transfer_tax_pct: 0.03, notary_pct: 0.01, broker_pct: 0.06 },
        })
      );

    expect(
      buildPlan({
        reCfg: { ...reCfg, countries: ["br"] },
        reToApi: mixedCurrencyRequest(30000 / 0.9),
      })
    ).toBeDefined();
    expect(() =>
      buildPlan({
        reCfg: { ...reCfg, countries: ["br"] },
        reToApi: mixedCurrencyRequest((30000 - 0.01) / 0.9),
      })
    ).toThrow(/must not exceed initial wealth/);
  });

  it.each([0, -0.5, Number.NaN])("rejects invalid FX rate %s before planning", (rate) => {
    expect(findInvalidFxRate({ "BRL/EUR": rate })).toBe("fxRates.BRL/EUR");
    expect(() => buildPlan({ fxRates: { "BRL/EUR": rate, "USD/EUR": 0.9 } })).toThrow(
      /positive finite number/
    );
  });

  it("enforces the canonical 2025 German investment-sale policy", () => {
    const deInvestment = (taxPatch) =>
      vi.fn((country, cagr, monthlySavings, convert) =>
        requestFor(country, cagr, monthlySavings, convert, {
          usage: "investment",
          tax_on_sale: taxPolicy("de", {
            capital_gains_pct: 0.42,
            depreciation_claimed_annual: 0,
            ...taxPatch,
          }),
        })
      );

    const plan = buildPlan({ reCfg: { ...reCfg, countries: ["de"] }, reToApi: deInvestment({}) });
    expect(plan.requests[0].sweep.depreciation_reference_price).toBe(
      plan.requests[0].main.property_price
    );
    expect(validateRealEstateSweepRequest(plan.requests[0].sweep).valid).toBe(true);
    expect(
      validateRealEstateSweepRequest({
        ...plan.requests[0].sweep,
        depreciation_reference_price: null,
      }).errors
    ).toContainEqual(expect.objectContaining({ path: "depreciation_reference_price" }));
    expect(() =>
      buildPlan({
        reCfg: { ...reCfg, countries: ["de"] },
        reToApi: deInvestment({ capital_gains_pct: 0 }),
      })
    ).toThrow(/sale-tax policy/);
    expect(() =>
      buildPlan({
        reCfg: { ...reCfg, countries: ["de"] },
        reToApi: deInvestment({ depreciation_claimed_annual: null }),
      })
    ).toThrow(/sale-tax policy/);
  });

  it("enforces Brazilian progressive-rate and reinvestment-exemption coupling", () => {
    const brRequest = (taxPatch) =>
      vi.fn((country, cagr, monthlySavings, convert) =>
        requestFor(country, cagr, monthlySavings, convert, {
          tax_on_sale: taxPolicy("br", taxPatch),
        })
      );

    expect(
      buildPlan({
        reCfg: { ...reCfg, countries: ["br"] },
        reToApi: brRequest({
          br_exemption: "residential_reinvestment",
          br_reinvestment_pct: 0.5,
        }),
      })
    ).toBeDefined();
    for (const taxPatch of [
      { capital_gains_pct: 0.15 },
      { holding_period_exempt_years: 10 },
      { br_exemption: "residential_reinvestment", br_reinvestment_pct: 0 },
      { br_exemption: "none", br_reinvestment_pct: 0.5 },
    ]) {
      expect(() =>
        buildPlan({
          reCfg: { ...reCfg, countries: ["br"] },
          reToApi: brRequest(taxPatch),
        })
      ).toThrow(/sale-tax policy/);
    }
  });
});
