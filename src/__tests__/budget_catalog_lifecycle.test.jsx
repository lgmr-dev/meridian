import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_BUDGET_CFG,
  useBudgetConfig,
  applyBudgetMountMigration,
} from "../features/budget/useBudgetConfig";
import { PREVIEW_BUDGET_KEY, CURRENT_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { getBudgetCatalogLabel } from "../features/budget/catalog";
import { budgetYearIncarnationIdentity, validateBudgetConfig } from "../features/budget/schema";

const copy = (value) => JSON.parse(JSON.stringify(value));
const datasetId = "11111111-1111-4111-8111-111111111111";
const identity = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: datasetId,
  sourceFingerprint: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
};
let baseline;
let originalBytes;

beforeEach(() => {
  localStorage.clear();
  baseline = applyBudgetMountMigration({
    ...copy(DEFAULT_BUDGET_CFG),
    schemaVersion: undefined,
    years: {
      2025: {
        type: "dynamic",
        groups: [
          { id: "income", name: "Income", type: "income", categories: [] },
          {
            id: "expenses",
            name: "Essentials",
            type: "expense",
            categories: [
              { id: "food", name: "Food", items: [{ id: "groceries", name: "Groceries" }] },
            ],
          },
        ],
        months: {
          1: {
            transactions: [
              {
                id: "bank-row",
                date: "2025-01-05",
                bank: "DKB",
                payee: "Market",
                description: "Purchase",
                amount: -25.75,
                currency: "EUR",
                tag: "Groceries",
              },
            ],
            manualEntries: {},
            imports: [],
          },
        },
      },
    },
  });
  expect(validateBudgetConfig(baseline, { allowLegacy: false })).toEqual([]);
  originalBytes = JSON.stringify(baseline);
  localStorage.setItem(CURRENT_BUDGET_KEY, originalBytes);
  localStorage.setItem(
    PREVIEW_BUDGET_KEY,
    JSON.stringify({ ...copy(baseline), _budgetDataset: identity })
  );
});
afterEach(cleanup);
const previewHook = () => renderHook(() => useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId));
const context = (config) => ({
  expectedYearIncarnation: budgetYearIncarnationIdentity(config.cfg.years[2025]),
});

