import { useCallback } from "react";
import usePersistedState from "../../hooks/usePersistedState";
import { isValidExploreCategoriesShape } from "./strategyConfigShapes";

const DEFAULTS = {
  categories: [],
  categorySelection: null,
  representativeMethod: "most_traded",
  minHistoryYears: 20,
  linkageMethod: "ward",
  nClusters: 0,
  maxClusters: 20,
  stabilityBootstrap: 2000,
  randomSeed: 42,
};

export function effectiveCategorySelection(cfg) {
  if (!isValidExploreCategoriesShape(cfg?.categories)) return "invalid";
  if (["all", "selected", "none"].includes(cfg?.categorySelection)) {
    return cfg.categorySelection;
  }
  if (cfg?.categories?.includes("__none__")) return "none";
  return cfg?.categories?.length ? "selected" : "all";
}

export function effectiveRepresentativeMethod(cfg) {
  return cfg.representativeMethod === undefined ||
    ["market_cap", "etf_aum"].includes(cfg.representativeMethod)
    ? "most_traded"
    : cfg.representativeMethod;
}

export function isValidRepresentativeMethod(cfg) {
  return ["correlation", "most_traded"].includes(effectiveRepresentativeMethod(cfg));
}

export function buildExplorePayload(cfg) {
  const selection = effectiveCategorySelection(cfg);
  return {
    categories:
      selection === "invalid" ? cfg.categories : selection === "selected" ? cfg.categories : [],
    representative_method: effectiveRepresentativeMethod(cfg),
    min_history_years: cfg.minHistoryYears,
    linkage_method: cfg.linkageMethod,
    n_clusters: cfg.nClusters,
    max_clusters: cfg.maxClusters,
    stability_bootstrap: cfg.stabilityBootstrap,
    random_seed: cfg.randomSeed ?? 42,
  };
}

export function buildExploreResultIdentityPayload(cfg) {
  return {
    ...buildExplorePayload(cfg),
    _client_category_selection: effectiveCategorySelection(cfg),
  };
}

export default function useExploreConfig() {
  const [cfg, setCfg] = usePersistedState("meridian:explore", DEFAULTS);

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

  const toApiPayload = useCallback(() => buildExplorePayload(cfg), [cfg]);
  const toResultIdentityPayload = useCallback(() => buildExploreResultIdentityPayload(cfg), [cfg]);
  const canRun =
    ["all", "selected"].includes(effectiveCategorySelection(cfg)) &&
    isValidRepresentativeMethod(cfg);

  return { cfg, upd, toApiPayload, toResultIdentityPayload, canRun };
}
