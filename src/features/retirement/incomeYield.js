export const INCOME_YIELD_MODES = Object.freeze(["portfolio", "fii", "reit", "custom"]);

export function resolveIncomeYieldRate(cfg, mode = cfg?.fire?.yieldMode ?? "portfolio") {
  if (mode === "portfolio") return (cfg?.tax?.divYield ?? 2) / 100;
  if (mode === "fii") return 0.09;
  if (mode === "reit") return 0.04;
  return (cfg?.fire?.customYield ?? 5) / 100;
}

export function selectedIncomeYieldModes(cfg) {
  const primary = cfg?.fire?.yieldMode ?? "portfolio";
  const comparisons = Array.isArray(cfg?.fire?.comparisonYieldModes)
    ? cfg.fire.comparisonYieldModes
    : [];
  return [...new Set([primary, ...comparisons])].filter((mode) =>
    INCOME_YIELD_MODES.includes(mode)
  );
}
