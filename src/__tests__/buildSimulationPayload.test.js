import { describe, it, expect } from "vitest";
import { buildSimulationPayload } from "../features/retirement/buildSimulationPayload";

const baseCfg = (overrides = {}) => ({
  initialWealth: 600_000,
  simulationYears: 30,
  displayYears: 30,
  nSims: 2000,
  blockMin: 6,
  blockMax: 24,
  glide: {
    startWeights: [{ ticker: "SPY", weight: 1.0 }],
    endWeights: [{ ticker: "SPY", weight: 1.0 }],
    glideYears: 0,
  },
  savings: { monthlyContribution: 1500, startYear: 0 },
  retirement: {
    method: "fixed_real",
    monthlyWithdrawal: 5000,
    withdrawalRate: 4,
    startYear: 10,
  },
  tax: {
    capitalGains: 26.375,
    dividend: 26.375,
    income: 0,
    divYield: 2,
    gainFraction: 85,
  },
  orderCost: 25,
  orderCostPct: 0.1,
  fire: { fiMultiple: 30 },
  customMilestones: [1_000_000, 2_000_000, 5_000_000],
  phases: [],
  ...overrides,
});

describe("buildSimulationPayload — top-level shape", () => {
  it("emits the snake_case fields the FastAPI SimulationRequest expects", () => {
    const body = buildSimulationPayload(baseCfg());
    expect(body).toMatchObject({
      tickers: ["SPY"],
      initial_wealth: 600_000,
      simulation_years: 30,
      display_years: 30,
      n_simulations: 2000,
      block_min_months: 6,
      block_max_months: 24,
      withdrawal_multiplier: 360,
      milestones_withdrawal: [3000, 5000, 7500, 10000],
      data_source: "yfinance",
      seed: null,
    });
    expect(body.glide.start_weights).toEqual([{ ticker: "SPY", weight: 1.0 }]);
    expect(body.savings.monthly_contribution).toBe(1500);
    expect(body.tax).not.toHaveProperty("income_rate");
  });

  it("respects nSimsCap so ScenarioCompare does not run 4×2000 sims", () => {
    const body = buildSimulationPayload(baseCfg({ nSims: 5000 }), { nSimsCap: 1000 });
    expect(body.n_simulations).toBe(1000);
  });

  it("does not cap when nSimsCap is omitted (live-run path)", () => {
    const body = buildSimulationPayload(baseCfg({ nSims: 5000 }));
    expect(body.n_simulations).toBe(5000);
  });

  it("forwards optional deterministic seed to the API", () => {
    const body = buildSimulationPayload(baseCfg({ seed: 42 }));
    expect(body.seed).toBe(42);
  });

  it("matches the API's canonical ticker identity for valid trimmed lowercase config", () => {
    const persisted = baseCfg({
      glide: {
        startWeights: [
          { ticker: " spy ", weight: 0.6 },
          { ticker: "gld", weight: 0.4 },
        ],
        endWeights: [
          { ticker: "SPY", weight: 0.5 },
          { ticker: " gLd ", weight: 0.5 },
        ],
        glideYears: 5,
      },
      phases: [
        {
          name: "Retirement",
          startYear: 10,
          portfolioWeights: [
            { ticker: " spy", weight: 0.4 },
            { ticker: "GLD ", weight: 0.6 },
          ],
        },
      ],
    });
    const canonical = baseCfg({
      glide: {
        startWeights: [
          { ticker: "SPY", weight: 0.6 },
          { ticker: "GLD", weight: 0.4 },
        ],
        endWeights: [
          { ticker: "SPY", weight: 0.5 },
          { ticker: "GLD", weight: 0.5 },
        ],
        glideYears: 5,
      },
      phases: [
        {
          name: "Retirement",
          startYear: 10,
          portfolioWeights: [
            { ticker: "SPY", weight: 0.4 },
            { ticker: "GLD", weight: 0.6 },
          ],
        },
      ],
    });

    const body = buildSimulationPayload(persisted);
    expect(body).toEqual(buildSimulationPayload(canonical));
    expect(body.tickers).toEqual(["SPY", "GLD"]);
    expect(body.phases[0].portfolio_weights.map(({ ticker }) => ticker)).toEqual(["SPY", "GLD"]);
  });

  it("emits every non-transport SimulationRequest field explicitly", () => {
    const body = buildSimulationPayload(baseCfg());
    expect(Object.keys(body).sort()).toEqual(
      [
        "block_max_months",
        "block_min_months",
        "data_source",
        "denomination",
        "display_years",
        "glide",
        "initial_wealth",
        "milestones_equity",
        "milestones_withdrawal",
        "n_simulations",
        "order_cost",
        "order_cost_pct",
        "phases",
        "retirement",
        "savings",
        "seed",
        "simulation_years",
        "tax",
        "tickers",
        "withdrawal_multiplier",
      ].sort()
    );
  });

  it("defaults denomination to USD", () => {
    const body = buildSimulationPayload(baseCfg());
    expect(body.denomination).toBe("USD");
  });

  it("forwards EUR denomination", () => {
    const body = buildSimulationPayload(baseCfg({ denomination: "EUR" }));
    expect(body.denomination).toBe("EUR");
  });

  it("keeps FI and custom milestones even when current wealth already exceeds them", () => {
    const body = buildSimulationPayload(
      baseCfg({
        initialWealth: 2_000_000,
        retirement: {
          method: "fixed_real",
          monthlyWithdrawal: 3000,
          withdrawalRate: 4,
          startYear: 10,
        },
        customMilestones: [1_000_000],
      })
    );

    expect(body.milestones_equity).toEqual([1_000_000, 1_080_000]);
  });

  it("uses explicit FIRE expenses for FI identity when phases override legacy cash flows", () => {
    const body = buildSimulationPayload(
      baseCfg({
        fire: { fiMultiple: 30, monthlyExpenses: 3000, monthlySavings: 2000 },
        retirement: {
          method: "fixed_real",
          monthlyWithdrawal: 9000,
          withdrawalRate: 4,
          startYear: 10,
        },
        phases: [
          {
            name: "Retirement",
            startYear: 0,
            endYear: null,
            monthlyContribution: 0,
            monthlyWithdrawal: 1000,
            withdrawalMethod: "fixed_real",
            withdrawalRate: 4,
          },
        ],
        customMilestones: [],
      })
    );

    expect(body.milestones_equity).toEqual([1_080_000]);
    expect(body.withdrawal_multiplier).toBe(360);
  });
});

