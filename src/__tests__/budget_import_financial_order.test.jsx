import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildBudgetAnalytics, buildBudgetYearComposition } from "../features/budget/analytics";
import { applyBudgetCatalogMapping } from "../features/budget/catalog";
import { PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { formatBudgetNumber } from "../features/budget/format";
import { validateBudgetConfig } from "../features/budget/schema";
import { applyBudgetMountMigration } from "../features/budget/useBudgetConfig";
import {
  CANONICAL_TEST_DATASET,
  seedCanonicalBudget,
  useCanonicalBudgetFixture,
} from "./helpers/budgetHookFixture";

const copy = (value) => globalThis.structuredClone(value);
const timestamp = "2020-01-01T00:00:00.000Z";
const series = (value) => [value, ...Array(11).fill(0)];

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2028-01-01T12:00:00.000Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function legacyBudget(type) {
  const amounts = type === "dynamic" ? [-100, -0.005, 100] : [-1e16, -1, -1];
  const values = Object.fromEntries(["A", "B", "C"].map((name, i) => [name, amounts[i]]));
  return {
    baseCurrency: "EUR",
    decimals: 2,
    availableTags: [],
    fxRates: {},
    yearTombstones: {},
    years: {
      2026: {
        type,
        groups: [
          {
            id: "source-group",
            name: "Source group",
            type: "expense",
            categories: [
              {
                id: "source-category",
                name: "Source category",
                items: ["A", "B", "C"].map((name) => ({ id: name.toLowerCase(), name })),
              },
            ],
          },
          {
            id: "destination-group",
            name: "Destination group",
            type: "expense",
            categories: [{ id: "destination-category", name: "Destination", items: [] }],
          },
        ],
        ...(type === "dynamic"
          ? { months: { 1: { transactions: [], manualEntries: values } } }
          : {
              values: Object.fromEntries(
                Object.entries(values).map(([name, value]) => [name, series(value)])
              ),
            }),
      },
    },
  };
}

function withHistoricalBaseline(source, mappingId = "synthetic-original-order") {
  const migrated = applyBudgetMountMigration(source);
  return applyBudgetCatalogMapping(
    migrated,
    {
      schemaVersion: 1,
      id: mappingId,
      years: Object.fromEntries(
        Object.entries(migrated.years).map(([year, data]) => [
          year,
          data.groups.flatMap((group) =>
            group.categories.flatMap((category) =>
              category.items.map((item) => ({ itemId: item.id, preserve: true }))
            )
          ),
        ])
      ),
    },
    { timestamp }
  );
}

function baselineBytes(cfg) {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(cfg.years).map(([year, data]) => [
        year,
        { financialOrder: data.financialOrder, catalogLineage: data.catalogLineage },
      ])
    )
  );
}

function financialRecords(cfg) {
  return Object.fromEntries(
    Object.entries(cfg.years).map(([year, data]) => [
      year,
      data.type === "dynamic"
        ? { months: data.months }
        : {
            values: data.values,
            valueItemIds: data.valueItemIds,
            staticValueMeta: data.staticValueMeta,
          },
    ])
  );
}

function financialSnapshot(hook) {
  const overview = buildBudgetAnalytics(hook.cfg, { asOfDate: new Date("2027-12-31") });
  expect(overview.validationIssues).toEqual([]);
  return {
    table: Object.fromEntries(
      Object.keys(hook.cfg.years).map((year) => [year, hook.getYearStats(year)])
    ),
    displayed: Object.fromEntries(
      Object.keys(hook.cfg.years).map((year) => [
        year,
        hook
          .getYearStats(year)
          .totalExpenses.map((value) => formatBudgetNumber(value, "en", 2, { parentheses: true })),
      ])
    ),
    overview: {
      totals: overview.totals,
      classification: overview.classification,
      years: overview.years.map((year) => ({
        year: year.year,
        monthly: year.monthly,
        orderedClassification: year.orderedClassification,
        composition: buildBudgetYearComposition(year),
      })),
    },
  };
}

