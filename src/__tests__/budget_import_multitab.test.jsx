import { useLayoutEffect } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import usePersistedState from "../hooks/usePersistedState";
import {
  hasBudgetRemoteBaseCurrencyConflict,
  mergeBudget,
} from "../features/budget/persistedMerge";
import {
  beginImportForHash,
  finishImportForHash,
  makeImportIdempotencyKey,
  makeImportMonthKey,
} from "../features/budget/importHash";
import BudgetContent from "../features/budget/BudgetContent";
import {
  computeBudgetYearStats,
  hasBudgetBaseCurrencyMergeConflict,
  mergeBudgetDraftWithIncoming,
} from "../features/budget/useBudgetConfig";
import { budgetYearIncarnationIdentity, validateBudgetConfig } from "../features/budget/schema";
import {
  canonicalBudgetFixture,
  seedCanonicalBudget,
  useCanonicalBudgetFixture as useBudgetConfig,
} from "./helpers/budgetHookFixture";
import { getBudgetLibraryPlacementImpact } from "../features/budget/library";

function installLocalStorage() {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

function budgetCfg(patch = {}) {
  return {
    baseCurrency: "EUR",
    fxRates: { "BRL/EUR": 0.165 },
    decimals: 0,
    availableTags: [],
    imports: { appliedHashes: [] },
    yearTombstones: {},
    years: {
      2026: {
        type: "dynamic",
        groups: [],
        months: {},
      },
    },
    ...patch,
  };
}

function exactBudgetCfg(patch = {}) {
  return {
    schemaVersion: 2,
    baseCurrency: "EUR",
    fxRates: {},
    fxRatesByDate: {},
    decimals: 0,
    availableTags: [],
    tagHealthWarnings: [],
    imports: { appliedHashes: [] },
    importRules: [],
    yearTombstones: {},
    years: {},
    _mergeMeta: { topLevel: {}, years: {} },
    ...patch,
  };
}

function dispatchStorage(key, value) {
  const event = new window.Event("storage");
  Object.defineProperty(event, "key", { value: key });
  Object.defineProperty(event, "newValue", {
    value: JSON.stringify(
      key === "meridian:budget-catalog-preview" && value ? canonicalBudgetFixture(value) : value
    ),
  });
  window.dispatchEvent(event);
}

function deletePlacement(config, year, kind, id) {
  const impact = getBudgetLibraryPlacementImpact(config.cfg, { year, kind, id });
  expect(impact).toBeTruthy();
  return config.libraryDeletePlacement(year, kind, id, { expectedImpact: impact.signature });
}

beforeEach(() => {
  installLocalStorage();
  seedCanonicalBudget(exactBudgetCfg());
});

describe("Budget CSV import idempotency", () => {
  it.each(["incarnation", "currency", "missing", "current"])(
    "binds deferred transaction edits to their captured authority: %s",
    (scenario) => {
      const raw = budgetCfg();
      raw.years[2026].incarnationId = "current-year";
      raw.years[2026].incarnationCreatedAt = "2002-01-01T00:00:00.000Z";
      raw.years[2026].months[1] = {
        transactions:
          scenario === "missing"
            ? []
            : [{ id: "tx-edit", date: "2026-01-06", amount: 200, currency: "EUR" }],
        imports: [],
        manualEntries: {},
      };
      localStorage.setItem(
        "meridian:budget-catalog-preview",
        JSON.stringify(canonicalBudgetFixture(raw))
      );
      const { result } = renderHook(() => useBudgetConfig());
      const before = JSON.stringify(result.current.cfg);
      const context = {
        expectedYearIncarnation:
          scenario === "incarnation"
            ? "old-year"
            : budgetYearIncarnationIdentity(result.current.cfg.years[2026]),
        expectedCurrency: scenario === "currency" ? "BRL" : "EUR",
      };
      let outcome;
      act(() => {
        outcome = result.current.updateTransaction(2026, 1, "tx-edit", { amount: 125 }, context);
      });
      if (scenario === "current") {
        expect(outcome).toEqual({ updated: true, moved: false });
        expect(result.current.cfg.years[2026].months[1].transactions[0].amount).toBe(125);
      } else {
        expect(outcome).toEqual({ updated: false, reason: "stale_transaction_context" });
        expect(JSON.stringify(result.current.cfg)).toBe(before);
        expect(result.current.isDirty).toBe(false);
      }
    }
  );

  it("uses content-only hashes and scopes applied imports by month", async () => {
    const bytes = new globalThis.TextEncoder().encode("date,amount\n2026-01-01,-10\n");

    const original = await makeImportIdempotencyKey(bytes, "statement.csv");
    const renamed = await makeImportIdempotencyKey(bytes, "statement (1).csv");

    expect(original).toMatch(/^[a-f0-9]{64}$/);
    expect(renamed).toBe(original);
    expect(makeImportMonthKey(original, 2026, 1)).not.toBe(makeImportMonthKey(original, 2026, 2));
  });

  it("marks a repeated import as duplicate before the draft effects of a commit run", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const results = [];
    let armed = false;
    let config;
    function Importer() {
      config = useBudgetConfig();
      useLayoutEffect(() => {
        if (!armed || results.length === 2) return;
        results.push(
          config.addTransactions(
            2026,
            1,
            [
              {
                id: `tx-${results.length}`,
                date: "2026-01-01",
                amount: -10,
                currency: "EUR",
                payee: "Cafe",
              },
            ],
            { hash: "hash-a:2026-01" }
          )
        );
      });
      return null;
    }
    render(<Importer />);
    act(() => {
      armed = true;
      config.upd("decimals", 1);
    });
    expect(results.map(({ applied, duplicate }) => ({ applied, duplicate }))).toEqual([
      { applied: true, duplicate: false },
      { applied: true, duplicate: true },
    ]);
  });

  it("marks duplicate content for the same month but no longer hard-refuses it", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    let first;
    act(() => {
      first = result.current.addTransactions(
        2026,
        1,
        [{ id: "tx-1", date: "2026-01-01", amount: -10, currency: "EUR", payee: "Cafe" }],
        { hash: "hash-a:2026-01" }
      );
    });

    expect(first).toEqual({ applied: true, duplicate: false, hash: "hash-a:2026-01" });
    await waitFor(() => {
      expect(result.current.cfg.years["2026"].months["1"].transactions).toHaveLength(1);
    });

    let duplicate;
    act(() => {
      duplicate = result.current.addTransactions(
        2026,
        1,
        [{ id: "tx-2", date: "2026-01-01", amount: -10, currency: "EUR", payee: "Cafe" }],
        { hash: "hash-a:2026-01" }
      );
    });

    let otherMonth;
    act(() => {
      otherMonth = result.current.addTransactions(
        2026,
        2,
        [{ id: "tx-3", date: "2026-02-01", amount: -10, currency: "EUR", payee: "Cafe" }],
        { hash: "hash-a:2026-02" }
      );
    });

    expect(duplicate).toEqual({ applied: true, duplicate: true, hash: "hash-a:2026-01" });
    expect(otherMonth).toEqual({ applied: true, duplicate: false, hash: "hash-a:2026-02" });
    expect(result.current.cfg.years["2026"].months["1"].transactions).toHaveLength(2);
    expect(result.current.cfg.years["2026"].months["2"].transactions).toHaveLength(1);
  });

  it("reports rapid sequential duplicate imports as duplicates", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    let first;
    let duplicate;
    act(() => {
      first = result.current.addTransactions(
        2026,
        1,
        [{ id: "tx-1", date: "2026-01-01", amount: -10, currency: "EUR", payee: "Cafe" }],
        { hash: "hash-race:2026-01" }
      );
      duplicate = result.current.addTransactions(
        2026,
        1,
        [{ id: "tx-2", date: "2026-01-01", amount: -10, currency: "EUR", payee: "Cafe" }],
        { hash: "hash-race:2026-01" }
      );
    });

    expect(first).toEqual({ applied: true, duplicate: false, hash: "hash-race:2026-01" });
    expect(duplicate).toEqual({ applied: true, duplicate: true, hash: "hash-race:2026-01" });
    expect(result.current.cfg.years["2026"].months["1"].transactions).toHaveLength(2);
  });

  it("locks concurrent imports by content hash", () => {
    expect(beginImportForHash("hash-a")).toBe(true);
    expect(beginImportForHash("hash-a")).toBe(false);
    finishImportForHash("hash-a");
    expect(beginImportForHash("hash-a")).toBe(true);
    finishImportForHash("hash-a");
  });
});

