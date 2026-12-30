import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import usePersistedState from "../hooks/usePersistedState";
import { mergeBudget } from "../features/budget/persistedMerge";
import {
  makeImportFingerprint,
  matchImportedTransactionsDetailed,
} from "../features/budget/importHash";
import {
  applyBudgetMountMigration,
  getAllBudgetTransactions,
  mergeBudgetDraftWithIncoming,
  reconcileBudgetAppliedHashes,
  stripBudgetMergeHousekeeping,
} from "../features/budget/useBudgetConfig";
import { PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import {
  seedCanonicalBudget,
  useCanonicalBudgetFixture as useBudgetConfig,
} from "./helpers/budgetHookFixture";
import { findImportRuleMatch } from "../features/budget/importRules";
import { budgetYearIncarnationIdentity, validateBudgetConfig } from "../features/budget/schema";
import { applyBudgetTransactionReview } from "../features/budget/importAdjustments";
import { legacySplitTransaction } from "../../tests/fixtures/budgetLegacySplit";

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

function dispatchStorage(key, value) {
  const event = new window.Event("storage");
  Object.defineProperty(event, "key", { value: key });
  Object.defineProperty(event, "newValue", { value: JSON.stringify(value) });
  window.dispatchEvent(event);
}

function budgetCfg(patch = {}) {
  const tagNames = ["Books", "Coffee", "Dining", "Groceries", "New tag", "Old tag", "Salary"];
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
        groups: [
          {
            name: "Expenses",
            type: "expense",
            categories: [
              {
                name: "Imported tags",
                items: tagNames.map((name) => ({ name })),
              },
            ],
          },
        ],
        months: {},
      },
    },
    ...patch,
  };
}

function tx(id, patch = {}) {
  const base = {
    id,
    date: "2026-01-05",
    bank: "DKB",
    payee: "Cafe  Central",
    description: "Card payment",
    amount: -10,
    currency: "EUR",
    tag: null,
    note: "",
  };
  return { ...base, ...patch, importFingerprint: makeImportFingerprint({ ...base, ...patch }) };
}

beforeEach(() => {
  installLocalStorage();
});

