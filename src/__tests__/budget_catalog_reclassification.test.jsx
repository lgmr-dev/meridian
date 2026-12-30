import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync";
import {
  applyBudgetMountMigration,
  DEFAULT_BUDGET_CFG,
  useBudgetConfig,
} from "../features/budget/useBudgetConfig";
import { migrateBudgetSchema, validateBudgetConfig } from "../features/budget/schema";
import {
  applyBudgetCatalogMapping,
  getBudgetFinancialItems,
  makeBudgetCatalogCategory,
  makeBudgetCatalogGroup,
} from "../features/budget/catalog";

const KEY = "meridian:budget-catalog-preview";
const dataset = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: "11111111-1111-4111-8111-111111111111",
  sourceFingerprint: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
};
const namespaceId = `dir:v1:${"a".repeat(64)}`;
const BEFORE = "2000-01-01T00:00:00.000Z";
const clone = (value) => JSON.parse(JSON.stringify(value));
const series = (value) => [value, ...new Array(11).fill(0)];
const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
let saved;

function fixture(type) {
  const income = makeBudgetCatalogGroup("income", { id: "income", timestamp: BEFORE });
  income.categories.push(
    makeBudgetCatalogCategory("income.salary", {
      id: "salary",
      itemId: "pay",
      itemName: "Pay source",
      timestamp: BEFORE,
    })
  );
  const expense = makeBudgetCatalogGroup("variable_essentials", {
    id: "expense",
    timestamp: BEFORE,
  });
  expense.categories.push(
    makeBudgetCatalogCategory("food.groceries", {
      id: "groceries",
      itemId: "food",
      itemName: "Food source",
      timestamp: BEFORE,
    })
  );
  const source = applyBudgetMountMigration(
    migrateBudgetSchema({
      ...clone(DEFAULT_BUDGET_CFG),
      schemaVersion: undefined,
      years: {
        2026: {
          type,
          groups: [income, expense],
          ...(type === "static"
            ? { values: { "Pay source": series(100), "Food source": series(-20) } }
            : {
                months: {
                  1: {
                    transactions: [
                      {
                        id: "tx",
                        date: "2026-01-01",
                        amount: 100,
                        currency: "EUR",
                        tag: "Pay source",
                      },
                    ],
                  },
                },
              }),
        },
      },
    })
  );
  return applyBudgetCatalogMapping(
    source,
    {
      schemaVersion: 1,
      id: "synthetic-reclassification",
      years: {
        2026: [
          { itemId: "pay", catalogId: "income.salary" },
          { itemId: "food", catalogId: "food.groceries" },
        ],
      },
    },
    { timestamp: "2000-01-02T00:00:00.000Z" }
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("navigator", {
    locks: { request: async (_name, _options, operation) => operation() },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options = {}) => {
      if (options.method === "POST") throw new Error("Draft-only test must not persist");
      return {
        ok: true,
        json: async () => ({
          namespaceId,
          retiredKeys: ["meridian:budget"],
          configs: { [KEY]: saved },
          budgetPreview: { key: KEY, status: "ready", datasetId: dataset.id },
        }),
      };
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount(type) {
  saved = { ...fixture(type), _budgetDataset: dataset };
  expect(validateBudgetConfig(saved, { allowLegacy: false })).toEqual([]);
  localStorage.setItem(KEY, JSON.stringify(saved));
  localStorage.setItem("meridian:dataNamespace", namespaceId);
  const mounted = renderHook(
    () => ({ sync: useConfigSync(), budget: useBudgetConfig(KEY, dataset.id) }),
    {
      wrapper,
    }
  );
  await waitFor(() => expect(mounted.result.current.sync.syncReady).toBe(true));
  return mounted;
}

it.each(["static", "dynamic"])(
  "keeps %s setGroupType valid without rewriting source aliases or historical lineage",
  async (type) => {
    const mounted = await mount(type);
    const before = clone(mounted.result.current.budget.cfg.years[2026]);
    const persistedBeforeEdit = localStorage.getItem(KEY);
    act(() => mounted.result.current.budget.setGroupType(2026, "income", "expense"));
    const config = mounted.result.current.budget.cfg;
    const year = config.years[2026];
    const pay = getBudgetFinancialItems(year).find(({ item }) => item.id === "pay");
    expect(validateBudgetConfig(config, { allowLegacy: false })).toEqual([]);
    expect(pay.group.type).toBe("expense");
    expect(pay.item.name).toBe("Pay source");
    expect(pay.item).not.toHaveProperty("catalogId");
    expect(pay.item).not.toHaveProperty("catalogLabelMode");
    expect(pay.category).not.toHaveProperty("catalogId");
    expect(pay.category).not.toHaveProperty("catalogLabelMode");
    expect(pay.group).not.toHaveProperty("planningGroup");
    expect(year.catalogLineage).toEqual(before.catalogLineage);
    expect(year.financialOrder).toEqual(before.financialOrder);
    expect(
      getBudgetFinancialItems(year).find(({ item }) => item.id === "food").item.catalogId
    ).toBe("food.groceries");
    if (type === "static") {
      expect(year.values["Pay source"]).toEqual(series(-100));
      expect(year.values["Food source"]).toEqual(before.values["Food source"]);
    } else expect(year.months).toEqual(before.months);
    expect(localStorage.getItem(KEY)).toBe(persistedBeforeEdit);
    expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(0);
  }
);

it.each([
  ["static", "moveCategory"],
  ["dynamic", "moveItem"],
])(
  "rejects canonical %s %s across the income boundary without changing any financial fact",
  async (type, method) => {
    const mounted = await mount(type);
    const before = clone(mounted.result.current.budget.cfg);
    const persisted = localStorage.getItem(KEY);
    act(() => {
      if (method === "moveCategory")
        mounted.result.current.budget.moveCategory(2026, "salary", "expense");
      else mounted.result.current.budget.moveItem(2026, "pay", "groceries");
    });
    expect(mounted.result.current.budget.cfg).toEqual(before);
    expect(mounted.result.current.budget.isDirty).toBe(false);
    expect(validateBudgetConfig(mounted.result.current.budget.cfg, { allowLegacy: false })).toEqual(
      []
    );
    expect(localStorage.getItem(KEY)).toBe(persisted);
    expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(0);
  }
);

it("retains compatible spending purposes when explicitly choosing discretionary", async () => {
  const mounted = await mount("static");
  const before = clone(mounted.result.current.budget.cfg.years[2026]);
  act(() => mounted.result.current.budget.setGroupType(2026, "expense", "discretionary"));
  const config = mounted.result.current.budget.cfg;
  const group = config.years[2026].groups[1];
  expect(validateBudgetConfig(config, { allowLegacy: false })).toEqual([]);
  expect(group.type).toBe("discretionary");
  expect(group).not.toHaveProperty("planningGroup");
  expect(group).not.toHaveProperty("catalogLabelMode");
  expect(group.categories[0].catalogId).toBe("food.groceries");
  expect(group.categories[0].items[0].catalogId).toBe("food.groceries");
  expect(config.years[2026].values).toEqual(before.values);
  expect(config.years[2026].catalogLineage).toEqual(before.catalogLineage);
});

it("does not infer savings and leaves an unchanged accounting type a no-op", async () => {
  const mounted = await mount("static");
  const before = clone(mounted.result.current.budget.cfg);
  act(() => mounted.result.current.budget.setGroupType(2026, "expense", "expense"));
  expect(mounted.result.current.budget.cfg).toEqual(before);
  expect(mounted.result.current.budget.isDirty).toBe(false);
  expect(before.years[2026].groups.map((group) => group.type)).toEqual(["income", "expense"]);
});
