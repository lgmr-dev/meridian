import { DEFAULT_OPT_TICKERS } from "../../constants";
import { useCallback } from "react";
import usePersistedState from "../../hooks/usePersistedState";
import {
  isValidBLViewsShape,
  isValidOptimizeGroupsShape,
  isValidOptimizeTickersShape,
} from "./strategyConfigShapes";
import {
  numberOrOriginal,
  percentToFraction,
  riskFreeRatePercent,
  withLegacyStrategyDefaults,
} from "./strategyNumbers";

export function makeDefaultOptimizeTickers() {
  return DEFAULT_OPT_TICKERS.map((ticker) => ({
    ticker,
    minWeight: 0,
    maxWeight: 100,
    group: "",
  }));
}

export function makeDefaultOptimizeGroups() {
  return [
    { name: "Equity", budget: 0 },
    { name: "Fixed Income", budget: 0 },
    { name: "Alternative", budget: 0 },
  ];
}

const DEFAULTS = {
  tickers: makeDefaultOptimizeTickers(),
  groups: makeDefaultOptimizeGroups(),
  objective: "sharpe",
  hrpKappa: 0,
  cvarAlpha: 0.05,
  blViewsEnabled: false,
  blViews: [],
  blTau: 5,
  blRiskAversion: 2.5,
  riskFreeRate: 4,
  riskFreeRateEur: 2,
  nBootstrap: 2000,
  blockMin: 6,
  blockMax: 24,
  randomSeed: 42,
  initialAmount: 600000,
  rebalance: "annual",
  startYear: null,
  endYear: null,
  compareSpy: false,
  compareEqual: false,
  projectionYears: 0,
  nProjections: 5000,
  leverageEnabled: false,
  maxLeverage: 150,
  borrowRate: 3.5,
  maintenanceMargin: 25,
  marginCallAction: "deleverage",
  rebalanceSpreadPct: 0.1,
  transactionCostFixed: 3,
  rebalanceThreshold: 5,
  intraMonthProxy: true,
  intraMonthMultiplier: 1.5,
  rateStress: false,
  rollingWindows: [36, 60],
};

export function buildOptimizePayload(cfg, denomination) {
  const tickersShapeValid = isValidOptimizeTickersShape(cfg.tickers);
  const groupsShapeValid = isValidOptimizeGroupsShape(cfg.groups);
  const validTickers = tickersShapeValid ? cfg.tickers.filter((t) => t.ticker) : [];
  const requestedBlViews = !cfg.blViewsEnabled
    ? []
    : isValidBLViewsShape(cfg.blViews)
      ? cfg.blViews.map((v) => ({
          assets:
            v.type === "relative"
              ? [
                  { ticker: v.tickerA, weight: 1.0 },
                  { ticker: v.tickerB, weight: -1.0 },
                ]
              : [{ ticker: v.tickerA, weight: 1.0 }],
          q: percentToFraction(v.q, 0),
          confidence: percentToFraction(v.confidence, 50),
        }))
      : (cfg.blViews ?? null);

  const groupsWithTickers = groupsShapeValid
    ? cfg.groups
        .map((g) => ({
          name: g.name,
          tickers: validTickers.filter((t) => t.group === g.name).map((t) => t.ticker),
          budget: percentToFraction(g.budget, 0),
          min_weight: 0,
          max_weight: 1,
        }))
        .filter((g) => g.tickers.length > 0 || g.budget !== 0)
    : cfg.groups;

  return {
    tickers: tickersShapeValid ? validTickers.map((t) => t.ticker) : cfg.tickers,
    constraints: tickersShapeValid
      ? validTickers.map((t) => ({
          ticker: t.ticker,
          min_weight: percentToFraction(t.minWeight, 0),
          max_weight: percentToFraction(t.maxWeight, 100),
        }))
      : cfg.tickers,
    groups: groupsWithTickers,
    objective: cfg.objective,
    cvar_alpha: cfg.cvarAlpha,
    hrp_kappa: cfg.hrpKappa,
    bl_views: requestedBlViews,
    bl_tau: percentToFraction(cfg.blTau, 5),
    bl_risk_aversion: numberOrOriginal(cfg.blRiskAversion, 2.5),
    risk_free_rate: percentToFraction(riskFreeRatePercent(cfg, denomination), 4),
    n_bootstrap: cfg.nBootstrap,
    block_min: cfg.blockMin,
    block_max: cfg.blockMax,
    random_seed: cfg.randomSeed ?? 42,
    initial_amount: cfg.initialAmount,
    rebalance: cfg.rebalance,
    start_year: cfg.startYear ?? null,
    end_year: cfg.endYear ?? null,
    compare_spy: cfg.compareSpy,
    compare_equal: cfg.compareEqual,
    projection_years: cfg.projectionYears ?? 0,
    n_projections: cfg.nProjections,
    leverage_enabled: cfg.leverageEnabled,
    max_leverage: percentToFraction(cfg.maxLeverage, 150),
    borrow_rate: percentToFraction(cfg.borrowRate, 3.5),
    maintenance_margin: percentToFraction(cfg.maintenanceMargin, 25),
    margin_call_action: cfg.marginCallAction,
    rebalance_spread_pct: percentToFraction(cfg.rebalanceSpreadPct, 0.1),
    transaction_cost_fixed: Number(cfg.transactionCostFixed ?? 0),
    rebalance_threshold: percentToFraction(cfg.rebalanceThreshold, 10),
    intra_month_proxy: cfg.intraMonthProxy,
    intra_month_multiplier: cfg.intraMonthMultiplier,
    rate_stress: cfg.rateStress,
    rolling_windows: cfg.rollingWindows ?? [],
  };
}

export default function useOptimizeConfig() {
  const [cfg, setCfg] = usePersistedState("meridian:optimize", DEFAULTS, {
    migrateParsedValue: withLegacyStrategyDefaults,
    persistMigration: false,
  });

  const upd = useCallback(
    (path, val) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const parts = path.split(".");
        let obj = next;
        for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
        obj[parts[parts.length - 1]] = val;
        return next;
      });
    },
    [setCfg]
  );

  const toApiPayload = useCallback(
    (denomination) => buildOptimizePayload(cfg, denomination),
    [cfg]
  );

  return { cfg, upd, toApiPayload };
}