describe("Budget import provenance schema", () => {
  it.each([
    ["persisted", mergeBudget, false],
    ["draft", mergeBudgetDraftWithIncoming, false],
    ["persisted moved", mergeBudget, true],
    ["draft moved", mergeBudgetDraftWithIncoming, true],
  ])("keeps competing legacy source snapshots associative in %s sync", (_name, merge, moved) => {
    const a = applyBudgetTransactionReview(
      tx("source-conflict", { amount: -100, updatedAt: "2026-01-02T00:00:00.000Z" }),
      { amount: -80 }
    );
    const b = applyBudgetTransactionReview(
      tx("source-conflict", { amount: -120, updatedAt: "2026-01-04T00:00:00.000Z" }),
      { amount: -70 }
    );
    const c = tx("source-conflict", { amount: -90, updatedAt: "2026-01-05T00:00:00.000Z" });
    delete c.importFingerprint;
    if (moved) Object.assign(c, { date: "2026-02-05", movedFromPeriod: "2026-01" });
    const config = (record) => {
      const value = applyBudgetMountMigration(budgetCfg());
      value.years[2026].months[1] = {
        transactions: [{ ...record, tagItemId: null }],
        transactionTombstones: {},
        imports: [],
        importBatchTombstones: {},
        manualEntries: {},
        manualEntryMeta: {},
        manualEntryItemIds: {},
      };
      if (record === c && moved) {
        value.years[2026].months[2] = value.years[2026].months[1];
        value.years[2026].months[1] = {
          transactions: [],
          transactionTombstones: { [c.id]: c.updatedAt },
          imports: [],
          importBatchTombstones: {},
          manualEntries: {},
          manualEntryMeta: {},
          manualEntryItemIds: {},
        };
      }
      expect(validateBudgetConfig(value)).toEqual([]);
      return value;
    };
    const inputs = [a, b, c].map(config);
    let canonical;
    for (const [i, j, k] of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      const result = merge(merge(inputs[i], inputs[j]), inputs[k]);
      expect(result).toEqual(merge(inputs[i], merge(inputs[j], inputs[k])));
      canonical ||= result;
      expect(result).toEqual(canonical);
      const rows = result.years[2026].months[moved ? 2 : 1].transactions;
      expect(rows[0].amount).toBe(-90);
      for (const amount of [-100, -120])
        expect(
          matchImportedTransactionsDetailed([tx("incoming", { amount })], rows)[0].candidates
        ).toHaveLength(1);
      for (const replay of inputs) expect(merge(result, replay)).toEqual(result);
      expect(validateBudgetConfig(result)).toEqual([]);
    }
  });
  it.each([
    ["persisted", mergeBudget],
    ["draft", mergeBudgetDraftWithIncoming],
  ])("keeps three-way share intent associative in %s sync", (_name, merge) => {
    const a = legacySplitTransaction(tx("shared", { amount: -100 }));
    const b = { ...a, amount: -70, updatedAt: "2026-01-07T00:00:00.000Z" };
    const c = { ...b, amount: -60, updatedAt: "2026-01-08T00:00:00.000Z" };
    for (const record of [b, c]) {
      delete record.householdShare;
      delete record.householdShareIntent;
      delete record.importSource;
    }
    const config = (record) => {
      const value = applyBudgetMountMigration(budgetCfg());
      value.years[2026].months[1] = {
        transactions: [{ ...record, tagItemId: null }],
        manualEntries: {},
        manualEntryMeta: {},
        manualEntryItemIds: {},
        imports: [],
      };
      return value;
    };
    const get = (value) => value.years[2026].months[1].transactions[0];
    for (const order of [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ]) {
      const [left, middle, right] = order.map(config);
      const one = merge(merge(left, middle), right);
      const two = merge(left, merge(middle, right));
      expect(get(one)).toEqual(get(two));
      expect(get(one)).toMatchObject({
        amount: -60,
        householdShare: { numerator: 3, denominator: 5 },
        householdShareIntent: { updatedAt: a.updatedAt },
      });
      for (const replay of [a, b, c]) expect(get(merge(one, config(replay)))).toEqual(get(one));
    }
    const dormant = get(merge(config(a), config(b)));
    expect(dormant).toMatchObject({
      amount: -70,
      householdShare: null,
      householdShareIntent: a.householdShareIntent,
    });
    const cleared = {
      ...a,
      householdShare: null,
      householdShareIntent: { value: null, updatedAt: "2026-01-09T00:00:00.000Z" },
      updatedAt: "2026-01-09T00:00:00.000Z",
    };
    for (const order of [
      [a, b, c],
      [c, b, a],
    ]) {
      const final = order.reduce((value, record) => merge(value, config(record)), config(cleared));
      expect(get(final)).toMatchObject({
        amount: -60,
        householdShare: null,
        householdShareIntent: { value: null, updatedAt: cleared.updatedAt },
      });
    }
  });

  it.each([mergeBudget, mergeBudgetDraftWithIncoming])(
    "retains original evidence through merge mirror %s and a newer old-client move",
    (merge) => {
      const reviewed = applyBudgetTransactionReview(
        legacySplitTransaction(tx("reviewed", { amount: -100 })),
        {
          payee: "Our dinner",
          note: "Retain",
        }
      );
      reviewed.updatedAt = "2026-01-06T00:00:00.000Z";
      const original = applyBudgetMountMigration(budgetCfg());
      original.years[2026].months[1] = {
        transactions: [{ ...reviewed, tagItemId: null }],
        manualEntries: {},
        manualEntryMeta: {},
        manualEntryItemIds: {},
        imports: [],
      };
      const peer = globalThis.structuredClone(original);
      const edited = peer.years[2026].months[1].transactions[0];
      delete edited.importSource;
      delete edited.householdShare;
      edited.updatedAt = "2026-01-07T00:00:00.000Z";
      edited.note = "New note";
      for (const [left, right] of [
        [original, peer],
        [peer, original],
      ]) {
        expect(merge(left, right).years[2026].months[1].transactions[0]).toMatchObject({
          importSource: reviewed.importSource,
          householdShare: reviewed.householdShare,
          note: "New note",
        });
      }
      const tied = globalThis.structuredClone(peer);
      tied.years[2026].months[1].transactions[0].updatedAt = reviewed.updatedAt;
      const tie = merge(original, tied);
      expect(merge(tie, original)).toEqual(tie);
      expect(merge(tie, tied)).toEqual(tie);
      edited.date = "2026-02-05";
      edited.movedFromPeriod = "2026-01";
      peer.years[2026].months[2] = { ...peer.years[2026].months[1], transactions: [edited] };
      peer.years[2026].months[1] = { ...peer.years[2026].months[1], transactions: [] };
      peer.years[2026].months[1].transactionTombstones = { reviewed: edited.updatedAt };
      for (const [left, right] of [
        [original, peer],
        [peer, original],
      ]) {
        const merged = merge(left, right);
        expect(merged.years[2026].months[1].transactions).toEqual([]);
        expect(merged.years[2026].months[2].transactions[0]).toMatchObject({
          importSource: reviewed.importSource,
          householdShare: reviewed.householdShare,
          date: "2026-02-05",
        });
      }
    }
  );

  it("applies manual review edits once, retains duplicate replay, and rejects retired split authoring atomically", () => {
    seedCanonicalBudget(budgetCfg());
    const { result } = renderHook(() => useBudgetConfig());
    const parsed = tx("household", { amount: -100 });
    const metadata = {
      hash: "household:2026-01",
      contentHash: "household",
      fileName: "synthetic.csv",
    };
    act(() => {
      expect(
        result.current.applyImportSelection(
          2026,
          1,
          [parsed],
          [
            {
              txId: parsed.id,
              tag: "Dining",
              reviewPatch: {
                payee: "Our dinner",
                note: "Three fifths",
                amount: -60,
              },
            },
          ],
          metadata
        ).applied
      ).toBe(true);
    });
    const first = result.current.cfg.years[2026].months[1].transactions[0];
    expect(first).toMatchObject({
      amount: -60,
      payee: "Our dinner",
      note: "Three fifths",
      importSource: { amount: -100, payee: parsed.payee },
    });
    expect(first).not.toHaveProperty("householdShare");
    expect(first).not.toHaveProperty("householdShareIntent");
    const replay = { ...parsed, id: "replay", description: "Bank text changed" };
    act(() => {
      expect(
        result.current.applyImportSelection(
          2026,
          1,
          [replay],
          [{ txId: replay.id, tagAction: "keep", matchAction: `existing:${parsed.id}` }],
          metadata
        )
      ).toMatchObject({ applied: true, txCount: 0, updatedExistingCount: 0 });
    });
    expect(result.current.cfg.years[2026].months[1].transactions).toEqual([first]);
    const before = result.current.cfg;
    act(() => {
      expect(
        result.current.applyImportSelection(
          2026,
          1,
          [replay],
          [
            {
              txId: replay.id,
              matchAction: `existing:${parsed.id}`,
              reviewPatch: { householdShare: { numerator: 3, denominator: 5 } },
            },
          ],
          metadata
        )
      ).toMatchObject({ applied: false, reason: "invalid_transaction_review" });
    });
    expect(result.current.cfg).toEqual(before);
    act(() => {
      expect(
        result.current.applyImportSelection(
          2026,
          1,
          [replay],
          [
            {
              txId: replay.id,
              matchAction: `existing:${parsed.id}`,
              reviewCurrency: "USD",
              reviewPatch: { amount: -70 },
            },
          ],
          metadata
        )
      ).toMatchObject({ applied: false, reason: "stale_intent" });
    });
    expect(result.current.cfg).toEqual(before);
    act(() => {
      expect(
        result.current.updateTransaction(2026, 1, parsed.id, {
          payee: first.payee,
          note: first.note,
        })
      ).toMatchObject({ updated: false, reason: "unchanged" });
      expect(
        result.current.updateTransaction(2026, 1, parsed.id, {
          householdShare: { denominator: 5, numerator: 3 },
        })
      ).toMatchObject({ updated: false, reason: "invalid_transaction_review" });
      expect(
        result.current.updateTransaction(
          2026,
          1,
          parsed.id,
          { amount: -70 },
          { expectedCurrency: "USD" }
        )
      ).toMatchObject({ updated: false, reason: "stale_transaction_context" });
      expect(
        result.current.updateTransaction(2026, 1, parsed.id, {
          importSource: { ...first.importSource, amount: -10 },
        })
      ).toMatchObject({ updated: false, reason: "invalid_transaction_review" });
    });
    expect(result.current.cfg).toEqual(before);
    act(() => result.current.updateTransaction(2026, 1, parsed.id, { amount: -70 }));
    expect(result.current.cfg.years[2026].months[1].transactions[0]).toMatchObject({
      amount: -70,
      importSource: first.importSource,
      importFingerprint: parsed.importFingerprint,
    });
    expect(validateBudgetConfig(result.current.cfg)).toEqual([]);
  });

  it("loads saved split amounts without dirtying, preserves note edits and clears legacy intent only on an amount change", () => {
    const legacy = legacySplitTransaction(tx("legacy-split", { amount: -100 }));
    const cfg = applyBudgetMountMigration(budgetCfg());
    cfg.years[2026].months[1] = {
      transactions: [{ ...legacy, tagItemId: null }],
      manualEntries: {},
      manualEntryMeta: {},
      manualEntryItemIds: {},
      imports: [],
    };
    seedCanonicalBudget(cfg);
    const { result } = renderHook(() => useBudgetConfig());
    const row = () => result.current.cfg.years[2026].months[1].transactions[0];
    expect(row()).toMatchObject({ amount: -60, householdShare: legacy.householdShare });
    const before = result.current.cfg;
    act(() => {
      expect(result.current.updateTransaction(2026, 1, legacy.id, { amount: -60 })).toMatchObject({
        updated: false,
        reason: "unchanged",
      });
      expect(
        result.current.updateTransaction(2026, 1, legacy.id, { currency: "USD" })
      ).toMatchObject({ updated: false, reason: "invalid_transaction_review" });
    });
    expect(result.current.cfg).toEqual(before);
    act(() => result.current.updateTransaction(2026, 1, legacy.id, { note: "Keep saved amount" }));
    expect(row()).toMatchObject({
      amount: -60,
      householdShare: legacy.householdShare,
      note: "Keep saved amount",
    });
    act(() => result.current.updateTransaction(2026, 1, legacy.id, { amount: -70 }));
    expect(row()).toMatchObject({
      amount: -70,
      householdShare: null,
      householdShareIntent: { value: null },
      importSource: legacy.importSource,
    });
    expect(validateBudgetConfig(result.current.cfg)).toEqual([]);
  });

  it("loads legacy month shape and mount-migrates import provenance fields idempotently", async () => {
    const legacy = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [
                {
                  id: "legacy",
                  date: "2026-01-01",
                  amount: -1,
                  currency: "EUR",
                  tag: null,
                },
              ],
              manualEntries: {},
            },
          },
        },
      },
    });
    seedCanonicalBudget(legacy);

    const once = applyBudgetMountMigration(legacy);
    const twice = applyBudgetMountMigration(once);
    expect(once.years[2026].months[1].imports).toEqual([]);
    expect(once.years[2026].months[1].importBatchTombstones).toEqual({});
    expect(once.importRules).toEqual([]);
    expect(twice).toEqual(once);

    const { result } = renderHook(() => useBudgetConfig());
    await waitFor(() => {
      expect(result.current.cfg.years[2026].months[1].imports).toEqual([]);
      expect(result.current.cfg.years[2026].months[1].importBatchTombstones).toEqual({});
      expect(result.current.cfg.importRules).toEqual([]);
    });
  });

  it("preserves versionless legacy identity provenance through canonical hydration", async () => {
    const legacy = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [
            {
              name: "Income",
              type: "income",
              categories: [{ name: "Work", items: [{ name: "Salary" }] }],
            },
          ],
          months: {
            1: {
              transactions: [
                {
                  date: "2026-01-01",
                  amount: 1,
                  currency: "EUR",
                  tag: "Salary",
                },
              ],
              manualEntries: {},
              imports: [{ hash: "legacy:2026-01" }],
            },
          },
        },
      },
    });
    seedCanonicalBudget(legacy);

    const { result } = renderHook(() => useBudgetConfig());

    await waitFor(() => expect(result.current.cfg.schemaVersion).toBe(2));
    const year = result.current.cfg.years[2026];
    expect(year.groups[0].id).toMatch(/^legacy-group-/);
    expect(year.groups[0].categories[0].id).toMatch(/^legacy-category-/);
    expect(year.groups[0].categories[0].items[0].id).toMatch(/^legacy-item-/);
    expect(year.months[1].transactions[0].id).toMatch(/^legacy-transaction-/);
    expect(year.months[1].imports[0].id).toMatch(/^legacy-import-batch-/);
    expect(result.current.validationIssues).toEqual([]);
  });

  it("loads and repairs every persisted shape authored by the pre-v2 Budget UI", async () => {
    const legacy = budgetCfg({
      years: {
        2025: {
          type: "static",
          groups: [
            {
              name: "Expenses",
              type: "expense",
              categories: [{ name: "Home", items: [{ name: "Rent" }] }],
            },
          ],
          values: { Rent: [100, ...new Array(11).fill(0)] },
        },
        2026: {
          type: "dynamic",
          groups: [{ name: "", type: "expense", categories: [{ name: "", items: [] }] }],
          months: {
            1: {
              transactions: [
                {
                  date: "2026-02-03",
                  amount: -25,
                  currency: "EUR",
                  tag: null,
                  payee: "Synthetic legacy row",
                },
              ],
              manualEntries: {},
            },
          },
        },
      },
    });

    const migrated = applyBudgetMountMigration(legacy);
    expect(migrated.schemaVersion).toBe(1);
    expect(migrated.years[2025].values.Rent[0]).toBe(-100);
    expect(migrated.years[2026].months[1].transactions).toEqual([]);
    expect(migrated.years[2026].months[2].transactions).toHaveLength(1);
    expect(validateBudgetConfig(migrated).map((issue) => issue.code)).toEqual([
      "group_name",
      "category_name",
    ]);
    expect(validateBudgetConfig(migrated).every((issue) => issue.repairable)).toBe(true);

    seedCanonicalBudget(legacy);
    const { result } = renderHook(() => useBudgetConfig());

    await waitFor(() => expect(result.current.cfg.schemaVersion).toBe(1));
    expect(result.current.persistenceIssue).toBeNull();
    expect(result.current.cfg.years[2025].values.Rent[0]).toBe(-100);
    expect(result.current.cfg.years[2026].months[2].transactions).toHaveLength(1);
    expect(result.current.importJSON(JSON.stringify(legacy))).toBe(false);

    const recoveredGroup = result.current.cfg.years[2026].groups[0];
    act(() => result.current.renameGroup(2026, recoveredGroup.id, "Recovered expenses"));
    act(() =>
      result.current.renameCategory(
        2026,
        result.current.cfg.years[2026].groups[0].categories[0].id,
        "Recovered category"
      )
    );
    expect(result.current.validationIssues).toEqual([]);

    act(() => expect(result.current.saveDraft()).toBe(true));
    await waitFor(() => expect(result.current.cfg.schemaVersion).toBe(2));
    expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
  });

  it("drops orphan applied import hashes during mount migration", () => {
    const migrated = applyBudgetMountMigration(
      budgetCfg({
        imports: { appliedHashes: ["orphan:2026-01", "live:2026-02", "live:2026-02"] },
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              2: {
                transactions: [],
                manualEntries: {},
                imports: [{ id: "batch-live", hash: "live:2026-02", txCount: 1 }],
              },
            },
          },
        },
      })
    );

    expect(migrated.imports.appliedHashes).toEqual(["live:2026-02"]);
    expect(reconcileBudgetAppliedHashes(migrated)).toEqual(["live:2026-02"]);
  });

  it("records a new CSV import with per-row provenance and batch metadata", async () => {
    seedCanonicalBudget(budgetCfg());
    const { result } = renderHook(() => useBudgetConfig());
    const parsed = [tx("parsed-1")];

    act(() => {
      result.current.applyImportSelection(
        2026,
        1,
        parsed,
        [{ txId: "parsed-1", tag: "Groceries" }],
        { hash: "hash-a:2026-01", contentHash: "hash-a", fileName: "jan.csv", bank: "DKB" }
      );
    });

    await waitFor(() => {
      const month = result.current.cfg.years[2026].months[1];
      expect(month.transactions).toHaveLength(1);
      expect(month.transactions[0]).toMatchObject({
        importBatchId: month.imports[0].id,
        importFingerprint: parsed[0].importFingerprint,
        tag: "Groceries",
      });
      expect(month.imports[0]).toMatchObject({
        fileName: "jan.csv",
        hash: "hash-a:2026-01",
        contentHash: "hash-a",
        bank: "DKB",
        txCount: 1,
        rawTxCount: 1,
        skippedDuplicateCount: 0,
        updatedExistingCount: 0,
      });
      expect(result.current.cfg.imports.appliedHashes).toEqual(["hash-a:2026-01"]);
    });
  });

  it("rejects transaction and import tag writes without a live year item", () => {
    seedCanonicalBudget(
      budgetCfg({
        availableTags: ["Global only"],
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              1: {
                transactions: [tx("existing")],
                manualEntries: {},
                imports: [],
              },
            },
          },
        },
      })
    );
    const { result } = renderHook(() => useBudgetConfig());
    let importOutcome;
    let updateOutcome;
    act(() => {
      importOutcome = result.current.applyImportSelection(
        2026,
        1,
        [tx("new", { payee: "Bookshop", amount: -22 })],
        [{ txId: "new", tag: "Global only" }],
        { hash: "invalid:2026-01", contentHash: "invalid" }
      );
      updateOutcome = result.current.updateTransaction(2026, 1, "existing", {
        tag: "Global only",
      });
    });

    expect(importOutcome).toMatchObject({ applied: false, reason: "invalid_tag_target" });
    expect(updateOutcome).toEqual({ updated: false, reason: "invalid_tag_target" });
    expect(result.current.cfg.years[2026].months[1].transactions).toEqual([
      expect.objectContaining({ id: "existing", tag: null }),
    ]);
    expect(result.current.cfg.imports.appliedHashes).not.toContain("invalid:2026-01");
  });

  it("turns skipped review rows into future auto-tag suppression rules", async () => {
    seedCanonicalBudget(budgetCfg());
    const { result } = renderHook(() => useBudgetConfig());
    const skipped = tx("skip", { payee: "Internal Transfer", amount: -100 });
    const kept = tx("keep", { payee: "Bakery", amount: -12 });

    act(() => {
      result.current.applyImportSelection(
        2026,
        1,
        [skipped, kept],
        [{ txId: "keep", tag: "Groceries" }],
        {
          hash: "hash-a:2026-01",
          contentHash: "hash-a",
          fileName: "jan.csv",
          bank: "DKB",
          keptIndices: [1],
        }
      );
    });

    await waitFor(() => {
      const month = result.current.cfg.years[2026].months[1];
      expect(month.transactions.map((entry) => entry.id)).toEqual(["keep"]);
      expect(result.current.cfg.importRules).toHaveLength(1);
      expect(
        findImportRuleMatch(result.current.cfg.importRules, {
          ...skipped,
          id: "future",
          date: "2026-02-05",
        })
      ).toMatchObject({ action: "suppress_auto_tag" });
      expect(findImportRuleMatch(result.current.cfg.importRules, kept)).toBeNull();
    });
  });

  it("re-import updates matched tags only, adds new rows, and reviews the original batch", async () => {
    seedCanonicalBudget(budgetCfg());
    const { result } = renderHook(() => useBudgetConfig());
    const original = tx("original");

    act(() => {
      result.current.applyImportSelection(
        2026,
        1,
        [original],
        [{ txId: "original", tag: "Old tag" }],
        { hash: "hash-a:2026-01", contentHash: "hash-a", fileName: "jan.csv", bank: "DKB" }
      );
    });
    const originalBatchId = result.current.cfg.years[2026].months[1].imports[0].id;

    act(() => {
      result.current.updateTransaction(2026, 1, "original", {
        description: "edited description",
        note: "keep note",
      });
    });

    const matchedAgain = tx("parsed-again", { description: "bank description" });
    const genuinelyNew = tx("parsed-new", { payee: "Book shop", amount: -22 });
    act(() => {
      result.current.applyImportSelection(
        2026,
        1,
        [matchedAgain, genuinelyNew],
        [
          { txId: "parsed-again", tag: "New tag", matchAction: "existing" },
          { txId: "parsed-new", tag: "Books" },
        ],
        {
          hash: "hash-a:2026-01",
          contentHash: "hash-a",
          fileName: "jan.csv",
          bank: "DKB",
          duplicateBatch: true,
        }
      );
    });

    const month = result.current.cfg.years[2026].months[1];
    const existing = month.transactions.find((entry) => entry.id === "original");
    expect(existing).toMatchObject({
      tag: "New tag",
      description: "edited description",
      note: "keep note",
      amount: -10,
      date: "2026-01-05",
    });
    expect(month.transactions.find((entry) => entry.id === "parsed-new")).toMatchObject({
      tag: "Books",
      importFingerprint: genuinelyNew.importFingerprint,
    });
    expect(month.imports).toHaveLength(2);
    expect(month.imports[0]).toMatchObject({ id: originalBatchId, reviewCount: 2 });
    expect(month.imports[1]).toMatchObject({ txCount: 1, updatedExistingCount: 1 });
  });

  it.each([
    [2026, 2],
    [2027, 2],
  ])("keeps a moved import collision globally reviewable in %i-%i", (targetYear, targetMonth) => {
    seedCanonicalBudget(
      budgetCfg({
        years: {
          2026: { type: "dynamic", groups: [], months: {} },
          2027: { type: "dynamic", groups: [], months: {} },
        },
      })
    );
    const { result } = renderHook(() => useBudgetConfig());
    const original = tx("original");
    act(() => {
      result.current.applyImportSelection(2026, 1, [original], [{ txId: "original", tag: null }], {
        hash: "first:2026-01",
        contentHash: "first",
      });
    });
    const sourceBatchId = result.current.cfg.years[2026].months[1].imports[0].id;

    act(() => {
      result.current.updateTransaction(2026, 1, "original", {
        date: `${targetYear}-${String(targetMonth).padStart(2, "0")}-05`,
      });
    });
    const moved = result.current.cfg.years[targetYear].months[targetMonth].transactions[0];
    expect(moved).toMatchObject({
      id: "original",
      importFingerprint: original.importFingerprint,
      importBatchId: null,
      sourceImportBatchId: sourceBatchId,
    });
    expect(getAllBudgetTransactions(result.current.cfg, 2026, 1).map((entry) => entry.id)).toEqual([
      "original",
    ]);

    const repeated = tx("parsed-again");
    repeated.importFingerprint = original.importFingerprint;
    let outcome;
    act(() => {
      outcome = result.current.applyImportSelection(
        2026,
        1,
        [repeated],
        [
          {
            txId: "parsed-again",
            tag: null,
            tagAction: "keep",
            matchAction: "existing:original",
          },
        ],
        { hash: "second:2026-01", contentHash: "second" }
      );
    });

    expect(outcome).toMatchObject({ applied: true, txCount: 0 });
    const live = getAllBudgetTransactions(result.current.cfg);
    expect(live.map((entry) => entry.id)).toEqual(["original"]);
    expect(live[0].importFingerprint).toBe(original.importFingerprint);
    expect(result.current.cfg.years[2026].months[1].imports[0]).toMatchObject({
      id: sourceBatchId,
      reviewCount: 2,
    });
  });

  it("applies a collective collision assignment to the selected existing identity exactly once", () => {
    seedCanonicalBudget(budgetCfg());
    const { result } = renderHook(() => useBudgetConfig());
    const original = tx("original", { description: "prior statement row" });
    act(() => {
      result.current.applyImportSelection(2026, 1, [original], [{ txId: "original", tag: null }], {
        hash: "first:2026-01",
        contentHash: "first",
      });
    });
    const first = tx("first", { description: "new charge" });
    const second = tx("second", { description: "prior statement row" });
    first.importFingerprint = original.importFingerprint;
    second.importFingerprint = original.importFingerprint;

    act(() => {
      result.current.applyImportSelection(
        2026,
        1,
        [first, second],
        [
          { txId: "first", tag: "Dining", matchAction: "new" },
          { txId: "second", tag: "Coffee", matchAction: "existing:original" },
        ],
        { hash: "second:2026-01", contentHash: "second" }
      );
    });

    const month = result.current.cfg.years[2026].months[1];
    expect(month.transactions).toHaveLength(2);
    expect(month.transactions.find((entry) => entry.id === "first")).toMatchObject({
      tag: "Dining",
      description: "new charge",
    });
    expect(month.transactions.find((entry) => entry.id === "original")).toMatchObject({
      tag: "Coffee",
      description: "prior statement row",
    });
    expect(month.imports.at(-1)).toMatchObject({ txCount: 1, updatedExistingCount: 1 });
  });

  it("rejects two parsed collision rows claiming the same existing identity", () => {
    seedCanonicalBudget(budgetCfg());
    const { result } = renderHook(() => useBudgetConfig());
    const original = tx("original");
    act(() => {
      result.current.applyImportSelection(2026, 1, [original], [{ txId: "original", tag: null }], {
        hash: "first:2026-01",
        contentHash: "first",
      });
    });
    const first = tx("first");
    const second = tx("second");
    let outcome;

    act(() => {
      outcome = result.current.applyImportSelection(
        2026,
        1,
        [first, second],
        [
          { txId: "first", tag: null, matchAction: "existing:original" },
          { txId: "second", tag: null, matchAction: "existing:original" },
        ],
        { hash: "second:2026-01", contentHash: "second" }
      );
    });

    expect(outcome).toMatchObject({ applied: false, reason: "ambiguous_identity" });
    expect(result.current.cfg.years[2026].months[1].transactions).toHaveLength(1);
    expect(result.current.cfg.imports.appliedHashes).toEqual(["first:2026-01"]);
  });

  it("clearMonth wipes month content, tombstones batches, stamps clearedAt, and prunes month hashes", () => {
    seedCanonicalBudget(
      budgetCfg({
        imports: { appliedHashes: ["hash-a:2026-01", "hash-b:2026-02"] },
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              1: {
                transactions: [tx("t1", { importBatchId: "batch-a" })],
                manualEntries: { Rent: -1000 },
                imports: [{ id: "batch-a", hash: "hash-a:2026-01", txCount: 1 }],
                importBatchTombstones: {},
              },
              2: {
                transactions: [tx("t2", { date: "2026-02-05", importBatchId: "batch-b" })],
                manualEntries: {},
                imports: [{ id: "batch-b", hash: "hash-b:2026-02", txCount: 1 }],
                importBatchTombstones: {},
              },
            },
          },
        },
      })
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => result.current.clearMonth(2026, 1));

    const month = result.current.cfg.years[2026].months[1];
    expect(month.transactions).toEqual([]);
    expect(month.manualEntries).toEqual({});
    expect(month.imports).toEqual([]);
    expect(month.importBatchTombstones["batch-a"]).toMatch(/^\d{4}-/);
    expect(month.clearedAt).toMatch(/^\d{4}-/);
    expect(result.current.cfg.imports.appliedHashes).toEqual(["hash-b:2026-02"]);
  });

  it("clearMonth authors a valid deletion lifecycle for every manual entry", () => {
    seedCanonicalBudget(budgetCfg());
    const { result } = renderHook(() => useBudgetConfig());

    act(() => result.current.updateManualEntry(2026, 1, "Books", -25));
    const before = result.current.cfg.years[2026].months[1];
    const itemId = before.manualEntryItemIds.Books;
    expect(itemId).toEqual(expect.any(String));
    expect(before.manualEntryMeta.Books.updatedAt).toMatch(/^\d{4}-/);

    act(() => result.current.clearMonth(2026, 1));

    const month = result.current.cfg.years[2026].months[1];
    expect(month.manualEntries).toEqual({});
    expect(month.manualEntryItemIds).toEqual({ Books: itemId });
    expect(month.manualEntryMeta).toEqual({ Books: { deletedAt: month.clearedAt } });
    expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
    act(() => expect(result.current.saveDraft()).toBe(true));
  });

  it("clearMonth keeps only live hashes after saveDraft", async () => {
    seedCanonicalBudget(budgetCfg());
    const { result } = renderHook(() => useBudgetConfig());

    act(() => {
      result.current.applyImportSelection(
        2026,
        1,
        [tx("jan")],
        [{ txId: "jan", tag: "Groceries" }],
        { hash: "hash-a:2026-01", contentHash: "hash-a", fileName: "jan.csv", bank: "DKB" }
      );
      result.current.applyImportSelection(
        2026,
        2,
        [tx("feb", { date: "2026-02-05" })],
        [{ txId: "feb", tag: "Groceries" }],
        { hash: "hash-b:2026-02", contentHash: "hash-b", fileName: "feb.csv", bank: "DKB" }
      );
    });

    act(() => result.current.clearMonth(2026, 1));
    act(() => result.current.saveDraft());

    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY));
      expect(persisted.imports.appliedHashes).toEqual(["hash-b:2026-02"]);
      expect(persisted.years[2026].months[2].imports[0].hash).toBe("hash-b:2026-02");
    });
  });

  it.each(["stale", "missing batch", "current"])(
    "guards import-batch deletion before stamping financial state: %s",
    (scenario) => {
      const raw = budgetCfg({
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              1: {
                transactions: [tx("t1", { importBatchId: "batch-a" })],
                manualEntries: {},
                imports: [{ id: "batch-a", hash: "hash-a:2026-01", txCount: 1 }],
              },
            },
          },
        },
      });
      seedCanonicalBudget(raw);
      const { result } = renderHook(() => useBudgetConfig());
      const before = JSON.stringify(result.current.cfg);
      let outcome;
      act(() => {
        outcome = result.current.removeImportBatch(
          2026,
          1,
          scenario === "missing batch" ? "missing" : "batch-a",
          {
            expectedYearIncarnation:
              scenario === "stale"
                ? "replaced-year"
                : budgetYearIncarnationIdentity(result.current.cfg.years[2026]),
          }
        );
      });
      if (scenario === "current") {
        expect(outcome).toEqual({ removed: true });
        expect(result.current.cfg.years[2026].months[1].transactions).toEqual([]);
        expect(result.current.cfg.years[2026].months[1].imports).toEqual([]);
        expect(result.current.isDirty).toBe(true);
      } else {
        expect(outcome).toEqual({
          removed: false,
          reason: scenario === "stale" ? "stale_intent" : "missing_batch",
        });
        expect(JSON.stringify(result.current.cfg)).toBe(before);
        expect(result.current.isDirty).toBe(false);
      }
    }
  );

  it("removeImportBatch drops only that batch and keeps a shared hash until the final user is gone", () => {
    seedCanonicalBudget(
      budgetCfg({
        imports: { appliedHashes: ["hash-a:2026-01"] },
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              1: {
                transactions: [
                  tx("t1", { importBatchId: "batch-a" }),
                  tx("t2", { importBatchId: "batch-b", payee: "Other" }),
                ],
                manualEntries: {},
                imports: [
                  { id: "batch-a", hash: "hash-a:2026-01", txCount: 1 },
                  { id: "batch-b", hash: "hash-a:2026-01", txCount: 1 },
                ],
                importBatchTombstones: {},
              },
            },
          },
        },
      })
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => result.current.removeImportBatch(2026, 1, "batch-a"));
    expect(result.current.cfg.years[2026].months[1].transactions.map((entry) => entry.id)).toEqual([
      "t2",
    ]);
    expect(result.current.cfg.imports.appliedHashes).toEqual(["hash-a:2026-01"]);

    act(() => result.current.removeImportBatch(2026, 1, "batch-b"));
    expect(result.current.cfg.years[2026].months[1].transactions).toEqual([]);
    expect(result.current.cfg.imports.appliedHashes).toEqual([]);
  });

  it("removeTransaction persists a tombstone through saveDraft", async () => {
    seedCanonicalBudget(
      budgetCfg({
        years: {
          2026: {
            type: "dynamic",
            groups: [],
            months: {
              1: {
                transactions: [tx("delete-me", { created: "2026-05-29T09:00:00.000Z" })],
                manualEntries: {},
                imports: [],
                importBatchTombstones: {},
              },
            },
          },
        },
      })
    );
    const { result } = renderHook(() => useBudgetConfig());

    act(() => result.current.removeTransaction(2026, 1, "delete-me"));
    expect(result.current.cfg.years[2026].months[1].transactions).toEqual([]);
    expect(result.current.cfg.years[2026].months[1].transactionTombstones["delete-me"]).toMatch(
      /^\d{4}-/
    );

    act(() => result.current.saveDraft());

    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY));
      const month = saved.years[2026].months[1];
      expect(month.transactions).toEqual([]);
      expect(month.transactionTombstones["delete-me"]).toMatch(/^\d{4}-/);
    });
  });
});

