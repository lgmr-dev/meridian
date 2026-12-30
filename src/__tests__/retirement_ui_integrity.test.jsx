import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ResizableSidebar from "../components/ui/ResizableSidebar";
import { DEFAULT_CFG } from "../constants";
import { applyLang, T } from "../i18n";
import PhaseEditor from "../features/retirement/PhaseEditor";
import RetirementContent, {
  SaveScenarioButton,
  buildScenarioSummary,
} from "../features/retirement/RetirementContent";
import ScenarioCompare, {
  COMPARISON_SEED,
  COMPARISON_SIMULATION_CAP,
  buildComparisonChartData,
  buildComparisonSummary,
  buildConfigRows,
  formatPhases,
  getResultTerminalIndex,
  getScenarioDenomination,
  withComparisonSeed,
} from "../features/retirement/ScenarioCompare";
import { hasActiveWithdrawal } from "../features/retirement/resultProvenance";

const cloneDefaultConfig = () => JSON.parse(JSON.stringify(DEFAULT_CFG));
const originalMatchMedia = window.matchMedia;
const percentileKeys = ["p5", "p10", "p25", "p50", "p75", "p90", "p95"];

const makePercentiles = (values) =>
  Object.fromEntries(percentileKeys.map((key) => [key, [...values]]));

const makeResult = (values, overrides = {}) => ({
  schema_version: 2,
  display_months: values.length - 1,
  months: values.map((_, index) => index),
  percentiles: makePercentiles(values),
  survival: values.map(() => 1),
  sample_paths: [[...values]],
  extreme_paths: { best: [...values], worst: [...values] },
  ruin_rate: 0,
  retire_month: 1,
  history_months: 120,
  history_start: "2000-01-31",
  history_end: "2009-12-31",
  n_simulations: 100,
  total_cagr: 0.05,
  survival_retire_plus_30_month: values.length - 1,
  survival_retire_plus_30_clipped: true,
  cumulative_survival_retire_plus_30: 1,
  milestones: { equity: {}, withdrawal: {} },
  phases: [{ name: "Retirement", start_month: 1, type: "withdrawal" }],
  vulnerability_score: 0.25,
  vulnerability_progression: Array.from({ length: Math.max(values.length - 1, 1) }, (_, month) =>
    month === 0 ? 0 : 0.25
  ),
  vulnerability_horizon_months: 60,
  vulnerability_horizon_months_actual: Math.max(values.length - 2, 0),
  vulnerability_horizon_clipped: true,
  vulnerability_target_month: values.length - 1,
  ...overrides,
});

function makeResultForRequest(request, terminalValue = 110_000, overrides = {}) {
  const displayMonths = request.display_years * 12;
  const initialWealth = request.initial_wealth;
  const values = Array.from({ length: displayMonths + 1 }, (_, month) =>
    Math.round(initialWealth + ((terminalValue - initialWealth) * month) / displayMonths)
  );
  const requestIdentity = Object.fromEntries(
    Object.entries(request).filter(([key]) => key !== "request_id")
  );
  const phases = request.phases.length
    ? [...request.phases]
        .sort((left, right) => left.start_year - right.start_year)
        .map((phase) => ({
          name: phase.name,
          start_month: phase.start_year * 12,
          type: hasActiveWithdrawal(phase) ? "withdrawal" : "saving",
        }))
    : [
        { name: "Savings", start_month: request.savings.start_year * 12, type: "saving" },
        {
          name: "Retirement",
          start_month: request.retirement.start_year * 12,
          type: hasActiveWithdrawal(request.retirement) ? "withdrawal" : "saving",
        },
      ];
  const retireMonth = phases.find((phase) => phase.type === "withdrawal")?.start_month ?? 999999;
  const retirementDisplayed = retireMonth <= displayMonths;
  const milestoneStats = {
    probability: 1,
    never_pct: 0,
    p90_months: 0,
    p50_months: 0,
    p10_months: 0,
  };
  const withdrawalMultiplier = request.withdrawal_multiplier ?? 360;
  const milestones = {
    equity: Object.fromEntries(
      request.milestones_equity.map((target) => [target, { ...milestoneStats }])
    ),
    withdrawal: Object.fromEntries(
      (request.milestones_withdrawal ?? [3000, 5000, 7500, 10000]).map((target) => [
        target,
        { ...milestoneStats, portfolio_needed: target * withdrawalMultiplier },
      ])
    ),
  };
  return makeResult(values, {
    schema_version: 6,
    simulation_months: request.simulation_years * 12,
    request_identity: requestIdentity,
    retire_month: retireMonth,
    n_simulations: request.n_simulations,
    milestones,
    phases,
    survival_retire_plus_30_month: retirementDisplayed
      ? Math.min(retireMonth + 360, displayMonths)
      : null,
    survival_retire_plus_30_clipped: retirementDisplayed
      ? retireMonth + 360 > displayMonths
      : false,
    cumulative_survival_retire_plus_30: retirementDisplayed ? 1 : null,
    vulnerability_score: retirementDisplayed ? 0.25 : null,
    vulnerability_progression: retirementDisplayed
      ? Array.from(
          { length: Math.min(retireMonth + 60, displayMonths) - retireMonth + 1 },
          (_, month) => (month === 0 ? 0 : 0.25)
        )
      : [],
    vulnerability_horizon_months_actual: retirementDisplayed
      ? Math.min(retireMonth + 60, displayMonths) - retireMonth
      : null,
    vulnerability_horizon_clipped: retirementDisplayed ? retireMonth + 60 > displayMonths : false,
    vulnerability_target_month: retirementDisplayed
      ? Math.min(retireMonth + 60, displayMonths)
      : null,
    ...overrides,
  });
}

const okJson = (data) => ({ ok: true, json: async () => data });

const scenarioListItem = (scenario) => ({
  id: scenario.id,
  name: scenario.name,
  created: scenario.created ?? null,
  summary: scenario.summary ?? {},
  data_source: scenario.data_source ?? null,
  denomination: Object.prototype.hasOwnProperty.call(scenario, "denomination")
    ? scenario.denomination
    : (scenario.config?.denomination ?? "USD"),
});

