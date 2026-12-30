import {
  assertBudgetDatasetKey,
  budgetDatasetIdentity,
  CURRENT_BUDGET_KEY,
  PREVIEW_BUDGET_KEY,
  sameBudgetDataset,
} from "./features/budget/datasetIdentity";
import {
  hasBudgetRemoteBaseCurrencyConflict,
  hydratePersistedValue,
  mergeBudget,
  stampBudget,
} from "./features/budget/persistedMerge";
import { validateBudgetConfig } from "./features/budget/schema";
import { mergeNetWorth, stampNetWorth } from "./features/networth/persistedMerge";
import { registerPersistedKeyRules } from "./utils/persistedKeyRegistry";

registerPersistedKeyRules("meridian:networth", {
  prepareLocal: stampNetWorth,
  mergeRemote: mergeNetWorth,
  tracksDeliveryMeta: true,
});

for (const key of [CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY]) {
  registerPersistedKeyRules(key, {
    prepareLocal(prev, next) {
      assertBudgetDatasetKey(key, next, prev);
      return stampBudget(prev, next);
    },
    mergeRemote(current, incoming) {
      assertBudgetDatasetKey(key, incoming, current);
      return mergeBudget(current, incoming);
    },
    assertDataset: (value, previous = null) => assertBudgetDatasetKey(key, value, previous),
    hydrate: (defaults, raw) => hydratePersistedValue(key, defaults, raw),
    datasetIdentity: budgetDatasetIdentity,
    sameDataset: sameBudgetDataset,
    validate: validateBudgetConfig,
    remoteConflict: hasBudgetRemoteBaseCurrencyConflict,
  });
}
