import { describe, expect, it } from "vitest";
import { buildScenarioSummary, resolveRetireMonth } from "../features/retirement/RetirementContent";
import { getScenarioDataSource } from "../features/retirement/ScenarioCompare";
import { findNonFiniteNumber, portfolioCagrFreshness } from "../features/retirement/RetirementTab";
import { buildWealthComparisonChartData } from "../features/retirement/WealthComparisonChart";
import { buildSimulationResultIdentity } from "../features/retirement/resultProvenance";

describe("Retirement Phase 5 regression helpers", () => {
  it("uses sale-adjusted buy net worth for every whole-year chart endpoint", () => {
    const buyPath = Array.from({ length: 13 }, (_, month) => ({
      month,
      total_net_worth: month === 6 ? 700_000 : month === 12 ? 1_000_000 : 100_000 + month,
      ...(month === 6 ? { total_net_worth_after_sale: 650_000 } : {}),
      ...(month === 12 ? { total_net_worth_after_sale: 900_000 } : {}),
    }));
    const rentPath = Array.from({ length: 13 }, (_, month) => ({
      month,
      total_net_worth: 800_000,
    }));

    const data = buildWealthComparisonChartData(buyPath, rentPath);

    expect(data.at(-1)).toMatchObject({
      year: 1,
      buyNW: 900_000,
      rentNW: 800_000,
      diff: 100_000,
    });
    expect(
      buildWealthComparisonChartData(buyPath.slice(0, 7), rentPath.slice(0, 7)).at(-1)
    ).toMatchObject({
      year: 0.5,
      buyNW: 650_000,
      rentNW: 800_000,
      diff: -150_000,
    });
  });

  it("anchors saved-scenario current passive income on p50[0]", () => {
    const cfg = {
      retirement: { monthlyWithdrawal: 3_000, startYear: 10 },
      fire: { fiMultiple: 30, incomeAllocation: 100, yieldMode: "portfolio" },
      tax: { divYield: 6 },
    };
    const result = {
      ruin_rate: 0,
      retire_month: 120,
      phases: [],
    };
    const p = {
      p10: [90_000, 180_000, 270_000],
      p50: [100_000, 200_000, 300_000],
      p90: [110_000, 220_000, 330_000],
    };

    const summary = buildScenarioSummary(cfg, result, p, 2);

    expect(summary.nowPassiveIncome).toBe(500);
    expect(summary.medianFinal).toBe(300_000);
  });

  it("replays scenario compare with the saved data source", () => {
    expect(getScenarioDataSource({ data_source: "sharadar", config: {} })).toBe("sharadar");
    expect(getScenarioDataSource({ config: { dataSource: "sharadar" } })).toBe("sharadar");
    expect(getScenarioDataSource({ config: {} })).toBe("yfinance");
  });

  it("uses the engine retire_month when phases override legacy retirement config", () => {
    expect(resolveRetireMonth({ retire_month: 84 }, { retirement: { startYear: 20 } })).toBe(84);
    expect(resolveRetireMonth({}, { retirement: { startYear: 20 } })).toBe(240);
  });

  it("detects missing FX conversions before building real-estate API calls", () => {
    expect(findNonFiniteNumber({ property_price: NaN })).toBe("payload.property_price");
    expect(findNonFiniteNumber({ property_price: 500_000 })).toBeNull();
  });

  it("blocks portfolio CAGR reuse when the simulation payload is stale", () => {
    const cfg = {
      initialWealth: 100_000,
      simulationYears: 1,
      displayYears: 1,
      nSims: 100,
      blockMin: 1,
      blockMax: 1,
      glide: {
        startWeights: [{ ticker: "SPY", weight: 1 }],
        endWeights: [{ ticker: "SPY", weight: 1 }],
        glideYears: 0,
      },
      savings: { monthlyContribution: 0, startYear: 0 },
      retirement: {
        method: "fixed_real",
        monthlyWithdrawal: 1_000,
        withdrawalRate: 4,
        startYear: 0,
      },
      tax: { capitalGains: 0, dividend: 0, income: 0, divYield: 0, gainFraction: 85 },
      fire: { fiMultiple: 30 },
      phases: [],
    };
    const freshIdentity = buildSimulationResultIdentity(cfg, { dataSource: "sharadar" });
    const milestoneStats = {
      probability: 1,
      never_pct: 0,
      p90_months: 0,
      p50_months: 0,
      p10_months: 0,
    };
    const withdrawalMultiplier = freshIdentity.requestPayload.withdrawal_multiplier ?? 360;
    const supportedResult = {
      schema_version: 6,
      simulation_months: freshIdentity.requestPayload.simulation_years * 12,
      request_identity: freshIdentity.requestPayload,
      display_months: 12,
      months: Array.from({ length: 13 }, (_, month) => month),
      percentiles: Object.fromEntries(
        ["p5", "p10", "p25", "p50", "p75", "p90", "p95"].map((key) => [
          key,
          Array.from({ length: 13 }, (_, month) => 100_000 + month * 1_000),
        ])
      ),
      survival: Array(13).fill(1),
      sample_paths: [Array.from({ length: 13 }, (_, month) => 100_000 + month * 1_000)],
      extreme_paths: {
        best: Array.from({ length: 13 }, (_, month) => 100_000 + month * 1_000),
        worst: Array.from({ length: 13 }, (_, month) => 100_000 + month * 1_000),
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
      milestones: {
        equity: Object.fromEntries(
          freshIdentity.requestPayload.milestones_equity.map((target) => [
            target,
            { ...milestoneStats },
          ])
        ),
        withdrawal: Object.fromEntries(
          (freshIdentity.requestPayload.milestones_withdrawal ?? [3000, 5000, 7500, 10000]).map(
            (target) => [
              target,
              { ...milestoneStats, portfolio_needed: target * withdrawalMultiplier },
            ]
          )
        ),
      },
      total_cagr: 0.07,
      phases: [
        { name: "Savings", start_month: 0, type: "saving" },
        { name: "Retirement", start_month: 0, type: "withdrawal" },
      ],
      vulnerability_score: 0.25,
      vulnerability_progression: Array.from({ length: 13 }, (_, month) => (month === 0 ? 0 : 0.25)),
      vulnerability_horizon_months: 60,
      vulnerability_horizon_months_actual: 12,
      vulnerability_horizon_clipped: true,
      vulnerability_target_month: 12,
    };
    const persistedResults = {
      result: supportedResult,
      resultKey: freshIdentity.key,
      resultInputKey: freshIdentity.requestKey,
      resultRequestPayload: freshIdentity.requestPayload,
      resultConfig: freshIdentity.displayConfig,
      resultDataSource: freshIdentity.dataSource,
      resultDenomination: freshIdentity.denomination,
    };

    expect(
      portfolioCagrFreshness({
        reCfg: { usePortfolioCagr: true, baseCurrency: freshIdentity.denomination },
        persistedResults,
        simulationIdentity: freshIdentity,
      })
    ).toEqual({ ok: true });
    expect(
      portfolioCagrFreshness({
        reCfg: {
          usePortfolioCagr: true,
          baseCurrency: freshIdentity.denomination === "EUR" ? "USD" : "EUR",
        },
        persistedResults,
        simulationIdentity: freshIdentity,
      })
    ).toEqual({ ok: false, reason: "denomination" });
    const changedIdentity = buildSimulationResultIdentity(
      { ...cfg, nSims: 101 },
      {
        dataSource: "sharadar",
      }
    );
    expect(
      portfolioCagrFreshness({
        reCfg: { usePortfolioCagr: true, baseCurrency: freshIdentity.denomination },
        persistedResults,
        simulationIdentity: changedIdentity,
      })
    ).toEqual({ ok: false, reason: "stale" });
  });
});
