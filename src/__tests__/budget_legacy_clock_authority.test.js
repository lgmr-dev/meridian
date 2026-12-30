import { expect, it } from "vitest";
import legacy from "../../tests/fixtures/budget_legacy_missing_currency.json";
import clocks from "../../tests/fixtures/budget_legacy_clock_authority.json";
import {
  prepareBudgetPersistedBoundary,
  mergeBudgetDraftWithIncoming,
} from "../features/budget/useBudgetConfig";
import { mergeBudget } from "../features/budget/persistedMerge";
import { validateBudgetConfig } from "../features/budget/schema";

it.each(clocks.fields.flatMap((field) => [undefined, 1].map((version) => ({ field, version }))))(
  "preserves legacy $field / $version authority over older amounts and tombstones",
  ({ field, version }) => {
    const raw = globalThis.structuredClone(legacy);
    const tx = raw.years[2026].months[1].transactions[0];
    tx.id = "legacy-tx";
    if (version !== undefined) raw.schemaVersion = version;
    tx[field] = clocks.newer;
    const normalized = prepareBudgetPersistedBoundary(raw, raw);
    expect(validateBudgetConfig(normalized, { allowLegacy: false })).toEqual([]);
    const stale = globalThis.structuredClone(normalized);
    stale.years[2026].months[1].transactions[0].amount = 50;
    stale.years[2026].months[1].transactions[0].updatedAt = clocks.older;
    const removed = globalThis.structuredClone(normalized);
    removed.years[2026].months[1].transactions = [];
    removed.years[2026].months[1].transactionTombstones = { "legacy-tx": clocks.older };
    for (const other of [stale, removed]) {
      for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
        for (const [first, second] of [
          [other, normalized],
          [normalized, other],
        ]) {
          const transactions = merge(first, second).years[2026].months[1].transactions;
          expect(transactions).toHaveLength(1);
          expect(transactions[0].amount).toBe(100);
        }
      }
    }
    expect(normalized.years[2026].months[1].transactions[0].updatedAt).toBe(tx[field]);
  }
);

it.each(clocks.fields)(
  "rejects a future legacy %s rather than inventing an older clock",
  (field) => {
    const raw = globalThis.structuredClone(legacy);
    raw.years[2026].months[1].transactions[0][field] = new Date(Date.now() + 3600000).toISOString();
    const original = JSON.stringify(raw);
    expect(() => prepareBudgetPersistedBoundary(raw, raw)).toThrow();
    expect(JSON.stringify(raw)).toBe(original);
  }
);