describe("buildSimulationPayload — guardrails serialisation (F2 contract)", () => {
  it("emits guardrails: null when method != guyton_klinger, even if cfg has stale guardrails", () => {
    const cfg = baseCfg({
      retirement: {
        method: "fixed_real",
        monthlyWithdrawal: 5000,
        withdrawalRate: 4,
        startYear: 10,
        guardrails: { initialRate: 4, adjustmentPct: 10, noCutLastYears: 15 },
      },
    });
    const body = buildSimulationPayload(cfg);
    expect(body.retirement.guardrails).toBeNull();
  });

  it("emits null when method=GK but guardrails missing — engine F2 will fail loud (correct)", () => {
    const cfg = baseCfg({
      retirement: {
        method: "guyton_klinger",
        monthlyWithdrawal: 0,
        withdrawalRate: 4,
        startYear: 10,
        guardrails: null,
      },
    });
    const body = buildSimulationPayload(cfg);
    expect(body.retirement.guardrails).toBeNull();
  });

  it("expands UI's symmetric adjustmentPct into engine's cut_pct = raise_pct", () => {
    const cfg = baseCfg({
      retirement: {
        method: "guyton_klinger",
        monthlyWithdrawal: 0,
        withdrawalRate: 4,
        startYear: 10,
        guardrails: {
          initialRate: 3.5,
          upperGuardPct: 20,
          lowerGuardPct: 20,
          adjustmentPct: 12,
          noCutLastYears: 10,
        },
      },
    });
    const body = buildSimulationPayload(cfg);
    expect(body.retirement.guardrails).toEqual({
      initial_rate: 0.035,
      upper_guard_pct: 0.2,
      lower_guard_pct: 0.2,
      cut_pct: 0.12,
      raise_pct: 0.12,
      no_cut_last_years: 10,
    });
  });

  it("falls back to legacy cutPct/raisePct when adjustmentPct missing (migration safety)", () => {
    const cfg = baseCfg({
      retirement: {
        method: "guyton_klinger",
        monthlyWithdrawal: 0,
        withdrawalRate: 4,
        startYear: 10,
        guardrails: {
          initialRate: 4,
          upperGuardPct: 20,
          lowerGuardPct: 20,
          cutPct: 12,
          raisePct: 8,
          noCutLastYears: 15,
        },
      },
    });
    const body = buildSimulationPayload(cfg);
    expect(body.retirement.guardrails.cut_pct).toBe(0.12);
    expect(body.retirement.guardrails.raise_pct).toBe(0.12);
  });

  it("F23: legacy cutPct wins over deep-merge-seeded adjustmentPct=10 (preserves user intent)", () => {
    const cfg = baseCfg({
      retirement: {
        method: "guyton_klinger",
        monthlyWithdrawal: 0,
        withdrawalRate: 4,
        startYear: 10,
        guardrails: {
          initialRate: 4,
          upperGuardPct: 20,
          lowerGuardPct: 20,
          adjustmentPct: 10,
          cutPct: 12,
          raisePct: 8,
          noCutLastYears: 15,
        },
      },
    });
    const body = buildSimulationPayload(cfg);
    expect(body.retirement.guardrails.cut_pct).toBe(0.12);
    expect(body.retirement.guardrails.raise_pct).toBe(0.12);
  });
});

