import { DEFAULT_OPT_TICKERS } from "../../constants";
import { useCallback } from "react";
import usePersistedState from "../../hooks/usePersistedState";
import { isValidBacktestWeightsShape } from "./strategyConfigShapes";
import {
  percentToFraction,
  riskFreeRatePercent,
  withLegacyStrategyDefaults,
} from "./strategyNumbers";

export function makeDefaultBacktestWeights(tickers = DEFAULT_OPT_TICKERS) {
  if (!tickers.length) return [];
  const rounded = tickers.map((t) => ({
    ticker: t,
    weight: +(1 / tickers.length).toFixed(4),
  }));
  const prior = rounded.slice(0, -1).reduce((sum, w) => sum + w.weight, 0);
  rounded[rounded.length - 1] = {
    ...rounded[rounded.length - 1],
    weight: +(1 - prior).toFixed(4),
  };
  return rounded;
}

const DEFAULTS = {
  initialAmount: 600000,
  weights: makeDefaultBacktestWeights(),
  startYear: null,
  endYear: null,
  rebalance: "annual",
  cashflow: { mode: "none", monthlyAmount: 0, inflationAdjust: false },
  compareSpy: false,
  compareEqual: false,
  riskFreeRate: 4,
  riskFreeRateEur: 2,
  monteCarlo: false,
  nMcSimulations: 2000,
  mcSimulationYears: 30,
  mcBlockMin: 6,
  mcBlockMax: 24,
  mcSeed: 42,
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

export function buildBacktestPayload(cfg, denomination) {
  const requestedWeights = isValidBacktestWeightsShape(cfg.weights)
    ? cfg.weights.filter((w) => w.ticker).map((w) => ({ ticker: w.ticker, weight: w.weight }))
    : cfg.weights;

  return {
    weights: requestedWeights,
    initial_amount: cfg.initialAmount,
    start_year: cfg.startYear ?? null,
    end_year: cfg.endYear ?? null,
    rebalance: cfg.rebalance,
    cashflow: {
      mode: cfg.cashflow.mode,
      monthly_amount: cfg.cashflow.monthlyAmount,
      inflation_adjust: cfg.cashflow.inflationAdjust,
    },
    compare_spy: cfg.compareSpy,
    compare_equal: cfg.compareEqual,
    risk_free_rate: percentToFraction(riskFreeRatePercent(cfg, denomination), 4),
    monte_carlo: cfg.monteCarlo,
    n_mc_simulations: cfg.nMcSimulations,
    mc_simulation_years: cfg.mcSimulationYears,
    mc_block_min: cfg.mcBlockMin,
    mc_block_max: cfg.mcBlockMax,
    mc_seed: cfg.mcSeed ?? 42,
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

export default function useBacktestConfig() {
  const [cfg, setCfg] = usePersistedState("meridian:backtest", DEFAULTS, {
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
    (denomination) => buildBacktestPayload(cfg, denomination),
    [cfg]
  );

  return { cfg, upd, toApiPayload };
}