it.each([
  ["dynamic", false],
  ["dynamic", true],
  ["static", false],
  ["static", true],
])(
  "preserves exact imported accounting through layout and cold remount: %s, dirty=%s",
  (type, mergeDirty) => {
    const file = legacyBudget(type);
    seedCanonicalBudget(mergeDirty ? withHistoricalBaseline(file) : { ...file, years: {} });
    let mounted = renderHook(() => useCanonicalBudgetFixture());
    const hook = () => mounted.result.current;
    const februaryAmount = (cfg) =>
      type === "dynamic"
        ? (cfg.years[2026].months[2]?.manualEntries.A ?? 0)
        : cfg.years[2026].values.A[1];
    const previousBaseline = baselineBytes(hook().cfg);
    let beforeImport;
    if (mergeDirty) {
      act(() => {
        hook().reorderItems(2026, "b", "c");
        if (type === "dynamic") hook().updateManualEntry(2026, 2, "A", -7);
        else hook().updateStaticValue(2026, "a", 1, -7);
      });
      expect(hook().isDirty).toBe(true);
      expect(februaryAmount(hook().cfg)).toBe(-7);
      expect(februaryAmount(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY)))).toBe(0);
      beforeImport = financialSnapshot(hook());
      file.years[2027] = copy(file.years[2026]);
    }
    act(() => expect(hook().importJSON(JSON.stringify(file), { mergeDirty })).toBe(true));
    expect(hook().cfg._budgetDataset).toEqual(CANONICAL_TEST_DATASET);
    for (const [year, original] of Object.entries(file.years)) {
      const imported = hook().cfg.years[year];
      expect(imported.financialOrder).toEqual(["a", "b", "c"]);
      expect(
        imported.catalogLineage.sourceGroups.flatMap((group) =>
          group.categories.flatMap((category) => category.items.map(({ id }) => id))
        )
      ).toEqual(["a", "b", "c"]);
      if (type === "dynamic")
        expect(imported.months[1].manualEntries).toEqual(original.months[1].manualEntries);
      else {
        const expectedValues = copy(original.values);
        if (mergeDirty && year === "2026") expectedValues.A[1] = -7;
        expect(imported.values).toEqual(expectedValues);
      }
    }
    if (mergeDirty) {
      expect(baselineBytes({ years: { 2026: hook().cfg.years[2026] } })).toBe(previousBaseline);
      expect(financialSnapshot(hook()).table[2026]).toEqual(beforeImport.table[2026]);
      expect(februaryAmount(hook().cfg)).toBe(-7);
      expect(februaryAmount(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY)))).toBe(0);
      expect(hook().isDirty).toBe(true);
    }
    const before = financialSnapshot(hook());
    const records = copy(financialRecords(hook().cfg));
    const baselines = baselineBytes(hook().cfg);
    if (type === "dynamic") expect(before.displayed[2026][0]).toBe("(0.00)");
    const assertUnchanged = () => {
      expect(financialSnapshot(hook())).toEqual(before);
      expect(financialRecords(hook().cfg)).toEqual(records);
      expect(baselineBytes(hook().cfg)).toBe(baselines);
      expect(validateBudgetConfig(hook().cfg, { allowLegacy: false })).toEqual([]);
    };
    for (const year of Object.keys(file.years)) {
      act(() => hook().reorderItems(year, type === "dynamic" ? "b" : "a", "c"));
      assertUnchanged();
      act(() => hook().moveItem(year, "b", "destination-category"));
      expect(hook().cfg.years[year].groups[1].categories[0].items.map(({ id }) => id)).toContain(
        "b"
      );
      assertUnchanged();
      act(() => hook().moveCategory(year, "source-category", "destination-group"));
      expect(hook().cfg.years[year].groups[0].categories).toEqual([]);
      assertUnchanged();
    }
    act(() => expect(hook().saveDraft()).toBe(true));
    expect(baselineBytes(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY)))).toBe(baselines);
    if (mergeDirty)
      expect(februaryAmount(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY)))).toBe(-7);
    mounted.unmount();
    mounted = renderHook(() => useCanonicalBudgetFixture());
    assertUnchanged();
    expect(hook().cfg._budgetDataset).toEqual(CANONICAL_TEST_DATASET);
  }
);

it.each(["dynamic", "static"])(
  "retains an imported historical %s baseline despite a different live tree",
  (type) => {
    const file = withHistoricalBaseline(legacyBudget(type));
    const before = baselineBytes(file);
    file.years[2026].groups[0].categories[0].items.reverse();
    expect(validateBudgetConfig(file, { allowLegacy: false })).toEqual([]);
    seedCanonicalBudget({ ...legacyBudget(type), years: {} });
    const { result } = renderHook(() => useCanonicalBudgetFixture());
    act(() => expect(result.current.importJSON(JSON.stringify(file))).toBe(true));
    expect(baselineBytes(result.current.cfg)).toBe(before);
    expect(baselineBytes(JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY)))).toBe(before);
  }
);

it.each([
  ["dynamic", false],
  ["dynamic", true],
  ["static", false],
  ["static", true],
])(
  "rejects a valid lone order incompatible with its imported tree: %s, dirty=%s",
  (type, mergeDirty) => {
    seedCanonicalBudget(withHistoricalBaseline(legacyBudget(type)));
    const { result } = renderHook(() => useCanonicalBudgetFixture());
    if (mergeDirty) act(() => result.current.reorderItems(2026, "b", "c"));
    const file = applyBudgetMountMigration(legacyBudget(type));
    file.years[2026].financialOrder = ["c", "b", "a"];
    expect(validateBudgetConfig(file, { allowLegacy: false })).toEqual([]);
    const before = JSON.stringify(result.current.cfg);
    const stored = localStorage.getItem(PREVIEW_BUDGET_KEY);
    const dirty = result.current.isDirty;
    act(() => expect(result.current.importJSON(JSON.stringify(file), { mergeDirty })).toBe(false));
    expect(JSON.stringify(result.current.cfg)).toBe(before);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(stored);
    expect(result.current.isDirty).toBe(dirty);
  }
);

it.each(["dynamic", "static"])(
  "rejects conflicting immutable %s baselines in a dirty merge",
  (type) => {
    seedCanonicalBudget(withHistoricalBaseline(legacyBudget(type)));
    const { result } = renderHook(() => useCanonicalBudgetFixture());
    act(() => result.current.reorderItems(2026, "b", "c"));
    const file = withHistoricalBaseline(legacyBudget(type), "different-historical-baseline");
    expect(validateBudgetConfig(file, { allowLegacy: false })).toEqual([]);
    const before = JSON.stringify(result.current.cfg);
    const stored = localStorage.getItem(PREVIEW_BUDGET_KEY);
    act(() =>
      expect(result.current.importJSON(JSON.stringify(file), { mergeDirty: true })).toBe(false)
    );
    expect(JSON.stringify(result.current.cfg)).toBe(before);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(stored);
    expect(result.current.isDirty).toBe(true);
  }
);