describe("Budget semantic merge invariants", () => {
  it("rejects stale pending actions after a same-number year recreation", async () => {
    const oldClock = "2026-08-30T10:00:00.000Z";
    const newClock = "2026-08-30T11:00:00.000Z";
    const initial = exactBudgetCfg({
      years: {
        2026: {
          type: "dynamic",
          incarnationId: "incarnation-old",
          incarnationCreatedAt: oldClock,
          groups: [
            {
              id: "group-old",
              name: "Expenses",
              type: "expense",
              updatedAt: oldClock,
              categories: [
                {
                  id: "category-old",
                  name: "Housing",
                  updatedAt: oldClock,
                  items: [{ id: "item-old", name: "Rent", updatedAt: oldClock }],
                },
              ],
            },
          ],
          schemaTombstones: {},
          months: {
            1: {
              transactions: [],
              transactionTombstones: {},
              manualEntries: { Rent: -100 },
              manualEntryItemIds: { Rent: "item-old" },
              manualEntryMeta: { Rent: { updatedAt: oldClock } },
              imports: [],
              importBatchTombstones: {},
            },
          },
        },
      },
      _mergeMeta: { topLevel: {}, years: { 2026: { __year: oldClock, months: {} } } },
    });
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(initial))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const oldIdentity = budgetYearIncarnationIdentity(result.current.cfg.years[2026]);
    const replacement = exactBudgetCfg({
      years: {
        2026: {
          type: "dynamic",
          incarnationId: "incarnation-new",
          incarnationCreatedAt: newClock,
          groups: [
            {
              id: "group-new",
              name: "Expenses",
              type: "expense",
              updatedAt: newClock,
              categories: [
                {
                  id: "category-new",
                  name: "Housing",
                  updatedAt: newClock,
                  items: [{ id: "item-new", name: "Rent", updatedAt: newClock }],
                },
              ],
            },
          ],
          schemaTombstones: {},
          months: {
            1: {
              transactions: [],
              transactionTombstones: {},
              manualEntries: { Rent: -500 },
              manualEntryItemIds: { Rent: "item-new" },
              manualEntryMeta: { Rent: { updatedAt: newClock } },
              imports: [],
              importBatchTombstones: {},
            },
          },
        },
      },
      _mergeMeta: { topLevel: {}, years: { 2026: { __year: newClock, months: {} } } },
    });

    act(() => dispatchStorage("meridian:budget-catalog-preview", replacement));
    await waitFor(() => {
      expect(result.current.cfg.years[2026].incarnationId).toBe("incarnation-new");
    });
    const before = JSON.stringify(result.current.cfg);
    let deleteOutcome;
    let clearOutcome;
    let manualOutcome;
    let staleItemOutcome;
    let importOutcome;
    let staleTagOutcome;
    act(() => {
      deleteOutcome = result.current.deleteYear(2026, {
        expectedYearIncarnation: oldIdentity,
      });
      clearOutcome = result.current.clearMonth(2026, 1, {
        expectedYearIncarnation: oldIdentity,
      });
      manualOutcome = result.current.updateManualEntry(2026, 1, "Rent", -200, {
        expectedYearIncarnation: oldIdentity,
        expectedItemId: "item-old",
      });
      staleItemOutcome = result.current.updateManualEntry(2026, 1, "Rent", -200, {
        expectedYearIncarnation: budgetYearIncarnationIdentity(result.current.cfg.years[2026]),
        expectedItemId: "item-old",
      });
      importOutcome = result.current.applyImportSelection(
        2026,
        1,
        [
          {
            id: "stale-import",
            date: "2026-01-15",
            amount: -20,
            currency: "EUR",
            payee: "Stale review",
          },
        ],
        [{ txId: "stale-import", tag: "Rent", tagItemId: "item-old" }],
        {
          hash: "stale-review:2026-01",
          expectedYearIncarnation: oldIdentity,
        }
      );
      staleTagOutcome = result.current.applyImportSelection(
        2026,
        1,
        [
          {
            id: "stale-tag-import",
            date: "2026-01-16",
            amount: -25,
            currency: "EUR",
            payee: "Stale tag review",
          },
        ],
        [{ txId: "stale-tag-import", tag: "Rent", tagItemId: "item-old" }],
        {
          hash: "stale-tag-review:2026-01",
          expectedYearIncarnation: budgetYearIncarnationIdentity(result.current.cfg.years[2026]),
        }
      );
    });

    expect(deleteOutcome).toEqual({ deleted: false, reason: "stale_intent" });
    expect(clearOutcome).toEqual({ cleared: false, reason: "stale_intent" });
    expect(manualOutcome).toEqual({ updated: false, reason: "stale_intent" });
    expect(staleItemOutcome).toEqual({ updated: false, reason: "stale_intent" });
    expect(importOutcome).toMatchObject({ applied: false, reason: "stale_intent" });
    expect(staleTagOutcome).toMatchObject({ applied: false, reason: "stale_intent" });
    expect(JSON.stringify(result.current.cfg)).toBe(before);

    let currentOutcome;
    act(() => {
      currentOutcome = result.current.updateManualEntry(2026, 1, "Rent", -250, {
        expectedYearIncarnation: budgetYearIncarnationIdentity(result.current.cfg.years[2026]),
        expectedItemId: "item-new",
      });
    });
    expect(currentOutcome).toEqual({ updated: true });
    expect(result.current.cfg.years[2026].months[1].manualEntries.Rent).toBe(-250);
  });

  it("retires an older year tombstone after a newer live edit and keeps it through dirty save", () => {
    const deleted = budgetCfg({
      years: {},
      yearTombstones: { 2026: "2026-08-08T10:00:00.000Z" },
      _mergeMeta: { years: {} },
    });
    const edited = budgetCfg({
      _mergeMeta: { years: { 2026: { __year: "2026-08-08T10:00:01.000Z", months: {} } } },
    });

    const survivor = mergeBudget(deleted, edited);
    expect(survivor.years[2026]).toBeDefined();
    expect(survivor.yearTombstones[2026]).toBeUndefined();
    expect(mergeBudgetDraftWithIncoming(survivor, survivor).years[2026]).toBeDefined();

    const laterDeletion = budgetCfg({
      years: {},
      yearTombstones: { 2026: "2026-08-08T10:00:02.000Z" },
      _mergeMeta: { years: {} },
    });
    const removed = mergeBudget(survivor, laterDeletion);
    expect(removed.years[2026]).toBeUndefined();
    expect(removed.yearTombstones[2026]).toBe("2026-08-08T10:00:02.000Z");
  });

  it("keeps strictly newer record-clock edits against an older draft-merge year tombstone", () => {
    const live = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          schemaTombstones: {},
          groups: [
            {
              id: "group-income",
              name: "Income",
              type: "income",
              order: 0,
              updatedAt: "2026-08-09T10:05:00.000Z",
              categories: [],
            },
          ],
          months: {
            3: {
              transactions: [
                {
                  id: "tx-newer",
                  date: "2026-03-05",
                  amount: 100,
                  currency: "EUR",
                  tag: null,
                  tagItemId: null,
                  created: "2026-08-09T10:05:00.000Z",
                  updatedAt: "2026-08-09T10:05:00.000Z",
                },
              ],
              manualEntries: {},
              manualEntryItemIds: {},
              manualEntryMeta: {},
              imports: [],
              importBatchTombstones: {},
              transactionTombstones: {},
            },
          },
        },
      },
      _mergeMeta: {
        topLevel: {},
        years: { 2026: { __year: "2026-08-01T00:00:00.000Z", months: {} } },
      },
    });
    const deleted = budgetCfg({
      years: {},
      yearTombstones: { 2026: "2026-08-09T10:00:00.000Z" },
      _mergeMeta: { topLevel: {}, years: {} },
    });

    for (const [local, incoming] of [
      [live, deleted],
      [deleted, live],
    ]) {
      for (const merged of [
        mergeBudgetDraftWithIncoming(local, incoming),
        mergeBudget(local, incoming),
      ]) {
        expect(merged.years[2026]).toBeDefined();
        expect(merged.yearTombstones[2026]).toBeUndefined();
      }
    }
  });

  it("uses every contained semantic record family for storage year-tombstone arbitration", () => {
    const newer = "2026-08-09T10:05:00.000Z";
    const deleted = budgetCfg({
      years: {},
      yearTombstones: { 2026: "2026-08-09T10:00:00.000Z" },
      _mergeMeta: { topLevel: {}, years: {} },
    });
    const dynamicYear = (patch) => ({
      type: "dynamic",
      groups: [],
      schemaTombstones: {},
      months: {},
      ...patch,
    });
    const month = (patch) => ({
      transactions: [],
      manualEntries: {},
      manualEntryItemIds: {},
      manualEntryMeta: {},
      imports: [],
      importBatchTombstones: {},
      transactionTombstones: {},
      ...patch,
    });
    const liveYears = [
      dynamicYear({ schemaTombstones: { "item-old": newer } }),
      {
        type: "static",
        groups: [],
        schemaTombstones: {},
        values: { Plan: [1, ...new Array(11).fill(0)] },
        valueItemIds: { Plan: null },
        staticValueMeta: { Plan: [newer, ...new Array(11).fill(null)] },
      },
      dynamicYear({ months: { 1: month({ clearedAt: newer }) } }),
      dynamicYear({
        months: {
          1: month({
            transactions: [
              {
                id: "tx-newer",
                date: "2026-01-01",
                amount: 1,
                currency: "EUR",
                tag: null,
                tagItemId: null,
                updatedAt: newer,
              },
            ],
          }),
        },
      }),
      dynamicYear({
        months: {
          1: month({
            manualEntryMeta: { Plan: { deletedAt: newer } },
            importBatchTombstones: { "batch-old": newer },
            transactionTombstones: { "tx-old": newer },
          }),
        },
      }),
      dynamicYear({
        months: {
          1: month({
            imports: [{ id: "batch-newer", hash: "synthetic:2026-01", importedAt: newer }],
          }),
        },
      }),
    ];

    for (const yearData of liveYears) {
      const live = budgetCfg({
        years: { 2026: yearData },
        _mergeMeta: {
          topLevel: {},
          years: { 2026: { __year: "2026-08-01T00:00:00.000Z", months: {} } },
        },
      });
      for (const merged of [mergeBudget(live, deleted), mergeBudget(deleted, live)]) {
        expect(merged.years[2026]).toBeDefined();
        expect(merged.yearTombstones[2026]).toBeUndefined();
      }
    }
  });

  it("converges a stale label edit onto the renamed stable-ID item", () => {
    const year = (name, amount, schemaStamp, amountStamp) => ({
      type: "dynamic",
      groups: [
        {
          id: "group-home",
          name: "Home",
          type: "expense",
          updatedAt: schemaStamp,
          categories: [
            {
              id: "category-home",
              name: "Housing",
              updatedAt: schemaStamp,
              items: [{ id: "item-rent", name, updatedAt: schemaStamp }],
            },
          ],
        },
      ],
      months: {
        1: {
          transactions: [],
          manualEntries: { [name]: amount },
          manualEntryItemIds: { [name]: "item-rent" },
          manualEntryMeta: { [name]: { updatedAt: amountStamp } },
        },
      },
    });
    const renamed = budgetCfg({
      years: {
        2026: year("Housing", -1000, "2026-08-08T10:00:01.000Z", "2026-08-08T10:00:01.000Z"),
      },
      _mergeMeta: {
        years: {
          2026: {
            __year: "2026-08-08T10:00:01.000Z",
            months: { 1: "2026-08-08T10:00:01.000Z" },
          },
        },
      },
    });
    const staleEdit = budgetCfg({
      years: {
        2026: year("Rent", -1200, "2026-08-08T09:59:59.000Z", "2026-08-08T10:00:02.000Z"),
      },
      _mergeMeta: {
        years: {
          2026: {
            __year: "2026-08-08T09:59:59.000Z",
            months: { 1: "2026-08-08T10:00:02.000Z" },
          },
        },
      },
    });

    const merged = mergeBudget(renamed, staleEdit);
    expect(merged.years[2026].groups[0].categories[0].items[0].name).toBe("Housing");
    expect(merged.years[2026].months[1].manualEntries).toEqual({ Housing: -1200 });
    expect(merged.years[2026].months[1].manualEntryItemIds).toEqual({
      Housing: "item-rent",
    });
  });

  it("composes a later rename with earlier financial edits in every frontend merge order", () => {
    const config = ({ itemName, schemaClock, amount, amountClock }) =>
      budgetCfg({
        schemaVersion: 2,
        fxRatesByDate: {},
        tagHealthWarnings: [],
        importRules: [],
        years: {
          2026: {
            type: "dynamic",
            groups: [
              {
                id: "group-home",
                name: "Home",
                type: "expense",
                updatedAt: schemaClock,
                categories: [
                  {
                    id: "category-home",
                    name: "Housing",
                    updatedAt: schemaClock,
                    items: [{ id: "item-rent", name: itemName, updatedAt: schemaClock }],
                  },
                ],
              },
            ],
            months: {
              1: {
                transactions: [
                  {
                    id: "tx-rent",
                    date: "2026-01-01",
                    amount,
                    currency: "EUR",
                    tag: itemName,
                    tagItemId: "item-rent",
                    note: amount === -1200 ? "newer amount decision" : "stale snapshot",
                    updatedAt: amountClock,
                  },
                ],
                transactionTombstones: {},
                manualEntries: { [itemName]: amount },
                manualEntryItemIds: { [itemName]: "item-rent" },
                manualEntryMeta: { [itemName]: { updatedAt: amountClock } },
                imports: [],
                importBatchTombstones: {},
              },
            },
            schemaTombstones: {},
          },
        },
      });
    const renamed = config({
      itemName: "Housing",
      schemaClock: "2026-08-08T10:00:02.000Z",
      amount: -1000,
      amountClock: "2026-08-08T10:00:00.000Z",
    });
    const edited = config({
      itemName: "Rent",
      schemaClock: "2026-08-08T10:00:00.000Z",
      amount: -1200,
      amountClock: "2026-08-08T10:00:01.000Z",
    });

    for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
      for (const [left, right] of [
        [renamed, edited],
        [edited, renamed],
      ]) {
        const merged = merge(left, right);
        const year = merged.years[2026];
        expect(year.groups[0].categories[0].items[0].name).toBe("Housing");
        expect(year.months[1].manualEntries).toEqual({ Housing: -1200 });
        expect(year.months[1].transactions).toEqual([
          expect.objectContaining({
            amount: -1200,
            tag: "Housing",
            tagItemId: "item-rent",
            note: "newer amount decision",
          }),
        ]);
      }
    }
  });

  it("keeps static stable identity bound to the live replica in every merge order", () => {
    const replica = ({ itemId, itemClock, amount, amountClock, tombstones = {} }) =>
      budgetCfg({
        schemaVersion: 2,
        fxRatesByDate: {},
        tagHealthWarnings: [],
        importRules: [],
        years: {
          2026: {
            type: "static",
            groups: [
              {
                id: "group-home",
                name: "Home",
                type: "expense",
                updatedAt: itemClock,
                categories: [
                  {
                    id: "category-home",
                    name: "Housing",
                    updatedAt: itemClock,
                    items: [{ id: itemId, name: "Rent", updatedAt: itemClock }],
                  },
                ],
              },
            ],
            schemaTombstones: tombstones,
            values: { Rent: [amount, ...new Array(11).fill(0)] },
            valueItemIds: { Rent: itemId },
            staticValueMeta: { Rent: [amountClock, ...new Array(11).fill(null)] },
          },
        },
      });
    const current = replica({
      itemId: "item-new",
      itemClock: "2026-08-08T10:00:03.000Z",
      amount: -100,
      amountClock: "2026-08-08T10:00:04.000Z",
      tombstones: { "item-old": "2026-08-08T10:00:02.000Z" },
    });
    const stale = replica({
      itemId: "item-old",
      itemClock: "2026-08-08T10:00:00.000Z",
      amount: -50,
      amountClock: "2026-08-08T10:00:01.000Z",
    });
    expect(validateBudgetConfig(current, { allowLegacy: false })).toEqual([]);
    expect(validateBudgetConfig(stale, { allowLegacy: false })).toEqual([]);

    const merged = [mergeBudget(current, stale), mergeBudget(stale, current)];
    for (const config of merged) {
      expect(config.years[2026].values.Rent[0]).toBe(-100);
      expect(config.years[2026].valueItemIds.Rent).toBe("item-new");
      expect(validateBudgetConfig(config, { allowLegacy: false })).toEqual([]);
    }
    expect(merged[0]).toEqual(merged[1]);
  });

  it("keeps concurrent static reclassification and cell edits exact-v2 valid", () => {
    const replica = ({ type, values, groupClock, cellClock }) =>
      exactBudgetCfg({
        years: {
          2026: {
            type: "static",
            groups: [
              {
                id: "group-plan",
                name: "Plan",
                type,
                updatedAt: groupClock,
                categories: [
                  {
                    id: "category-plan",
                    name: "Plan",
                    updatedAt: "2026-08-30T10:00:00.000Z",
                    items: [
                      {
                        id: "item-plan",
                        name: "Plan",
                        updatedAt: "2026-08-30T10:00:00.000Z",
                      },
                    ],
                  },
                ],
              },
            ],
            schemaTombstones: {},
            values: { Plan: values },
            valueItemIds: { Plan: "item-plan" },
            staticValueMeta: {
              Plan: values.map((_, month) => (month < 3 ? cellClock : null)),
            },
          },
        },
      });
    for (const [liveType, liveSign, staleType, staleSign] of [
      ["income", 1, "expense", -1],
      ["expense", -1, "income", 1],
    ]) {
      const reclassified = replica({
        type: liveType,
        values: [100 * liveSign, 0, 50 * liveSign, ...new Array(9).fill(0)],
        groupClock: "2026-08-30T10:02:00.000Z",
        cellClock: "2026-08-30T10:02:00.000Z",
      });
      const staleCellEdit = replica({
        type: staleType,
        values: [125 * staleSign, 0, 75 * staleSign, ...new Array(9).fill(0)],
        groupClock: "2026-08-30T10:00:00.000Z",
        cellClock: "2026-08-30T10:03:00.000Z",
      });
      expect(validateBudgetConfig(reclassified, { allowLegacy: false })).toEqual([]);
      expect(validateBudgetConfig(staleCellEdit, { allowLegacy: false })).toEqual([]);

      const merged = [
        mergeBudget(reclassified, staleCellEdit),
        mergeBudget(staleCellEdit, reclassified),
        mergeBudgetDraftWithIncoming(reclassified, staleCellEdit),
        mergeBudgetDraftWithIncoming(staleCellEdit, reclassified),
      ];
      for (const config of merged) {
        expect(config.years[2026].groups[0].type).toBe(liveType);
        expect(config.years[2026].values.Plan.slice(0, 3)).toEqual([
          125 * liveSign,
          0,
          75 * liveSign,
        ]);
        expect(validateBudgetConfig(config, { allowLegacy: false })).toEqual([]);
      }
      expect(merged[0]).toEqual(merged[1]);
      expect(merged[2]).toEqual(merged[3]);

      const observedEdit = replica({
        type: liveType,
        values: [140 * liveSign, 0, 80 * liveSign, ...new Array(9).fill(0)],
        groupClock: "2026-08-30T10:02:00.000Z",
        cellClock: "2026-08-30T10:04:00.000Z",
      });
      expect(mergeBudget(reclassified, observedEdit).years[2026].values.Plan.slice(0, 3)).toEqual([
        140 * liveSign,
        0,
        80 * liveSign,
      ]);
    }
  });

  it("deletes a catalog row and its values without letting a new stable ID adopt them", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "static",
                groups: [
                  {
                    id: "group-home",
                    name: "Home",
                    type: "expense",
                    categories: [
                      {
                        id: "category-home",
                        name: "Housing",
                        items: [{ id: "item-rent", name: "Rent" }],
                      },
                    ],
                  },
                ],
                values: { Rent: [-1000, ...new Array(11).fill(0)] },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() =>
      expect(deletePlacement(result.current, 2026, "item", "item-rent").deleted).toBe(true)
    );
    await waitFor(() => {
      expect(result.current.cfg.years[2026].groups[0].categories[0].items).toEqual([]);
    });
    act(() =>
      result.current.libraryAddPlacement(2026, {
        kind: "item",
        parentId: "category-home",
        customName: "Rent",
      })
    );

    const year = result.current.cfg.years[2026];
    const [replacement] = year.groups[0].categories[0].items;
    expect(replacement.id).not.toBe("item-rent");
    expect(replacement.localizedNames.en).toBe("Rent");
    expect(year.values.Rent).toBeUndefined();
    expect(year.values[replacement.name]).toBeUndefined();
    expect(year.rowDeletionTombstones["item-rent"]).toMatchObject({ kind: "item", alias: "Rent" });
  });

  it("causally clears retained static values before unlocking denomination and label reuse", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "static",
                groups: [
                  {
                    id: "group-expense",
                    name: "Expenses",
                    type: "expense",
                    categories: [
                      {
                        id: "category-home",
                        name: "Home",
                        items: [],
                      },
                    ],
                  },
                ],
                values: { Rent: [-1000, ...new Array(11).fill(0)] },
                valueItemIds: { Rent: "item-rent" },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());
    await waitFor(() => expect(result.current.baseCurrencyLocked).toBe(true));

    expect(result.current.baseCurrencyLocked).toBe(true);
    expect(result.current.getOrphanedImplicitBaseAmounts(2026)).toHaveLength(1);

    let cleared;
    act(() => {
      cleared = result.current.clearOrphanedImplicitBaseAmounts(2026);
    });
    expect(cleared).toMatchObject({ cleared: true, count: 1 });
    expect(result.current.baseCurrencyLocked).toBe(false);
    expect(result.current.cfg.years[2026].values.Rent).toEqual(new Array(12).fill(0));
    expect(result.current.cfg.years[2026].staticValueMeta.Rent.every(Boolean)).toBe(true);

    act(() =>
      result.current.libraryAddPlacement(2026, {
        kind: "item",
        parentId: "category-home",
        customName: "Rent",
      })
    );
    expect(result.current.cfg.years[2026].groups[0].categories[0].items).toHaveLength(1);
    const replacement = result.current.cfg.years[2026].groups[0].categories[0].items[0];
    expect(replacement.name).not.toBe("Rent");
    expect(result.current.cfg.years[2026].valueItemIds.Rent).toBe("item-rent");
    expect(result.current.cfg.years[2026].values[replacement.name]).toBeUndefined();
  });

  it("catalog category deletion clears manual values and defeats stale replicas", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "dynamic",
                groups: [
                  {
                    id: "group-expense",
                    name: "Expenses",
                    type: "expense",
                    categories: [
                      {
                        id: "category-home",
                        name: "Home",
                        items: [{ id: "item-rent", name: "Rent" }],
                      },
                      { id: "category-rebuilt", name: "Rebuilt", items: [] },
                    ],
                  },
                ],
                months: {
                  1: {
                    transactions: [],
                    manualEntries: { Rent: -1000 },
                    manualEntryItemIds: { Rent: "item-rent" },
                  },
                },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());
    await waitFor(() => expect(result.current.baseCurrencyLocked).toBe(true));
    const stale = JSON.parse(JSON.stringify(result.current.cfg));

    act(() =>
      expect(deletePlacement(result.current, 2026, "category", "category-home").deleted).toBe(true)
    );
    expect(result.current.getOrphanedImplicitBaseAmounts(2026)).toEqual([]);
    expect(result.current.baseCurrencyLocked).toBe(false);
    expect(result.current.cfg.years[2026].months[1].manualEntries).toEqual({});
    expect(
      result.current.cfg.years[2026].rowDeletionTombstones["item-rent"].deletedAt
    ).toBeTruthy();

    act(() =>
      result.current.libraryAddPlacement(2026, {
        kind: "item",
        parentId: "category-rebuilt",
        customName: "Rent",
      })
    );
    const repaired = result.current.cfg;
    const replacement = repaired.years[2026].groups[0].categories[0].items[0];
    expect(replacement.id).not.toBe("item-rent");
    expect(replacement.name).not.toBe("Rent");
    for (const merged of [mergeBudget(repaired, stale), mergeBudget(stale, repaired)]) {
      expect(merged.years[2026].months[1].manualEntries).toEqual({});
      expect(merged.years[2026].months[1].manualEntryItemIds.Rent).toBeUndefined();
      expect(merged.years[2026].groups[0].categories[0].items[0].id).toBe(replacement.id);
    }
  });

  it("resolves structure mutations by stable ID after an earlier batched reorder", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "dynamic",
                groups: [
                  {
                    id: "group-income",
                    name: "Income",
                    type: "income",
                    categories: [
                      {
                        id: "category-salary",
                        name: "Salary",
                        items: [
                          { id: "item-salary", name: "Salary" },
                          { id: "item-bonus", name: "Bonus" },
                        ],
                      },
                      { id: "category-other", name: "Other", items: [] },
                    ],
                  },
                  {
                    id: "group-expenses",
                    name: "Expenses",
                    type: "expense",
                    categories: [],
                  },
                ],
                months: {},
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      result.current.reorderGroups(2026, "group-income", "group-expenses");
      result.current.renameGroup(2026, "group-income", "Primary income");
      result.current.reorderCategories(2026, "category-salary", "category-other");
      result.current.renameCategory(2026, "category-salary", "Compensation");
      result.current.reorderItems(2026, "item-salary", "item-bonus");
      result.current.renameItem(2026, "item-salary", "Base salary");
    });

    const year = result.current.cfg.years[2026];
    expect(year.groups.map((group) => group.id)).toEqual(["group-expenses", "group-income"]);
    const income = year.groups[1];
    expect(income.name).toBe("Primary income");
    expect(income.categories.map((category) => category.id)).toEqual([
      "category-other",
      "category-salary",
    ]);
    expect(income.categories[1].name).toBe("Compensation");
    expect(income.categories[1].items.map((item) => item.id)).toEqual([
      "item-bonus",
      "item-salary",
    ]);
    expect(income.categories[1].items[1].name).toBe("Salary");
    expect(income.categories[1].items[1].localizedNames.en).toBe("Base salary");
  });
});

