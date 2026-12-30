import { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY } from "../../utils/persistedKeyRegistry";
import { isValidBudgetTimestamp } from "./schema";

export { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY };

export function isBudgetConfigKey(key) {
  return key === CURRENT_BUDGET_KEY || key === PREVIEW_BUDGET_KEY;
}

export function budgetDatasetIdentity(value) {
  const identity = value?._budgetDataset;
  if (
    !identity ||
    Object.keys(identity).length !== 5 ||
    identity.schemaVersion !== 1 ||
    identity.kind !== "catalog-preview" ||
    typeof identity.id !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(identity.id) ||
    typeof identity.sourceFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(identity.sourceFingerprint) ||
    typeof identity.createdAt !== "string" ||
    !isValidBudgetTimestamp(identity.createdAt)
  ) {
    return null;
  }
  return identity;
}

export function sameBudgetDataset(left, right) {
  const a = budgetDatasetIdentity(left);
  const b = budgetDatasetIdentity(right);
  return Boolean(
    a &&
    b &&
    a.id === b.id &&
    a.sourceFingerprint === b.sourceFingerprint &&
    a.createdAt === b.createdAt
  );
}

export function assertBudgetDatasetKey(key, value, previous = null) {
  if (key === CURRENT_BUDGET_KEY && value && "_budgetDataset" in value) {
    throw new TypeError("preview data cannot be persisted as Current Budget");
  }
  if (
    key === PREVIEW_BUDGET_KEY &&
    (!budgetDatasetIdentity(value) || (previous != null && !sameBudgetDataset(value, previous)))
  ) {
    throw new TypeError("Budget preview dataset identity does not match");
  }
}
