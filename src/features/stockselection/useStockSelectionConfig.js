import { useCallback, useState } from "react";
import { DEFAULT_STOCK_SELECTION_CFG } from "../../constants";
import { T } from "../../i18n";
import usePersistedState, {
  PRESERVE_PERSISTED_TYPE_MISMATCHES,
} from "../../hooks/usePersistedState";
import {
  isStockSelectionTickerSupportedForSource,
  MAX_STOCK_SELECTION_TICKERS,
  normalizeStockSelectionTicker,
} from "./stockSelectionContract";

export { normalizeStockSelectionTicker } from "./stockSelectionContract";

function getTicker(item) {
  return typeof item === "string" ? item : item?.ticker;
}

const VALUATION_MODELS = new Set(["auto", "fcfe", "ddm", "excess_return"]);
const CONFIG_REASON_KEYS = new Map([
  ["Configuration is not an object.", "notObject"],
  ["Watchlist is not a list.", "watchlistNotList"],
  ["Watchlist exceeds the supported ticker limit.", "watchlistLimit"],
  ["Watchlist contains an invalid ticker.", "invalidTicker"],
  ["Watchlist contains an invalid entry.", "invalidEntry"],
  ["Starred tickers are malformed.", "starredMalformed"],
  ["Starred tickers exceed the supported ticker limit.", "starredLimit"],
  ["Starred tickers must belong to the watchlist.", "starredOutsideWatchlist"],
  ["Valuation settings are missing.", "valuationMissing"],
  ["Quality settings are malformed.", "qualityMalformed"],
  ["Perpetual growth rate must be a finite number from -5% to 10%.", "perpetualGrowth"],
  ["Projection years must be an integer from 1 to 50.", "projectionYears"],
  ["Brazil growth rate must be a finite number from -5% to 20%.", "brazilGrowth"],
  [
    "Undervalued-below threshold must be a finite number greater than 0 and less than 2.",
    "undervaluedThreshold",
  ],
  [
    "Overvalued-above threshold must be a finite number greater than 0 and less than 2.",
    "overvaluedThreshold",
  ],
  ["Undervalued-below threshold must be less than overvalued-above threshold.", "thresholdOrder"],
]);