describe("Budget multi-tab merge integrity", () => {
  it("converges same-clock writes from two supported Budget writers independent of merge order", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-30T12:00:00.000Z"));
    try {
      const initialClock = "2026-08-30T11:59:59.000Z";
      localStorage.setItem(
        "meridian:budget-catalog-preview",
        JSON.stringify(
          canonicalBudgetFixture(
            exactBudgetCfg({
              years: {
                2026: {
                  type: "dynamic",
                  groups: [
                    {
                      id: "group-expense",
                      name: "Expenses",
                      type: "expense",
                      order: 0,
                      updatedAt: initialClock,
                      categories: [
                        {
                          id: "category-home",
                          name: "Home",
                          order: 0,
                          updatedAt: initialClock,
                          items: [
                            {
                              id: "item-rent",
                              name: "Rent",
                              order: 0,
                              updatedAt: initialClock,
                            },
                          ],
                        },
                      ],
                    },
                  ],
                  schemaTombstones: {},
                  months: {},
                },
              },
              _mergeMeta: {
                topLevel: {},
                years: { 2026: { __year: initialClock, months: {} } },
              },
            })
          )
        )
      );
      const leftWriter = renderHook(() => useBudgetConfig());
      const rightWriter = renderHook(() => useBudgetConfig());

      act(() => leftWriter.result.current.updateManualEntry(2026, 1, "Rent", -111));
      act(() => rightWriter.result.current.updateManualEntry(2026, 1, "Rent", -222));

      const left = leftWriter.result.current.cfg;
      const right = rightWriter.result.current.cfg;
      expect(left.years[2026].months[1].manualEntryMeta.Rent.updatedAt).toBe(
        right.years[2026].months[1].manualEntryMeta.Rent.updatedAt
      );
      expect(mergeBudget(left, right).years[2026].months[1].manualEntries).toEqual(
        mergeBudget(right, left).years[2026].months[1].manualEntries
      );
      const writeClock = left.years[2026].months[1].manualEntryMeta.Rent.updatedAt;
      left.years[2026].months[1].transactions = [
        {
          id: "tx-rent",
          date: "2026-01-01",
          amount: -111,
          currency: "EUR",
          tag: "Rent",
          tagItemId: "item-rent",
          updatedAt: writeClock,
        },
      ];
      right.years[2026].months[1].transactions = [
        { ...left.years[2026].months[1].transactions[0], amount: -222 },
      ];
      expect(mergeBudget(left, right).years[2026].months[1].transactions).toEqual(
        mergeBudget(right, left).years[2026].months[1].transactions
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("reifies a manual-entry deletion when an older bulk-clear shape meets stale data", () => {
    const updatedAt = "2000-01-01T00:00:00.000Z";
    const clearedAt = "2000-01-01T00:00:01.000Z";
    const live = exactBudgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [
            {
              id: "group-expense",
              name: "Expenses",
              type: "expense",
              order: 0,
              updatedAt,
              categories: [
                {
                  id: "category-home",
                  name: "Home",
                  order: 0,
                  updatedAt,
                  items: [{ id: "item-rent", name: "Rent", order: 0, updatedAt }],
                },
              ],
            },
          ],
          schemaTombstones: {},
          months: {
            1: {
              transactions: [],
              transactionTombstones: {},
              manualEntries: { Rent: -100 },
              manualEntryItemIds: { Rent: "item-rent" },
              manualEntryMeta: { Rent: { updatedAt } },
              imports: [],
              importBatchTombstones: {},
            },
          },
        },
      },
      _mergeMeta: {
        topLevel: {},
        years: { 2026: { __year: updatedAt, months: { 1: updatedAt } } },
      },
    });
    const cleared = JSON.parse(JSON.stringify(live));
    const clearedMonth = cleared.years[2026].months[1];
    clearedMonth.manualEntries = {};
    clearedMonth.manualEntryItemIds = {};
    clearedMonth.clearedAt = clearedAt;
    cleared._mergeMeta.years[2026].months[1] = clearedAt;

    for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
      for (const merged of [merge(cleared, live), merge(live, cleared)]) {
        const month = merged.years[2026].months[1];
        expect(month.manualEntries).toEqual({});
        expect(month.manualEntryItemIds).toEqual({ Rent: "item-rent" });
        expect(month.manualEntryMeta).toEqual({ Rent: { deletedAt: clearedAt } });
        expect(validateBudgetConfig(merged, { allowLegacy: false })).toEqual([]);
      }
    }
  });

  describe("Clear Month and a move from another month", () => {
    const at = (day) => `2026-06-0${day}T00:00:00.000Z`;
    const created = "2026-01-01T00:00:00.000Z";
    const month = (patch = {}) => ({
      transactions: [],
      transactionTombstones: {},
      manualEntries: {},
      manualEntryItemIds: {},
      manualEntryMeta: {},
      imports: [],
      importBatchTombstones: {},
      ...patch,
    });
    const state = (february, march) =>
      exactBudgetCfg({
        years: { 2026: { type: "dynamic", groups: [], months: { 2: february, 3: march } } },
      });
    const inFebruary = (updatedAt = created) => ({
      id: "moved",
      date: "2026-02-10",
      amount: -42.5,
      currency: "EUR",
      tag: null,
      tagItemId: null,
      created,
      updatedAt,
    });
    const inMarch = (updatedAt) => ({
      ...inFebruary(updatedAt),
      date: "2026-03-10",
      movedFromPeriod: "2026-02",
    });
    const own = { ...inFebruary(), id: "own", date: "2026-03-03" };
    const moved = (day, edited = day) =>
      state(
        month({ transactionTombstones: { moved: at(day) } }),
        month({ transactions: [own, inMarch(at(edited))] })
      );
    const clearedWithoutTheMove = (day) =>
      state(month({ transactions: [inFebruary()] }), month({ clearedAt: at(day) }));
    const february = (value) => value.years[2026].months[2];
    const march = (value) => value.years[2026].months[3];
    const mergeEachWay = (left, right) =>
      [mergeBudget, mergeBudgetDraftWithIncoming].flatMap((merge) =>
        [merge(left, right), merge(right, left)].flatMap((merged) => [
          merged,
          merge(merged, left),
          merge(right, merged),
          merge(merged, merged),
        ])
      );

    it.each([
      ["before", 2, 3],
      ["after", 3, 2],
    ])(
      "keeps a transaction that moved %s an unseen clear, until a clear that saw it",
      (_, moveDay, clearDay) => {
        for (const merged of mergeEachWay(moved(moveDay), clearedWithoutTheMove(clearDay))) {
          expect(february(merged).transactions).toEqual([]);
          expect(march(merged).transactions).toMatchObject([{ id: "moved", amount: -42.5 }]);
          expect(validateBudgetConfig(merged, { allowLegacy: false })).toEqual([]);
        }

        const received = mergeBudget(moved(moveDay), clearedWithoutTheMove(clearDay));
        const cleared = state(
          february(received),
          month({ ...march(received), transactions: [], clearedAt: at(4) })
        );
        for (const merged of mergeEachWay(cleared, moved(moveDay, 5))) {
          expect(february(merged).transactions).toEqual([]);
          expect(march(merged).transactions).toEqual([]);
        }
      }
    );

    it("keeps an imported transaction that returned after a clear when a stale edit of it wins", () => {
      const returned = state(
        month({
          transactions: [
            {
              ...inFebruary(at(3)),
              importBatchId: null,
              sourceImportBatchId: "batch",
              movedFromPeriod: "2026-03",
            },
          ],
          importBatchTombstones: { batch: at(2) },
          clearedAt: at(2),
        }),
        month({ transactionTombstones: { moved: at(3) } })
      );
      const staleEdit = state(
        month({
          transactions: [{ ...inFebruary(at(4)), importBatchId: "batch" }],
          imports: [{ id: "batch", importedAt: created }],
        }),
        month()
      );
      for (const merged of mergeEachWay(returned, staleEdit)) {
        expect(february(merged).transactions).toMatchObject([{ id: "moved", updatedAt: at(4) }]);
      }
    });

    it("judges a clear by the newest move into the month when a stale edit wins", () => {
      const roundTrip = moved(1, 3);
      roundTrip.years[2026].months[3].transactions[1].movedFromPeriod = "2026-04";
      roundTrip.years[2026].months[4] = month({ transactionTombstones: { moved: at(3) } });
      const cleared = state(
        month({ transactionTombstones: { moved: at(1) } }),
        month({ clearedAt: at(5) })
      );
      const staleEdit = moved(1, 4);
      for (const edited of [mergeBudget(roundTrip, staleEdit), mergeBudget(staleEdit, roundTrip)]) {
        for (const merged of mergeEachWay(edited, cleared)) {
          expect(march(merged).transactions).toMatchObject([{ id: "moved", updatedAt: at(4) }]);
        }
      }
    });

    it("keeps the move evidence when a stale edit in the source month loses", () => {
      const staleEdit = state(month({ transactions: [inFebruary(at(3))] }), month());
      for (const merged of mergeEachWay(moved(2, 4), staleEdit)) {
        expect(february(merged).transactions).toEqual([]);
        expect(february(merged).transactionTombstones).toEqual({ moved: at(2) });
        expect(march(merged).transactions).toHaveLength(2);
      }
    });
  });

  it("orders valid sub-millisecond static clocks consistently in browser and draft merges", () => {
    const groups = [
      {
        id: "group-expense",
        name: "Expenses",
        type: "expense",
        updatedAt: "2026-01-01T00:00:00.000Z",
        categories: [
          {
            id: "category-home",
            name: "Home",
            updatedAt: "2026-01-01T00:00:00.000Z",
            items: [
              {
                id: "item-rent",
                name: "Rent",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
        ],
      },
    ];
    const replica = (amount, updatedAt) =>
      exactBudgetCfg({
        years: {
          2026: {
            type: "static",
            groups: JSON.parse(JSON.stringify(groups)),
            schemaTombstones: {},
            values: { Rent: [amount, ...new Array(11).fill(0)] },
            valueItemIds: { Rent: "item-rent" },
            staticValueMeta: {
              Rent: [updatedAt, ...new Array(11).fill("2026-01-01T00:00:00.000Z")],
            },
          },
        },
        _mergeMeta: {
          topLevel: {},
          years: {
            2026: {
              __year: "2026-01-01T00:00:00.000Z",
              months: { 1: "2026-01-01T00:00:00.000Z" },
            },
          },
        },
      });
    const older = replica(-9, "2026-01-01T00:00:00.123400Z");
    const newer = replica(-1, "2026-01-01T00:00:00.123499Z");

    for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
      expect(merge(older, newer).years[2026].values.Rent[0]).toBe(-1);
      expect(merge(newer, older).years[2026].values.Rent[0]).toBe(-1);
    }
  });

  it("retains the current replica and surfaces a conflict before relabeling implicit amounts", async () => {
    const current = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: { 1: { transactions: [], manualEntries: { Salary: 100 } } },
        },
      },
    });
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(current))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const incoming = budgetCfg({ baseCurrency: "USD" });
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(incoming))
    );

    act(() => dispatchStorage("meridian:budget-catalog-preview", incoming));

    await waitFor(() => expect(result.current.persistenceIssue).toBe("conflict"));
    expect(result.current.cfg.baseCurrency).toBe("EUR");
    expect(result.current.cfg.years[2026].months[1].manualEntries.Salary).toBe(100);
    let saved;
    act(() => {
      saved = result.current.saveDraft();
    });
    expect(saved).toBe(false);
    expect(result.current.saveBlocker).toEqual({ kind: "currency" });
  });

  it("allows remote denomination changes when both replicas contain only zero implicit values", () => {
    const current = budgetCfg({
      years: {
        2026: {
          type: "static",
          groups: [],
          values: { Salary: [0, -0] },
        },
      },
    });
    const incoming = budgetCfg({ baseCurrency: "USD" });

    expect(hasBudgetRemoteBaseCurrencyConflict(current, incoming)).toBe(false);
    expect(mergeBudget(current, incoming).baseCurrency).toBe("USD");
  });

  it("keeps a failed local save visibly dirty and retries the same draft", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const originalSetItem = localStorage.setItem;
    vi.spyOn(console, "warn").mockImplementation(() => {});

    act(() => result.current.updateManualEntry(2026, 1, "Rent", -1000));
    localStorage.setItem = (key, value) => {
      if (key === "meridian:budget-catalog-preview") throw new Error("synthetic storage failure");
      return originalSetItem(key, value);
    };
    act(() => expect(result.current.saveDraft()).toBe(true));

    await waitFor(() => {
      expect(result.current.persistenceIssue).toBe("storage");
      expect(result.current.isDirty).toBe(true);
    });

    localStorage.setItem = originalSetItem;
    act(() => expect(result.current.saveDraft()).toBe(true));
    await waitFor(() => {
      expect(result.current.persistenceIssue).toBeNull();
      expect(result.current.isDirty).toBe(false);
    });
    expect(
      JSON.parse(localStorage.getItem("meridian:budget-catalog-preview")).years[2026].months[1]
    ).toMatchObject({
      manualEntries: { Rent: -1000 },
    });
  });

  it("does not replace a dirty local draft on remote storage events", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      result.current.updateManualEntry(2026, 1, "Rent", -1000);
    });
    act(() => {
      dispatchStorage(
        "meridian:budget-catalog-preview",
        budgetCfg({
          years: {
            2026: {
              type: "dynamic",
              groups: [],
              months: { 1: { transactions: [], manualEntries: { Rent: -500 } } },
            },
          },
        })
      );
    });

    await waitFor(() => {
      expect(result.current.cfg.years["2026"].months["1"].manualEntries.Rent).toBe(-1000);
      expect(result.current.isDirty).toBe(true);
    });
  });

  it("preserves a dirty canonical draft after key deletion until an identity-bound replacement", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => result.current.upd("decimals", 2));
    expect(result.current.isDirty).toBe(true);
    const draft = result.current.cfg;

    act(() => {
      localStorage.removeItem("meridian:budget-catalog-preview");
      const event = new window.Event("storage");
      Object.defineProperty(event, "key", { value: "meridian:budget-catalog-preview" });
      Object.defineProperty(event, "newValue", { value: null });
      window.dispatchEvent(event);
    });

    await waitFor(() => {
      expect(result.current.persistenceIssue).toBe("corrupt");
      expect(result.current.cfg).toEqual(draft);
      expect(result.current.isDirty).toBe(true);
    });
    act(() => result.current.saveDraft());
    expect(localStorage.getItem("meridian:budget-catalog-preview")).toBeNull();
    const replacement = canonicalBudgetFixture(exactBudgetCfg());
    seedCanonicalBudget(replacement);
    act(() =>
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: { key: "meridian:budget-catalog-preview", newValue: JSON.stringify(replacement) },
        })
      )
    );
    await waitFor(() => expect(result.current.persistenceIssue).toBeNull());
    expect(result.current.cfg.years).toEqual({});
    expect(result.current.isDirty).toBe(false);

    act(() => result.current.upd("decimals", 1));
    act(() => expect(result.current.saveDraft()).toBe(true));
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview")).years).toEqual({});
    });
  });

  it("rejects relationally invalid exact-v2 storage input before reconciliation", async () => {
    const clock = "2000-01-01T00:00:00.000Z";
    const valid = budgetCfg({
      schemaVersion: 2,
      fxRatesByDate: {},
      tagHealthWarnings: [],
      importRules: [],
      years: {
        2026: {
          type: "dynamic",
          groups: [
            {
              id: "group-expense",
              name: "Expenses",
              type: "expense",
              updatedAt: clock,
              categories: [
                {
                  id: "category-living",
                  name: "Living",
                  updatedAt: clock,
                  items: [
                    { id: "item-rent", name: "Rent", updatedAt: clock },
                    { id: "item-food", name: "Food", updatedAt: clock },
                  ],
                },
              ],
            },
          ],
          months: {
            1: {
              transactions: [
                {
                  id: "tx-local",
                  date: "2026-01-01",
                  amount: -100,
                  currency: "EUR",
                  tag: "Rent",
                  tagItemId: "item-rent",
                  updatedAt: clock,
                },
              ],
              manualEntries: {},
              manualEntryItemIds: {},
              manualEntryMeta: {},
            },
          },
        },
      },
    });
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(valid))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const invalid = JSON.parse(JSON.stringify(valid));
    invalid.years[2026].months[1].transactions = [
      {
        id: "tx-remote",
        date: "2026-01-02",
        amount: -250,
        currency: "EUR",
        tag: "Rent",
        tagItemId: "item-food",
        updatedAt: "2000-01-01T00:00:01.000Z",
      },
    ];

    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(invalid))
    );
    act(() => dispatchStorage("meridian:budget-catalog-preview", invalid));

    await waitFor(() => expect(result.current.persistenceIssue).toBe("corrupt"));
    expect(result.current.cfg.years[2026].months[1].transactions).toEqual(
      valid.years[2026].months[1].transactions
    );
    expect(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"))).toEqual(
      canonicalBudgetFixture(invalid)
    );
  });

  it("rejects an invalid authoritative replacement and accepts a versionless legacy one", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    await waitFor(() => expect(result.current.cfg.schemaVersion).toBe(2));
    const before = JSON.parse(JSON.stringify(result.current.cfg));
    const invalid = { ...before, schemaVersion: 999 };

    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(invalid))
    );
    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: { key: "meridian:budget-catalog-preview", newValue: JSON.stringify(invalid) },
        })
      );
    });
    await waitFor(() => expect(result.current.persistenceIssue).toBe("corrupt"));
    expect(result.current.cfg).toEqual(before);
    expect(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"))).toEqual(invalid);

    const legacy = canonicalBudgetFixture({
      baseCurrency: "USD",
      years: { 2027: { type: "dynamic", groups: [], months: {} } },
    });
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(legacy))
    );
    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: { key: "meridian:budget-catalog-preview", newValue: JSON.stringify(legacy) },
        })
      );
    });
    await waitFor(() => {
      expect(result.current.persistenceIssue).toBeNull();
      expect(result.current.cfg.schemaVersion).toBe(2);
      expect(result.current.cfg.baseCurrency).toBe("USD");
      expect(result.current.cfg.years[2027]).toBeDefined();
    });
  });

  it("preserves an explicitly empty exact-v2 flat FX cache across hydration and replacement", async () => {
    const exact = exactBudgetCfg({ fxRates: {} });
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(exact))
    );
    const { result } = renderHook(() => useBudgetConfig());

    await waitFor(() => expect(result.current.cfg.fxRates).toEqual({}));

    act(() => dispatchStorage("meridian:budget-catalog-preview", exact));
    await waitFor(() => expect(result.current.cfg.fxRates).toEqual({}));
    expect(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview")).fxRates).toEqual({});
  });

  it("rejects contradictory future FX provenance from native storage before hydration", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    await waitFor(() => expect(result.current.cfg.schemaVersion).toBe(2));
    const before = JSON.parse(JSON.stringify(result.current.cfg));
    const invalid = JSON.parse(JSON.stringify(before));
    invalid.fxRatesByDate = {
      "BRL/EUR": {
        "2099-01-02": {
          rate: 0.17,
          date: "2000-01-01",
          fetchedAt: "2000-01-01T10:00:00.000Z",
          provisional: false,
        },
      },
    };

    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(invalid))
    );
    act(() => dispatchStorage("meridian:budget-catalog-preview", invalid));

    await waitFor(() => expect(result.current.persistenceIssue).toBe("corrupt"));
    expect(result.current.cfg.fxRatesByDate).toEqual(before.fxRatesByDate);
    expect(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"))).toEqual(invalid);
  });

  it("orders mutually exclusive manual updates and deletions in both merge directions", () => {
    const replica = (amount, metadata) =>
      budgetCfg({
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              1: {
                transactions: [],
                manualEntries: amount === undefined ? {} : { Plan: amount },
                manualEntryMeta: { Plan: metadata },
              },
            },
          },
        },
      });
    const update = replica(100, { updatedAt: "2026-08-09T10:00:02.000Z" });
    const earlierDelete = replica(undefined, { deletedAt: "2026-08-09T10:00:01.000Z" });
    const equalDelete = replica(undefined, { deletedAt: "2026-08-09T10:00:02.000Z" });
    const laterDelete = replica(undefined, { deletedAt: "2026-08-09T10:00:03.000Z" });

    for (const merged of [mergeBudget(update, earlierDelete), mergeBudget(earlierDelete, update)]) {
      expect(merged.years[2026].months[1].manualEntries.Plan).toBe(100);
    }
    for (const merged of [
      mergeBudget(update, equalDelete),
      mergeBudget(equalDelete, update),
      mergeBudget(update, laterDelete),
      mergeBudget(laterDelete, update),
    ]) {
      expect(merged.years[2026].months[1].manualEntries.Plan).toBeUndefined();
    }
  });

  it("honors year tombstones from another tab", async () => {
    localStorage.setItem(
      "meridian:budget",
      JSON.stringify(
        budgetCfg({
          years: {
            2025: { type: "dynamic", groups: [], months: {} },
            2026: { type: "dynamic", groups: [], months: {} },
          },
        })
      )
    );
    const { result } = renderHook(() => usePersistedState("meridian:budget", budgetCfg()));

    act(() => {
      dispatchStorage(
        "meridian:budget",
        budgetCfg({
          years: { 2026: { type: "dynamic", groups: [], months: {} } },
          yearTombstones: { 2025: "2026-05-08T00:00:00.000Z" },
        })
      );
    });

    await waitFor(() => {
      expect(Object.keys(result.current[0].years)).toEqual(["2026"]);
    });
  });

  it("authors a newer year clock when recreating a saved tombstoned year", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-09T10:00:01.000Z"));
    try {
      localStorage.setItem(
        "meridian:budget-catalog-preview",
        JSON.stringify(
          canonicalBudgetFixture(
            exactBudgetCfg({
              years: {
                2025: { type: "dynamic", groups: [], schemaTombstones: {}, months: {} },
                2026: { type: "dynamic", groups: [], schemaTombstones: {}, months: {} },
              },
              _mergeMeta: {
                topLevel: {},
                years: {
                  2025: { __year: "2026-08-09T09:00:00.000Z", months: {} },
                  2026: { __year: "2026-08-09T09:00:00.000Z", months: {} },
                },
              },
            })
          )
        )
      );
      const { result } = renderHook(() => useBudgetConfig());

      act(() => result.current.deleteYear(2026));
      act(() => expect(result.current.saveDraft()).toBe(true));
      await act(async () => {});
      const deletedAt = result.current.cfg.yearTombstones[2026];
      expect(result.current.cfg.years[2026]).toBeUndefined();

      act(() => result.current.addYear(2026));
      const incarnationId = result.current.cfg.years[2026].incarnationId;
      expect(incarnationId).toEqual(expect.any(String));
      expect(result.current.cfg.years[2026].incarnationCreatedAt).toBe(
        result.current.cfg._mergeMeta.years[2026].__year
      );
      act(() =>
        result.current.libraryAddPlacement(2026, {
          kind: "group",
          customName: "Synthetic income",
          type: "income",
        })
      );
      expect(Date.parse(result.current.cfg._mergeMeta.years[2026].__year)).toBeGreaterThan(
        Date.parse(deletedAt)
      );
      act(() => expect(result.current.saveDraft()).toBe(true));
      await act(async () => {});

      expect(result.current.cfg.years[2026].groups[0].name).toBe("Synthetic income");
      expect(result.current.cfg.years[2026].incarnationId).toBe(incarnationId);
      expect(result.current.cfg.yearTombstones[2026]).toBeUndefined();
      expect(
        JSON.parse(localStorage.getItem("meridian:budget-catalog-preview")).years[2026]
      ).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("advances every authored record family beyond a hydrated fast-device clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-09T12:00:01.000Z"));
    try {
      const fastClock = "2026-08-09T12:04:00.000Z";
      localStorage.setItem(
        "meridian:budget-catalog-preview",
        JSON.stringify(
          canonicalBudgetFixture(
            exactBudgetCfg({
              years: {
                2025: {
                  type: "static",
                  groups: [
                    {
                      id: "group-static-expense",
                      name: "Static expenses",
                      type: "expense",
                      order: 0,
                      updatedAt: fastClock,
                      categories: [
                        {
                          id: "category-static-home",
                          name: "Home",
                          order: 0,
                          updatedAt: fastClock,
                          items: [
                            {
                              id: "item-static-rent",
                              name: "Rent",
                              order: 0,
                              updatedAt: fastClock,
                            },
                          ],
                        },
                      ],
                    },
                  ],
                  values: { Rent: new Array(12).fill(0) },
                  valueItemIds: { Rent: "item-static-rent" },
                  staticValueMeta: { Rent: new Array(12).fill(null) },
                  schemaTombstones: {},
                },
                2026: {
                  type: "dynamic",
                  groups: [
                    {
                      id: "group-income",
                      name: "Income",
                      type: "income",
                      order: 0,
                      updatedAt: fastClock,
                      categories: [
                        {
                          id: "category-work",
                          name: "Work",
                          order: 0,
                          updatedAt: fastClock,
                          items: [
                            {
                              id: "item-salary",
                              name: "Salary",
                              order: 0,
                              updatedAt: fastClock,
                            },
                          ],
                        },
                      ],
                    },
                  ],
                  schemaTombstones: {},
                  months: {
                    1: {
                      transactions: [
                        {
                          id: "tx-salary",
                          date: "2026-01-05",
                          amount: 100,
                          currency: "EUR",
                          tag: "Salary",
                          tagItemId: "item-salary",
                          updatedAt: fastClock,
                        },
                      ],
                      manualEntries: {},
                      manualEntryItemIds: {},
                      manualEntryMeta: {},
                      imports: [
                        {
                          id: "batch-synthetic",
                          hash: "synthetic:2026-01",
                          importedAt: fastClock,
                        },
                      ],
                      importBatchTombstones: {},
                      transactionTombstones: {},
                    },
                  },
                },
              },
              _mergeMeta: {
                topLevel: {},
                years: {
                  2025: { __year: fastClock, months: {} },
                  2026: { __year: fastClock, months: { 1: fastClock } },
                },
              },
            })
          )
        )
      );
      const { result } = renderHook(() => useBudgetConfig());
      let previous = fastClock;

      act(() =>
        result.current.renameGroup(
          2026,
          result.current.cfg.years[2026].groups[0].id,
          "Later income"
        )
      );
      expect(Date.parse(result.current.cfg.years[2026].groups[0].updatedAt)).toBeGreaterThan(
        Date.parse(previous)
      );
      previous = result.current.cfg.years[2026].groups[0].updatedAt;

      act(() => result.current.updateTransaction(2026, 1, "tx-salary", { amount: 125 }));
      expect(
        Date.parse(result.current.cfg.years[2026].months[1].transactions[0].updatedAt)
      ).toBeGreaterThan(Date.parse(previous));
      previous = result.current.cfg.years[2026].months[1].transactions[0].updatedAt;

      act(() => result.current.updateManualEntry(2026, 1, "Salary", 10));
      expect(
        Date.parse(result.current.cfg.years[2026].months[1].manualEntryMeta.Salary.updatedAt)
      ).toBeGreaterThan(Date.parse(previous));
      previous = result.current.cfg.years[2026].months[1].manualEntryMeta.Salary.updatedAt;

      act(() => result.current.removeImportBatch(2026, 1, "batch-synthetic"));
      expect(
        Date.parse(
          result.current.cfg.years[2026].months[1].importBatchTombstones["batch-synthetic"]
        )
      ).toBeGreaterThan(Date.parse(previous));
      previous = result.current.cfg.years[2026].months[1].importBatchTombstones["batch-synthetic"];

      act(() =>
        result.current.updateStaticValue(
          2025,
          result.current.cfg.years[2025].groups[0].categories[0].items[0].id,
          0,
          -50
        )
      );
      expect(Date.parse(result.current.cfg.years[2025].staticValueMeta.Rent[0])).toBeGreaterThan(
        Date.parse(previous)
      );
      previous = result.current.cfg.years[2025].staticValueMeta.Rent[0];

      act(() => result.current.deleteYear(2026));
      expect(Date.parse(result.current.cfg.yearTombstones[2026])).toBeGreaterThan(
        Date.parse(previous)
      );
      expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);

      act(() => expect(result.current.saveDraft()).toBe(true));
      const persisted = JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"));
      expect(validateBudgetConfig(persisted, { allowLegacy: false })).toEqual([]);
      expect(Date.parse(persisted.yearTombstones[2026])).toBeGreaterThan(Date.parse(previous));
      expect(persisted._mergeMeta.years[2026].__year).toBe(persisted.yearTombstones[2026]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fences every stale pre-deletion record behind the recreated year incarnation", () => {
    const recreated = exactBudgetCfg({
      years: {
        2026: {
          type: "dynamic",
          incarnationId: "incarnation-new",
          incarnationCreatedAt: "2026-08-09T10:00:00.000Z",
          groups: [
            {
              id: "group-new",
              name: "New plan",
              type: "expense",
              updatedAt: "2026-08-09T10:00:00.000Z",
              categories: [],
            },
          ],
          schemaTombstones: {},
          months: {
            1: {
              transactions: [],
              transactionTombstones: {},
              manualEntries: {},
              manualEntryItemIds: {},
              manualEntryMeta: {},
              imports: [],
              importBatchTombstones: {},
            },
          },
        },
      },
      _mergeMeta: {
        topLevel: {},
        years: { 2026: { __year: "2026-08-09T10:00:00.000Z", months: {} } },
      },
    });
    const stale = exactBudgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [
            {
              id: "group-deleted",
              name: "Deleted plan",
              type: "expense",
              updatedAt: "2026-08-09T10:05:00.000Z",
              categories: [],
            },
          ],
          schemaTombstones: {},
          months: {
            2: {
              transactions: [
                {
                  id: "tx-deleted",
                  date: "2026-02-01",
                  amount: -500,
                  currency: "EUR",
                  tag: null,
                  tagItemId: null,
                  updatedAt: "2026-08-09T10:05:00.000Z",
                },
              ],
              transactionTombstones: {},
              manualEntries: {},
              manualEntryItemIds: {},
              manualEntryMeta: {},
              imports: [],
              importBatchTombstones: {},
            },
          },
        },
      },
      _mergeMeta: {
        topLevel: {},
        years: { 2026: { __year: "2026-08-09T10:05:00.000Z", months: {} } },
      },
    });

    for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
      for (const [left, right] of [
        [recreated, stale],
        [stale, recreated],
      ]) {
        const merged = merge(left, right);
        expect(merged.years[2026].incarnationId).toBe("incarnation-new");
        expect(merged.years[2026].groups.map((group) => group.id)).toEqual(["group-new"]);
        expect(merged.years[2026].months[2]).toBeUndefined();
        expect(merged._mergeMeta.years[2026].__year).toBe("2026-08-09T10:00:00.000Z");
      }
    }

    const orphanedMeta = exactBudgetCfg({
      _mergeMeta: {
        topLevel: {},
        years: {
          2026: { __year: "2026-08-09T10:10:00.000Z", months: { 12: "2026-08-09T10:10:00.000Z" } },
        },
      },
    });
    for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
      for (const [left, right] of [
        [recreated, orphanedMeta],
        [orphanedMeta, recreated],
      ]) {
        const merged = merge(left, right);
        expect(merged.years[2026].incarnationId).toBe("incarnation-new");
        expect(merged._mergeMeta.years[2026]).toEqual({
          __year: "2026-08-09T10:00:00.000Z",
          months: {},
        });
      }
    }
  });

  it("selects one complete explicit static year incarnation deterministically", () => {
    const replica = (incarnationId, incarnationCreatedAt, suffix, value) =>
      exactBudgetCfg({
        years: {
          2026: {
            type: "static",
            incarnationId,
            incarnationCreatedAt,
            groups: [
              {
                id: `group-${suffix}`,
                name: `Group ${suffix}`,
                type: "expense",
                updatedAt: incarnationCreatedAt,
                categories: [
                  {
                    id: `category-${suffix}`,
                    name: `Category ${suffix}`,
                    updatedAt: incarnationCreatedAt,
                    items: [
                      {
                        id: `item-${suffix}`,
                        name: `Item ${suffix}`,
                        updatedAt: incarnationCreatedAt,
                      },
                    ],
                  },
                ],
              },
            ],
            schemaTombstones: {},
            values: { [`Item ${suffix}`]: [value, ...new Array(11).fill(0)] },
            valueItemIds: { [`Item ${suffix}`]: `item-${suffix}` },
            staticValueMeta: {
              [`Item ${suffix}`]: [incarnationCreatedAt, ...new Array(11).fill(null)],
            },
          },
        },
        _mergeMeta: {
          topLevel: {},
          years: { 2026: { __year: incarnationCreatedAt, months: {} } },
        },
      });
    const older = replica("incarnation-a", "2026-08-09T10:00:00.000Z", "old", -100);
    const newer = replica("incarnation-b", "2026-08-09T10:01:00.000Z", "new", -200);

    for (const merged of [mergeBudget(older, newer), mergeBudget(newer, older)]) {
      expect(merged.years[2026].incarnationId).toBe("incarnation-b");
      expect(merged.years[2026].groups.map((group) => group.id)).toEqual(["group-new"]);
      expect(merged.years[2026].values).toEqual({ "Item new": [-200, ...new Array(11).fill(0)] });
      expect(merged.years[2026].valueItemIds).toEqual({ "Item new": "item-new" });
      expect(merged.years[2026].staticValueMeta).toEqual({
        "Item new": ["2026-08-09T10:01:00.000Z", ...new Array(11).fill(null)],
      });
    }
  });

  it("keeps cross-type year merges valid and preserves the winning type container", () => {
    const clock = "2000-01-01T00:00:00.000Z";
    const groups = [
      {
        id: "group-income",
        name: "Income",
        type: "income",
        updatedAt: clock,
        categories: [
          {
            id: "category-work",
            name: "Work",
            updatedAt: clock,
            items: [{ id: "item-salary", name: "Salary", updatedAt: clock }],
          },
        ],
      },
    ];
    const replica = (type, schemaClock) =>
      exactBudgetCfg({
        years: {
          2026:
            type === "dynamic"
              ? {
                  type,
                  groups,
                  schemaTombstones: {},
                  months: {
                    1: {
                      transactions: [
                        {
                          id: "tx-salary",
                          date: "2026-01-01",
                          amount: 100,
                          currency: "EUR",
                          tag: "Salary",
                          tagItemId: "item-salary",
                          updatedAt: clock,
                        },
                      ],
                      transactionTombstones: {},
                      manualEntries: {},
                      manualEntryItemIds: {},
                      manualEntryMeta: {},
                      imports: [],
                      importBatchTombstones: {},
                    },
                  },
                }
              : {
                  type,
                  groups,
                  schemaTombstones: {},
                  values: { Salary: [100, ...new Array(11).fill(0)] },
                  valueItemIds: { Salary: "item-salary" },
                  staticValueMeta: { Salary: [clock, ...new Array(11).fill(null)] },
                },
        },
        _mergeMeta: {
          topLevel: {},
          years: { 2026: { __year: schemaClock, months: {} } },
        },
      });
    const olderStatic = replica("static", "2000-01-01T00:00:01.000Z");
    const newerDynamic = replica("dynamic", "2000-01-01T00:00:02.000Z");
    const newerStatic = replica("static", "2000-01-01T00:00:03.000Z");

    for (const source of [olderStatic, newerDynamic, newerStatic]) {
      expect(validateBudgetConfig(source, { allowLegacy: false })).toEqual([]);
    }
    for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
      for (const merged of [merge(olderStatic, newerDynamic), merge(newerDynamic, olderStatic)]) {
        expect(merged.years[2026].type).toBe("dynamic");
        expect(merged.years[2026].months[1].transactions[0].id).toBe("tx-salary");
        expect(merged.years[2026]).not.toHaveProperty("values");
        expect(validateBudgetConfig(merged, { allowLegacy: false })).toEqual([]);
      }
      for (const merged of [merge(newerStatic, newerDynamic), merge(newerDynamic, newerStatic)]) {
        expect(merged.years[2026].type).toBe("static");
        expect(merged.years[2026].values.Salary[0]).toBe(100);
        expect(merged.years[2026]).not.toHaveProperty("months");
        expect(validateBudgetConfig(merged, { allowLegacy: false })).toEqual([]);
      }
    }

    const equalStatic = replica("static", "2000-01-01T00:00:04.000Z");
    const equalDynamic = replica("dynamic", "2000-01-01T00:00:04.000Z");
    for (const merge of [mergeBudget, mergeBudgetDraftWithIncoming]) {
      const forward = merge(equalStatic, equalDynamic);
      const reverse = merge(equalDynamic, equalStatic);
      expect(forward.years[2026]).toEqual(reverse.years[2026]);
      expect(validateBudgetConfig(forward, { allowLegacy: false })).toEqual([]);
      expect(validateBudgetConfig(reverse, { allowLegacy: false })).toEqual([]);
    }
  });

  it("preserves a newer cross-type container through dirty JSON import and save", async () => {
    const clock = "2000-01-01T00:00:00.000Z";
    const groups = [
      {
        id: "group-income",
        name: "Income",
        type: "income",
        updatedAt: clock,
        categories: [
          {
            id: "category-work",
            name: "Work",
            updatedAt: clock,
            items: [{ id: "item-salary", name: "Salary", updatedAt: clock }],
          },
        ],
      },
    ];
    const olderStatic = exactBudgetCfg({
      years: {
        2026: {
          type: "static",
          groups,
          schemaTombstones: {},
          values: { Salary: [100, ...new Array(11).fill(0)] },
          valueItemIds: { Salary: "item-salary" },
          staticValueMeta: { Salary: [clock, ...new Array(11).fill(null)] },
        },
      },
      _mergeMeta: {
        topLevel: {},
        years: { 2026: { __year: "2000-01-01T00:00:01.000Z", months: {} } },
      },
    });
    const newerDynamic = exactBudgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups,
          schemaTombstones: {},
          months: {
            1: {
              transactions: [
                {
                  id: "tx-salary",
                  date: "2026-01-01",
                  amount: 100,
                  currency: "EUR",
                  tag: "Salary",
                  tagItemId: "item-salary",
                  updatedAt: clock,
                },
              ],
              transactionTombstones: {},
              manualEntries: {},
              manualEntryItemIds: {},
              manualEntryMeta: {},
              imports: [],
              importBatchTombstones: {},
            },
          },
        },
      },
      _mergeMeta: {
        topLevel: {},
        years: { 2026: { __year: "2000-01-01T00:00:02.000Z", months: {} } },
      },
    });
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(olderStatic))
    );
    const { result } = renderHook(() => useBudgetConfig());
    act(() => result.current.setCfg((prev) => ({ ...prev, decimals: 2 })));

    let imported;
    act(() => {
      imported = result.current.importJSON(JSON.stringify(newerDynamic), { mergeDirty: true });
    });
    expect(imported).toBe(true);
    expect(result.current.cfg.years[2026].type).toBe("dynamic");
    expect(result.current.cfg.years[2026].months[1].transactions[0].id).toBe("tx-salary");
    expect(result.current.cfg.decimals).toBe(2);

    let saved;
    act(() => {
      saved = result.current.saveDraft();
    });
    expect(saved).toBe(true);
    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"));
      expect(persisted.years[2026].type).toBe("dynamic");
      expect(persisted.years[2026].months[1].transactions[0].id).toBe("tx-salary");
    });
  });

  it("merges server imports into dirty drafts without overwriting local edits", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      result.current.updateManualEntry(2026, 1, "Rent", -1000);
    });
    act(() => {
      result.current.importJSON(
        JSON.stringify(
          budgetCfg({
            years: {
              2027: {
                type: "dynamic",
                groups: [],
                months: { 1: { transactions: [], manualEntries: { Remote: 1 } } },
              },
            },
          })
        ),
        { mergeDirty: true }
      );
    });

    await waitFor(() => {
      expect(result.current.cfg.years["2026"].months["1"].manualEntries.Rent).toBe(-1000);
      expect(result.current.cfg.years["2027"].months["1"].manualEntries.Remote).toBe(1);
    });
  });

  it("replaces a semantically clean draft on sequential JSON imports", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(exactBudgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      expect(result.current.importJSON(exactBudgetCfg({ decimals: 2 }), { mergeDirty: true })).toBe(
        true
      );
    });
    await waitFor(() => {
      expect(result.current.cfg.decimals).toBe(2);
      expect(result.current.isDirty).toBe(false);
      expect(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview")).decimals).toBe(2);
    });

    act(() => {
      expect(result.current.importJSON(exactBudgetCfg({ decimals: 1 }), { mergeDirty: true })).toBe(
        true
      );
    });
    await waitFor(() => {
      expect(result.current.cfg.decimals).toBe(1);
      expect(result.current.isDirty).toBe(false);
      expect(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview")).decimals).toBe(1);
    });
  });

  it("merges same-year remote month edits into a dirty local save", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      result.current.updateManualEntry(2026, 1, "Rent", -1000);
    });
    act(() => {
      dispatchStorage(
        "meridian:budget-catalog-preview",
        budgetCfg({
          years: {
            2026: {
              type: "dynamic",
              groups: [],
              months: { 2: { transactions: [], manualEntries: { Salary: 5000 } } },
            },
          },
          _mergeMeta: { years: { 2026: { months: { 2: "2026-05-10T10:00:00.000Z" } } } },
        })
      );
    });
    act(() => {
      result.current.saveDraft();
    });

    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"));
      expect(saved.years["2026"].months["1"].manualEntries.Rent).toBe(-1000);
      expect(saved.years["2026"].months["2"].manualEntries.Salary).toBe(5000);
    });
  });

  it("merges disjoint manual-entry keys inside the same month", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      result.current.updateManualEntry(2026, 1, "Rent", -1000);
    });
    act(() => {
      dispatchStorage(
        "meridian:budget-catalog-preview",
        budgetCfg({
          years: {
            2026: {
              type: "dynamic",
              groups: [],
              months: {
                1: {
                  transactions: [],
                  manualEntries: { Salary: 5000 },
                  manualEntryMeta: { Salary: { updatedAt: "2026-08-08T10:00:00.000Z" } },
                },
              },
            },
          },
          _mergeMeta: {
            years: { 2026: { months: { 1: "2026-08-08T10:00:00.000Z" } } },
          },
        })
      );
    });
    act(() => result.current.saveDraft());

    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"));
      expect(saved.years[2026].months[1].manualEntries).toEqual({ Rent: -1000, Salary: 5000 });
    });
  });

  it("reconciles conflicting transaction moves to one live period on storage merge", async () => {
    const moved = (month, date, updatedAt) =>
      budgetCfg({
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              1: {
                transactions: [],
                manualEntries: {},
                transactionTombstones: { shared: "2026-08-08T10:00:02.000Z" },
              },
              [month]: {
                transactions: [
                  {
                    id: "shared",
                    date,
                    amount: -10,
                    currency: "EUR",
                    tag: null,
                    movedFromPeriod: "2026-01",
                    updatedAt,
                  },
                ],
                manualEntries: {},
              },
            },
          },
        },
      });
    localStorage.setItem(
      "meridian:budget",
      JSON.stringify(moved(2, "2026-02-01", "2026-08-08T10:00:01.000Z"))
    );
    const { result } = renderHook(() => usePersistedState("meridian:budget", budgetCfg()));

    act(() => {
      dispatchStorage("meridian:budget", moved(3, "2026-03-01", "2026-08-08T10:00:02.000Z"));
    });

    await waitFor(() => {
      const live = Object.entries(result.current[0].years[2026].months).flatMap(
        ([month, monthData]) =>
          (monthData.transactions || [])
            .filter((tx) => tx.id === "shared")
            .map((tx) => [month, tx.date])
      );
      expect(live).toEqual([["3", "2026-03-01"]]);
    });
  });

  it("orders same-month transaction tombstones against the winning transaction write", () => {
    const live = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [
                {
                  id: "shared",
                  date: "2026-01-05",
                  amount: -12,
                  currency: "EUR",
                  tag: null,
                  updatedAt: "2026-08-08T10:00:03.000Z",
                },
              ],
              manualEntries: {},
            },
          },
        },
      },
      _mergeMeta: { years: { 2026: { months: { 1: "2026-08-08T10:00:03.000Z" } } } },
    });
    const deleted = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [],
              manualEntries: {},
              transactionTombstones: { shared: "2026-08-08T10:00:02.000Z" },
            },
          },
        },
      },
      _mergeMeta: { years: { 2026: { months: { 1: "2026-08-08T10:00:02.000Z" } } } },
    });

    for (const merged of [mergeBudget(live, deleted), mergeBudget(deleted, live)]) {
      expect(merged.years[2026].months[1].transactions.map((entry) => entry.id)).toEqual([
        "shared",
      ]);
      expect(merged.years[2026].months[1].transactionTombstones).toEqual({});
    }

    deleted.years[2026].months[1].transactionTombstones.shared = "2026-08-08T10:00:04.000Z";
    expect(mergeBudget(live, deleted).years[2026].months[1].transactions).toEqual([]);
  });

  it("does not let an unrelated month clock resurrect timestamp-absent records", () => {
    const deleted = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [],
              transactionTombstones: { shared: "2026-08-09T10:00:01.000Z" },
              manualEntries: {},
              manualEntryMeta: { Rent: { deletedAt: "2026-08-09T10:00:01.000Z" } },
            },
          },
        },
      },
      _mergeMeta: { years: { 2026: { months: { 1: "2026-08-09T10:00:01.000Z" } } } },
    });
    const stale = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [
                {
                  id: "shared",
                  date: "2026-01-05",
                  amount: -12,
                  currency: "EUR",
                  tag: null,
                },
              ],
              manualEntries: { Rent: -10, Other: -1 },
            },
          },
        },
      },
      _mergeMeta: { years: { 2026: { months: { 1: "2026-08-09T10:00:02.000Z" } } } },
    });

    for (const merged of [mergeBudget(deleted, stale), mergeBudget(stale, deleted)]) {
      const month = merged.years[2026].months[1];
      expect(month.transactions).toEqual([]);
      expect(month.manualEntries.Rent).toBeUndefined();
      expect(month.manualEntries.Other).toBe(-1);
    }
  });

  it("prunes deleted-year import hashes", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            imports: { appliedHashes: ["statement:2024-02", "statement:2026-02"] },
            years: {
              2024: {
                type: "dynamic",
                groups: [],
                months: {
                  2: {
                    transactions: [],
                    manualEntries: {},
                    imports: [{ id: "batch-2024", hash: "statement:2024-02", txCount: 1 }],
                  },
                },
              },
              2026: {
                type: "dynamic",
                groups: [],
                months: {
                  2: {
                    transactions: [],
                    manualEntries: {},
                    imports: [{ id: "batch-2026", hash: "statement:2026-02", txCount: 1 }],
                  },
                },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      result.current.deleteYear(2026);
    });
    expect(result.current.cfg.imports.appliedHashes).toEqual(["statement:2024-02"]);
  });

  it("does not resurrect cleared import hashes from a stale tab", async () => {
    localStorage.setItem(
      "meridian:budget",
      JSON.stringify(
        budgetCfg({
          imports: { appliedHashes: [] },
          years: {
            2026: {
              type: "dynamic",
              groups: [],
              months: {
                1: {
                  transactions: [],
                  manualEntries: {},
                  imports: [],
                  importBatchTombstones: { "batch-a": "2026-05-29T10:00:00.000Z" },
                  clearedAt: "2026-05-29T10:00:00.000Z",
                },
              },
            },
          },
          _mergeMeta: { years: { 2026: { months: { 1: "2026-05-29T10:00:00.000Z" } } } },
        })
      )
    );
    const { result } = renderHook(() => usePersistedState("meridian:budget", budgetCfg()));

    act(() => {
      dispatchStorage(
        "meridian:budget",
        budgetCfg({
          imports: { appliedHashes: ["hash-a:2026-01"] },
          years: {
            2026: {
              type: "dynamic",
              groups: [],
              months: {
                1: {
                  transactions: [
                    {
                      id: "tx-a",
                      date: "2026-01-05",
                      amount: -10,
                      currency: "EUR",
                      importBatchId: "batch-a",
                      created: "2026-05-29T09:59:00.000Z",
                    },
                  ],
                  manualEntries: {},
                  imports: [
                    {
                      id: "batch-a",
                      hash: "hash-a:2026-01",
                      importedAt: "2026-05-29T09:59:00.000Z",
                      txCount: 1,
                    },
                  ],
                },
              },
            },
          },
          _mergeMeta: { years: { 2026: { months: { 1: "2026-05-29T09:59:00.000Z" } } } },
        })
      );
    });

    await waitFor(() => {
      expect(result.current[0].years[2026].months[1].imports).toEqual([]);
      expect(result.current[0].imports.appliedHashes).toEqual([]);
    });
  });

  it("keeps old year tombstones in persisted merges", async () => {
    localStorage.setItem(
      "meridian:budget",
      JSON.stringify(
        budgetCfg({
          years: {
            2024: { type: "dynamic", groups: [], months: {} },
            2026: { type: "dynamic", groups: [], months: {} },
          },
        })
      )
    );
    const { result } = renderHook(() => usePersistedState("meridian:budget", budgetCfg()));

    act(() => {
      dispatchStorage(
        "meridian:budget",
        budgetCfg({
          imports: { appliedHashes: ["statement:2024-02"] },
          years: {},
          yearTombstones: { 2024: "2020-01-01T00:00:00.000Z" },
        })
      );
    });

    await waitFor(() => {
      expect(result.current[0].years["2024"]).toBeUndefined();
    });
  });

  it("falls back to the newest existing year when selectedYear becomes invalid", async () => {
    const setSelectedYear = vi.fn();
    render(
      <BudgetContent
        config={{
          cfg: budgetCfg({ years: { 2027: { type: "dynamic", groups: [], months: {} } } }),
          isDirty: false,
          saveDraft: vi.fn(),
          resetDraft: vi.fn(),
          sortedYears: [2027],
          addYear: vi.fn(),
          deleteYear: vi.fn(),
          getYearStats: () => null,
        }}
        selectedYear={2026}
        setSelectedYear={setSelectedYear}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(setSelectedYear).toHaveBeenCalledWith(2027);
    });
  });

  it("marks only Yearly active when a remembered Monthly view opens a static year", () => {
    render(
      <BudgetContent
        config={{
          cfg: budgetCfg({ years: { 2022: { type: "static", groups: [], values: {} } } }),
          isDirty: false,
          sortedYears: [2022],
          getYearStats: () => null,
          getYearFxIssues: () => [{ pair: "BRL/EUR", date: "2022-01-01", reason: "missing_rate" }],
        }}
        selectedYear={2022}
        setSelectedYear={vi.fn()}
        view="monthly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "Yearly", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "Monthly", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(screen.getByRole("button", { name: "Monthly", exact: true })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Overview", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("hides every yearly authority surface after dated FX acquisition fails", () => {
    const retryMissingFxRates = vi.fn();
    render(
      <BudgetContent
        config={{
          cfg: budgetCfg(),
          validationIssues: [],
          isDirty: false,
          saveDraft: vi.fn(),
          resetDraft: vi.fn(),
          sortedYears: [2026],
          addYear: vi.fn(),
          deleteYear: vi.fn(),
          getYearStats: vi.fn(() => ({ ytdSaldo: 1000 })),
          getYearFxIssues: () => [{ pair: "BRL/EUR", date: "2026-01-01", reason: "missing_rate" }],
          fxFetchFailures: { "BRL/EUR|2026-01-01": { attempts: 3 } },
          retryMissingFxRates,
        }}
        selectedYear={2026}
        setSelectedYear={vi.fn()}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    expect(screen.getByText("Yearly Budget totals unavailable")).toBeInTheDocument();
    expect(
      screen.getByText("Resolve the dated FX gaps to view authoritative yearly totals.")
    ).toBeInTheDocument();
    expect(screen.queryByText("YTD Balance")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry FX" }));
    expect(retryMissingFxRates).toHaveBeenCalledTimes(1);
  });

  it("discloses every untagged exclusion beside yearly authority and links affected months", () => {
    const setView = vi.fn();
    const setSelectedMonth = vi.fn();
    const cfg = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            2: {
              transactions: [
                {
                  id: "untagged-1",
                  date: "2026-02-05",
                  amount: -1000,
                  currency: "EUR",
                  tag: "Visible but unbound",
                  tagItemId: null,
                },
              ],
              manualEntries: {},
            },
          },
        },
      },
    });
    render(
      <BudgetContent
        config={{
          cfg,
          validationIssues: [],
          isDirty: false,
          saveDraft: vi.fn(),
          resetDraft: vi.fn(),
          sortedYears: [2026],
          addYear: vi.fn(),
          deleteYear: vi.fn(),
          getYearStats: () => computeBudgetYearStats(cfg.years[2026], cfg.fxRates, "EUR"),
          getYearFxIssues: () => [],
        }}
        selectedYear={2026}
        setSelectedYear={vi.fn()}
        view="yearly"
        setView={setView}
        selectedMonth={1}
        setSelectedMonth={setSelectedMonth}
      />
    );

    expect(screen.getByText("Yearly totals exclude untagged transactions")).toBeInTheDocument();
    expect(screen.getByText(/1 untagged transactions are excluded/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "February" }));
    expect(setSelectedMonth).toHaveBeenCalledWith(2);
    expect(setView).toHaveBeenCalledWith("monthly");
  });

  it("offers an explicit confirmation before clearing retained implicit values", () => {
    const clearOrphans = vi.fn(() => ({ cleared: true, count: 1 }));
    render(
      <BudgetContent
        config={{
          cfg: budgetCfg({ years: { 2026: { type: "static", groups: [], values: {} } } }),
          validationIssues: [],
          isDirty: false,
          saveDraft: vi.fn(),
          resetDraft: vi.fn(),
          sortedYears: [2026],
          addYear: vi.fn(),
          deleteYear: vi.fn(),
          getYearStats: () => null,
          getYearFxIssues: () => [],
          getOrphanedImplicitBaseAmounts: () => [
            { kind: "static", label: "Retained Rent", itemId: "deleted-rent" },
          ],
          clearOrphanedImplicitBaseAmounts: clearOrphans,
        }}
        selectedYear={2026}
        setSelectedYear={vi.fn()}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "CLEAR RETAINED VALUES" }));
    expect(screen.getByText("Permanently clear these retained values?")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(clearOrphans).toHaveBeenCalledWith(2026, {
      expectedYearIncarnation: "legacy",
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Retained values cleared. Save to persist this repair."
    );
  });
});

