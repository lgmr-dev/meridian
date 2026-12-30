import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildBudgetAnalytics, buildBudgetYearComposition } from "../features/budget/analytics";
import {
  captureBudgetFinancialBaselines,
  getBudgetFinancialItems,
} from "../features/budget/catalog";
import { PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { formatBudgetNumber } from "../features/budget/format";
import { validateBudgetConfig } from "../features/budget/schema";
import { applyBudgetMountMigration, DEFAULT_BUDGET_CFG } from "../features/budget/useBudgetConfig";
import { mergeBudget } from "../features/budget/persistedMerge";
import { seedCanonicalBudget, useCanonicalBudgetFixture } from "./helpers/budgetHookFixture";

const copy = (value) => globalThis.structuredClone(value);
const asOfDate = new Date("2028-01-01T12:00:00.000Z");

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function source(type, existing) {
  const groups = existing
    ? [
        {
          id: "historical",
          name: "Historical",
          type: "expense",
          categories: [
            {
              id: "historical-category",
              name: "Historical category",
              items: [{ id: "historical-item", name: "Historical item" }],
            },
          ],
        },
      ]
    : [];
  return captureBudgetFinancialBaselines(
    applyBudgetMountMigration({
      ...copy(DEFAULT_BUDGET_CFG),
      schemaVersion: undefined,
      baseCurrency: "EUR",
      decimals: 2,
      availableTags: [],
      fxRates: {},
      years: {
        2026: {
          type,
          groups,
          ...(type === "dynamic"
            ? {
                months: existing
                  ? { 1: { transactions: [], manualEntries: { "Historical item": -20 } } }
                  : {},
              }
            : { values: existing ? { "Historical item": [-20, ...Array(11).fill(0)] } : {} }),
        },
      },
    }),
    { mappingId: "synthetic-placement-baseline" }
  );
}

function snapshot(cfg) {
  expect(validateBudgetConfig(cfg)).toEqual([]);
  const overview = buildBudgetAnalytics(cfg, { asOfDate });
  expect(overview.validationIssues).toEqual([]);
  const year = overview.years[0];
  return {
    totals: overview.totals,
    classification: overview.classification,
    monthly: year.monthly,
    orderedClassification: year.orderedClassification,
    composition: buildBudgetYearComposition(year),
    displayed: formatBudgetNumber(year.orderedClassification.expense.total, "en", 2),
  };
}

it.each([
  ["dynamic", false, "category"],
  ["dynamic", true, "item-group"],
  ["dynamic", false, "category-group"],
  ["static", true, "category"],
  ["static", false, "item-group"],
  ["static", true, "category-group"],
])(
  "keeps post-baseline placements financially stable: %s, existing=%s, move=%s",
  (type, existing, move) => {
    seedCanonicalBudget(source(type, existing));
    let mounted = renderHook(() => useCanonicalBudgetFixture());
    const hook = () => mounted.result.current;
    expect(validateBudgetConfig(hook().cfg)).toEqual([]);
    const baseline = copy(hook().cfg.years[2026]);
    const add = (request) => {
      let id;
      act(() => {
        id = hook().libraryAddPlacement(2026, request);
      });
      expect(typeof id).toBe("string");
      return id;
    };
    const group = add({ kind: "group", customName: "New expenses", type: "expense" });
    const otherGroup = add({ kind: "group", customName: "Other expenses", type: "expense" });
    const first = add({ kind: "category", customName: "First", parentId: group });
    const second = add({ kind: "category", customName: "Second", parentId: group });
    const destination = add({ kind: "category", customName: "Destination", parentId: otherGroup });
    const ids = ["One", "Two", "Three"]
      .map((customName) => add({ kind: "item", customName, parentId: first }))
      .sort();
    act(() => {
      hook().moveItem(2026, ids[1], second);
      hook().moveItem(2026, ids[2], second);
    });
    const amounts = [-10, -0.001, -0.004];
    ids.forEach((id, index) => {
      const item = getBudgetFinancialItems(hook().cfg.years[2026]).find(
        (entry) => entry.item.id === id
      ).item;
      act(() => {
        if (type === "dynamic") hook().updateManualEntry(2026, 1, item.name, amounts[index]);
        else hook().updateStaticValue(2026, id, 0, amounts[index]);
      });
    });
    const before = snapshot(hook().cfg);
    const peer = copy(hook().cfg);
    const table = copy(hook().getYearStats(2026));
    const groupSummary = () =>
      buildBudgetAnalytics(hook().cfg, { asOfDate }).years[0].breakdown.find(
        (entry) => entry.id === group
      );
    const initialGroup = groupSummary();
    act(() => {
      if (move === "category") hook().moveItem(2026, ids[1], first);
      else if (move === "item-group") hook().moveItem(2026, ids[1], destination);
      else hook().moveCategory(2026, second, otherGroup);
    });
    expect(snapshot(hook().cfg)).toEqual(before);
    expect(hook().getYearStats(2026)).toEqual(table);
    if (move === "category") {
      for (const field of ["monthlyValues", "total", "average", "median", "count"])
        expect(groupSummary()[field]).toEqual(initialGroup[field]);
    }
    expect(hook().cfg.years[2026].financialOrder).toEqual(baseline.financialOrder);
    expect(hook().cfg.years[2026].catalogLineage).toEqual(baseline.catalogLineage);
    for (const merged of [mergeBudget(peer, hook().cfg), mergeBudget(hook().cfg, peer)])
      expect(snapshot(merged)).toEqual(before);
    act(() => hook().saveDraft());
    expect(snapshot(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY)))).toEqual(before);
    mounted.unmount();
    mounted = renderHook(() => useCanonicalBudgetFixture());
    expect(snapshot(hook().cfg)).toEqual(before);
    expect(hook().getYearStats(2026)).toEqual(table);
  }
);