describe("buildSimulationPayload — phases (multi-phase guardrails)", () => {
  it("propagates per-phase GK guardrails", () => {
    const cfg = baseCfg({
      phases: [
        {
          name: "Saving",
          startYear: 0,
          endYear: 10,
          monthlyContribution: 1500,
          monthlyWithdrawal: 0,
          withdrawalMethod: "fixed_real",
          withdrawalRate: 4,
        },
        {
          name: "Retirement",
          startYear: 10,
          endYear: null,
          monthlyContribution: 0,
          monthlyWithdrawal: 0,
          withdrawalMethod: "guyton_klinger",
          withdrawalRate: 4,
          guardrails: {
            initialRate: 3.5,
            upperGuardPct: 20,
            lowerGuardPct: 20,
            adjustmentPct: 10,
            noCutLastYears: 10,
          },
        },
      ],
    });
    const body = buildSimulationPayload(cfg);
    expect(body.phases).toHaveLength(2);
    expect(body.phases[0].guardrails).toBeNull();
    expect(body.phases[0].portfolio_weights).toBeNull();
    expect(body.phases[1].guardrails).toEqual({
      initial_rate: 0.035,
      upper_guard_pct: 0.2,
      lower_guard_pct: 0.2,
      cut_pct: 0.1,
      raise_pct: 0.1,
      no_cut_last_years: 10,
    });
  });

  it("propagates per-phase portfolio_weights and includes their tickers", () => {
    const cfg = baseCfg({
      glide: {
        startWeights: [{ ticker: "SPY", weight: 1 }],
        endWeights: [{ ticker: "SPY", weight: 1 }],
        glideYears: 0,
      },
      phases: [
        {
          name: "Alt Allocation",
          startYear: 5,
          endYear: 10,
          monthlyContribution: 0,
          monthlyWithdrawal: 0,
          withdrawalMethod: "fixed_real",
          withdrawalRate: 4,
          portfolioWeights: [
            { ticker: "SPY", weight: 0.4 },
            { ticker: "GLD", weight: 0.6 },
          ],
        },
      ],
    });

    const body = buildSimulationPayload(cfg);

    expect(body.tickers).toEqual(["SPY", "GLD"]);
    expect(body.phases[0].portfolio_weights).toEqual([
      { ticker: "SPY", weight: 0.4 },
      { ticker: "GLD", weight: 0.6 },
    ]);
  });

  it("submits valid phases in the same canonical chronological order as the API", () => {
    const body = buildSimulationPayload(
      baseCfg({
        phases: [
          {
            name: "Retirement",
            startYear: 10,
            endYear: null,
            monthlyWithdrawal: 5000,
          },
          {
            name: "Savings",
            startYear: 0,
            endYear: 10,
            monthlyContribution: 1500,
          },
        ],
      })
    );

    expect(body.phases.map((phase) => phase.name)).toEqual(["Savings", "Retirement"]);
    expect(body.phases.every((phase) => phase.portfolio_weights === null)).toBe(true);
  });
});

describe("buildSimulationPayload — defensive defaults", () => {
  it("does not blow up on a bare cfg ({}); sends null/empty fields the API will then reject explicitly", () => {
    const body = buildSimulationPayload({});
    expect(body.tickers).toEqual([]);
    expect(body.phases).toEqual([]);
    expect(body.retirement.guardrails).toBeNull();
  });

  it("preserves explicit malformed values instead of coercing them through defaults", () => {
    const body = buildSimulationPayload(
      baseCfg({
        nSims: "2000",
        glide: {
          startWeights: [{ ticker: "SPY", weight: "1" }],
          endWeights: null,
          glideYears: null,
        },
        retirement: {
          method: "fixed_real",
          monthlyWithdrawal: null,
          withdrawalRate: "4",
          startYear: null,
        },
        tax: { capitalGains: null, dividend: "15", income: 0, divYield: 2, gainFraction: 85 },
        fire: { fiMultiple: null, monthlyExpenses: null },
        customMilestones: null,
        phases: null,
      }),
      { nSimsCap: 1000 }
    );

    expect(body).toMatchObject({
      n_simulations: "2000",
      glide: {
        start_weights: [{ ticker: "SPY", weight: "1" }],
        end_weights: null,
        glide_years: null,
      },
      retirement: {
        monthly_withdrawal: null,
        withdrawal_rate: "4",
        start_year: null,
      },
      tax: { capital_gains_rate: null, dividend_rate: "15" },
      milestones_equity: null,
      withdrawal_multiplier: null,
      phases: null,
    });
  });
});