describe("Budget isDirty contract after save", () => {
  beforeEach(() => {
    installLocalStorage();
    seedCanonicalBudget(exactBudgetCfg());
  });

  it("keeps the causally newest top-level value when an unrelated dirty year is saved", () => {
    const local = budgetCfg({
      decimals: 0,
      availableTags: ["Local stale"],
      _mergeMeta: {
        topLevel: {
          decimals: "2026-08-30T10:00:00.000Z",
          availableTags: "2026-08-30T10:00:00.000Z",
        },
        years: {},
      },
    });
    const incoming = budgetCfg({
      decimals: 2,
      availableTags: ["Remote current"],
      _mergeMeta: {
        topLevel: {
          decimals: "2026-08-30T10:05:00.000Z",
          availableTags: "2026-08-30T10:05:00.000Z",
        },
        years: {},
      },
    });

    expect(mergeBudgetDraftWithIncoming(local, incoming)).toMatchObject({
      decimals: 2,
      availableTags: ["Remote current"],
    });
    expect(mergeBudgetDraftWithIncoming(incoming, local)).toMatchObject({
      decimals: 2,
      availableTags: ["Remote current"],
    });
  });

  it.each(["Essential", "__proto__", "constructor"])(
    "creates and persists the first structure tag from accepted v2 without a generation map: %s",
    async (tag) => {
      const raw = exactBudgetCfg();
      expect(validateBudgetConfig(raw, { allowLegacy: false })).toEqual([]);
      localStorage.setItem(
        "meridian:budget-catalog-preview",
        JSON.stringify(canonicalBudgetFixture(raw))
      );
      const { result, unmount } = renderHook(() => useBudgetConfig());
      expect(result.current.cfg).not.toHaveProperty("availableTagIds");
      expect(result.current.isDirty).toBe(false);

      act(() => result.current.addAvailableTag(tag));

      const generation = result.current.cfg.availableTagIds[tag];
      expect(generation).toMatch(/^[0-9a-f-]{36}$/);
      expect(Object.keys(result.current.cfg.availableTagIds)).toEqual([tag]);
      expect(result.current.cfg.availableTags).toEqual([tag]);
      expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
      expect(result.current.isDirty).toBe(true);
      expect(
        JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"))
      ).not.toHaveProperty("availableTagIds");

      act(() => expect(result.current.saveDraft()).toBe(true));
      await waitFor(() => expect(result.current.isDirty).toBe(false));
      const saved = JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"));
      expect(saved.availableTagIds[tag]).toBe(generation);
      expect(validateBudgetConfig(saved, { allowLegacy: false })).toEqual([]);
      unmount();
      const reloaded = renderHook(() => useBudgetConfig());
      expect(reloaded.result.current.cfg.availableTagIds[tag]).toBe(generation);
      expect(reloaded.result.current.cfg.availableTags).toEqual([tag]);
      expect(reloaded.result.current.isDirty).toBe(false);
    }
  );

  it("advances schema-node clocks for structure tag assignment and removal", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            availableTags: ["Essential"],
            years: {
              2026: {
                type: "dynamic",
                groups: [
                  {
                    id: "group-expense",
                    name: "Expense",
                    type: "expense",
                    categories: [
                      {
                        id: "category-home",
                        name: "Home",
                        items: [{ id: "item-rent", name: "Rent" }],
                      },
                    ],
                  },
                ],
                months: {},
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());
    const stale = JSON.parse(JSON.stringify(result.current.cfg));
    const oldClock = stale.years[2026].groups[0].updatedAt;

    act(() => result.current.setGroupTags(2026, "group-expense", ["Essential"]));
    act(() => result.current.setCategoryTags(2026, "category-home", ["Essential"]));
    act(() => result.current.setItemTags(2026, "item-rent", ["Essential"]));

    const assigned = JSON.parse(JSON.stringify(result.current.cfg));
    const assignedTagId = assigned.availableTagIds.Essential;
    expect(assignedTagId).toMatch(/^(?:legacy-structure-tag-|[0-9a-f-]{36}$)/);
    expect(assigned.years[2026].groups[0].tagRefs).toEqual({ Essential: assignedTagId });
    expect(assigned.years[2026].groups[0].categories[0].tagRefs).toEqual({
      Essential: assignedTagId,
    });
    expect(assigned.years[2026].groups[0].categories[0].items[0].tagRefs).toEqual({
      Essential: assignedTagId,
    });
    expect(Date.parse(assigned.years[2026].groups[0].updatedAt)).toBeGreaterThan(
      Date.parse(oldClock)
    );
    expect(assigned.years[2026].groups[0].categories[0].tags).toEqual(["Essential"]);
    expect(assigned.years[2026].groups[0].categories[0].items[0].tags).toEqual(["Essential"]);
    for (const merged of [mergeBudget(stale, assigned), mergeBudget(assigned, stale)]) {
      expect(merged.years[2026].groups[0].tags).toEqual(["Essential"]);
      expect(merged.years[2026].groups[0].categories[0].tags).toEqual(["Essential"]);
      expect(merged.years[2026].groups[0].categories[0].items[0].tags).toEqual(["Essential"]);
    }

    const assignedClock = assigned.years[2026].groups[0].updatedAt;
    act(() => result.current.removeAvailableTag("Essential"));
    expect(result.current.cfg.years[2026].groups[0].tags).toEqual([]);
    expect(result.current.cfg.years[2026].groups[0].categories[0].tags).toEqual([]);
    expect(result.current.cfg.years[2026].groups[0].categories[0].items[0].tags).toEqual([]);
    expect(result.current.cfg.availableTagIds).toEqual({});
    expect(result.current.cfg.years[2026].groups[0].tagRefs).toEqual({});
    expect(result.current.cfg.years[2026].groups[0].categories[0].tagRefs).toEqual({});
    expect(result.current.cfg.years[2026].groups[0].categories[0].items[0].tagRefs).toEqual({});
    expect(Date.parse(result.current.cfg.years[2026].groups[0].updatedAt)).toBeGreaterThan(
      Date.parse(assignedClock)
    );

    act(() => result.current.addAvailableTag("Essential"));
    const replacementTagId = result.current.cfg.availableTagIds.Essential;
    expect(replacementTagId).not.toBe(assignedTagId);
    act(() => result.current.setItemTags(2026, "item-rent", ["Essential"]));
    expect(result.current.cfg.years[2026].groups[0].categories[0].items[0].tagRefs).toEqual({
      Essential: replacementTagId,
    });
  });

  it("does not merge a deleted tag generation into a hidden structure assignment", () => {
    const replica = ({
      availableTags,
      availableTagIds,
      vocabularyClock,
      tags,
      tagRefs,
      nodeClock,
    }) =>
      exactBudgetCfg({
        availableTags,
        availableTagIds,
        _mergeMeta: { topLevel: { availableTags: vocabularyClock }, years: {} },
        years: {
          2026: {
            type: "dynamic",
            groups: [
              {
                id: "group-expense",
                name: "Expense",
                type: "expense",
                tags,
                tagRefs,
                tagsUpdatedAt: nodeClock,
                updatedAt: nodeClock,
                categories: [],
              },
            ],
            schemaTombstones: {},
            months: {},
          },
        },
      });
    const removed = replica({
      availableTags: [],
      availableTagIds: {},
      vocabularyClock: "2026-08-30T10:02:00.000Z",
      tags: [],
      tagRefs: {},
      nodeClock: "2026-08-30T10:02:00.000Z",
    });
    const staleAssignment = replica({
      availableTags: ["Essential"],
      availableTagIds: { Essential: "tag-essential-v1" },
      vocabularyClock: "2026-08-30T10:00:00.000Z",
      tags: ["Essential"],
      tagRefs: { Essential: "tag-essential-v1" },
      nodeClock: "2026-08-30T10:03:00.000Z",
    });

    const merged = [
      mergeBudget(removed, staleAssignment),
      mergeBudget(staleAssignment, removed),
      mergeBudgetDraftWithIncoming(removed, staleAssignment),
      mergeBudgetDraftWithIncoming(staleAssignment, removed),
    ];
    for (const config of merged) {
      expect(config.availableTags).toEqual([]);
      expect(config.availableTagIds).toEqual({});
      expect(config.years[2026].groups[0].tags).toEqual([]);
      expect(config.years[2026].groups[0].tagRefs).toEqual({});
    }
    expect(merged[0]).toEqual(merged[1]);
    expect(merged[2]).toEqual(merged[3]);
  });

  it("blocks base-currency changes while implicit-base amounts exist", async () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "dynamic",
                groups: [],
                months: { 1: { transactions: [], manualEntries: { Salary: 100 } } },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    await waitFor(() => expect(result.current.baseCurrencyLocked).toBe(true));
    act(() => result.current.upd("baseCurrency", "USD"));
    expect(result.current.cfg.baseCurrency).toBe("EUR");
  });

  it("detects a stale-writer base-currency conflict before semantic merge", () => {
    const eur = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: { 1: { transactions: [], manualEntries: { Salary: 100 } } },
        },
      },
    });
    const usd = budgetCfg({ baseCurrency: "USD" });

    expect(hasBudgetBaseCurrencyMergeConflict(eur, usd)).toBe(true);
    expect(hasBudgetBaseCurrencyMergeConflict(budgetCfg(), usd)).toBe(false);
    expect(
      hasBudgetBaseCurrencyMergeConflict(
        budgetCfg({
          years: {
            2026: {
              type: "static",
              groups: [],
              values: { Salary: [100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
            },
          },
        }),
        usd
      )
    ).toBe(true);
  });

  it("reports malformed local Budget data and blocks overwrite until explicit replacement", async () => {
    localStorage.setItem("meridian:budget-catalog-preview", '{"years":');
    const { result } = renderHook(() => useBudgetConfig());

    expect(result.current.persistenceIssue).toBe("corrupt");
    act(() => result.current.upd("baseCurrency", "USD"));
    expect(result.current.cfg.baseCurrency).toBe("USD");
    expect(localStorage.getItem("meridian:budget-catalog-preview")).toBe('{"years":');

    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: { key: "meridian:budget-catalog-preview", newValue: null },
        })
      );
    });
    expect(result.current.persistenceIssue).toBe("corrupt");
    expect(localStorage.getItem("meridian:budget-catalog-preview")).toBe('{"years":');
    const replacement = canonicalBudgetFixture(exactBudgetCfg({ decimals: 2 }));
    seedCanonicalBudget(replacement);
    act(() =>
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: { key: "meridian:budget-catalog-preview", newValue: JSON.stringify(replacement) },
        })
      )
    );
    await waitFor(() => expect(result.current.persistenceIssue).toBeNull());
    expect(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview"))).toEqual(
      replacement
    );
    expect(result.current.cfg.decimals).toBe(2);
    expect(result.current.isDirty).toBe(false);
  });

  it("treats a native cross-tab key deletion as an authoritative reset", async () => {
    const defaults = budgetCfg({ years: {} });
    localStorage.setItem("meridian:budget", JSON.stringify(budgetCfg()));
    const { result } = renderHook(() => usePersistedState("meridian:budget", defaults));
    expect(result.current[0].years[2026]).toBeDefined();

    act(() => {
      const event = new window.Event("storage");
      Object.defineProperty(event, "key", { value: "meridian:budget" });
      Object.defineProperty(event, "newValue", { value: null });
      window.dispatchEvent(event);
    });

    await waitFor(() => expect(result.current[0].years).toEqual({}));
    act(() => result.current[1]((current) => ({ ...current, baseCurrency: "USD" })));
    expect(JSON.parse(localStorage.getItem("meridian:budget"))).toMatchObject({
      baseCurrency: "USD",
      years: {},
    });
  });
});

