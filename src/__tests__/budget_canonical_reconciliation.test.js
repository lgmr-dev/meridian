import { describe, expect, it } from "vitest";
import { reconcileBudgetCatalog } from "../features/budget/reconcileCatalog";
import {
  applyBudgetCatalogMapping,
  getBudgetCatalogLabel,
  getBudgetItemLabel,
} from "../features/budget/catalog";
import { computeBudgetYearStats } from "../features/budget/useBudgetConfig";
import { buildBudgetAnalytics } from "../features/budget/analytics";
import { mergeBudget } from "../features/budget/persistedMerge";
import { validateBudgetConfig } from "../features/budget/schema";
import { getBudgetLibraryView, prepareBudgetLibrary } from "../features/budget/library";
import { amounts, copy, libraryFixture, NOW } from "./fixtures/budgetLibrary";

const date = new Date("2026-09-21T12:00:00Z");
const plan = (year, catalogId = "food.groceries") => ({
  schemaVersion: 1,
  id: "synthetic-reviewed-canonical",
  years: {
    [year]: {
      items: [
        { itemId: "pay", catalogId: "income.salary" },
        { itemId: "groceries", catalogId },
      ],
    },
  },
});

describe("explicit canonical Budget reconciliation", () => {
  it("retains reviewed source labels when a single canonical row later joins another source", () => {
    const before = libraryFixture();
    const restaurantNames = { en: "Restaurant meals", "pt-BR": "Refeições em restaurantes" };
    before.years[2024].groups[1].categories[0].items[0].localizedNames = restaurantNames;
    const first = reconcileBudgetCatalog(before, plan("2024", "food.eating_out"), {
      timestamp: NOW,
    });
    const firstCategory = first.years[2024].groups[1].categories[0];
    expect(firstCategory.items[0].localizedNames).toEqual(restaurantNames);
    expect(getBudgetItemLabel(firstCategory, firstCategory.items[0], "en")).toBe("Eating out");
    expect(getBudgetItemLabel(firstCategory, firstCategory.items[0], "pt-BR")).toBe(
      "Alimentação fora de casa"
    );
    expect(amounts(first)).toEqual(amounts(before));

    const canteenNames = { en: "Canteen meals", "pt-BR": "Refeições na cantina" };
    const data = first.years[2024];
    data.groups[1].categories.push({
      id: "canteen-category",
      name: "Eating out",
      catalogId: "food.eating_out",
      catalogLabelMode: "default",
      updatedAt: NOW,
      items: [
        {
          id: "canteen",
          name: "Canteen",
          catalogId: "food.eating_out",
          catalogLabelMode: "default",
          localizedNames: canteenNames,
          updatedAt: NOW,
        },
      ],
    });
    data.values.Canteen = [-12, ...Array(11).fill(0)];
    data.valueItemIds.Canteen = "canteen";
    data.staticValueMeta.Canteen = Array(12).fill(NOW);
    const manifest = plan("2024", "food.eating_out");
    manifest.years[2024].items.push({ itemId: "canteen", catalogId: "food.eating_out" });
    const next = reconcileBudgetCatalog(first, manifest, { timestamp: "2000-01-04T00:00:00.000Z" });
    const merged = next.years[2024].groups[1].categories[0];
    expect(next.years[2024].groups[1].categories).toHaveLength(1);
    expect(merged.items.map((item) => getBudgetItemLabel(merged, item, "en"))).toEqual([
      "Restaurant meals",
      "Canteen meals",
    ]);
    expect(merged.items.map((item) => getBudgetItemLabel(merged, item, "pt-BR"))).toEqual([
      restaurantNames["pt-BR"],
      canteenNames["pt-BR"],
    ]);
    expect(amounts(next)).toEqual(amounts(first));
    for (const value of [next, mergeBudget(first, next), mergeBudget(next, first)]) {
      expect(validateBudgetConfig(value)).toEqual([]);
      expect(amounts(value)).toEqual(amounts(first));
      expect(computeBudgetYearStats(value.years[2024], {}, "EUR", {}, "2024", date)).toEqual(
        computeBudgetYearStats(first.years[2024], {}, "EUR", {}, "2024", date)
      );
    }
    const repeated = reconcileBudgetCatalog(next, manifest, {
      timestamp: "2000-01-05T00:00:00.000Z",
    });
    expect(
      repeated.years[2024].groups[1].categories[0].items.map((item) => item.localizedNames)
    ).toEqual([restaurantNames, canteenNames]);
  });

  it.each(["2024", "2025"])("changes only selected year %s and never financial records", (year) => {
    const before = libraryFixture();
    const original = copy(before);
    const next = reconcileBudgetCatalog(before, plan(year), { timestamp: NOW });
    expect(before).toEqual(original);
    expect(validateBudgetConfig(next)).toEqual([]);
    expect(amounts(next)).toEqual(amounts(before));
    const other = year === "2024" ? "2025" : "2024";
    expect(next.years[other]).toEqual(before.years[other]);
    expect(next._budgetDataset).toEqual(before._budgetDataset);
    const category = next.years[year].groups[1].categories[0];
    expect(category.libraryDefinitionId).toBe("builtin:category:food.groceries");
    expect(category.items[0].id).toBe("groceries");
    expect(category.items[0].name).toBe("Groceries");
    for (const period of ["2024", "2025"])
      expect(computeBudgetYearStats(next.years[period], {}, "EUR", {}, period, date)).toEqual(
        computeBudgetYearStats(before.years[period], {}, "EUR", {}, period, date)
      );
    const left = buildBudgetAnalytics(before, { asOfDate: date });
    const right = buildBudgetAnalytics(next, { asOfDate: date });
    expect(right.totals).toEqual(left.totals);
    expect(right.classification).toEqual(left.classification);
  });

  it("preserves the first immutable lineage on a second explicitly approved reconciliation", () => {
    const source = libraryFixture();
    const first = applyBudgetCatalogMapping(
      source,
      {
        schemaVersion: 1,
        id: "synthetic-first",
        years: { ...plan("2024").years, ...plan("2025").years },
      },
      { timestamp: "2000-01-02T00:00:00Z" }
    );
    const next = reconcileBudgetCatalog(first, plan("2024", "food.eating_out"), { timestamp: NOW });
    expect(next.years[2024].catalogLineage).toEqual(first.years[2024].catalogLineage);
    expect(next.years[2024].financialOrder).toEqual(first.years[2024].financialOrder);
    expect(next.years[2025]).toEqual(first.years[2025]);
    expect(amounts(next)).toEqual(amounts(first));
    expect(getBudgetCatalogLabel(next.years[2024].groups[1].categories[0])).toBe("Eating out");
    for (const merged of [mergeBudget(first, next), mergeBudget(next, first)]) {
      expect(validateBudgetConfig(merged)).toEqual([]);
      expect(merged.years[2024].groups).toEqual(next.years[2024].groups);
      expect(amounts(merged)).toEqual(amounts(first));
    }
  });

  it("rejects Current, incomplete mappings, legacy selectable destinations and financial type changes", () => {
    const before = libraryFixture();
    const current = copy(before);
    delete current._budgetDataset;
    expect(() => reconcileBudgetCatalog(current, plan("2024"), { timestamp: NOW })).toThrow();
    const incomplete = plan("2024");
    incomplete.years[2024].items.pop();
    expect(() => reconcileBudgetCatalog(before, incomplete, { timestamp: NOW })).toThrow();
    expect(() =>
      reconcileBudgetCatalog(before, plan("2024", "utilities.electricity"), { timestamp: NOW })
    ).toThrow();
    expect(() =>
      reconcileBudgetCatalog(before, plan("2024", "income.other"), { timestamp: NOW })
    ).toThrow();
  });

  it("reconciles implicit custom aliases without retiring definitions used by another year", () => {
    const before = prepareBudgetLibrary(libraryFixture(), { years: [] });
    const definitionId = getBudgetLibraryView(before).placements.find(
      (entry) => entry.year === "2024" && entry.id === "groceries"
    ).definitionId;
    expect(before.years[2024].groups[1].categories[0].items[0].libraryDefinitionId).toBeUndefined();
    const oneYear = reconcileBudgetCatalog(before, plan("2024"), { timestamp: NOW });
    expect(
      oneYear.catalogLibrary.definitions.find((entry) => entry.id === definitionId).deletedAt
    ).toBeUndefined();
    expect(oneYear.years[2025]).toEqual(before.years[2025]);
    const both = reconcileBudgetCatalog(oneYear, plan("2025"), { timestamp: NOW });
    expect(
      both.catalogLibrary.definitions.find((entry) => entry.id === definitionId)
    ).toMatchObject({ retired: true, updatedAt: NOW });
    expect(
      both.catalogLibrary.definitions.find((entry) => entry.id === definitionId).deletedAt
    ).toBeUndefined();
    expect(validateBudgetConfig(both)).toEqual([]);
    expect(amounts(both)).toEqual(amounts(before));
  });

  it("retains explicitly custom rows and their shared definition", () => {
    const before = prepareBudgetLibrary(libraryFixture());
    const original = before.years[2024].groups[1].categories[0];
    const next = reconcileBudgetCatalog(before, plan("2024", null), { timestamp: NOW });
    expect(next.years[2024].groups[1].categories[0]).toEqual(original);
    expect(
      next.catalogLibrary.definitions.find((entry) => entry.id === original.libraryDefinitionId)
        .deletedAt
    ).toBeUndefined();
    expect(amounts(next)).toEqual(amounts(before));
  });

  it("rebinds explicit custom references without stale merges deleting their money", () => {
    const before = prepareBudgetLibrary(libraryFixture());
    const manifest = { ...plan("2024"), years: { ...plan("2024").years, ...plan("2025").years } };
    const next = reconcileBudgetCatalog(before, manifest, { timestamp: NOW });
    for (const merged of [mergeBudget(before, next), mergeBudget(next, before)]) {
      expect(validateBudgetConfig(merged)).toEqual([]);
      expect(amounts(merged)).toEqual(amounts(before));
      expect(merged.years[2024].groups).toEqual(next.years[2024].groups);
      expect(merged.years[2025].groups).toEqual(next.years[2025].groups);
      expect(merged.catalogLibrary.definitions.every((entry) => !entry.deletedAt)).toBe(true);
    }
  });

  it.each([false, true])(
    "keeps person-specific income details reusable (materialized: %s)",
    (materialized) => {
      const before = materialized ? prepareBudgetLibrary(libraryFixture()) : libraryFixture();
      const person = before.years[2024].groups[0].categories[0].items[0];
      const definitionId = getBudgetLibraryView(before).placements.find(
        (entry) => entry.year === "2024" && entry.id === person.id && entry.kind === "item"
      ).definitionId;
      const manifest = { ...plan("2024"), years: { ...plan("2024").years, ...plan("2025").years } };
      const next = reconcileBudgetCatalog(before, manifest, { timestamp: NOW });
      const row = next.years[2024].groups[0].categories[0].items[0];
      expect(row.libraryDefinitionId).toBe(definitionId);
      expect(row.localizedNames).toEqual(person.localizedNames);
      const definition = next.catalogLibrary.definitions.find((entry) => entry.id === definitionId);
      expect(definition.retired).not.toBe(true);
      expect(definition.deletedAt).toBeUndefined();
      expect(amounts(next)).toEqual(amounts(before));
      expect(amounts(mergeBudget(before, next))).toEqual(amounts(before));
      expect(amounts(mergeBudget(next, before))).toEqual(amounts(before));
    }
  );

  it("combines utility purposes without dropping zero or offsetting historical entries", () => {
    const before = libraryFixture();
    const data = before.years[2025];
    const category = data.groups[1].categories[0];
    category.items.push(
      { id: "refund", name: "Utility refund", updatedAt: NOW },
      { id: "zero", name: "Zero utility", updatedAt: NOW }
    );
    const transaction = data.months[1].transactions[0];
    data.months[1].transactions.push(
      {
        ...transaction,
        id: "refund-entry",
        amount: 25.75,
        tag: "Utility refund",
        tagItemId: "refund",
      },
      { ...transaction, id: "zero-entry", amount: 0, tag: "Zero utility", tagItemId: "zero" }
    );
    const manifest = plan("2025", "utilities.household");
    manifest.years[2025].items.push(
      { itemId: "refund", catalogId: "utilities.household" },
      { itemId: "zero", catalogId: "utilities.household" }
    );
    expect(validateBudgetConfig(before)).toEqual([]);
    const next = reconcileBudgetCatalog(before, manifest, { timestamp: NOW });
    expect(next.years[2025].groups[1].categories).toHaveLength(1);
    expect(next.years[2025].groups[1].categories[0].items.map((item) => item.id)).toEqual([
      "groceries",
      "refund",
      "zero",
    ]);
    expect(amounts(next)).toEqual(amounts(before));
    expect(computeBudgetYearStats(next.years[2025], {}, "EUR", {}, "2025", date)).toEqual(
      computeBudgetYearStats(before.years[2025], {}, "EUR", {}, "2025", date)
    );
  });
});
