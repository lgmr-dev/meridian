import { expect, it } from "vitest";
import vectors from "../../tests/fixtures/budget_replacement_authority.json";
import legacy from "../../tests/fixtures/budget_legacy_missing_currency.json";
import { mergeBudget } from "../features/budget/persistedMerge";
import {
  mergeBudgetDraftWithIncoming,
  prepareBudgetPersistedBoundary,
} from "../features/budget/useBudgetConfig";
import { validateBudgetConfig } from "../features/budget/schema";

function config(metadata, empty = false) {
  const raw = globalThis.structuredClone(legacy);
  if (empty) raw.years = {};
  return { ...prepareBudgetPersistedBoundary(raw, raw), ...metadata };
}

it.each(vectors.cases)(
  "preserves complete replacement authority in both merge orders: $winner",
  ({ current, incoming, winner }) => {
    const a = config(current);
    const b = config(incoming, true);
    for (const value of [a, b])
      expect(validateBudgetConfig(value, { allowLegacy: false })).toEqual([]);
    for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
      expect(merge(a, b)).toEqual(winner === "current" ? a : b);
      expect(merge(b, a)).toEqual(winner === "current" ? a : b);
    }
  }
);

it.each(vectors.invalid)(
  "rejects malformed replacement metadata before hydration: %j",
  (metadata) => {
    const raw = config(metadata);
    expect(
      validateBudgetConfig(raw, { allowLegacy: false }).some(
        ({ code }) => code === "replacement_identity"
      )
    ).toBe(true);
    expect(() => prepareBudgetPersistedBoundary(raw, raw)).toThrow();
  }
);

it("rejects a future replacement clock without rewriting it", () => {
  const raw = config({
    replacementId: "future",
    replacementCreatedAt: new Date(Date.now() + 3600000).toISOString(),
  });
  const original = JSON.stringify(raw);
  expect(() => prepareBudgetPersistedBoundary(raw, raw)).toThrow();
  expect(JSON.stringify(raw)).toBe(original);
});

it("preserves ordinary disjoint saves within the same restored generation", () => {
  const metadata = { replacementId: "shared", replacementCreatedAt: "2002-01-01T00:00:00.000Z" };
  const a = config(metadata);
  const b = config(metadata);
  a.years[2026].months[1].transactions[0].id = "first";
  b.years[2026].months[1].transactions[0].id = "second";
  for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
    const merged = merge(a, b);
    expect(merged.replacementId).toBe("shared");
    expect(merged.years[2026].months[1].transactions.map(({ id }) => id).sort()).toEqual([
      "first",
      "second",
    ]);
  }
});