describe("Budget year structure hygiene", () => {
  it("starts cloned years without copied tag assignments", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2025: {
                type: "dynamic",
                groups: [
                  {
                    name: "Income",
                    type: "income",
                    tags: ["legacy-group"],
                    categories: [
                      {
                        name: "Salary",
                        tags: ["legacy-category"],
                        items: [{ name: "Salary", tags: ["legacy-item"] }],
                      },
                    ],
                  },
                ],
                months: {},
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      result.current.addYear(2026);
    });

    const group = result.current.cfg.years["2026"].groups[0];
    expect(group.tags).toBeUndefined();
    expect(group.categories[0].tags).toBeUndefined();
    expect(group.categories[0].items[0].tags).toBeUndefined();
  });

  it("requires explicit group type and can repair a legacy unclassified group", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "dynamic",
                groups: [{ name: "Income", categories: [] }],
                months: {},
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    expect(result.current.validationIssues.map((entry) => entry.code)).toContain("group_type");
    act(() =>
      result.current.setGroupType(2026, result.current.cfg.years[2026].groups[0].id, "income")
    );
    expect(result.current.cfg.years[2026].groups[0].type).toBe("income");
    expect(result.current.validationIssues.map((entry) => entry.code)).not.toContain("group_type");
  });

  it("reinterprets static values when a group changes financial type", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "static",
                groups: [
                  {
                    id: "group-expense",
                    name: "Expenses",
                    type: "expense",
                    categories: [
                      {
                        id: "category-home",
                        name: "Home",
                        items: [{ id: "item-rent", name: "Rent" }],
                      },
                    ],
                  },
                ],
                values: { Rent: [-1000, ...new Array(11).fill(0)] },
                valueItemIds: { Rent: "item-rent" },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    const before = result.current.cfg;
    act(() =>
      result.current.setGroupType(2026, "group-expense", "income", {
        expectedYearIncarnation: "stale-year",
        expectedGroupType: "expense",
      })
    );
    expect(result.current.cfg).toBe(before);
    act(() =>
      result.current.setGroupType(2026, "group-expense", "income", {
        expectedYearIncarnation: budgetYearIncarnationIdentity(before.years[2026]),
        expectedGroupType: "unclassified",
      })
    );
    expect(result.current.cfg).toBe(before);

    act(() =>
      result.current.setGroupType(2026, "group-expense", "income", {
        expectedYearIncarnation: budgetYearIncarnationIdentity(before.years[2026]),
        expectedGroupType: "expense",
      })
    );

    expect(result.current.cfg.years[2026].values.Rent[0]).toBe(1000);
    expect(result.current.cfg.years[2026].staticValueMeta.Rent[0]).toMatch(/^\d{4}-/);
  });

  it("requires explicit financial reclassification before moving static rows across types", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "static",
                groups: [
                  {
                    id: "group-expense",
                    name: "Expenses",
                    type: "expense",
                    categories: [
                      {
                        id: "category-home",
                        name: "Home",
                        items: [
                          { id: "item-rent", name: "Rent" },
                          { id: "item-food", name: "Food" },
                        ],
                      },
                    ],
                  },
                  {
                    id: "group-income",
                    name: "Income",
                    type: "income",
                    categories: [{ id: "category-work", name: "Work", items: [] }],
                  },
                ],
                values: {
                  Rent: [-1000, ...new Array(11).fill(0)],
                  Food: [-100, ...new Array(11).fill(0)],
                },
                valueItemIds: { Rent: "item-rent", Food: "item-food" },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    const before = result.current.cfg;
    act(() => result.current.moveItem(2026, "item-food", "category-work"));
    act(() => result.current.moveCategory(2026, "category-home", "group-income"));
    expect(result.current.cfg).toEqual(before);
    expect(result.current.cfg.years[2026].values.Food[0]).toBe(-100);
    expect(result.current.cfg.years[2026].values.Rent[0]).toBe(-1000);

    act(() => result.current.setGroupType(2026, "group-expense", "income"));
    expect(result.current.cfg.years[2026].values.Food[0]).toBe(100);
    expect(result.current.cfg.years[2026].values.Rent[0]).toBe(1000);
    act(() => result.current.moveItem(2026, "item-food", "category-work"));
    act(() => result.current.moveCategory(2026, "category-home", "group-income"));
    expect(result.current.cfg.years[2026].groups[1].categories).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "category-work",
          items: expect.arrayContaining([expect.objectContaining({ id: "item-food" })]),
        }),
        expect.objectContaining({
          id: "category-home",
          items: expect.arrayContaining([expect.objectContaining({ id: "item-rent" })]),
        }),
      ])
    );
    expect(result.current.cfg.years[2026].values).toEqual({
      Rent: [1000, ...new Array(11).fill(0)],
      Food: [100, ...new Array(11).fill(0)],
    });
  });

  it("preserves signed dynamic entries when schema nodes move across types", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "dynamic",
                groups: [
                  {
                    id: "group-expense",
                    name: "Expenses",
                    type: "expense",
                    categories: [
                      {
                        id: "category-home",
                        name: "Home",
                        items: [{ id: "item-rent", name: "Rent" }],
                      },
                    ],
                  },
                  {
                    id: "group-income",
                    name: "Income",
                    type: "income",
                    categories: [{ id: "category-work", name: "Work", items: [] }],
                  },
                ],
                months: {
                  1: {
                    transactions: [
                      {
                        id: "tx-rent",
                        date: "2026-01-01",
                        amount: -100,
                        currency: "EUR",
                        tag: "Rent",
                        tagItemId: "item-rent",
                      },
                    ],
                    manualEntries: { Rent: -20 },
                    manualEntryItemIds: { Rent: "item-rent" },
                  },
                },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    const before = result.current.cfg;
    act(() => result.current.moveItem(2026, "item-rent", "category-work"));
    expect(result.current.cfg).toEqual(before);
    act(() => result.current.setGroupType(2026, "group-expense", "income"));
    act(() => result.current.moveItem(2026, "item-rent", "category-work"));
    expect(result.current.cfg.years[2026].groups[1].categories[0].items).toContainEqual(
      expect.objectContaining({ id: "item-rent" })
    );

    const month = result.current.cfg.years[2026].months[1];
    expect(month.transactions[0].amount).toBe(-100);
    expect(month.manualEntries.Rent).toBe(-20);
  });

  it("does not create a group until a supported financial type is explicit", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => result.current.libraryAddPlacement(2026, { kind: "group", customName: "Untyped" }));
    expect(result.current.cfg.years[2026].groups).toEqual([]);
    act(() =>
      result.current.libraryAddPlacement(2026, {
        kind: "group",
        customName: "Salary",
        type: "income",
      })
    );
    expect(result.current.cfg.years[2026].groups[0]).toMatchObject({
      name: "Salary",
      type: "income",
    });
  });

  it("rejects structurally invalid JSON imports without changing the draft", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    let imported;

    act(() => {
      imported = result.current.importJSON({
        baseCurrency: "USD",
        years: {
          2026: {
            type: "dynamic",
            groups: [{ name: "Untyped", categories: [] }],
            months: {},
          },
        },
      });
    });

    expect(imported).toBe(false);
    expect(result.current.cfg.baseCurrency).toBe("EUR");
    expect(result.current.cfg.years[2026].groups).toEqual([]);
  });

  it("rejects an exact-v2 opposite financial container without changing the draft", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const before = JSON.parse(JSON.stringify(result.current.cfg));
    const incoming = JSON.parse(JSON.stringify(before));
    incoming.years[2026].values = { Dormant: [100, ...new Array(11).fill(0)] };
    incoming.years[2026].valueItemIds = { Dormant: null };
    incoming.years[2026].staticValueMeta = {
      Dormant: ["2000-01-01T00:00:00.000Z", ...new Array(11).fill(null)],
    };
    let imported;

    act(() => {
      imported = result.current.importJSON(incoming);
    });

    expect(imported).toBe(false);
    expect(result.current.cfg).toEqual(before);
    expect(result.current.cfg.years[2026]).not.toHaveProperty("values");
  });

  it.each(["null", "0", "[{}]"])(
    "rejects non-object JSON root %s without replacing persisted Budget state",
    (json) => {
      localStorage.setItem(
        "meridian:budget-catalog-preview",
        JSON.stringify(canonicalBudgetFixture(budgetCfg()))
      );
      const { result } = renderHook(() => useBudgetConfig());
      const beforeDraft = JSON.parse(JSON.stringify(result.current.cfg));
      const beforePersisted = localStorage.getItem("meridian:budget-catalog-preview");
      let imported;

      act(() => {
        imported = result.current.importJSON(json);
      });

      expect(imported).toBe(false);
      expect(result.current.cfg).toEqual(beforeDraft);
      expect(localStorage.getItem("meridian:budget-catalog-preview")).toBe(beforePersisted);
    }
  );

  it("rejects legacy static JSON that would require inventing financial cells", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const legacy = {
      baseCurrency: "EUR",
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
          values: { Salary: [5000] },
        },
      },
    };
    let imported;

    act(() => {
      imported = result.current.importJSON(legacy);
    });

    expect(imported).toBe(false);
    expect(result.current.cfg.years[2026].groups).toEqual([]);
  });

  it("rejects exact-v2 metadata aliases before they can replace a live imported value", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const incoming = exactBudgetCfg({
      years: {
        2026: {
          type: "static",
          groups: [
            {
              id: "group-income",
              name: "Income",
              type: "income",
              updatedAt: "2000-01-01T00:00:00.000Z",
              categories: [
                {
                  id: "category-work",
                  name: "Work",
                  updatedAt: "2000-01-01T00:00:00.000Z",
                  items: [
                    {
                      id: "item-salary",
                      name: "Salary",
                      updatedAt: "2000-01-01T00:00:00.000Z",
                    },
                  ],
                },
              ],
            },
          ],
          values: { Salary: [5000, ...new Array(11).fill(0)] },
          valueItemIds: { Salary: "item-salary", "Former Salary": "item-salary" },
          staticValueMeta: {
            Salary: ["2000-01-01T00:00:00.000Z", ...new Array(11).fill(null)],
            "Former Salary": ["2000-01-01T00:00:01.000Z", ...new Array(11).fill(null)],
          },
        },
      },
    });
    let imported;

    act(() => {
      imported = result.current.importJSON(incoming);
    });

    expect(imported).toBe(false);
    expect(result.current.cfg.years[2026].groups).toEqual([]);
  });

  it("rejects v2 JSON with supplied duplicate IDs before migration or merge", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    let imported;

    act(() => {
      imported = result.current.importJSON({
        schemaVersion: 2,
        baseCurrency: "EUR",
        years: {
          2026: {
            type: "dynamic",
            groups: [
              { id: "same", name: "Income", type: "income", categories: [] },
              { id: "same", name: "Expense", type: "expense", categories: [] },
            ],
            months: {},
          },
        },
      });
    });

    expect(imported).toBe(false);
    expect(result.current.cfg.years[2026].groups).toEqual([]);
  });

  it("rejects a non-ISO imported record clock before it can enter the sync outbox", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const incoming = JSON.parse(JSON.stringify(result.current.cfg));
    incoming.years[2026].months[1] = {
      transactions: [
        {
          id: "foreign-clock",
          date: "2026-01-05",
          amount: -10,
          currency: "EUR",
          tag: null,
          tagItemId: null,
          created: "Jan 1 2026",
        },
      ],
      manualEntries: {},
      manualEntryItemIds: {},
      manualEntryMeta: {},
      imports: [],
      importBatchTombstones: {},
      transactionTombstones: {},
    };
    let imported;

    act(() => {
      imported = result.current.importJSON(incoming);
    });

    expect(imported).toBe(false);
    expect(result.current.cfg.years[2026].months[1]).toBeUndefined();
  });

  it("rejects an incomplete declared-v2 financial reference before import replacement", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    const incoming = JSON.parse(JSON.stringify(result.current.cfg));
    incoming.years[2026] = {
      type: "dynamic",
      groups: [
        {
          id: "group-income",
          name: "Income",
          type: "income",
          updatedAt: "2026-08-09T10:00:00.000Z",
          categories: [
            {
              id: "category-work",
              name: "Work",
              updatedAt: "2026-08-09T10:00:00.000Z",
              items: [
                {
                  id: "item-salary",
                  name: "Salary",
                  updatedAt: "2026-08-09T10:00:00.000Z",
                },
              ],
            },
          ],
        },
      ],
      schemaTombstones: {},
      months: {
        1: {
          transactions: [
            {
              id: "tx-missing-reference",
              date: "2026-01-05",
              amount: 100,
              currency: "EUR",
              tag: "Salary",
              updatedAt: "2026-08-09T10:00:00.000Z",
            },
          ],
          manualEntries: {},
          manualEntryItemIds: {},
          manualEntryMeta: {},
          imports: [],
          importBatchTombstones: {},
          transactionTombstones: {},
        },
      },
    };
    let imported;

    act(() => {
      imported = result.current.importJSON(incoming);
    });

    expect(imported).toBe(false);
    expect(result.current.cfg.years[2026].months[1]).toBeUndefined();
  });

  it("imports versionless legacy JSON before defaults can erase migration provenance", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(canonicalBudgetFixture(budgetCfg()))
    );
    const { result } = renderHook(() => useBudgetConfig());
    let imported;

    act(() => {
      imported = result.current.importJSON({
        baseCurrency: "USD",
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              1: {
                transactions: [{ date: "2026-01-05", amount: -10, tag: null }],
                manualEntries: {},
              },
            },
          },
        },
      });
    });

    expect(imported).toBe(true);
    const transaction = result.current.cfg.years[2026].months[1].transactions[0];
    expect(transaction.id).toMatch(/^legacy-transaction-/);
    expect(transaction.currency).toBe("USD");
    expect(result.current.cfg.schemaVersion).toBe(2);
  });

  it("renames repeated display labels independently without rewriting financial aliases", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "dynamic",
                groups: [
                  {
                    id: "group-expenses",
                    name: "Expenses",
                    type: "expense",
                    categories: [
                      {
                        id: "category-living",
                        name: "Living",
                        items: [
                          { id: "item-rent", name: "Rent" },
                          { id: "item-food", name: "Food" },
                        ],
                      },
                    ],
                  },
                ],
                months: {
                  1: {
                    transactions: [
                      {
                        id: "tx-rent",
                        date: "2026-01-01",
                        amount: -10,
                        currency: "EUR",
                        tag: "Rent",
                        tagItemId: "item-rent",
                        updatedAt: "2000-01-01T00:00:00.000Z",
                      },
                    ],
                    manualEntries: { Rent: -20 },
                    manualEntryItemIds: { Rent: "item-rent" },
                    manualEntryMeta: { Rent: { updatedAt: "2000-01-01T00:00:00.000Z" } },
                  },
                },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    const originalTransactionClock =
      result.current.cfg.years[2026].months[1].transactions[0].updatedAt;
    const originalManualClock =
      result.current.cfg.years[2026].months[1].manualEntryMeta.Rent.updatedAt;

    act(() => result.current.renameItem(2026, "item-rent", "Housing"));
    const year = result.current.cfg.years[2026];
    expect(year.groups[0].categories[0].items[0].localizedNames.en).toBe("Housing");
    expect(year.groups[0].categories[0].items[0].name).toBe("Rent");
    expect(year.months[1].transactions[0].tag).toBe("Rent");
    expect(year.months[1].transactions[0].updatedAt).toBe(originalTransactionClock);
    expect(year.months[1].manualEntries).toEqual({ Rent: -20 });
    expect(year.months[1].manualEntryMeta.Rent.updatedAt).toBe(originalManualClock);
    act(() => result.current.renameItem(2026, "item-food", "Housing"));
    expect(result.current.cfg.years[2026].groups[0].categories[0].items[1].name).toBe("Food");
    expect(result.current.cfg.years[2026].groups[0].categories[0].items[1].localizedNames.en).toBe(
      "Housing"
    );
    expect(result.current.cfg.years[2026].months).toEqual(year.months);
  });

  it("renames static labels without claiming a new financial write clock", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "static",
                groups: [
                  {
                    id: "group-expense",
                    name: "Expenses",
                    type: "expense",
                    categories: [
                      {
                        id: "category-home",
                        name: "Home",
                        items: [{ id: "item-rent", name: "Rent" }],
                      },
                    ],
                  },
                ],
                values: { Rent: [-1000, ...new Array(11).fill(0)] },
              },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());
    const originalClock = result.current.cfg.years[2026].staticValueMeta.Rent[0];

    act(() => result.current.renameItem(2026, "item-rent", "Housing"));

    const year = result.current.cfg.years[2026];
    expect(year.groups[0].categories[0].items[0].localizedNames.en).toBe("Housing");
    expect(year.values.Rent[0]).toBe(-1000);
    expect(year.values.Housing).toBeUndefined();
    expect(year.staticValueMeta.Rent[0]).toBe(originalClock);
  });

  it("moves a dated transaction across existing periods and rejects a missing target year", () => {
    localStorage.setItem(
      "meridian:budget-catalog-preview",
      JSON.stringify(
        canonicalBudgetFixture(
          budgetCfg({
            years: {
              2026: {
                type: "dynamic",
                groups: [],
                months: {
                  1: {
                    transactions: [
                      {
                        id: "tx-move",
                        date: "2026-01-15",
                        amount: -10,
                        currency: "EUR",
                        importBatchId: "batch-a",
                      },
                    ],
                    manualEntries: {},
                  },
                },
              },
              2027: { type: "dynamic", groups: [], months: {} },
            },
          })
        )
      )
    );
    const { result } = renderHook(() => useBudgetConfig());

    let moved;
    act(() => {
      moved = result.current.updateTransaction(2026, 1, "tx-move", { date: "2026-02-01" });
    });
    expect(moved).toMatchObject({ updated: true, moved: true, year: 2026, month: 2 });
    expect(result.current.cfg.years[2026].months[1].transactions).toEqual([]);
    expect(result.current.cfg.years[2026].months[1].transactionTombstones["tx-move"]).toBeTruthy();
    expect(result.current.cfg.years[2026].months[2].transactions[0]).toMatchObject({
      id: "tx-move",
      date: "2026-02-01",
      importBatchId: null,
      sourceImportBatchId: "batch-a",
    });

    expect(result.current.updateTransaction(2026, 2, "tx-move", { date: "2028-01-01" })).toEqual({
      updated: false,
      reason: "missing_target_period",
    });
  });

  it("moves an older transaction into a cleared month and keeps it until the next clear", () => {
    const movable = (id, created) => ({
      id,
      date: "2026-02-10",
      amount: -10,
      currency: "EUR",
      created,
      updatedAt: created,
    });
    seedCanonicalBudget(
      budgetCfg({
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              2: {
                transactions: [
                  movable("into-saved-clear", "2026-01-02T00:00:00.000Z"),
                  movable("into-draft-clear", "2026-01-02T00:00:00.000Z"),
                ],
                manualEntries: {},
              },
              3: {
                transactions: [],
                manualEntries: {},
                clearedAt: "2026-01-10T00:00:00.000Z",
              },
              4: { transactions: [], manualEntries: {} },
            },
          },
        },
      })
    );
    const first = renderHook(() => useBudgetConfig());

    act(() => first.result.current.clearMonth(2026, 4));
    act(() => {
      first.result.current.updateTransaction(2026, 2, "into-draft-clear", { date: "2026-04-10" });
      first.result.current.updateTransaction(2026, 2, "into-saved-clear", { date: "2026-03-10" });
    });
    act(() => expect(first.result.current.saveDraft()).toBe(true));
    first.unmount();
    const { result } = renderHook(() => useBudgetConfig());

    const months = () => result.current.cfg.years[2026].months;
    expect(months()[2].transactions).toEqual([]);
    expect(months()[3].transactions).toMatchObject([{ id: "into-saved-clear" }]);
    expect(months()[4].transactions).toMatchObject([{ id: "into-draft-clear" }]);

    act(() => result.current.clearMonth(2026, 3));
    act(() => expect(result.current.saveDraft()).toBe(true));
    expect(months()[3].transactions).toEqual([]);
    expect(months()[4].transactions).toHaveLength(1);
  });
});
