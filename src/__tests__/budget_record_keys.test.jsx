import { getBudgetItemLabel } from "../features/budget/catalog";
import {
  seedCanonicalBudget,
  useCanonicalBudgetFixture as useBudgetConfig,
} from "./helpers/budgetHookFixture";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { mergeBudget } from "../features/budget/persistedMerge";
import {
  DEFAULT_BUDGET_CFG,
  computeBudgetYearStats,
  computeMonthValues,
  getBudgetItemIdsByName,
  mergeBudgetDraftWithIncoming,
} from "../features/budget/useBudgetConfig";
import { migrateBudgetSchema, validateBudgetConfig } from "../features/budget/schema";

const clone = (value) => JSON.parse(JSON.stringify(value));
function fixture(type, name = "Salary") {
  const cfg = migrateBudgetSchema({
    ...clone(DEFAULT_BUDGET_CFG),
    schemaVersion: undefined,
    baseCurrency: "EUR",
    fxRates: {},
    availableTags: [],
    imports: { appliedHashes: [] },
    years: {
      2026: {
        type,
        groups: [
          {
            id: "g",
            name: "Income",
            type: "income",
            categories: [
              {
                id: "c",
                name: "Work",
                items: [{ id: "i", name }],
              },
            ],
          },
        ],
        ...(type === "static"
          ? { values: { [name]: [125, ...Array(11).fill(0)] } }
          : {
              months: {
                1: {
                  transactions: [
                    { id: "tx", date: "2026-01-06", amount: 100, currency: "EUR", tag: name },
                  ],
                  manualEntries: { [name]: 25 },
                  imports: [],
                },
              },
            }),
      },
    },
  });
  expect(validateBudgetConfig(cfg, { allowLegacy: false })).toEqual([]);
  return cfg;
}

beforeEach(() => localStorage.clear());

describe("Budget accepted record keys", () => {
  for (const name of ["__proto__", "constructor"]) {
    it(`renames ${name} across transaction-only, manual-only and empty months`, () => {
      const cfg = fixture("dynamic", name);
      const year = cfg.years[2026];
      year.months[2] = { ...clone(year.months[1]), transactions: [] };
      year.months[1].manualEntries = {};
      year.months[1].manualEntryItemIds = {};
      year.months[1].manualEntryMeta = {};
      year.months[3] = {
        transactions: [],
        imports: [],
        manualEntries: {},
        manualEntryItemIds: {},
        manualEntryMeta: {},
      };
      const before = clone(year);
      expect(validateBudgetConfig(cfg, { allowLegacy: false })).toEqual([]);
      seedCanonicalBudget(cfg);
      const { result, unmount } = renderHook(() => useBudgetConfig());
      act(() => result.current.renameItem(2026, "i", "Renamed"));
      act(() => result.current.saveDraft());
      unmount();
      const reloaded = renderHook(() => useBudgetConfig());
      const saved = reloaded.result.current.cfg.years[2026];
      expect(saved.months[1].transactions[0]).toEqual(before.months[1].transactions[0]);
      expect(saved.months[2].manualEntries).toEqual({ [name]: 25 });
      expect(saved.months[2].manualEntryMeta[name]).toEqual(before.months[2].manualEntryMeta[name]);
      const category = saved.groups[0].categories[0];
      expect(getBudgetItemLabel(category, category.items[0], "en")).toBe("Renamed");
      expect(reloaded.result.current.getYearStats(2026).totalIncome.slice(0, 3)).toEqual([
        100, 25, 0,
      ]);
      reloaded.unmount();
    });
    for (const type of ["dynamic", "static"]) {
      it(`preserves ${type} ${name} through migration, aggregation and both merge mirrors`, () => {
        const cfg = fixture(type, name);
        for (const value of [
          cfg,
          mergeBudget(cfg, clone(cfg)),
          mergeBudgetDraftWithIncoming(cfg, clone(cfg)),
        ]) {
          const saved = clone(value);
          expect(validateBudgetConfig(saved, { allowLegacy: false })).toEqual([]);
          expect(getBudgetItemIdsByName(saved.years[2026])[name]).toBe("i");
          expect(computeBudgetYearStats(saved.years[2026], {}, "EUR").totalIncome[0]).toBe(125);
          if (type === "dynamic")
            expect(
              computeMonthValues(saved.years[2026].months[1], {}, "EUR", {}, saved.years[2026])[
                name
              ]
            ).toBe(125);
        }
      });

      it(`preserves ${type} values when renamed to ${name}, edited, saved and reloaded`, () => {
        seedCanonicalBudget(fixture(type));
        const { result, unmount } = renderHook(() => useBudgetConfig());
        act(() => result.current.renameItem(2026, "i", name));
        expect(result.current.getYearStats(2026).totalIncome[0]).toBe(125);
        act(() => {
          if (type === "static") result.current.updateStaticValue(2026, "i", 0, 150);
          else result.current.updateManualEntry(2026, 1, "Salary", 50);
        });
        expect(result.current.getYearStats(2026).totalIncome[0]).toBe(150);
        act(() => result.current.saveDraft());
        const saved = JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"));
        expect(validateBudgetConfig(saved, { allowLegacy: false })).toEqual([]);
        expect(computeBudgetYearStats(saved.years[2026], {}, "EUR").totalIncome[0]).toBe(150);
        unmount();
        const reloaded = renderHook(() => useBudgetConfig());
        expect(reloaded.result.current.getYearStats(2026).totalIncome[0]).toBe(150);
        reloaded.unmount();
      });

      it(`renames unpopulated ${type} ${name} without adopting inherited financial values`, () => {
        const cfg = fixture(type, name);
        const year = cfg.years[2026];
        if (type === "static") {
          year.values = {};
          year.valueItemIds = {};
          year.staticValueMeta = {};
        } else {
          year.months = {
            1: {
              transactions: [],
              manualEntries: {},
              manualEntryItemIds: {},
              manualEntryMeta: {},
              imports: [],
            },
          };
        }
        expect(validateBudgetConfig(cfg, { allowLegacy: false })).toEqual([]);
        seedCanonicalBudget(cfg);
        const { result, unmount } = renderHook(() => useBudgetConfig());
        act(() => result.current.renameItem(2026, "i", "Renamed"));
        const category = result.current.cfg.years[2026].groups[0].categories[0];
        expect(category.items[0].name).toBe(name);
        expect(getBudgetItemLabel(category, category.items[0], "en")).toBe("Renamed");
        act(() => result.current.saveDraft());
        unmount();
        const reloaded = renderHook(() => useBudgetConfig());
        const saved = reloaded.result.current.cfg;
        expect(validateBudgetConfig(saved, { allowLegacy: false })).toEqual([]);
        expect(saved.years[2026].groups[0].categories[0].items[0]).toMatchObject({
          id: "i",
          name,
          localizedNames: { en: "Renamed", "pt-BR": "Renamed" },
        });
        expect(reloaded.result.current.getYearStats(2026).totalIncome[0]).toBe(0);
        reloaded.unmount();
      });
    }
  }
});
