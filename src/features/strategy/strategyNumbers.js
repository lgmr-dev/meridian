import { isPlainObject } from "../../utils/persistedMerge";

export function percentToFraction(value, fallback) {
  const candidate = value === undefined ? fallback : value;
  if (typeof candidate !== "number" || !Number.isFinite(candidate)) return candidate;
  return candidate / 100;
}

export function numberOrOriginal(value, fallback) {
  return value === undefined ? fallback : value;
}

export function riskFreeRatePercent(cfg, denomination) {
  return denomination === "EUR" && cfg.riskFreeRateEur !== undefined
    ? cfg.riskFreeRateEur
    : cfg.riskFreeRate;
}

export function riskFreeRateField(denomination) {
  return denomination === "EUR" ? "riskFreeRateEur" : "riskFreeRate";
}

export function withLegacyStrategyDefaults(parsed) {
  if (!isPlainObject(parsed) || Object.keys(parsed).length === 0) return parsed;
  const legacy = {};
  if (!Object.hasOwn(parsed, "transactionCostFixed")) legacy.transactionCostFixed = 0;
  if (!Object.hasOwn(parsed, "rebalanceThreshold")) legacy.rebalanceThreshold = 10;
  if (!Object.hasOwn(parsed, "riskFreeRateEur")) {
    legacy.riskFreeRateEur = Object.hasOwn(parsed, "riskFreeRate") ? parsed.riskFreeRate : 4;
  }
  return Object.keys(legacy).length ? { ...parsed, ...legacy } : parsed;
}