function localizeConfigReason(reason) {
  const key = CONFIG_REASON_KEYS.get(reason);
  return key ? T.stockSelection.configErrors[key] : reason;
}
function isValidTicker(value) {
  return isStockSelectionTickerSupportedForSource(value);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function withStockSelectionDefaults(value) {
  return {
    ...DEFAULT_STOCK_SELECTION_CFG,
    ...value,
    valuationSettings: {
      ...DEFAULT_STOCK_SELECTION_CFG.valuationSettings,
      ...(value?.valuationSettings || {}),
    },
    qualitySettings: {
      ...DEFAULT_STOCK_SELECTION_CFG.qualitySettings,
      ...(value?.qualitySettings || {}),
    },
  };
}

function keepValidConfig(previous, candidate) {
  return validateStockSelectionConfig(candidate).valid ? candidate : previous;
}

export function validateStockSelectionConfig(value) {
  if (!isPlainObject(value)) return { valid: false, reason: "Configuration is not an object." };
  if (!Array.isArray(value.watchlist)) return { valid: false, reason: "Watchlist is not a list." };
  if (value.watchlist.length > MAX_STOCK_SELECTION_TICKERS) {
    return { valid: false, reason: "Watchlist exceeds the supported ticker limit." };
  }
  for (const item of value.watchlist) {
    if (typeof item === "string") {
      if (!isValidTicker(item))
        return { valid: false, reason: "Watchlist contains an invalid ticker." };
      continue;
    }
    if (
      !isPlainObject(item) ||
      typeof item.ticker !== "string" ||
      !isValidTicker(item.ticker) ||
      (Object.hasOwn(item, "model") &&
        (typeof item.model !== "string" || !VALUATION_MODELS.has(item.model)))
    ) {
      return { valid: false, reason: "Watchlist contains an invalid entry." };
    }
  }
  if (
    !Array.isArray(value.starred) ||
    value.starred.some((ticker) => typeof ticker !== "string" || !isValidTicker(ticker))
  ) {
    return { valid: false, reason: "Starred tickers are malformed." };
  }
  if (value.starred.length > MAX_STOCK_SELECTION_TICKERS) {
    return { valid: false, reason: "Starred tickers exceed the supported ticker limit." };
  }
  const watchlistTickers = new Set(
    value.watchlist.map((item) => normalizeStockSelectionTicker(getTicker(item)))
  );
  if (
    value.starred.some((ticker) => !watchlistTickers.has(normalizeStockSelectionTicker(ticker)))
  ) {
    return { valid: false, reason: "Starred tickers must belong to the watchlist." };
  }
  const settings = value.valuationSettings;
  if (!isPlainObject(settings)) return { valid: false, reason: "Valuation settings are missing." };
  if (value.qualitySettings != null && !isPlainObject(value.qualitySettings)) {
    return { valid: false, reason: "Quality settings are malformed." };
  }
  const completeSettings = {
    ...DEFAULT_STOCK_SELECTION_CFG.valuationSettings,
    ...settings,
  };
  if (
    !Number.isFinite(completeSettings.perpetualGrowth) ||
    completeSettings.perpetualGrowth < -5 ||
    completeSettings.perpetualGrowth > 10
  ) {
    return {
      valid: false,
      reason: "Perpetual growth rate must be a finite number from -5% to 10%.",
    };
  }
  if (
    !Number.isInteger(completeSettings.projectionYears) ||
    completeSettings.projectionYears < 1 ||
    completeSettings.projectionYears > 50
  ) {
    return { valid: false, reason: "Projection years must be an integer from 1 to 50." };
  }
  if (
    !Number.isFinite(completeSettings.brGrowthRate) ||
    completeSettings.brGrowthRate < -5 ||
    completeSettings.brGrowthRate > 20
  ) {
    return {
      valid: false,
      reason: "Brazil growth rate must be a finite number from -5% to 20%.",
    };
  }
  if (
    !Number.isFinite(completeSettings.undervaluedBelow) ||
    completeSettings.undervaluedBelow <= 0 ||
    completeSettings.undervaluedBelow >= 2
  ) {
    return {
      valid: false,
      reason: "Undervalued-below threshold must be a finite number greater than 0 and less than 2.",
    };
  }
  if (
    !Number.isFinite(completeSettings.overvaluedAbove) ||
    completeSettings.overvaluedAbove <= 0 ||
    completeSettings.overvaluedAbove >= 2
  ) {
    return {
      valid: false,
      reason: "Overvalued-above threshold must be a finite number greater than 0 and less than 2.",
    };
  }
  if (completeSettings.undervaluedBelow >= completeSettings.overvaluedAbove) {
    return {
      valid: false,
      reason: "Undervalued-below threshold must be less than overvalued-above threshold.",
    };
  }
  return { valid: true, reason: null };
}

export function dedupeStockSelectionTickers(tickers) {
  const out = [];
  const seen = new Set();
  for (const raw of tickers || []) {
    const ticker = normalizeStockSelectionTicker(raw);
    if (!ticker || seen.has(ticker)) continue;
    out.push(ticker);
    seen.add(ticker);
  }
  return out;
}

function migrateWatchlist(watchlist) {
  if (!Array.isArray(watchlist) || watchlist.length === 0) return [];
  const out = [];
  const seen = new Set();
  for (const item of watchlist) {
    const ticker = normalizeStockSelectionTicker(getTicker(item));
    if (!ticker || seen.has(ticker)) continue;
    seen.add(ticker);
    out.push(
      typeof item === "string"
        ? { ticker, model: "auto" }
        : { ...item, ticker, model: Object.hasOwn(item, "model") ? item.model : "auto" }
    );
  }
  return out;
}

let legacyMigrationError = null;

function maybeMigrateFromValuation() {
  try {
    if (localStorage.getItem("meridian:stockselection")) return;
    const old = localStorage.getItem("meridian:valuation");
    if (!old) return;
    const parsed = JSON.parse(old);
    const migrated = {
      ...DEFAULT_STOCK_SELECTION_CFG,
      watchlist: migrateWatchlist(parsed.watchlist || []),
      starred: parsed.starred || [],
      valuationSettings: parsed.settings || DEFAULT_STOCK_SELECTION_CFG.valuationSettings,
    };
    const migratedValidation = validateStockSelectionConfig(migrated);
    if (!migratedValidation.valid) {
      legacyMigrationError = migratedValidation.reason;
      return;
    }
    localStorage.setItem("meridian:stockselection", JSON.stringify(migrated));
  } catch {
    legacyMigrationError = "";
  }
}

maybeMigrateFromValuation();

export default function useStockSelectionConfig() {
  const [rawCfg, setCfg, { persistenceIssue, retryPersistence }] = usePersistedState(
    "meridian:stockselection",
    DEFAULT_STOCK_SELECTION_CFG,
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );
  const [actionError, setActionError] = useState(null);

  const validation = validateStockSelectionConfig(rawCfg);
  const safeRawCfg = validation.valid
    ? withStockSelectionDefaults(rawCfg)
    : DEFAULT_STOCK_SELECTION_CFG;
  const cfg = {
    ...safeRawCfg,
    watchlist: migrateWatchlist(safeRawCfg.watchlist),
    starred: dedupeStockSelectionTickers(safeRawCfg.starred || []),
  };

  const resetConfig = useCallback(() => {
    legacyMigrationError = null;
    setActionError(null);
    setCfg(JSON.parse(JSON.stringify(DEFAULT_STOCK_SELECTION_CFG)));
  }, [setCfg]);

  const upd = (path, val) => {
    if (!validation.valid) return;
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(withStockSelectionDefaults(prev)));
      next.watchlist = migrateWatchlist(next.watchlist);
      const parts = path.split(".");
      let obj = next;
      for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
      obj[parts[parts.length - 1]] = val;
      return keepValidConfig(prev, next);
    });
  };

  const addTicker = useCallback(
    (ticker) => {
      const t = normalizeStockSelectionTicker(ticker);
      if (!t) return;
      const current = migrateWatchlist(cfg.watchlist);
      if (
        !current.some((item) => getTicker(item) === t) &&
        current.length >= MAX_STOCK_SELECTION_TICKERS
      ) {
        setActionError("tickerLimit");
        return;
      }
      setActionError(null);
      setCfg((prev) => {
        if (!validation.valid) return prev;
        const base = withStockSelectionDefaults(prev);
        const wl = migrateWatchlist(base.watchlist);
        if (wl.some((item) => getTicker(item) === t) || wl.length >= MAX_STOCK_SELECTION_TICKERS)
          return prev;
        const next = {
          ...base,
          watchlist: [...wl, { ticker: t, model: "auto" }],
          starred: dedupeStockSelectionTickers([...(base.starred || []), t]),
        };
        return keepValidConfig(prev, next);
      });
    },
    [cfg.watchlist, setCfg, validation.valid]
  );

  const removeTicker = useCallback(
    (ticker) => {
      const target = normalizeStockSelectionTicker(ticker);
      setActionError(null);
      setCfg((prev) => {
        if (!validation.valid) return prev;
        const base = withStockSelectionDefaults(prev);
        const next = {
          ...base,
          watchlist: migrateWatchlist(base.watchlist).filter((item) => getTicker(item) !== target),
          starred: dedupeStockSelectionTickers(base.starred || []).filter((t) => t !== target),
        };
        return keepValidConfig(prev, next);
      });
    },
    [setCfg, validation.valid]
  );

  const toggleStar = useCallback(
    (ticker) => {
      const target = normalizeStockSelectionTicker(ticker);
      const currentWatchlist = migrateWatchlist(cfg.watchlist);
      const currentStarred = dedupeStockSelectionTickers(cfg.starred || []);
      if (
        !currentStarred.includes(target) &&
        !currentWatchlist.some((item) => getTicker(item) === target) &&
        currentWatchlist.length >= MAX_STOCK_SELECTION_TICKERS
      ) {
        setActionError("tickerLimit");
        return;
      }
      setActionError(null);
      setCfg((prev) => {
        if (!validation.valid) return prev;
        const base = withStockSelectionDefaults(prev);
        const wl = migrateWatchlist(base.watchlist);
        const prevStarred = dedupeStockSelectionTickers(base.starred || []);
        const isStarred = prevStarred.includes(target);
        const starred = isStarred
          ? prevStarred.filter((t) => t !== target)
          : [...prevStarred, target];
        const watchlist = isStarred
          ? wl.filter((item) => getTicker(item) !== target)
          : !wl.some((item) => getTicker(item) === target)
            ? [...wl, { ticker: target, model: "auto" }]
            : wl;
        return keepValidConfig(prev, { ...base, starred, watchlist });
      });
    },
    [cfg.starred, cfg.watchlist, setCfg, validation.valid]
  );

  const setModel = useCallback(
    (ticker, model) => {
      const target = normalizeStockSelectionTicker(ticker);
      setActionError(null);
      setCfg((prev) => {
        if (!validation.valid) return prev;
        const base = withStockSelectionDefaults(prev);
        const wl = migrateWatchlist(base.watchlist).map((item) =>
          getTicker(item) === target ? { ...item, model } : item
        );
        return keepValidConfig(prev, { ...base, watchlist: wl });
      });
    },
    [setCfg, validation.valid]
  );

  const setValuationThresholds = useCallback(
    (undervaluedBelow, overvaluedAbove) => {
      setCfg((prev) => {
        if (!validation.valid) return prev;
        const base = withStockSelectionDefaults(prev);
        const next = {
          ...base,
          valuationSettings: {
            ...base.valuationSettings,
            undervaluedBelow,
            overvaluedAbove,
          },
        };
        return keepValidConfig(prev, next);
      });
    },
    [setCfg, validation.valid]
  );

  const toScreenPayload = (overrideTickers) => {
    const tickers = dedupeStockSelectionTickers(
      overrideTickers || cfg.watchlist.map((item) => getTicker(item))
    );
    return { tickers, force_refresh: false };
  };

  const toValuationPayload = (overrideTickers) => {
    const tickers = dedupeStockSelectionTickers(
      overrideTickers || cfg.watchlist.map((item) => getTicker(item))
    );
    const model_overrides = {};
    for (const item of cfg.watchlist) {
      if (item.model !== "auto") {
        model_overrides[normalizeStockSelectionTicker(getTicker(item))] = item.model;
      }
    }
    return {
      tickers,
      perpetual_growth_rate: cfg.valuationSettings.perpetualGrowth / 100,
      projection_years: cfg.valuationSettings.projectionYears,
      br_growth_rate: cfg.valuationSettings.brGrowthRate / 100,
      undervalued_threshold: cfg.valuationSettings.undervaluedBelow,
      overvalued_threshold: cfg.valuationSettings.overvaluedAbove,
      model_overrides,
      scenarios_enabled: true,
    };
  };

  return {
    cfg,
    upd,
    addTicker,
    removeTicker,
    toggleStar,
    setModel,
    setValuationThresholds,
    toScreenPayload,
    toValuationPayload,
    configError: validation.valid
      ? legacyMigrationError != null
        ? [
            T.stockSelection.configErrors.legacyMigration,
            legacyMigrationError ? localizeConfigReason(legacyMigrationError) : null,
          ]
            .filter(Boolean)
            .join(" ")
        : null
      : localizeConfigReason(validation.reason),
    persistenceError:
      persistenceIssue === "malformed"
        ? T.stockSelection.configErrors.savedMalformed
        : persistenceIssue
          ? T.stockSelection.configErrors.saveFailed
          : null,
    actionError:
      actionError === "tickerLimit"
        ? T.stockSelection.configErrors.tickerLimit.replace("{count}", MAX_STOCK_SELECTION_TICKERS)
        : actionError,
    retryPersistence,
    resetConfig,
  };
}
