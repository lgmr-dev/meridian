export const CURRENT_BUDGET_KEY = "meridian:budget";
export const PREVIEW_BUDGET_KEY = "meridian:budget-catalog-preview";
const KEYS_WITH_REQUIRED_RULES = new Set([
  "meridian:networth",
  CURRENT_BUDGET_KEY,
  PREVIEW_BUDGET_KEY,
]);
const rulesByKey = new Map();

export function registerPersistedKeyRules(key, rules) {
  if (rulesByKey.has(key)) {
    throw new Error(`Persisted merge rules are already registered for ${key}`);
  }
  rulesByKey.set(key, rules);
}

export function persistedKeyRules(key) {
  const rules = rulesByKey.get(key);
  if (!rules && KEYS_WITH_REQUIRED_RULES.has(key)) {
    throw new Error(`No persisted merge rules are registered for ${key}`);
  }
  return rules ?? null;
}
