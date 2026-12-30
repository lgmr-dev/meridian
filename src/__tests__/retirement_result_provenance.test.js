import { describe, expect, it } from "vitest";
import {
  buildSimulationResultIdentity,
  hasActiveWithdrawal,
  immutableSnapshot,
  isCompleteSimulationResultEnvelope,
  isRenderableRetirementResult,
  isRetirementResultForRequest,
  isSupportedRetirementResult,
  simulationResultMatchesIdentity,
} from "../features/retirement/resultProvenance";
import { validateRetirementConfig } from "../features/retirement/inputValidation";

describe("immutable retirement identity snapshots", () => {
  it("rejects non-finite numbers before JSON serialization can erase them", () => {
    expect(() => immutableSnapshot({ nested: [1, Number.NaN] })).toThrow(/non-finite/);
    expect(() => immutableSnapshot({ value: Number.POSITIVE_INFINITY })).toThrow(/non-finite/);
  });
});

const config = () => ({
  schemaVersion: 2,
  initialWealth: 100000,
  simulationYears: 1,
  displayYears: 1,
  nSims: 100,
  blockMin: 1,
  blockMax: 2,
  glide: {
    startWeights: [{ ticker: "SPY", weight: 1 }],
    endWeights: [{ ticker: "SPY", weight: 1 }],
    glideYears: 0,
  },
  savings: { monthlyContribution: 9999, startYear: 0 },
  retirement: {
    method: "fixed_real",
    monthlyWithdrawal: 8888,
    withdrawalRate: 4,
    startYear: 0,
  },
  fire: {
    monthlyExpenses: 3000,
    monthlySavings: 2000,
    fiMultiple: 30,
    yieldMode: "custom",
    customYield: 5,
    incomeAllocation: 80,
  },
  tax: { capitalGains: 0, dividend: 0, income: 0, divYield: 0, gainFraction: 85 },
  customMilestones: [],
  phases: [],
});

const milestoneStats = (overrides = {}) => ({
  probability: 1,
  never_pct: 0,
  p90_months: 0,
  p50_months: 1,
  p10_months: 2,
  ...overrides,
});

const defaultMilestones = () => ({
  equity: { 1080000: milestoneStats() },
  withdrawal: Object.fromEntries(
    [3000, 5000, 7500, 10000].map((target) => [
      target,
      milestoneStats({ portfolio_needed: target * 360 }),
    ])
  ),
});

const requestFor = (source = config(), options) =>
  buildSimulationResultIdentity(source, options).requestPayload;

const result = (overrides = {}, request = requestFor()) => {
  const candidate = {
    schema_version: 6,
    simulation_months: request.simulation_years * 12,
    request_identity: Object.fromEntries(
      Object.entries(request).filter(([key]) => key !== "request_id")
    ),
    display_months: 12,
    months: Array.from({ length: 13 }, (_, month) => month),
    percentiles: Object.fromEntries(
      ["p5", "p10", "p25", "p50", "p75", "p90", "p95"].map((key) => [
        key,
        Array.from({ length: 13 }, (_, month) => request.initial_wealth + month),
      ])
    ),
    survival: Array(13).fill(1),
    sample_paths: [Array.from({ length: 13 }, (_, month) => request.initial_wealth + month)],
    extreme_paths: {
      best: Array.from({ length: 13 }, (_, month) => request.initial_wealth + month),
      worst: Array.from({ length: 13 }, (_, month) => request.initial_wealth + month),
    },
    ruin_rate: 0,
    history_months: 120,
    history_start: "2015-01-31",
    history_end: "2024-12-31",
    retire_month: 0,
    survival_retire_plus_30_month: 12,
    survival_retire_plus_30_clipped: true,
    cumulative_survival_retire_plus_30: 1,
    n_simulations: 100,
    milestones: defaultMilestones(),
    total_cagr: 0.05,
    phases: [
      { name: "Savings", start_month: 0, type: "saving" },
      { name: "Retirement", start_month: 0, type: "withdrawal" },
    ],
    vulnerability_score: 0.25,
    vulnerability_horizon_months: 60,
    vulnerability_horizon_months_actual: 12,
    vulnerability_horizon_clipped: true,
    vulnerability_target_month: 12,
    ...overrides,
  };
  if (!Object.prototype.hasOwnProperty.call(overrides, "vulnerability_progression")) {
    candidate.vulnerability_progression =
      candidate.vulnerability_score == null
        ? []
        : Array.from({ length: candidate.vulnerability_horizon_months_actual + 1 }, (_, month) =>
            month === 0 ? 0 : candidate.vulnerability_score
          );
  }
  return candidate;
};

