import { describe, expect, it } from "vitest";
import vectors from "../../tests/fixtures/budget_unicode_authority.json";
import { mergeBudget } from "../features/budget/persistedMerge";
import {
  DEFAULT_BUDGET_CFG,
  mergeBudgetDraftWithIncoming,
} from "../features/budget/useBudgetConfig";
import { migrateBudgetSchema, validateBudgetConfig } from "../features/budget/schema";

function replica(id, amount, kind) {
  const value = migrateBudgetSchema({
    ...globalThis.structuredClone(DEFAULT_BUDGET_CFG),
    schemaVersion: 1,
    years: {
      2026: {
        type: "static",
        groups: [
          {
            name: "Income",
            type: "income",
            categories: [{ name: "Work", items: [{ name: "Salary" }] }],
          },
        ],
        values: { Salary: Array(12).fill(amount) },
      },
    },
  });
  const year = value.years[2026];
  year.incarnationId = kind === "incarnation" ? id : "shared";
  year.incarnationCreatedAt = vectors.createdAt;
  if (kind === "orphan") {
    year.groups = [];
    year.valueItemIds.Salary = id;
  }
  value._mergeMeta = {
    topLevel: {},
    years: {
      2026: {
        __year: vectors.createdAt,
        months: { 1: amount === 100 ? "2001-01-01T00:00:00.000Z" : "2002-01-01T00:00:00.000Z" },
      },
    },
  };
  expect(validateBudgetConfig(value, { allowLegacy: false })).toEqual([]);
  return value;
}

describe.each(["incarnation", "orphan"])("Unicode %s financial authority", (kind) => {
  it.each(vectors.cases)(
    "preserves the same complete winner for $left and $right",
    ({ left, right, winner }) => {
      const a = replica(left, 100, kind);
      const b = replica(right, 200, kind);
      for (const [first, second] of [
        [a, b],
        [b, a],
      ]) {
        for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
          const merged = merge(first, second);
          expect(validateBudgetConfig(merged, { allowLegacy: false })).toEqual([]);
          const year = merged.years[2026];
          expect(kind === "incarnation" ? year.incarnationId : year.valueItemIds.Salary).toBe(
            winner
          );
          expect(year.values.Salary).toEqual(Array(12).fill(100));
          expect(year.staticValueMeta.Salary).toEqual(a.years[2026].staticValueMeta.Salary);
          if (kind === "incarnation")
            expect(merged._mergeMeta.years[2026]).toEqual(a._mergeMeta.years[2026]);
        }
      }
    }
  );
});