const scenarioListResponse = (scenarios) => ({
  scenarios: scenarios.map(scenarioListItem),
});

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("Retirement presentation integrity", () => {
  beforeEach(() => {
    applyLang("en");
    localStorage.clear();
    vi.restoreAllMocks();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });

  afterEach(() => {
    applyLang("en");
    cleanup();
    vi.unstubAllGlobals();
    window.matchMedia = originalMatchMedia;
  });

  it("derives saved and compared FIRE metrics from explicit, zero-safe assumptions", () => {
    const cfg = {
      ...cloneDefaultConfig(),
      displayYears: 1,
      retirement: { ...DEFAULT_CFG.retirement, startYear: 0 },
      fire: {
        ...DEFAULT_CFG.fire,
        monthlyExpenses: 1_200,
        monthlySavings: 800,
        fiMultiple: 25,
        yieldMode: "custom",
        customYield: 0,
        incomeAllocation: 0,
      },
    };
    const result = { ruin_rate: 0, retire_month: 1 };
    const percentiles = {
      p10: [90_000, 95_000],
      p50: [100_000, 110_000],
      p90: [120_000, 125_000],
    };

    const saved = buildScenarioSummary(cfg, result, percentiles, 1);
    const compared = buildComparisonSummary(cfg, { ...result, percentiles });

    expect(saved).toMatchObject({
      fiNumber: 360_000,
      monthlyExpenses: 1_200,
      resolvedYield: 0,
      nowPassiveIncome: 0,
      retirePassiveIncome: 0,
    });
    expect(compared).toMatchObject({
      fiNumber: 360_000,
      monthlyExpenses: 1_200,
      resolvedYield: 0,
      nowPassiveIncome: 0,
      retirePassiveIncome: 0,
    });
    expect(withComparisonSeed({ seed: 17 })).toEqual({ seed: 17 });
    expect(withComparisonSeed({ marker: true })).toEqual({ marker: true, seed: COMPARISON_SEED });
    const seedRow = buildConfigRows(0).find((row) => row.label === "Simulation seed");
    expect(seedRow.value({ seed: 17 })).toBe("17");
    expect(seedRow.value(withComparisonSeed({}))).toBe(String(COMPARISON_SEED));
  });

  it("keeps zero-expense FI and coverage ratios unavailable in scenario comparison", () => {
    const cfg = {
      ...cloneDefaultConfig(),
      fire: {
        ...DEFAULT_CFG.fire,
        monthlyExpenses: 0,
        yieldMode: "custom",
        customYield: 5,
        incomeAllocation: 100,
      },
    };
    const result = makeResult([100_000, 110_000]);

    expect(buildComparisonSummary(cfg, result)).toMatchObject({
      monthlyExpenses: 0,
      fiNumber: 0,
      retireExpCoverage: null,
      retireFiRatio: null,
    });
  });

  it("uses the exact v6 terminal month while preserving the actual legacy terminal point", () => {
    const cfg = { ...cloneDefaultConfig(), displayYears: 1, simulationYears: 1 };
    const v6 = makeResult([0, 100, 200], {
      schema_version: 6,
      display_months: 2,
      retire_month: 1,
    });
    const legacy = {
      ...makeResult([0, 100]),
      schema_version: 2,
      display_months: 2,
      months: [0, 1],
    };

    expect(getResultTerminalIndex(v6, v6.percentiles.p50)).toBe(2);
    expect(buildScenarioSummary(cfg, v6, v6.percentiles, 1).medianFinal).toBe(200);
    expect(buildComparisonSummary(cfg, v6).medianFinal).toBe(200);
    expect(getResultTerminalIndex({ ...v6, schema_version: 5 }, v6.percentiles.p50)).toBeNull();
    expect(getResultTerminalIndex(legacy, legacy.percentiles.p50)).toBe(1);
    expect(buildScenarioSummary(cfg, legacy, legacy.percentiles, 0).medianFinal).toBe(100);
    expect(buildComparisonSummary(cfg, legacy).medianFinal).toBe(100);
    const longPath = Array.from({ length: 853 }, (_, month) => month);
    expect(
      buildComparisonChartData([{ result: { percentiles: { p50: longPath } } }]).at(-1)
    ).toEqual({ month: 852, s0: 852 });
  });

  it.each([3, 999999])(
    "marks at-retirement summaries unavailable when retire_month %s is outside percentile support",
    (retireMonth) => {
      const cfg = cloneDefaultConfig();
      const result = makeResult([100_000, 110_000, 120_000], { retire_month: retireMonth });

      expect(buildScenarioSummary(cfg, result, result.percentiles, 2)).toMatchObject({
        retirePassiveIncome: null,
        retireExpCoverage: null,
        retireFiRatio: null,
      });
      expect(buildComparisonSummary(cfg, result)).toMatchObject({
        retirePassiveIncome: null,
        retireExpCoverage: null,
        retireFiRatio: null,
      });
    }
  );

  it("renders unsupported at-retirement cards as unavailable instead of clamping wealth", () => {
    const cfg = cloneDefaultConfig();
    const result = makeResult([100_000, 110_000], {
      retire_month: 999999,
      survival_retire_plus_30_month: null,
      survival_retire_plus_30_clipped: false,
      cumulative_survival_retire_plus_30: null,
    });

    render(
      <RetirementContent
        cfg={cfg}
        result={result}
        loading={false}
        run={vi.fn()}
        error={null}
        weightsValid
        formIsValid
        allocationValid
        startSum={100}
        endSum={100}
        mode="simulation"
        setMode={vi.fn()}
        resultsByCountry={{}}
        sweepResults={null}
        reCfg={{ baseCurrency: "USD" }}
        baseCurrency="USD"
        denomination="EUR"
      />
    );

    expect(screen.getAllByText(T.retirement.fire.retirementMetricsUnavailable)).toHaveLength(3);
    const fiRatioCards = screen.getAllByText(T.retirement.fire.fiRatio);
    expect(fiRatioCards[1].parentElement).toHaveTextContent("—");
    expect(screen.getAllByText(T.retirement.fire.noRetirementPlanned).length).toBeGreaterThan(0);
    expect(screen.queryByText(/83333|83363/)).not.toBeInTheDocument();
    expect(screen.getByText(T.retirement.stats.ruinRate).parentElement).toHaveTextContent("€0");
    expect(screen.getByText(T.retirement.stats.ruinRate).parentElement).not.toHaveTextContent("$0");
  });

  it("distinguishes retirement beyond the display window from no withdrawal plan", () => {
    const cfg = { ...cloneDefaultConfig(), displayYears: 20, simulationYears: 50 };
    const values = Array.from({ length: 241 }, (_, month) => 100_000 + month);
    const result = makeResult(values, {
      retire_month: 360,
      survival_retire_plus_30_month: null,
      survival_retire_plus_30_clipped: false,
      cumulative_survival_retire_plus_30: null,
      vulnerability_score: null,
      vulnerability_horizon_months_actual: null,
      vulnerability_horizon_clipped: false,
      vulnerability_target_month: null,
      phases: [
        { name: "Savings", start_month: 0, type: "saving" },
        { name: "Retirement", start_month: 360, type: "withdrawal" },
      ],
    });

    render(
      <RetirementContent
        cfg={cfg}
        result={result}
        loading={false}
        run={vi.fn()}
        error={null}
        weightsValid
        formIsValid
        allocationValid
        startSum={100}
        endSum={100}
        mode="simulation"
        setMode={vi.fn()}
        resultsByCountry={{}}
        sweepResults={null}
        reCfg={{ baseCurrency: "USD" }}
        baseCurrency="USD"
        denomination="USD"
      />
    );

    expect(screen.queryByText(T.retirement.fire.noRetirementPlanned)).not.toBeInTheDocument();
    expect(screen.getAllByText(T.retirement.fire.retirementMetricsUnavailable)).toHaveLength(5);
  });

  it("formats sub-annual retirement years consistently across cards and snapshots", () => {
    const cfg = { ...cloneDefaultConfig(), displayYears: 2, simulationYears: 2 };
    const values = Array.from({ length: 25 }, (_, month) => 100_000 + month);
    const result = makeResult(values, {
      retire_month: 13,
      survival_retire_plus_30_month: 24,
      survival_retire_plus_30_clipped: true,
    });

    render(
      <RetirementContent
        cfg={cfg}
        result={result}
        loading={false}
        run={vi.fn()}
        error={null}
        weightsValid
        formIsValid
        allocationValid
        startSum={100}
        endSum={100}
        mode="simulation"
        setMode={vi.fn()}
        resultsByCountry={{}}
        sweepResults={null}
        reCfg={{ baseCurrency: "USD" }}
        baseCurrency="USD"
        denomination="USD"
      />
    );

    expect(screen.getAllByText(/1\.1/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("1.0833333333333333")).not.toBeInTheDocument();
    expect(screen.queryByText("31.083333333333332")).not.toBeInTheDocument();
  });

  it("labels a legacy Guyton-Klinger result with its operative guardrail rate", () => {
    const cfg = {
      ...cloneDefaultConfig(),
      retirement: {
        ...DEFAULT_CFG.retirement,
        method: "guyton_klinger",
        withdrawalRate: 19,
        guardrails: { ...DEFAULT_CFG.retirement.guardrails, initialRate: 3.5 },
      },
    };
    const result = makeResult([100_000, 110_000]);

    render(
      <RetirementContent
        cfg={cfg}
        result={result}
        resultConfig={cfg}
        loading={false}
        run={vi.fn()}
        error={null}
        weightsValid
        formIsValid
        allocationValid
        startSum={100}
        endSum={100}
        mode="simulation"
        setMode={vi.fn()}
        resultsByCountry={{}}
        sweepResults={null}
        reCfg={{ baseCurrency: "USD" }}
        baseCurrency="USD"
        denomination="USD"
      />
    );

    expect(
      screen.getByText(`3.5% ${T.retirement.retirementPhase.guytonKlinger}`)
    ).toBeInTheDocument();
    expect(screen.queryByText(`19% ${T.common.swr}`)).not.toBeInTheDocument();
  });

  it("uses cumulative post-retirement survival even when ruined paths recover positive wealth", () => {
    const cfg = { ...cloneDefaultConfig(), displayYears: 1, simulationYears: 1 };
    const result = makeResult([100_000, 110_000], {
      survival: [1, 1],
      ruin_rate: 1,
      cumulative_survival_retire_plus_30: 0,
    });

    render(
      <RetirementContent
        cfg={cfg}
        result={result}
        loading={false}
        run={vi.fn()}
        error={null}
        weightsValid
        formIsValid
        allocationValid
        startSum={100}
        endSum={100}
        mode="simulation"
        setMode={vi.fn()}
        resultsByCountry={{}}
        sweepResults={null}
        reCfg={{ baseCurrency: "USD" }}
        baseCurrency="USD"
        denomination="USD"
      />
    );

    expect(screen.getByText(T.retirement.stats.survivalRetire30).parentElement).toHaveTextContent(
      "0.0%"
    );
  });

  it("persists localized phase names when enabling multi-phase in pt-BR", () => {
    applyLang("pt-BR");
    const upd = vi.fn();
    render(<PhaseEditor cfg={cloneDefaultConfig()} upd={upd} denomination="EUR" />);

    const multiPhase = screen.getByRole("button", {
      name: T.retirement.cashFlowPlan.modeMultiPhase,
    });
    expect(multiPhase).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(multiPhase);

    expect(upd).toHaveBeenCalledWith("phases", [
      expect.objectContaining({ name: "Poupança" }),
      expect.objectContaining({ name: "Aposentadoria" }),
    ]);
  });

  it("implements the Retirement result-view tab keyboard and panel contract", () => {
    const setMode = vi.fn();
    render(
      <RetirementContent
        cfg={cloneDefaultConfig()}
        result={null}
        loading={false}
        run={vi.fn()}
        error={null}
        weightsValid
        formIsValid
        allocationValid
        startSum={100}
        endSum={100}
        mode="simulation"
        setMode={setMode}
        resultsByCountry={{}}
        sweepResults={null}
        reCfg={{ baseCurrency: "USD" }}
        baseCurrency="USD"
        denomination="USD"
      />
    );

    const tablist = screen.getByRole("tablist", { name: T.common.viewSelector });
    const chart = screen.getByRole("tab", { name: T.common.modeLabels.chart });
    const compare = screen.getByRole("tab", { name: T.common.modeLabels.compare });
    const instructions = screen.getByRole("tab", { name: T.common.instructions });
    const panel = screen.getByRole("tabpanel");

    expect(tablist).toContainElement(chart);
    expect(chart).toHaveAttribute("aria-selected", "true");
    expect(chart).toHaveAttribute("tabindex", "0");
    expect(compare).toHaveAttribute("tabindex", "-1");
    expect(instructions).toHaveAttribute("tabindex", "-1");
    expect(chart).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", chart.id);

    chart.focus();
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(compare).toHaveFocus();
    expect(setMode).toHaveBeenCalledWith("compare");

    fireEvent.keyDown(compare, { key: "End" });
    expect(instructions).toHaveFocus();
  });

  it("keeps phase editing keyboard-operable and renders only the operative withdrawal controls", () => {
    const upd = vi.fn();
    const cfg = {
      ...cloneDefaultConfig(),
      phases: [
        {
          name: "Savings",
          startYear: 0,
          endYear: 10,
          monthlyContribution: 1_000,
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
          withdrawalMethod: "pct_portfolio",
          withdrawalRate: 3.5,
        },
      ],
    };

    render(<PhaseEditor cfg={cfg} upd={upd} denomination="EUR" />);

    expect(
      screen.getAllByRole("combobox", {
        name: T.retirement.retirementPhase.withdrawalMethod,
      })
    ).toHaveLength(2);
    expect(
      screen.getAllByRole("spinbutton", {
        name: T.retirement.cashFlowPlan.labelMonthlySpending,
      })
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("spinbutton", {
        name: T.retirement.retirementPhase.annualWithdrawalRate,
      })
    ).toHaveLength(1);
    expect(screen.queryByRole("spinbutton", { name: "Initial rate" })).not.toBeInTheDocument();

    const savingInputs = screen.getAllByRole("spinbutton", {
      name: T.retirement.cashFlowPlan.labelMonthlySaving,
    });
    expect(savingInputs[0]).toHaveAttribute("min", "0");
    expect(savingInputs[0]).toHaveAttribute("max", "1000000000");
    expect(savingInputs[0]).toHaveAttribute("step", "1");

    fireEvent.click(
      screen.getByRole("button", {
        name: `${T.retirement.cashFlowPlan.movePhaseDown}: Savings`,
      })
    );
    expect(upd).toHaveBeenLastCalledWith(
      "phases",
      expect.arrayContaining([expect.objectContaining({ name: "Savings" })])
    );
    expect(upd.mock.lastCall[1].map((phase) => phase.name)).toEqual(["Retirement", "Savings"]);
  });

  it("formats comparison withdrawals from only the selected method", () => {
    const percentage = formatPhases(
      [
        {
          name: "Percentage",
          startYear: 0,
          endYear: null,
          monthlyContribution: 0,
          monthlyWithdrawal: 5000,
          withdrawalMethod: "pct_portfolio",
          withdrawalRate: 0,
        },
      ],
      "USD"
    );
    expect(percentage).toContain("0%");
    expect(percentage).toContain(T.retirement.scenarios.comparison.methodPortfolioPct);
    expect(percentage).not.toContain("5,000");

    const guardrails = {
      initialRate: 3.5,
      upperGuardPct: 20,
      lowerGuardPct: 20,
      adjustmentPct: 10,
      noCutLastYears: 10,
    };
    const guytonKlinger = formatPhases(
      [
        {
          name: "Guardrails",
          startYear: 0,
          endYear: null,
          monthlyContribution: 0,
          monthlyWithdrawal: 5000,
          withdrawalMethod: "guyton_klinger",
          withdrawalRate: 4,
          guardrails,
        },
      ],
      "USD"
    );
    expect(guytonKlinger).toContain(T.retirement.scenarios.comparison.methodGuytonKlinger);
    expect(guytonKlinger).toContain("3.5%");
    expect(guytonKlinger).not.toContain("5,000");

    const rows = buildConfigRows(0);
    const monthlyWithdrawal = rows.find(
      (row) => row.label === T.retirement.scenarios.comparison.monthlyWithdrawal
    );
    const withdrawalRate = rows.find(
      (row) => row.label === T.retirement.scenarios.comparison.withdrawalRate
    );
    const config = {
      denomination: "USD",
      retirement: { method: "pct_portfolio", monthlyWithdrawal: 5000, withdrawalRate: 0 },
    };
    expect(monthlyWithdrawal.value(config)).toBe("—");
    expect(withdrawalRate.value(config)).toContain("0%");

    const multiPhaseConfig = {
      ...config,
      phases: [
        {
          name: "Retirement",
          startYear: 0,
          endYear: null,
          monthlyContribution: 0,
          monthlyWithdrawal: 0,
          withdrawalMethod: "pct_portfolio",
          withdrawalRate: 3.5,
        },
      ],
      retirement: {
        method: "guyton_klinger",
        monthlyWithdrawal: 9_999,
        withdrawalRate: 19,
        guardrails,
      },
    };
    for (const label of [
      T.retirement.scenarios.comparison.method,
      T.retirement.scenarios.comparison.monthlyWithdrawal,
      T.retirement.scenarios.comparison.withdrawalRate,
      T.retirement.scenarios.comparison.guardrails,
    ]) {
      expect(rows.find((row) => row.label === label).value(multiPhaseConfig)).toBe("—");
    }
  });

  it("distinguishes executable per-phase allocation overrides in scenario comparison", () => {
    const phase = {
      name: "Allocation phase",
      startYear: 0,
      endYear: null,
      monthlyContribution: 1000,
      monthlyWithdrawal: 0,
      withdrawalMethod: "fixed_real",
      withdrawalRate: 4,
    };

    const spy = formatPhases(
      [{ ...phase, portfolioWeights: [{ ticker: "SPY", weight: 1 }] }],
      "USD"
    );
    const gold = formatPhases(
      [{ ...phase, portfolioWeights: [{ ticker: "GLD", weight: 1 }] }],
      "USD"
    );
    const inherited = formatPhases([phase], "USD");

    expect(spy).toContain("SPY 100%");
    expect(gold).toContain("GLD 100%");
    expect(spy).not.toBe(gold);
    expect(inherited).toContain(T.retirement.scenarios.comparison.phaseAllocationInherited);
  });

  it("formats both saved-scenario list summaries with the API denomination", async () => {
    const scenarios = [
      {
        id: "eur-summary",
        name: "EUR summary",
        config: { denomination: "EUR" },
        summary: { medianFinal: 250_000, ruinRate: 0.05 },
      },
    ];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okJson(scenarioListResponse(scenarios))));

    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    expect(await screen.findAllByText(/€250\.0K/)).toHaveLength(2);
    expect(screen.queryByText(/\$250\.0K/)).not.toBeInTheDocument();
  });

  it("fails the scenario list closed when its current denomination identity is malformed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        okJson({
          scenarios: [
            {
              id: "malformed-denomination",
              name: "Malformed denomination",
              created: null,
              summary: { medianFinal: 250_000 },
              data_source: null,
              denomination: "GBP",
            },
          ],
        })
      )
    );

    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(T.retirement.scenarios.listFailed);
    expect(
      screen.queryByRole("button", {
        name: `${T.retirement.scenarios.load}: Malformed denomination`,
      })
    ).not.toBeInTheDocument();
  });

  it("does not apply the legacy detail fallback to a current list response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        okJson({
          scenarios: [
            {
              id: "missing-list-denomination",
              name: "Missing list denomination",
              created: null,
              summary: {},
              data_source: null,
              config: { denomination: "EUR" },
            },
          ],
        })
      )
    );

    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(T.retirement.scenarios.listFailed);
    expect(
      screen.queryByRole("button", {
        name: `${T.retirement.scenarios.load}: Missing list denomination`,
      })
    ).not.toBeInTheDocument();
  });

  it("uses config denomination only for legacy full-detail records", () => {
    expect(getScenarioDenomination({ config: { denomination: "EUR" } })).toBe("EUR");
    expect(getScenarioDenomination({ config: {} })).toBe("USD");
    expect(() =>
      getScenarioDenomination({ denomination: "GBP", config: { denomination: "EUR" } })
    ).toThrow("Invalid scenario denomination");
    expect(() => getScenarioDenomination({ id: "list-without-identity" })).toThrow(
      "Missing scenario denomination"
    );
    expect(() =>
      getScenarioDenomination({ denomination: "EUR", config: { denomination: "USD" } })
    ).toThrow("Conflicting scenario denomination");
    expect(() => getScenarioDenomination({ denomination: "EUR", config: {} })).toThrow(
      "Conflicting scenario denomination"
    );
  });

  it("fails closed when selecting saved scenarios with mixed denominations", async () => {
    const scenarios = [
      { id: "usd", name: "USD plan", config: { denomination: "USD" }, summary: {} },
      { id: "eur", name: "EUR plan", config: { denomination: "EUR" }, summary: {} },
    ];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okJson(scenarioListResponse(scenarios))));

    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    expect(await screen.findByRole("button", { name: /SAVED SCENARIOS/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: `${T.retirement.scenarios.load}: USD plan` })
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: `${T.retirement.scenarios.rename}: USD plan` })
    ).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: `${T.retirement.scenarios.delete}: USD plan` })
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: USD plan` })
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: EUR plan` })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      T.retirement.scenarios.mixedDenomination
    );
    expect(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: EUR plan` })
    ).not.toBeChecked();
  });

  it("drops legacy scenario result extras and loads only the saved configuration", async () => {
    const scenario = {
      id: "legacy",
      name: "Legacy plan",
      config: { denomination: "EUR" },
      data_source: "sharadar",
      summary: {},
    };
    const onLoadScenario = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn((url) =>
        Promise.resolve(
          url.endsWith("/legacy")
            ? okJson({ ...scenario, result: { percentiles: { p50: [999] } } })
            : okJson(scenarioListResponse([scenario]))
        )
      )
    );

    render(<ScenarioCompare onLoadScenario={onLoadScenario} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: `${T.retirement.scenarios.load}: Legacy plan`,
      })
    );
    fireEvent.click(screen.getByRole("button", { name: T.retirement.scenarios.comparison.yes }));

    await waitFor(() =>
      expect(onLoadScenario).toHaveBeenCalledWith(scenario.config, null, "sharadar", scenario.name)
    );
  });

  it.each([
    ["malformed", { ...cloneDefaultConfig(), glide: null }, T.retirement.invalidInputsReason],
    [
      "future",
      { ...cloneDefaultConfig(), schemaVersion: 999 },
      T.retirement.futureSchemaIncompatible,
    ],
  ])("rejects a %s scenario at the direct Load boundary", async (_kind, config, message) => {
    const scenario = { id: "invalid-load", name: "Invalid plan", config, summary: {} };
    const onLoadScenario = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn((url) =>
        Promise.resolve(
          url.endsWith("/invalid-load")
            ? okJson(scenario)
            : okJson(scenarioListResponse([scenario]))
        )
      )
    );

    render(<ScenarioCompare onLoadScenario={onLoadScenario} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: `${T.retirement.scenarios.load}: Invalid plan`,
      })
    );
    fireEvent.click(screen.getByRole("button", { name: T.retirement.scenarios.comparison.yes }));

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(onLoadScenario).not.toHaveBeenCalled();
  });

  it("applies only the newest concurrent scenario-load intent", async () => {
    const scenarios = [
      { id: "load-a", name: "Plan A", config: { denomination: "USD" }, summary: {} },
      { id: "load-b", name: "Plan B", config: { denomination: "USD" }, summary: {} },
    ];
    const loadA = deferred();
    const loadB = deferred();
    const calls = [];
    const fetchMock = vi.fn((url, options = {}) => {
      if (url.endsWith("/api/scenarios")) {
        return Promise.resolve(okJson(scenarioListResponse(scenarios)));
      }
      const pending = url.endsWith("/load-a") ? loadA : loadB;
      calls.push({ url, options });
      return pending.promise;
    });
    const onLoadScenario = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<ScenarioCompare onLoadScenario={onLoadScenario} />);

    fireEvent.click(
      await screen.findByRole("button", { name: `${T.retirement.scenarios.load}: Plan A` })
    );
    fireEvent.click(screen.getByRole("button", { name: T.retirement.scenarios.comparison.yes }));
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: `${T.retirement.scenarios.load}: Plan B` }));
    fireEvent.click(screen.getByRole("button", { name: T.retirement.scenarios.comparison.yes }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0].options.signal.aborted).toBe(true);

    await act(async () => {
      loadB.resolve(okJson(scenarios[1]));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(onLoadScenario).toHaveBeenCalledWith(
        scenarios[1].config,
        null,
        "yfinance",
        scenarios[1].name
      )
    );
    await act(async () => {
      loadA.resolve(okJson(scenarios[0]));
      await Promise.resolve();
    });

    expect(onLoadScenario).toHaveBeenCalledTimes(1);
  });

  it("aborts an active scenario load on unmount", async () => {
    const scenario = {
      id: "load-unmount",
      name: "Unmounted plan",
      config: { denomination: "USD" },
      summary: {},
    };
    const pending = deferred();
    let loadSignal;
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options = {}) => {
        if (url.endsWith("/api/scenarios")) {
          return Promise.resolve(okJson(scenarioListResponse([scenario])));
        }
        loadSignal = options.signal;
        return pending.promise;
      })
    );
    const onLoadScenario = vi.fn();
    const { unmount } = render(<ScenarioCompare onLoadScenario={onLoadScenario} />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: `${T.retirement.scenarios.load}: Unmounted plan`,
      })
    );
    fireEvent.click(screen.getByRole("button", { name: T.retirement.scenarios.comparison.yes }));
    await waitFor(() => expect(loadSignal).toBeDefined());
    unmount();

    expect(loadSignal.aborted).toBe(true);
    await act(async () => {
      pending.resolve(okJson(scenario));
      await Promise.resolve();
    });
    expect(onLoadScenario).not.toHaveBeenCalled();
  });

  it("rejects future-schema comparisons before constructing any simulation request", async () => {
    const current = {
      id: "schema-current",
      name: "Current plan",
      config: cloneDefaultConfig(),
      summary: {},
    };
    const future = {
      id: "schema-future",
      name: "Future plan",
      config: { ...cloneDefaultConfig(), schemaVersion: 999 },
      summary: {},
    };
    const fetchMock = vi.fn((url) => {
      if (url.endsWith("/api/scenarios")) {
        return Promise.resolve(okJson(scenarioListResponse([current, future])));
      }
      if (url.endsWith("/schema-current")) return Promise.resolve(okJson(current));
      if (url.endsWith("/schema-future")) return Promise.resolve(okJson(future));
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: `${T.retirement.scenarios.select}: Current plan`,
      })
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: Future plan` })
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: T.retirement.scenarios.comparison.compareCount.replace("{count}", 2),
      })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      T.retirement.futureSchemaIncompatible
    );
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/api/simulate"))).toBe(false);
  });

  it("rejects a current-schema malformed saved config before constructing a comparison request", async () => {
    const current = {
      id: "valid-current",
      name: "Valid current plan",
      config: cloneDefaultConfig(),
      summary: {},
    };
    const malformed = {
      id: "malformed-current",
      name: "Malformed current plan",
      config: { ...cloneDefaultConfig(), orderCost: null },
      summary: {},
    };
    const fetchMock = vi.fn((url) => {
      if (url.endsWith("/api/scenarios")) {
        return Promise.resolve(okJson(scenarioListResponse([current, malformed])));
      }
      if (url.endsWith("/valid-current")) return Promise.resolve(okJson(current));
      if (url.endsWith("/malformed-current")) return Promise.resolve(okJson(malformed));
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: `${T.retirement.scenarios.select}: Valid current plan`,
      })
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: `${T.retirement.scenarios.select}: Malformed current plan`,
      })
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: T.retirement.scenarios.comparison.compareCount.replace("{count}", 2),
      })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(T.retirement.invalidInputsReason);
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith("/api/simulate"))).toBe(false);
  });

  it("migrates supported legacy/current scenarios and exposes equivalent chart data", async () => {
    const legacyConfig = cloneDefaultConfig();
    delete legacyConfig.schemaVersion;
    const scenarios = [
      { id: "schema-legacy", name: "Legacy plan", config: legacyConfig, summary: {} },
      {
        id: "schema-supported",
        name: "Supported plan",
        config: cloneDefaultConfig(),
        summary: {},
      },
    ];
    let simulationNumber = 0;
    const fetchMock = vi.fn((url, options = {}) => {
      if (url.endsWith("/api/scenarios")) {
        return Promise.resolve(okJson(scenarioListResponse(scenarios)));
      }
      if (url.endsWith("/schema-legacy")) return Promise.resolve(okJson(scenarios[0]));
      if (url.endsWith("/schema-supported")) return Promise.resolve(okJson(scenarios[1]));
      if (url.endsWith("/api/simulate")) {
        simulationNumber += 1;
        const request = JSON.parse(options.body);
        return Promise.resolve(
          okJson(makeResultForRequest(request, 100_000 + simulationNumber * 10_000))
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: `${T.retirement.scenarios.select}: Legacy plan`,
      })
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: Supported plan` })
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: T.retirement.scenarios.comparison.compareCount.replace("{count}", 2),
      })
    );

    expect(
      await screen.findByText(T.retirement.scenarios.comparison.keyMetrics)
    ).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/api/simulate"))).toHaveLength(2);
    expect(
      fetchMock.mock.calls
        .filter(([url]) => url.endsWith("/api/simulate"))
        .map(([, options]) => JSON.parse(options.body).n_simulations)
    ).toEqual([1000, 1000]);
    expect(
      screen.getByRole("group", { name: T.retirement.scenarios.comparison.chartTitle })
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${T.retirement.scenarios.comparison.chartTitle} — ${T.common.data}`)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: T.retirement.scenarios.comparison.chartTitle })
    ).toBeInTheDocument();
    expect(
      screen.getByText(T.retirement.scenarios.comparison.savedSimulations).closest("tr")
    ).toHaveTextContent("2,000");
    expect(
      screen.getByText(T.retirement.scenarios.comparison.comparisonSimulationCap).closest("tr")
    ).toHaveTextContent(COMPARISON_SIMULATION_CAP.toLocaleString("en-US"));
    expect(
      screen.getByText(T.retirement.scenarios.comparison.executedSimulations).closest("tr")
    ).toHaveTextContent("1,000");
  });

  it("rejects scenario output that does not match the capped submitted payload", async () => {
    const scenarios = [
      { id: "cap-a", name: "Plan A", config: cloneDefaultConfig(), summary: {} },
      { id: "cap-b", name: "Plan B", config: cloneDefaultConfig(), summary: {} },
    ];
    const fetchMock = vi.fn((url, options = {}) => {
      if (url.endsWith("/api/scenarios")) {
        return Promise.resolve(okJson(scenarioListResponse(scenarios)));
      }
      if (url.endsWith("/cap-a")) return Promise.resolve(okJson(scenarios[0]));
      if (url.endsWith("/cap-b")) return Promise.resolve(okJson(scenarios[1]));
      if (url.endsWith("/api/simulate")) {
        const request = JSON.parse(options.body);
        return Promise.resolve(
          okJson(makeResultForRequest(request, 110_000, { n_simulations: 2000 }))
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: `${T.retirement.scenarios.select}: Plan A`,
      })
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: Plan B` })
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: T.retirement.scenarios.comparison.compareCount.replace("{count}", 2),
      })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(T.retirement.scenarios.noResult);
    expect(
      screen.queryByText(T.retirement.scenarios.comparison.keyMetrics)
    ).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls
        .filter(([url]) => url.endsWith("/api/simulate"))
        .every(([, options]) => JSON.parse(options.body).n_simulations === 1000)
    ).toBe(true);
  });

  it("aborts and invalidates a comparison when its selected IDs are superseded", async () => {
    const scenarios = [
      { id: "a", name: "Plan A", config: { denomination: "USD" }, summary: {} },
      { id: "b", name: "Plan B", config: { denomination: "USD" }, summary: {} },
    ];
    const pendingScenario = deferred();
    const fetchMock = vi.fn((url, options = {}) => {
      if (url.endsWith("/api/scenarios")) {
        return Promise.resolve(okJson(scenarioListResponse(scenarios)));
      }
      if (url.endsWith("/api/scenarios/a")) {
        pendingScenario.options = options;
        return pendingScenario.promise;
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<ScenarioCompare onLoadScenario={vi.fn()} />);
    await screen.findByRole("button", {
      name: new RegExp(T.retirement.scenarios.comparison.savedScenarios),
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: Plan A` })
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: Plan B` })
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: T.retirement.scenarios.comparison.compareCount.replace("{count}", 2),
      })
    );
    await waitFor(() => expect(pendingScenario.options?.signal).toBeDefined());

    fireEvent.click(
      screen.getByRole("checkbox", { name: `${T.retirement.scenarios.select}: Plan B` })
    );
    expect(pendingScenario.options.signal.aborted).toBe(true);
    await act(async () => {
      pendingScenario.resolve(okJson({ ...scenarios[0], seed: 1 }));
      await Promise.resolve();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByText(T.retirement.scenarios.comparison.keyMetrics)
    ).not.toBeInTheDocument();
  });

  it("rolls back a failed optimistic rename without resurrecting a concurrently deleted row", async () => {
    const scenarios = [
      { id: "rename-a", name: "Plan A", config: cloneDefaultConfig(), summary: {} },
      { id: "delete-b", name: "Plan B", config: cloneDefaultConfig(), summary: {} },
    ];
    const pendingRename = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options = {}) => {
        if (url.endsWith("/api/scenarios")) {
          return Promise.resolve(okJson(scenarioListResponse(scenarios)));
        }
        if (url.endsWith("/rename-a") && options.method === "PATCH") {
          return pendingRename.promise;
        }
        if (url.endsWith("/delete-b") && options.method === "DELETE") {
          return Promise.resolve(okJson({}));
        }
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: Plan A`,
        })
      )[0]
    );
    const input = screen.getByDisplayValue("Plan A");
    fireEvent.change(input, { target: { value: "Plan A renamed" } });
    fireEvent.blur(input);
    expect(
      await screen.findAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Plan A renamed`,
      })
    ).toHaveLength(2);

    fireEvent.click(
      screen.getByRole("button", { name: `${T.retirement.scenarios.delete}: Plan B` })
    );
    fireEvent.click(screen.getByRole("button", { name: T.retirement.scenarios.comparison.yes }));
    await waitFor(() => expect(screen.queryByText("Plan B")).not.toBeInTheDocument());

    await act(async () => {
      pendingRename.resolve({
        ok: false,
        status: 500,
        json: async () => ({ detail: "rename failed" }),
      });
      await Promise.resolve();
    });
    expect(
      await screen.findAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Plan A`,
      })
    ).toHaveLength(2);
    expect(screen.queryByText("Plan B")).not.toBeInTheDocument();
  });

  it("does not let an older failed rename clobber a newer rename of the same row", async () => {
    const scenario = {
      id: "rename-race",
      name: "Original plan",
      config: cloneDefaultConfig(),
      summary: {},
    };
    const firstRename = deferred();
    const secondRename = deferred();
    let renameCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options = {}) => {
        if (url.endsWith("/api/scenarios"))
          return Promise.resolve(okJson(scenarioListResponse([scenario])));
        if (url.endsWith("/rename-race") && options.method === "PATCH") {
          renameCount += 1;
          return renameCount === 1 ? firstRename.promise : secondRename.promise;
        }
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: Original plan`,
        })
      )[0]
    );
    let input = screen.getByDisplayValue("Original plan");
    fireEvent.change(input, { target: { value: "First rename" } });
    fireEvent.blur(input);

    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: First rename`,
        })
      )[0]
    );
    input = screen.getByDisplayValue("First rename");
    fireEvent.change(input, { target: { value: "Newest rename" } });
    fireEvent.blur(input);

    await act(async () => {
      secondRename.resolve(okJson({ status: "ok", id: "rename-race", name: "Newest rename" }));
      await Promise.resolve();
      firstRename.resolve({
        ok: false,
        status: 500,
        json: async () => ({ detail: "older rename failed" }),
      });
      await Promise.resolve();
    });
    expect(
      await screen.findAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Newest rename`,
      })
    ).toHaveLength(2);
    expect(screen.queryByText("Original plan")).not.toBeInTheDocument();
  });

  it("restores the authoritative name when two serialized same-row renames both fail", async () => {
    const scenario = {
      id: "rename-double-fail",
      name: "Authoritative plan",
      config: cloneDefaultConfig(),
      summary: {},
    };
    const firstRename = deferred();
    const secondRename = deferred();
    let renameCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options = {}) => {
        if (url.endsWith("/api/scenarios")) {
          return Promise.resolve(okJson(scenarioListResponse([scenario])));
        }
        if (url.endsWith("/rename-double-fail") && options.method === "PATCH") {
          renameCount += 1;
          return renameCount === 1 ? firstRename.promise : secondRename.promise;
        }
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: Authoritative plan`,
        })
      )[0]
    );
    let input = screen.getByDisplayValue("Authoritative plan");
    fireEvent.change(input, { target: { value: "First optimistic name" } });
    fireEvent.blur(input);
    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: First optimistic name`,
        })
      )[0]
    );
    input = screen.getByDisplayValue("First optimistic name");
    fireEvent.change(input, { target: { value: "Second optimistic name" } });
    fireEvent.blur(input);

    expect(renameCount).toBe(1);
    await act(async () => {
      firstRename.resolve({
        ok: false,
        status: 500,
        json: async () => ({ detail: "first failed" }),
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(renameCount).toBe(2));
    expect(
      screen.getAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Second optimistic name`,
      })
    ).toHaveLength(2);

    await act(async () => {
      secondRename.resolve({
        ok: false,
        status: 500,
        json: async () => ({ detail: "second failed" }),
      });
      await Promise.resolve();
    });
    expect(
      await screen.findAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Authoritative plan`,
      })
    ).toHaveLength(2);
    expect(screen.queryByText("Second optimistic name")).not.toBeInTheDocument();
  });

  it("rolls a failed second rename back to the first server-accepted name", async () => {
    const scenario = {
      id: "rename-success-fail",
      name: "Original plan",
      config: cloneDefaultConfig(),
      summary: {},
    };
    const firstRename = deferred();
    const secondRename = deferred();
    let renameCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options = {}) => {
        if (url.endsWith("/api/scenarios")) {
          return Promise.resolve(okJson(scenarioListResponse([scenario])));
        }
        if (url.endsWith("/rename-success-fail") && options.method === "PATCH") {
          renameCount += 1;
          return renameCount === 1 ? firstRename.promise : secondRename.promise;
        }
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: Original plan`,
        })
      )[0]
    );
    let input = screen.getByDisplayValue("Original plan");
    fireEvent.change(input, { target: { value: "Saved first name" } });
    fireEvent.blur(input);
    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: Saved first name`,
        })
      )[0]
    );
    input = screen.getByDisplayValue("Saved first name");
    fireEvent.change(input, { target: { value: "Failed second name" } });
    fireEvent.blur(input);

    await act(async () => {
      firstRename.resolve(
        okJson({ status: "ok", id: "rename-success-fail", name: "Saved first name" })
      );
      await Promise.resolve();
    });
    await waitFor(() => expect(renameCount).toBe(2));
    await act(async () => {
      secondRename.resolve({
        ok: false,
        status: 500,
        json: async () => ({ detail: "second failed" }),
      });
      await Promise.resolve();
    });

    expect(
      await screen.findAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Saved first name`,
      })
    ).toHaveLength(2);
    expect(screen.queryByText("Failed second name")).not.toBeInTheDocument();
  });

  it("adopts the server-canonical name and uses it for a later rename rollback", async () => {
    const scenario = {
      id: "rename-canonical",
      name: "Original plan",
      config: cloneDefaultConfig(),
      summary: {},
    };
    const firstRename = deferred();
    const secondRename = deferred();
    let renameCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options = {}) => {
        if (url.endsWith("/api/scenarios")) {
          return Promise.resolve(okJson(scenarioListResponse([scenario])));
        }
        if (url.endsWith("/rename-canonical") && options.method === "PATCH") {
          renameCount += 1;
          return renameCount === 1 ? firstRename.promise : secondRename.promise;
        }
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: Original plan`,
        })
      )[0]
    );
    let input = screen.getByDisplayValue("Original plan");
    fireEvent.change(input, { target: { value: "  Canonical plan  " } });
    fireEvent.blur(input);

    await act(async () => {
      firstRename.resolve(okJson({ status: "ok", id: "rename-canonical", name: "Canonical plan" }));
      await Promise.resolve();
    });
    expect(
      await screen.findAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Canonical plan`,
      })
    ).toHaveLength(2);

    fireEvent.click(
      screen.getAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Canonical plan`,
      })[0]
    );
    input = screen.getByDisplayValue("Canonical plan");
    fireEvent.change(input, { target: { value: "Rejected later name" } });
    fireEvent.blur(input);
    await act(async () => {
      secondRename.resolve({
        ok: false,
        status: 500,
        json: async () => ({ detail: "second failed" }),
      });
      await Promise.resolve();
    });

    expect(
      await screen.findAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Canonical plan`,
      })
    ).toHaveLength(2);
    expect(screen.queryByText("Rejected later name")).not.toBeInTheDocument();
  });

  it("restores the original name when a concurrent delete and optimistic rename both fail", async () => {
    const scenario = {
      id: "double-failure",
      name: "Original plan",
      config: cloneDefaultConfig(),
      summary: {},
    };
    const pendingRename = deferred();
    const pendingDelete = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options = {}) => {
        if (url.endsWith("/api/scenarios"))
          return Promise.resolve(okJson(scenarioListResponse([scenario])));
        if (url.endsWith("/double-failure") && options.method === "PATCH") {
          return pendingRename.promise;
        }
        if (url.endsWith("/double-failure") && options.method === "DELETE") {
          return pendingDelete.promise;
        }
        throw new Error(`Unexpected request: ${url}`);
      })
    );
    render(<ScenarioCompare onLoadScenario={vi.fn()} />);

    fireEvent.click(
      (
        await screen.findAllByRole("button", {
          name: `${T.retirement.scenarios.rename}: Original plan`,
        })
      )[0]
    );
    const input = screen.getByDisplayValue("Original plan");
    fireEvent.change(input, { target: { value: "Optimistic name" } });
    fireEvent.blur(input);
    fireEvent.click(
      screen.getByRole("button", {
        name: `${T.retirement.scenarios.delete}: Optimistic name`,
      })
    );
    fireEvent.click(screen.getByRole("button", { name: T.retirement.scenarios.comparison.yes }));

    await act(async () => {
      pendingDelete.resolve({
        ok: false,
        status: 500,
        json: async () => ({ detail: "delete failed" }),
      });
      await Promise.resolve();
      pendingRename.resolve({
        ok: false,
        status: 500,
        json: async () => ({ detail: "rename failed" }),
      });
      await Promise.resolve();
    });

    expect(
      await screen.findAllByRole("button", {
        name: `${T.retirement.scenarios.rename}: Original plan`,
      })
    ).toHaveLength(2);
    expect(screen.queryByText("Optimistic name")).not.toBeInTheDocument();
  });

  it("surfaces save failures through the Save button's accessible status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ detail: "disk unavailable" }),
      })
    );
    const cfg = cloneDefaultConfig();
    const percentiles = {
      p10: [90_000, 95_000],
      p50: [100_000, 110_000],
      p90: [120_000, 125_000],
    };

    render(
      <SaveScenarioButton
        cfg={cfg}
        result={{ ruin_rate: 0, retire_month: 1 }}
        p={percentiles}
        last={1}
        dataSource="yfinance"
        denomination="EUR"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: T.retirement.scenarios.save }));

    expect(await screen.findByRole("alert")).toHaveTextContent("disk unavailable");
  });

  it("disables every Retirement run mode while any numeric input is invalid", () => {
    const cfg = cloneDefaultConfig();
    render(
      <RetirementContent
        cfg={cfg}
        result={null}
        loading={false}
        run={vi.fn()}
        error={null}
        weightsValid
        formIsValid={false}
        allocationValid
        startSum={100}
        endSum={100}
        mode="realestate"
        setMode={vi.fn()}
        resultsByCountry={{}}
        sweepResults={null}
        reCfg={{ baseCurrency: "EUR" }}
        baseCurrency="EUR"
        denomination="EUR"
      />
    );

    const runButton = screen.getByRole("button", {
      name: new RegExp(T.retirement.runSimulation, "i"),
    });
    expect(runButton).toBeDisabled();
    expect(runButton).toHaveAttribute("title", T.retirement.invalidInputsReason);
  });

  it("keeps narrow-screen drawer focus modal and restores its opener", async () => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const english = { ...T.common.sidebar };
    const view = render(
      <ResizableSidebar persistKey="retirement-ui-test-sidebar">
        <button type="button">First setting</button>
        <button type="button">Last setting</button>
      </ResizableSidebar>
    );
    const opener = screen.getByRole("button", { name: english.openSettings });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: english.settingsRegion })).toHaveAttribute(
      "aria-modal",
      "true"
    );
    expect(screen.getByRole("complementary", { name: english.settingsRegion })).toBeInTheDocument();
    const close = screen.getByRole("button", { name: english.closeSettings });
    expect(close).toHaveFocus();

    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Last setting" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("button", { name: "Last setting" }), { key: "Tab" });
    expect(close).toHaveFocus();

    applyLang("pt-BR");
    view.rerender(
      <ResizableSidebar persistKey="retirement-ui-test-sidebar">
        <button type="button">Primeira configuração</button>
        <button type="button">Última configuração</button>
      </ResizableSidebar>
    );
    expect(
      screen.getByRole("complementary", { name: T.common.sidebar.settingsRegion })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: T.common.sidebar.openSettings })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: T.common.sidebar.closeSettings })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: english.openSettings })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: english.closeSettings })).not.toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("button", { name: T.common.sidebar.closeSettings }), {
      key: "Escape",
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("complementary", { name: T.common.sidebar.settingsRegion })
      ).not.toBeInTheDocument();
      expect(opener).toHaveFocus();
    });
  });

  it("updates desktop sidebar action titles and separator names on a live language switch", () => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const english = { ...T.common.sidebar };
    const view = render(
      <ResizableSidebar persistKey="retirement-ui-test-desktop-sidebar">
        <div>Retirement settings</div>
      </ResizableSidebar>
    );

    expect(screen.getByRole("separator", { name: english.resize })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: english.collapse })).toHaveAttribute(
      "title",
      english.collapse
    );

    applyLang("pt-BR");
    view.rerender(
      <ResizableSidebar persistKey="retirement-ui-test-desktop-sidebar">
        <div>Configurações de aposentadoria</div>
      </ResizableSidebar>
    );
    expect(screen.getByRole("separator", { name: T.common.sidebar.resize })).toBeInTheDocument();
    const collapse = screen.getByRole("button", { name: T.common.sidebar.collapse });
    expect(collapse).toHaveAttribute("title", T.common.sidebar.collapse);

    fireEvent.click(collapse);
    expect(screen.getByRole("button", { name: T.common.sidebar.expand })).toHaveAttribute(
      "title",
      T.common.sidebar.expand
    );
    expect(screen.queryByRole("button", { name: english.expand })).not.toBeInTheDocument();
  });
});