describe("Budget import provenance merge", () => {
  it("reconciles unioned hashes after a cleared import loses its live batch", () => {
    const localDraft = budgetCfg({
      imports: { appliedHashes: ["hash-y:2026-02"] },
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [],
              manualEntries: {},
              imports: [],
              importBatchTombstones: { "batch-x": "2026-05-29T10:00:00.000Z" },
              clearedAt: "2026-05-29T10:00:00.000Z",
            },
            2: {
              transactions: [tx("t-y", { date: "2026-02-05", importBatchId: "batch-y" })],
              manualEntries: {},
              imports: [
                {
                  id: "batch-y",
                  hash: "hash-y:2026-02",
                  importedAt: "2026-05-29T10:01:00.000Z",
                  txCount: 1,
                },
              ],
            },
          },
        },
      },
    });
    const incoming = budgetCfg({
      imports: { appliedHashes: ["hash-x:2026-01", "hash-y:2026-02"] },
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [tx("t-x", { importBatchId: "batch-x" })],
              manualEntries: {},
              imports: [
                {
                  id: "batch-x",
                  hash: "hash-x:2026-01",
                  importedAt: "2026-05-29T09:59:00.000Z",
                  txCount: 1,
                },
              ],
            },
            2: {
              transactions: [],
              manualEntries: {},
              imports: [
                {
                  id: "batch-y",
                  hash: "hash-y:2026-02",
                  importedAt: "2026-05-29T10:01:00.000Z",
                  txCount: 1,
                },
              ],
            },
          },
        },
      },
    });

    const merged = mergeBudgetDraftWithIncoming(localDraft, incoming);

    expect(merged.years[2026].months[1].imports).toEqual([]);
    expect(merged.imports.appliedHashes).toEqual(["hash-y:2026-02"]);
  });

  it("unions import rules across local and incoming Budget configs", () => {
    const localDraft = budgetCfg({
      importRules: [
        {
          id: "rule-local",
          action: "suppress_auto_tag",
          match: {
            bank: "DKB",
            merchant: "TRANSFER",
            currency: "EUR",
            direction: "expense",
          },
          createdAt: "2026-05-31T10:00:00.000Z",
          updatedAt: "2026-05-31T10:00:00.000Z",
        },
      ],
    });
    const incoming = budgetCfg({
      importRules: [
        {
          id: "rule-incoming",
          action: "suppress_auto_tag",
          match: {
            bank: "C6",
            merchant: "PIX",
            currency: "BRL",
            direction: "income",
          },
          createdAt: "2026-05-31T10:01:00.000Z",
          updatedAt: "2026-05-31T10:01:00.000Z",
        },
      ],
    });

    const merged = mergeBudgetDraftWithIncoming(localDraft, incoming);

    expect(merged.importRules).toHaveLength(2);
    expect(merged.importRules.map((rule) => rule.match.merchant).sort()).toEqual([
      "PIX",
      "TRANSFER",
    ]);
  });

  it("preserves a batch tombstone and a different added batch in the same month", async () => {
    const current = budgetCfg({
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
            },
          },
        },
      },
      _mergeMeta: { years: { 2026: { months: { 1: "2026-05-29T10:00:00.000Z" } } } },
    });
    localStorage.setItem("meridian:budget", JSON.stringify(current));
    const { result } = renderHook(() => usePersistedState("meridian:budget", budgetCfg()));

    act(() => {
      dispatchStorage(
        "meridian:budget",
        budgetCfg({
          years: {
            2026: {
              type: "dynamic",
              groups: [],
              months: {
                1: {
                  transactions: [
                    tx("t-b", {
                      importBatchId: "batch-b",
                      created: "2026-05-29T10:01:00.000Z",
                    }),
                  ],
                  manualEntries: {},
                  imports: [
                    {
                      id: "batch-b",
                      hash: "hash-b:2026-01",
                      importedAt: "2026-05-29T10:01:00.000Z",
                      txCount: 1,
                    },
                  ],
                  importBatchTombstones: {},
                },
              },
            },
          },
          _mergeMeta: { years: { 2026: { months: { 1: "2026-05-29T10:01:00.000Z" } } } },
        })
      );
    });

    await waitFor(() => {
      const month = result.current[0].years[2026].months[1];
      expect(month.importBatchTombstones["batch-a"]).toBe("2026-05-29T10:00:00.000Z");
      expect(month.imports.map((batch) => batch.id)).toEqual(["batch-b"]);
      expect(month.transactions.map((entry) => entry.importBatchId)).toEqual(["batch-b"]);
    });
  });

  it("does not resurrect a transaction hidden by a month transaction tombstone", () => {
    const localDraft = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [],
              manualEntries: {},
              imports: [],
              transactionTombstones: { "tx-a": "2026-05-29T10:00:00.000Z" },
            },
          },
        },
      },
    });
    const incoming = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [tx("tx-a", { created: "2026-05-29T09:00:00.000Z" })],
              manualEntries: {},
              imports: [],
            },
          },
        },
      },
    });

    const merged = mergeBudgetDraftWithIncoming(localDraft, incoming);

    expect(merged.years[2026].months[1].transactions).toEqual([]);
    expect(merged.years[2026].months[1].transactionTombstones["tx-a"]).toBe(
      "2026-05-29T10:00:00.000Z"
    );
  });

  it("keeps a newer dirty transaction edit and retires its older tombstone", () => {
    const localDraft = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [
                tx("tx-a", {
                  amount: -25,
                  updatedAt: "2026-05-29T10:00:01.000Z",
                }),
              ],
              manualEntries: {},
              imports: [],
            },
          },
        },
      },
    });
    const incoming = budgetCfg({
      years: {
        2026: {
          type: "dynamic",
          groups: [],
          months: {
            1: {
              transactions: [],
              manualEntries: {},
              imports: [],
              transactionTombstones: { "tx-a": "2026-05-29T10:00:00.000Z" },
            },
          },
        },
      },
    });

    const merged = mergeBudgetDraftWithIncoming(localDraft, incoming);

    expect(merged.years[2026].months[1].transactions[0]).toMatchObject({
      id: "tx-a",
      amount: -25,
    });
    expect(merged.years[2026].months[1].transactionTombstones).toEqual({});
  });
});

describe("Budget dirty-state housekeeping", () => {
  it("excludes auto-fetched dated FX rates from the unsaved-changes comparison", () => {
    const state = {
      years: { 2026: { months: {} } },
      fxRatesByDate: { "BRL/EUR": { "2026-01-03": { rate: 0.165, date: "2026-01-02" } } },
      imports: { appliedHashes: ["h1"] },
    };
    const stripped = stripBudgetMergeHousekeeping(state);
    expect(stripped.fxRatesByDate).toEqual({});
    expect(stripped.imports.appliedHashes).toEqual([]);
    expect(state.fxRatesByDate["BRL/EUR"]["2026-01-03"].rate).toBe(0.165);
  });
});