describe("Budget catalog draft lifecycle", () => {
  it("an explicit preview rename forks display names without changing posting aliases or totals", () => {
    const translated = JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY));
    const group = translated.years[2025].groups[1];
    for (const node of [group, group.categories[0], group.categories[0].items[0]])
      node.localizedNames = { en: "Display name", "pt-BR": "Nome de exibição" };
    localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(translated));
    const { result } = previewHook();
    act(() => result.current.updateManualEntry(2025, 1, "Groceries", -12));
    const originalMonths = copy(result.current.cfg.years[2025].months);
    const stats = result.current.getYearStats(2025);
    act(() => result.current.renameGroup(2025, "expenses", "Custom group"));
    act(() => result.current.renameCategory(2025, "food", "Custom category"));
    act(() => result.current.renameItem(2025, "groceries", "Groceries"));
    const after = result.current.cfg.years[2025].groups[1];
    for (const node of [after, after.categories[0]]) expect(node.localizedNames).toBeUndefined();
    expect(after.categories[0].items[0]).toMatchObject({
      name: "Groceries",
      localizedNames: { en: "Groceries", "pt-BR": "Groceries" },
    });
    expect(getBudgetCatalogLabel(after.categories[0].items[0], "pt-BR")).toBe("Groceries");
    expect(result.current.getYearStats(2025)).toEqual(stats);
    expect(result.current.cfg.years[2025].months).toEqual(originalMonths);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("adds only selected defaults to the preview and preserves the original and all totals", () => {
    const { result } = previewHook();
    const before = result.current.getYearStats(2025);
    let added;
    act(() => {
      added = result.current.addCatalogCategories(
        2025,
        "expenses",
        ["housing.rent_building_fees", "family.support_care"],
        context(result.current)
      );
    });
    expect(added).toBe(true);
    expect(result.current.cfg.years[2025].groups[1].categories).toHaveLength(3);
    expect(result.current.getYearStats(2025)).toEqual(before);
    expect(result.current.isDirty).toBe(true);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
    expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
    act(() => result.current.resetDraft());
    expect(result.current.cfg.years[2025].groups[1].categories).toHaveLength(1);
  });

  it.each([
    ["income", ["housing.rent_building_fees"], null],
    ["missing", ["housing.rent_building_fees"], null],
    ["expenses", ["housing.rent_building_fees", "housing.rent_building_fees"], null],
    ["expenses", ["unknown.entry"], null],
    ["expenses", ["housing.rent"], null],
    ["expenses", ["housing.rent_building_fees"], { expectedYearIncarnation: "retired" }],
  ])("rejects invalid or stale category additions atomically: %s %j", (group, ids, options) => {
    const { result } = previewHook();
    const before = copy(result.current.cfg);
    let added;
    act(() => {
      added = result.current.addCatalogCategories(
        2025,
        group,
        ids,
        options || context(result.current)
      );
    });
    expect(added).toBe(false);
    expect(result.current.cfg).toEqual(before);
  });

  it("uses translated display labels without renaming import aliases; explicit custom names stay verbatim", () => {
    const { result } = previewHook();
    act(() =>
      result.current.addCatalogCategories(2025, "expenses", ["housing.rent_building_fees"])
    );
    let category = result.current.cfg.years[2025].groups[1].categories.at(-1);
    expect(getBudgetCatalogLabel(category, "pt-BR")).toBe("Aluguel e condomínio");
    expect(category.items[0].name).toBe("Rent & building fees");
    act(() => result.current.renameCategory(2025, category.id, "Our home"));
    category = result.current.cfg.years[2025].groups[1].categories.at(-1);
    expect(getBudgetCatalogLabel(category, "pt-BR")).toBe("Our home");
    expect(category.items[0].name).toBe("Rent & building fees");
  });

  it("adds a planning group only on request, without changing existing classifications", () => {
    const { result } = previewHook();
    let id;
    act(() => {
      id = result.current.addCatalogGroup(2025, "non_monthly_essentials");
    });
    expect(id).toBeTruthy();
    expect(result.current.cfg.years[2025].groups.at(-1)).toMatchObject({
      id,
      type: "expense",
      planningGroup: "non_monthly_essentials",
      categories: [],
    });
    expect(result.current.cfg.years[2025].groups.slice(0, 2)).toEqual(baseline.years[2025].groups);
    act(() => {
      id = result.current.addCatalogGroup(2025, "non_monthly_essentials");
    });
    expect(id).toBe(false);
  });

  it("archives without erasing amounts or blocking notes on historical transactions, but rejects new assignments", () => {
    const { result } = previewHook();
    const before = result.current.getYearStats(2025);
    act(() => result.current.archiveCatalogCategory(2025, "food", true));
    expect(result.current.getYearStats(2025)).toEqual(before);
    let outcome;
    act(() => {
      outcome = result.current.updateTransaction(2025, 1, "bank-row", { note: "Original receipt" });
    });
    expect(outcome.updated).toBe(true);
    const transaction = copy(result.current.cfg.years[2025].months[1].transactions[0]);
    act(() => {
      outcome = result.current.addTransactions(2025, 1, [{ ...transaction, id: "new-row" }]);
    });
    expect(outcome).toMatchObject({ applied: false, reason: "invalid_tag_target" });
    act(() => result.current.archiveCatalogCategory(2025, "food", false));
    act(() => {
      outcome = result.current.addTransactions(2025, 1, [{ ...transaction, id: "new-row" }]);
    });
    expect(outcome.applied).toBe(true);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("rejects retired Current sessions and a backup from a different canonical generation", () => {
    expect(() => renderHook(() => useBudgetConfig(CURRENT_BUDGET_KEY, datasetId))).toThrow(
      "Budget requires the canonical dataset authority"
    );
    const preview = previewHook();
    let imported;
    act(() => {
      imported = preview.result.current.importJSON({
        ...copy(baseline),
        _budgetDataset: { ...identity, id: "22222222-2222-4222-8222-222222222222" },
      });
    });
    expect(imported).toBe(false);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("keeps the preview identity when importing a plain backup", async () => {
    const { result } = previewHook();
    let imported;
    act(() => {
      imported = result.current.importJSON(copy(baseline));
    });
    expect(imported).toBe(true);
    expect(result.current.cfg._budgetDataset).toEqual(identity);
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY))._budgetDataset).toEqual(identity)
    );
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });
});