const envelope = (identity, simulationResult = result({}, identity.requestPayload)) => ({
  result: simulationResult,
  resultKey: identity.key,
  resultInputKey: identity.requestKey,
  resultRequestPayload: identity.requestPayload,
  resultConfig: identity.displayConfig,
  resultDataSource: identity.dataSource,
  resultDenomination: identity.denomination,
});

describe("Retirement simulation result identity", () => {
  it("derives withdrawal activity only from the selected method", () => {
    expect(
      hasActiveWithdrawal({
        withdrawal_method: "fixed_real",
        monthly_withdrawal: 0,
        withdrawal_rate: 0.04,
        guardrails: { initial_rate: 0.04 },
      })
    ).toBe(false);
    expect(
      hasActiveWithdrawal({
        withdrawal_method: "fixed_real",
        monthly_withdrawal: 5000,
        withdrawal_rate: 0,
        guardrails: null,
      })
    ).toBe(true);
    expect(
      hasActiveWithdrawal({
        withdrawal_method: "pct_portfolio",
        monthly_withdrawal: 5000,
        withdrawal_rate: 0,
        guardrails: null,
      })
    ).toBe(false);
    expect(
      hasActiveWithdrawal({
        withdrawal_method: "pct_portfolio",
        monthly_withdrawal: 0,
        withdrawal_rate: 0.04,
        guardrails: null,
      })
    ).toBe(true);
    expect(
      hasActiveWithdrawal({
        withdrawal_method: "guyton_klinger",
        monthly_withdrawal: 0,
        withdrawal_rate: 0,
        guardrails: { initial_rate: 0.04 },
      })
    ).toBe(true);
    expect(
      hasActiveWithdrawal({
        withdrawal_method: "guyton_klinger",
        monthly_withdrawal: 5000,
        withdrawal_rate: 0.04,
        guardrails: { initial_rate: 0 },
      })
    ).toBe(false);
    expect(
      hasActiveWithdrawal({
        withdrawal_method: "guyton_klinger",
        monthly_withdrawal: 5000,
        withdrawal_rate: 0.04,
        guardrails: { initial_rate: null },
      })
    ).toBe(false);
  });

  it("authenticates a zero-rate percentage phase with stale fixed amount as saving", () => {
    const source = {
      ...config(),
      phases: [
        {
          name: "Dormant percentage phase",
          startYear: 0,
          endYear: null,
          monthlyContribution: 0,
          monthlyWithdrawal: 5000,
          withdrawalMethod: "pct_portfolio",
          withdrawalRate: 0,
        },
      ],
    };
    const identity = buildSimulationResultIdentity(source);
    const candidate = result(
      {
        retire_month: 999999,
        survival_retire_plus_30_month: null,
        survival_retire_plus_30_clipped: false,
        cumulative_survival_retire_plus_30: null,
        phases: [{ name: "Dormant percentage phase", start_month: 0, type: "saving" }],
        vulnerability_score: null,
        vulnerability_horizon_months_actual: null,
        vulnerability_horizon_clipped: false,
        vulnerability_target_month: null,
      },
      identity.requestPayload
    );

    expect(isRetirementResultForRequest(candidate, identity.requestPayload)).toBe(true);
    expect(
      isRetirementResultForRequest(
        { ...candidate, retire_month: 0, phases: [{ ...candidate.phases[0], type: "withdrawal" }] },
        identity.requestPayload
      )
    ).toBe(false);
  });

  it("is stable across object-key order and carries request/display snapshots", () => {
    const source = config();
    const first = buildSimulationResultIdentity(source, {
      dataSource: "sharadar",
      denomination: "EUR",
    });
    const reordered = Object.fromEntries(Object.entries(config()).reverse());
    const second = buildSimulationResultIdentity(reordered, {
      dataSource: "sharadar",
      denomination: "EUR",
    });

    expect(first.key).toBe(second.key);
    expect(first.requestPayload).toMatchObject({
      data_source: "sharadar",
      denomination: "EUR",
      milestones_equity: [1_080_000],
    });
    expect(first.displayConfig.fire.monthlyExpenses).toBe(3000);
    expect(first.displayConfig).toMatchObject({ denomination: "EUR", dataSource: "sharadar" });
    source.fire.monthlyExpenses = 9999;
    expect(first.displayConfig.fire.monthlyExpenses).toBe(3000);
  });

  it("distinguishes denomination, provider, and FIRE presentation assumptions", () => {
    const base = buildSimulationResultIdentity(config());
    expect(buildSimulationResultIdentity(config(), { denomination: "EUR" }).key).not.toBe(base.key);
    expect(buildSimulationResultIdentity(config(), { dataSource: "sharadar" }).key).not.toBe(
      base.key
    );
    expect(
      buildSimulationResultIdentity({
        ...config(),
        fire: { ...config().fire, customYield: 6 },
      }).key
    ).not.toBe(base.key);
  });

  it("requires complete provenance and becomes fresh again on exact restore", () => {
    const original = buildSimulationResultIdentity(config());
    const changed = buildSimulationResultIdentity({ ...config(), displayYears: 9 });
    const stored = envelope(original);

    expect(isCompleteSimulationResultEnvelope(stored)).toBe(true);
    expect(simulationResultMatchesIdentity(stored, original)).toBe(true);
    expect(simulationResultMatchesIdentity(stored, changed)).toBe(false);
    expect(simulationResultMatchesIdentity(stored, original)).toBe(true);
    expect(
      simulationResultMatchesIdentity({ result: stored.result, resultKey: original.key }, original)
    ).toBe(false);
  });

  it("binds trusted output to the exact submitted request semantics", () => {
    const identity = buildSimulationResultIdentity(config());
    const request = identity.requestPayload;
    const valid = result({
      milestones: {
        equity: { 1080000: milestoneStats() },
        withdrawal: defaultMilestones().withdrawal,
      },
    });

    expect(isRetirementResultForRequest(valid, request)).toBe(true);
    expect(
      isRetirementResultForRequest({ ...valid, cumulative_survival_retire_plus_30: 0.5 }, request)
    ).toBe(false);
    expect(
      isRetirementResultForRequest(valid, {
        ...request,
        milestones_equity: [1_080_000.5],
      })
    ).toBe(false);
    expect(
      isRetirementResultForRequest(valid, {
        ...request,
        milestones_equity: [1_080_000, 1_080_000],
      })
    ).toBe(false);
    expect(isRetirementResultForRequest(valid, { ...request, display_years: 2 })).toBe(false);
    expect(isRetirementResultForRequest(valid, { ...request, n_simulations: 99 })).toBe(false);
    expect(
      isRetirementResultForRequest(
        result({ phases: [{ ...result().phases[0], name: "Fabricated" }, result().phases[1]] }),
        request
      )
    ).toBe(false);
    expect(
      isRetirementResultForRequest(
        result({ milestones: { equity: { 999: milestoneStats() }, withdrawal: {} } }),
        request
      )
    ).toBe(false);
    expect(
      isRetirementResultForRequest(
        result({
          milestones: {
            equity: {},
            withdrawal: { 3000: milestoneStats({ portfolio_needed: 123 }) },
          },
        }),
        request
      )
    ).toBe(false);
  });

  it.each([
    ["simulation horizon", (request) => ({ ...request, simulation_years: 3 })],
    [
      "weights",
      (request) => ({
        ...request,
        tickers: ["SPY", "GLD"],
        glide: {
          ...request.glide,
          start_weights: [
            { ticker: "SPY", weight: 0.6 },
            { ticker: "GLD", weight: 0.4 },
          ],
          end_weights: [
            { ticker: "SPY", weight: 0.5 },
            { ticker: "GLD", weight: 0.5 },
          ],
        },
      }),
    ],
    [
      "tax",
      (request) => ({
        ...request,
        tax: { ...request.tax, capital_gains_rate: 0.1 },
      }),
    ],
    ["seed", (request) => ({ ...request, seed: 123 })],
    ["provider", (request) => ({ ...request, data_source: "sharadar" })],
    ["denomination", (request) => ({ ...request, denomination: "EUR" })],
  ])("rejects a %s mismatch in the complete request identity", (_family, mutate) => {
    const request = requestFor({ ...config(), simulationYears: 2 });
    expect(isRetirementResultForRequest(result({}, request), mutate(request))).toBe(false);
  });

  it("authenticates the full simulation horizon and every derivable opening value", () => {
    const request = requestFor();
    const valid = result({}, request);
    const wrongPercentiles = Object.fromEntries(
      Object.entries(valid.percentiles).map(([key, values]) => [
        key,
        [request.initial_wealth - 1, ...values.slice(1)],
      ])
    );

    expect(isRetirementResultForRequest(valid, request)).toBe(true);
    expect(
      isRetirementResultForRequest(
        result({ simulation_months: valid.simulation_months + 1 }, request),
        request
      )
    ).toBe(false);
    expect(
      isRetirementResultForRequest(result({ percentiles: wrongPercentiles }, request), request)
    ).toBe(false);
    expect(
      isRetirementResultForRequest(
        result(
          {
            sample_paths: [[request.initial_wealth - 1, ...valid.sample_paths[0].slice(1)]],
          },
          request
        ),
        request
      )
    ).toBe(false);
    expect(
      isRetirementResultForRequest(
        result({ survival: [0, ...valid.survival.slice(1)] }, request),
        request
      )
    ).toBe(false);
  });

  it("requires exact requested milestone sets while treating target order as non-semantic", () => {
    const request = buildSimulationResultIdentity(config()).requestPayload;
    const valid = result();

    expect(isRetirementResultForRequest(valid, request)).toBe(true);
    expect(
      isRetirementResultForRequest(
        result({ milestones: { ...defaultMilestones(), equity: {} } }),
        request
      )
    ).toBe(false);
    expect(
      isRetirementResultForRequest(
        result({
          milestones: {
            ...defaultMilestones(),
            withdrawal: Object.fromEntries(Object.entries(defaultMilestones().withdrawal).slice(1)),
          },
        }),
        request
      )
    ).toBe(false);
    expect(
      isRetirementResultForRequest(
        result({
          milestones: {
            equity: { ...defaultMilestones().equity, 999: milestoneStats() },
            withdrawal: defaultMilestones().withdrawal,
          },
        }),
        request
      )
    ).toBe(false);
    expect(
      isRetirementResultForRequest(
        result({
          milestones: {
            equity: defaultMilestones().equity,
            withdrawal: {
              ...defaultMilestones().withdrawal,
              20000: milestoneStats({ portfolio_needed: 20000 * 360 }),
            },
          },
        }),
        request
      )
    ).toBe(false);
    expect(
      isRetirementResultForRequest(valid, {
        ...request,
        milestones_equity: [...request.milestones_equity].reverse(),
        milestones_withdrawal: [10000, 3000, 7500, 5000],
      })
    ).toBe(true);
    expect(
      isRetirementResultForRequest(valid, {
        ...request,
        milestones_withdrawal: [3000, 3000, 5000, 7500, 10000],
      })
    ).toBe(false);
  });

  it("uses the shared 100-Unicode-code-point phase-name boundary for result trust", () => {
    const acceptedName = "🚀".repeat(61);
    const acceptedConfig = {
      ...config(),
      orderCost: 0,
      orderCostPct: 0,
      phases: [
        {
          name: acceptedName,
          startYear: 0,
          endYear: 0.5,
          monthlyContribution: 100,
          monthlyWithdrawal: 0,
          withdrawalMethod: "fixed_real",
          withdrawalRate: 4,
        },
        {
          name: "Retirement",
          startYear: 0.5,
          endYear: null,
          monthlyContribution: 0,
          monthlyWithdrawal: 100,
          withdrawalMethod: "fixed_real",
          withdrawalRate: 4,
        },
      ],
    };
    const identity = buildSimulationResultIdentity(acceptedConfig);
    const acceptedResult = result(
      {
        retire_month: 6,
        phases: [
          { name: acceptedName, start_month: 0, type: "saving" },
          { name: "Retirement", start_month: 6, type: "withdrawal" },
        ],
        vulnerability_horizon_months_actual: 6,
      },
      identity.requestPayload
    );

    expect(validateRetirementConfig(acceptedConfig)).toMatchObject({ valid: true });
    expect(isRetirementResultForRequest(acceptedResult, identity.requestPayload)).toBe(true);

    const rejectedName = "🚀".repeat(101);
    const rejectedConfig = {
      ...acceptedConfig,
      phases: [{ ...acceptedConfig.phases[0], name: rejectedName }, acceptedConfig.phases[1]],
    };
    expect(validateRetirementConfig(rejectedConfig)).toMatchObject({ valid: false });
    expect(
      isSupportedRetirementResult(
        result({
          phases: [
            { name: rejectedName, start_month: 0, type: "saving" },
            { name: "Retirement", start_month: 0, type: "withdrawal" },
          ],
        })
      )
    ).toBe(false);
  });

  it("allows milestone crossings beyond display only within the submitted simulation horizon", () => {
    const identity = buildSimulationResultIdentity({ ...config(), simulationYears: 2 });
    const candidate = result(
      {
        milestones: {
          equity: {
            1080000: {
              probability: 1,
              never_pct: 0,
              p90_months: 13,
              p50_months: 18,
              p10_months: 24,
            },
          },
          withdrawal: defaultMilestones().withdrawal,
        },
      },
      identity.requestPayload
    );

    expect(isSupportedRetirementResult(candidate)).toBe(true);
    expect(isRetirementResultForRequest(candidate, identity.requestPayload)).toBe(true);
    expect(
      isRetirementResultForRequest(
        result(
          {
            milestones: {
              equity: {
                1080000: {
                  probability: 1,
                  never_pct: 0,
                  p90_months: 13,
                  p50_months: 18,
                  p10_months: 25,
                },
              },
              withdrawal: defaultMilestones().withdrawal,
            },
          },
          identity.requestPayload
        ),
        identity.requestPayload
      )
    ).toBe(false);
  });

  it.each([
    [
      "equity",
      {
        probability: 0.5,
        never_pct: 0.5,
        p90_months: null,
        p50_months: null,
        p10_months: null,
      },
    ],
    [
      "withdrawal",
      {
        probability: 0,
        never_pct: 1,
        p90_months: 1,
        p50_months: 2,
        p10_months: 3,
        portfolio_needed: 1_080_000,
      },
    ],
    [
      "equity",
      {
        probability: 0.5,
        never_pct: 0.5,
        p90_months: 1,
        p50_months: null,
        p10_months: 3,
      },
    ],
  ])("rejects %s milestone probability and crossing-time contradictions", (kind, stats) => {
    const identity = buildSimulationResultIdentity(config());
    const candidate = result(
      {
        milestones: {
          equity: kind === "equity" ? { 1080000: stats } : defaultMilestones().equity,
          withdrawal: kind === "withdrawal" ? { 3000: stats } : defaultMilestones().withdrawal,
        },
      },
      identity.requestPayload
    );

    expect(isSupportedRetirementResult(candidate)).toBe(false);
    expect(isRetirementResultForRequest(candidate, identity.requestPayload)).toBe(false);
  });

  it("requires response schema v6 and never authenticates a legacy result with a current key", () => {
    const identity = buildSimulationResultIdentity(config());
    const legacy = result({
      schema_version: 4,
      display_months: 2,
      months: [0, 1],
    });
    const stored = envelope(identity, legacy);

    expect(isRenderableRetirementResult(legacy)).toBe(false);
    expect(isSupportedRetirementResult(legacy)).toBe(false);
    expect(simulationResultMatchesIdentity(stored, identity)).toBe(false);
    const missingIdentity = result();
    delete missingIdentity.request_identity;
    expect(isSupportedRetirementResult(missingIdentity)).toBe(false);
  });

  it("rejects malformed or non-finite legacy arrays before rendering or matching", () => {
    const identity = buildSimulationResultIdentity(config());
    const malformed = [
      result({ months: [0] }),
      result({ survival: [1] }),
      result({ percentiles: { ...result().percentiles, p50: [100, Number.NaN] } }),
      result({ display_months: -1 }),
    ];

    for (const candidate of malformed) {
      expect(isSupportedRetirementResult(candidate)).toBe(false);
      expect(isRenderableRetirementResult(candidate)).toBe(false);
      expect(simulationResultMatchesIdentity(envelope(identity, candidate), identity)).toBe(false);
    }
  });

  it("rejects malformed schema-v6 metadata and every trusted cross-field relationship", () => {
    const valid = result();
    const missingSamplePaths = result();
    delete missingSamplePaths.sample_paths;
    const malformed = [
      result({ survival_retire_plus_30_month: 999 }),
      result({ survival_retire_plus_30_clipped: false }),
      result({ total_cagr: Number.NaN }),
      result({ total_cagr: -1.01 }),
      result({ n_simulations: 0 }),
      result({ history_start: "not-a-date" }),
      result({ history_start: "2015-01-30" }),
      result({ history_start: "2025-01-31", history_end: "2024-12-31" }),
      result({ history_start: "2024-01-31", history_end: "2024-01-31" }),
      result({ sample_paths: [[100]] }),
      result({ sample_paths: [[100, -1]] }),
      result({ sample_paths: [] }),
      result({ sample_paths: null }),
      result({ sample_paths: undefined }),
      missingSamplePaths,
      result({ extreme_paths: { best: valid.extreme_paths.best } }),
      result({ extreme_paths: { best: [100], worst: [100] } }),
      result({
        extreme_paths: {
          best: valid.extreme_paths.best,
          worst: valid.extreme_paths.worst.map((value, index) =>
            index === 12 ? value + 1e9 : value
          ),
        },
      }),
      result({ percentiles: { ...valid.percentiles, p5: [200, 200] } }),
      result({ phases: [{ name: "Savings", start_month: 0, type: "saving" }] }),
      result({ vulnerability_score: 1.01 }),
      result({ vulnerability_target_month: 0 }),
      result({ vulnerability_horizon_months_actual: 0 }),
      result({ vulnerability_horizon_clipped: false }),
      result({ vulnerability_progression: [] }),
      result({ vulnerability_progression: [0, ...Array(12).fill(0.5)] }),
      result({ vulnerability_progression: [0, ...Array(11).fill(0.25), 1.01] }),
      result({ request_id: "" }),
      result({
        milestones: {
          equity: {
            100: {
              probability: 0.5,
              never_pct: 0.4,
              p90_months: 0,
              p50_months: 0,
              p10_months: 1,
            },
          },
          withdrawal: {},
        },
      }),
      result({
        milestones: {
          equity: {},
          withdrawal: {
            10: {
              probability: 1,
              never_pct: 0,
              portfolio_needed: 100,
              p90_months: 0,
              p50_months: 1,
              p10_months: 2401,
            },
          },
        },
      }),
    ];

    expect(isSupportedRetirementResult(valid)).toBe(true);
    for (const candidate of malformed) {
      expect(isSupportedRetirementResult(candidate)).toBe(false);
    }
  });

  it("requires month-end history endpoints and their exact inclusive calendar-month span", () => {
    const validWindows = [
      { history_months: 1, history_start: "2024-01-31", history_end: "2024-01-31" },
      { history_months: 2, history_start: "2023-12-31", history_end: "2024-01-31" },
      { history_months: 2, history_start: "2024-01-31", history_end: "2024-02-29" },
      { history_months: 1500, history_start: "1900-01-31", history_end: "2024-12-31" },
    ];
    const invalidWindows = [
      { history_months: 1, history_start: "2024-02-28", history_end: "2024-02-28" },
      { history_months: 120, history_start: "2024-01-31", history_end: "2024-01-31" },
      { history_months: 11, history_start: "2024-01-31", history_end: "2024-12-31" },
      { history_months: 2, history_start: "2024-02-29", history_end: "2024-01-31" },
    ];

    for (const history of validWindows) {
      expect(isSupportedRetirementResult(result(history))).toBe(true);
    }
    for (const history of invalidWindows) {
      expect(isSupportedRetirementResult(result(history))).toBe(false);
    }
  });

  it("does not reinterpret pre-retirement balances as post-retirement ruin", () => {
    const request = requestFor({ ...config(), initialWealth: 0.5 });
    const preRetirementLowBalance = result(
      {
        survival: [0, ...Array(12).fill(1)],
        ruin_rate: 0,
        retire_month: 1,
        phases: [
          { name: "Savings", start_month: 0, type: "saving" },
          { name: "Retirement", start_month: 1, type: "withdrawal" },
        ],
        survival_retire_plus_30_month: 12,
        survival_retire_plus_30_clipped: true,
        vulnerability_target_month: 12,
        vulnerability_horizon_months_actual: 11,
        vulnerability_horizon_clipped: true,
      },
      request
    );

    expect(isSupportedRetirementResult(preRetirementLowBalance)).toBe(true);
  });

  it("authenticates cumulative Retirement+30 survival separately from current-positive wealth", () => {
    expect(
      isSupportedRetirementResult(
        result({
          survival: Array(13).fill(1),
          ruin_rate: 1,
          cumulative_survival_retire_plus_30: 0,
        })
      )
    ).toBe(true);
    expect(
      isSupportedRetirementResult(
        result({
          survival: [...Array(12).fill(1), 0.5],
          ruin_rate: 1,
          cumulative_survival_retire_plus_30: 1,
        })
      )
    ).toBe(false);
  });

  it("requires an internally reconstructable persisted result envelope", () => {
    const identity = buildSimulationResultIdentity(config(), {
      dataSource: "sharadar",
      denomination: "EUR",
    });
    const complete = envelope(identity);

    expect(isCompleteSimulationResultEnvelope(complete)).toBe(true);
    for (const field of [
      "resultKey",
      "resultInputKey",
      "resultRequestPayload",
      "resultConfig",
      "resultDataSource",
      "resultDenomination",
    ]) {
      expect(isCompleteSimulationResultEnvelope({ ...complete, [field]: null })).toBe(false);
    }
    expect(
      isCompleteSimulationResultEnvelope({
        ...complete,
        resultRequestPayload: { ...complete.resultRequestPayload, initial_wealth: 123 },
      })
    ).toBe(false);

    const persistedResult = { ...complete.result };
    delete persistedResult.sample_paths;
    const projected = {
      ...complete,
      result: persistedResult,
      _persistence: {
        schema_version: 1,
        omitted_fields: ["result.sample_paths"],
      },
    };
    expect(isCompleteSimulationResultEnvelope(projected)).toBe(true);
    expect(
      isCompleteSimulationResultEnvelope({
        ...projected,
        result: { ...persistedResult, sample_paths: null },
      })
    ).toBe(false);
    expect(isRetirementResultForRequest(persistedResult, complete.resultRequestPayload)).toBe(
      false
    );
    for (const malformedMarker of [
      undefined,
      null,
      { schema_version: 2, omitted_fields: ["result.sample_paths"] },
      { schema_version: 1, omitted_fields: [] },
      { schema_version: 1, omitted_fields: ["sample_paths"] },
      { schema_version: 1, omitted_fields: ["result.sample_paths"], extra: true },
    ]) {
      expect(
        isCompleteSimulationResultEnvelope({ ...projected, _persistence: malformedMarker })
      ).toBe(false);
    }
  });
});
