import { PREVIEW_BUDGET_KEY } from "../../features/budget/datasetIdentity";
import { useBudgetConfig } from "../../features/budget/useBudgetConfig";

export const CANONICAL_TEST_DATASET = Object.freeze({
  schemaVersion: 1,
  kind: "catalog-preview",
  id: "11111111-2222-4333-8444-555555555555",
  sourceFingerprint: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
});

export function canonicalBudgetFixture(value) {
  return { ...value, _budgetDataset: { ...CANONICAL_TEST_DATASET } };
}

export function seedCanonicalBudget(value) {
  localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(canonicalBudgetFixture(value)));
}

export function useCanonicalBudgetFixture() {
  return useBudgetConfig(PREVIEW_BUDGET_KEY, CANONICAL_TEST_DATASET.id);
}
