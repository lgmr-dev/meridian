import { useCallback, useMemo } from "react";
import { DEFAULT_CFG, RETIREMENT_SCHEMA_VERSION, WEIGHT_SUM_TOLERANCE } from "../../constants";
import { validateRetirementConfig } from "./inputValidation";
import usePersistedState from "../../hooks/usePersistedState";

const EMPTY_RETIREMENT_CONFIG = Object.freeze({});
const SAVED_PLAN_DEFAULTS_BEFORE_2026_11 = Object.freeze({
  simulationYears: 15,
  displayYears: 15,
  seed: null,
  orderCostPct: 0.1,
});

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepMerge(defaults, saved) {
  if (defaults === null || defaults === undefined) return clone(saved);
  if (typeof defaults !== "object" || Array.isArray(defaults)) return clone(saved);
  if (typeof saved !== "object" || Array.isArray(saved) || saved === null) return clone(saved);

  const result = clone(defaults);
  for (const [key, value] of Object.entries(saved)) {
    result[key] =
      key in defaults &&
      typeof defaults[key] === "object" &&
      !Array.isArray(defaults[key]) &&
      defaults[key] !== null
        ? deepMerge(defaults[key], value)
        : clone(value);
  }
  return result;
}

const hasOwn = (value, key) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.prototype.hasOwnProperty.call(value, key);

function retirementSchemaState(input) {
  if (!hasOwn(input, "schemaVersion")) return { kind: "legacy", version: 0 };
  return Number.isSafeInteger(input.schemaVersion) && input.schemaVersion >= 1
    ? { kind: "versioned", version: input.schemaVersion }
    : { kind: "invalid", version: input.schemaVersion };
}

function renderSafeMerge(defaults, saved) {
  if (isPlainObject(defaults)) {
    if (!isPlainObject(saved)) return clone(defaults);
    const result = {};
    for (const [key, defaultValue] of Object.entries(defaults)) {
      result[key] = renderSafeMerge(defaultValue, saved[key]);
    }
    for (const [key, savedValue] of Object.entries(saved)) {
      if (!(key in defaults)) result[key] = clone(savedValue);
    }
    return result;
  }
  if (Array.isArray(defaults)) {
    if (!Array.isArray(saved)) return clone(defaults);
    if (defaults.length > 0 && isPlainObject(defaults[0])) {
      return saved.every(isPlainObject)
        ? saved.map((item) => renderSafeMerge(defaults[0], item))
        : clone(defaults);
    }
    return clone(saved);
  }
  return saved === undefined ? clone(defaults) : clone(saved);
}

function renderSafeRetirementConfig(config) {
  return renderSafeMerge(DEFAULT_CFG, config);
}

export function summarizeRetirementWeights(rows) {
  if (!Array.isArray(rows)) return { total: Number.NaN, displayPercent: Number.NaN, valid: false };
  const total = rows.reduce((sum, row) => sum + Number(row?.weight), 0);
  return {
    total,
    displayPercent: Number.isFinite(total) ? Number((total * 100).toFixed(4)) : Number.NaN,
    valid: Number.isFinite(total) && Math.abs(total - 1) <= WEIGHT_SUM_TOLERANCE,
  };
}

export function migrateRetirementConfig(input) {
  const schema = retirementSchemaState(input);
  if (schema.kind === "invalid") return clone(input);
  const merged = deepMerge(DEFAULT_CFG, input || {});
  const version = schema.version;
  if (version > RETIREMENT_SCHEMA_VERSION) return merged;
  if (version >= 2) {
    if (hasOwn(input, "fire")) merged.fire = clone(input.fire);
    else delete merged.fire;
  }
  if (version < 1) {
    merged.schemaVersion = RETIREMENT_SCHEMA_VERSION;
  }
  if (Object.keys(input || {}).length) {
    for (const [key, value] of Object.entries(SAVED_PLAN_DEFAULTS_BEFORE_2026_11)) {
      if (!hasOwn(input, key)) merged[key] = value;
    }
  }
  if (version < 2) {
    if (isPlainObject(merged.fire)) {
      merged.fire.monthlyExpenses =
        input?.fire?.monthlyExpenses ??
        input?.retirement?.monthlyWithdrawal ??
        DEFAULT_CFG.fire.monthlyExpenses;
      merged.fire.monthlySavings =
        input?.fire?.monthlySavings ??
        input?.savings?.monthlyContribution ??
        DEFAULT_CFG.fire.monthlySavings;
    }
    merged.schemaVersion = RETIREMENT_SCHEMA_VERSION;
  }
  return merged;
}

export function prepareRetirementConfig(input) {
  if (!isPlainObject(input)) {
    return {
      config: migrateRetirementConfig({}),
      validation: validateRetirementConfig(input),
      valid: false,
    };
  }
  const config = migrateRetirementConfig(input);
  const validation = validateRetirementConfig(config);
  return { config, validation, valid: validation.valid };
}

export function useConfig() {
  const [rawCfg, setCfg, persistence] = usePersistedState(
    "meridian:retirement",
    EMPTY_RETIREMENT_CONFIG,
    { mergeDefaultsOnHydrate: false }
  );
  const prepared = useMemo(() => prepareRetirementConfig(rawCfg), [rawCfg]);
  const cfg = useMemo(() => {
    const renderable = renderSafeRetirementConfig(prepared.config);
    const schemaError = prepared.validation.errors.some((error) => error.path === "schemaVersion");
    return persistence?.persistenceIssue === "hydrate" || (!prepared.valid && !schemaError)
      ? { ...renderable, schemaVersion: null }
      : renderable;
  }, [persistence?.persistenceIssue, prepared]);

  const upd = useCallback(
    (path, val) => {
      setCfg((prev) => {
        const schema = retirementSchemaState(prev);
        if (schema.kind === "versioned" && schema.version > RETIREMENT_SCHEMA_VERSION) return prev;
        const next = clone(prepareRetirementConfig(prev).config);
        const parts = path.split(".");
        let obj = next;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!isPlainObject(obj[parts[i]])) obj[parts[i]] = {};
          obj = obj[parts[i]];
        }
        obj[parts[parts.length - 1]] = val;
        return migrateRetirementConfig(next);
      });
    },
    [setCfg]
  );

  const replace = useCallback(
    (newCfg) => {
      const replacement = prepareRetirementConfig(newCfg);
      if (!replacement.valid) return replacement;
      setCfg(replacement.config);
      return replacement;
    },
    [setCfg]
  );

  const startWeights = useMemo(
    () => summarizeRetirementWeights(cfg.glide?.startWeights),
    [cfg.glide?.startWeights]
  );
  const endWeights = useMemo(
    () => summarizeRetirementWeights(cfg.glide?.endWeights),
    [cfg.glide?.endWeights]
  );
  const startSum = startWeights.displayPercent;
  const endSum = endWeights.displayPercent;
  const weightsValid = startWeights.valid && endWeights.valid;

  return {
    cfg,
    upd,
    replace,
    startSum,
    endSum,
    weightsValid,
    validation: prepared.validation,
  };
}
