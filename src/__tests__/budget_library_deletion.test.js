import { describe, expect, it } from "vitest";
import {
  addBudgetLibraryPlacement,
  deleteBudgetLibraryDefinition,
  deleteBudgetLibraryDefinitionUses,
  deleteBudgetLibraryPlacement,
  getBudgetLibraryDefinitionImpact,
  getBudgetLibraryDefinitionUsesImpact,
  getBudgetLibraryPlacementImpact,
  getBudgetLibraryView,
  prepareBudgetLibrary,
  setBudgetLibraryDefinitionRetired,
} from "../features/budget/library";
import {
  validateBudgetConfig,
  reconcileBudgetFinancialIdentities,
} from "../features/budget/schema";
import { mergeBudget } from "../features/budget/persistedMerge";
import {
  mergeBudgetDraftWithIncoming,
  prepareBudgetPersistedBoundary,
} from "../features/budget/useBudgetConfig";
import { amounts, copy, ids, libraryFixture, NOW } from "./fixtures/budgetLibrary";
import { mergeBudgetRowDeletions } from "../features/budget/deletion";
import deletionVectors from "../../tests/fixtures/budget_row_deletion_merge.json";

const LATER = "2000-01-05T00:00:00.000Z";
const placement = (kind = "item", year = 2025) => ({
  year,
  kind,
  id: { group: "expenses", category: "food", item: "groceries" }[kind],
});
const remove = (config, request = placement()) =>
  deleteBudgetLibraryPlacement(config, request, {
    timestamp: NOW,
    expectedImpact: getBudgetLibraryPlacementImpact(config, request)?.signature,
  })?.config;
const merges = [
  ["persisted", mergeBudget],
  ["dirty", mergeBudgetDraftWithIncoming],
];
const definition = (config, kind = "item", id = "groceries") =>
  getBudgetLibraryView(config).placements.find(
    (entry) => entry.year === "2025" && entry.kind === kind && entry.id === id
  ).definitionId;

describe("Explicit Budget row and purpose deletion", () => {
  it.each(merges)(
    "%s respects an explicitly restored static year generation while preserving later edits",
    (_, merge) => {
      const backup = prepareBudgetLibrary(libraryFixture());
      const deleted = remove(backup, { year: 2024, kind: "item", id: "groceries" });
      deleted.years[2024].values.Payroll[0] = 1400;
      deleted.years[2024].staticValueMeta.Payroll[0] = LATER;
      const restored = copy(deleted);
      const target = restored.years[2024];
      target.groups[1].categories[0].items = copy(backup.years[2024].groups[1].categories[0].items);
      for (const field of ["values", "valueItemIds", "staticValueMeta"])
        target[field].Groceries = copy(backup.years[2024][field].Groceries);
      delete target.rowDeletionTombstones.groceries;
      delete target.schemaTombstones.groceries;
      target.incarnationId = "explicit-scoped-restore";
      target.incarnationCreatedAt = LATER;
      for (const result of [merge(deleted, restored), merge(restored, deleted)]) {
        expect(validateBudgetConfig(result)).toEqual([]);
        expect(result.years[2024]).toEqual(target);
        expect(result.years[2024].values.Payroll[0]).toBe(1400);
        expect(result.years[2025]).toEqual(restored.years[2025]);
      }
    }
  );
  it("does not let valid legacy-shaped deletion metadata erase malformed money before validation", () => {
    const config = libraryFixture();
    delete config.schemaVersion;
    config.years[2025].rowDeletionTombstones = { groceries: { kind: "item", deletedAt: NOW } };
    config.years[2025].months[1].transactions[0].amount = "corrupt";
    expect(() => prepareBudgetPersistedBoundary(config, config)).toThrow(/financial input/);
  });
  it.each(deletionVectors)(
    "matches Python deletion merge ordering: $name",
    ({ current, incoming, expected }) => {
      expect(mergeBudgetRowDeletions(current, incoming)).toEqual(expected);
      expect(mergeBudgetRowDeletions(incoming, current)).toEqual(expected);
    }
  );
  it.each(merges)(
    "%s expands deleted shared purposes before stale node LWW or old ancestor tombstones lose references",
    (_, merge) => {
      const config = prepareBudgetLibrary(libraryFixture());
      const id = definition(config, "group", "expenses");
      const deleted = copy(config);
      Object.assign(
        deleted.catalogLibrary.definitions.find((entry) => entry.id === id),
        { deletedAt: NOW, updatedAt: NOW, retired: true }
      );
      for (const loseReference of [true, false]) {
        const peer = copy(config);
        if (loseReference) {
          delete peer.years[2025].groups[1].libraryDefinitionId;
          peer.years[2025].groups[1].updatedAt = LATER;
        } else peer.years[2025].schemaTombstones = { expenses: LATER };
        for (const next of [merge(deleted, peer), merge(peer, deleted)]) {
          expect(next.years[2025].months[1].transactions).toEqual([]);
          expect(next.years[2025].groups.map((entry) => entry.id)).toEqual(["income"]);
          expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
        }
      }
    }
  );

  it.each([
    null,
    [],
    { groceries: null },
    { groceries: { kind: "item", deletedAt: "tomorrow" } },
    { groceries: { kind: "item", deletedAt: NOW, amount: -1 } },
    { groceries: { kind: "group", deletedAt: NOW, transactionIds: ["tx"] } },
    { groceries: { kind: "item", deletedAt: NOW, transactionIds: ["tx", "tx"] } },
    { groceries: { kind: "item", deletedAt: NOW, transactionIds: [null] } },
    { groceries: { kind: "group", deletedAt: NOW } },
  ])(
    "rejects malformed deletion barriers before legacy migration can remove data: %j",
    (barrier) => {
      const config = libraryFixture();
      delete config.schemaVersion;
      config.years[2025].rowDeletionTombstones = barrier;
      const before = copy(config);
      expect(validateBudgetConfig(config).some((issue) => issue.code === "catalog_library")).toBe(
        true
      );
      expect(() => prepareBudgetPersistedBoundary(config, config)).toThrow(/metadata/);
      expect(config).toEqual(before);
    }
  );

  it.each(merges)(
    "%s unions disjoint row deletions and isolates a replacement year generation",
    (_, merge) => {
      const config = libraryFixture();
      const left = remove(config);
      const right = remove(config, { year: 2025, kind: "item", id: "pay" });
      for (const next of [merge(left, right), merge(right, left)]) {
        expect(Object.keys(next.years[2025].rowDeletionTombstones).sort()).toEqual([
          "groceries",
          "pay",
        ]);
        expect(next.years[2025].months[1].transactions).toEqual([]);
        expect(next.years[2025].months[1].manualEntries).toEqual({});
        expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
      }
      const replacement = copy(config);
      Object.assign(replacement.years[2025], {
        incarnationId: "new-generation",
        incarnationCreatedAt: LATER,
      });
      for (const next of [merge(left, replacement), merge(replacement, left)]) {
        expect(next.years[2025]).not.toHaveProperty("rowDeletionTombstones");
        expect(next.years[2025].months[1].transactions).toEqual(
          config.years[2025].months[1].transactions
        );
      }
    }
  );

  it.each(["group", "category", "item"])(
    "reuses default and custom purposes as %s independently from the source row kind",
    (kind) => {
      const config = prepareBudgetLibrary(libraryFixture());
      for (const id of [
        definition(config),
        "builtin:category:food.groceries",
        "builtin:item:food.groceries",
        "builtin:group:fixed_essentials",
      ]) {
        const added = addBudgetLibraryPlacement(
          config,
          {
            year: 2025,
            kind,
            definitionId: id,
            parentId: kind === "category" ? "expenses" : "food",
            type: "expense",
          },
          { timestamp: NOW, createId: ids() }
        );
        expect(added).not.toBeNull();
        expect(validateBudgetConfig(added.config, { allowLegacy: false })).toEqual([]);
        expect(amounts(added.config)).toEqual(amounts(config));
      }
      expect(
        addBudgetLibraryPlacement(
          config,
          { year: 2025, kind: "group", definitionId: "builtin:category:food.groceries" },
          { timestamp: NOW, createId: ids() }
        )
      ).toBeNull();
    }
  );

  it.each(merges)(
    "%s learns unseen deleted transaction identities before a later retag replay",
    (_, merge) => {
      const config = libraryFixture();
      const peer = copy(config);
      peer.years[2025].months[1].transactions.push({
        ...copy(peer.years[2025].months[1].transactions[0]),
        id: "late",
        updatedAt: LATER,
      });
      const reconciled = merge(remove(config), peer);
      expect(reconciled.years[2025].rowDeletionTombstones.groceries.transactionIds).toContain(
        "late"
      );
      Object.assign(peer.years[2025].months[1].transactions[1], {
        tag: "Payroll",
        tagItemId: "pay",
      });
      expect(merge(reconciled, peer).years[2025].months[1].transactions).toEqual([]);
    }
  );

  it.each(merges)(
    "%s does not extend a year-local deletion into another year after a transaction move",
    (_, merge) => {
      const config = libraryFixture();
      config.years[2026] = copy(config.years[2025]);
      config.years[2026].months[1].transactions = [];
      const removed = remove(config);
      const peer = copy(config);
      const tx = peer.years[2025].months[1].transactions.pop();
      Object.assign(tx, { date: "2026-01-05", movedFromPeriod: "2025-1", updatedAt: LATER });
      peer.years[2026].months[1].transactions.push(tx);
      for (const next of [merge(removed, peer), merge(peer, removed)]) {
        expect(next.years[2026].months[1].transactions.map((entry) => entry.id)).toEqual([
          "bank-row",
        ]);
        expect(next.years[2025].months[1].transactions).toEqual([]);
      }
    }
  );

  it.each([
    ["group", 2024],
    ["category", 2025],
    ["item", 2024],
  ])("deletes %s descendants and financial records in %i only", (kind, year) => {
    const config = libraryFixture();
    const original = copy(config);
    const request = placement(kind, year);
    const impact = getBudgetLibraryPlacementImpact(config, request);
    expect(impact.itemCount).toBe(1);
    const next = remove(config, request);
    expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
    expect(
      getBudgetLibraryView(next).placements.filter(
        (entry) => entry.year === String(year) && entry.id === request.id
      )
    ).toEqual([]);
    expect(
      getBudgetLibraryView(next).definitions.some(
        (entry) => entry.id === definition(config, kind, request.id)
      )
    ).toBe(true);
    if (year === 2024) {
      for (const key of ["values", "valueItemIds", "staticValueMeta"])
        expect(next.years[year][key]).not.toHaveProperty("Groceries");
      expect(next.years[year].values.Payroll).toEqual(original.years[year].values.Payroll);
    } else {
      expect(next.years[year].months[1].transactions).toEqual([]);
      expect(next.years[year].months[1].manualEntries).toEqual({ Payroll: 1200 });
    }
    const otherYear = year === 2024 ? 2025 : 2024;
    expect(amounts(next)[otherYear]).toEqual(amounts(original)[otherYear]);
    expect(config).toEqual(original);
  });

  it("deletes manual entries, static refunds, zero cells, notes and import sources without deleting other batch transactions", () => {
    const config = libraryFixture();
    const month = config.years[2025].months[1];
    Object.assign(month, {
      manualEntries: { ...month.manualEntries, Groceries: -11 },
      manualEntryItemIds: { ...month.manualEntryItemIds, Groceries: "groceries" },
      manualEntryMeta: { ...month.manualEntryMeta, Groceries: { updatedAt: NOW } },
      imports: [
        {
          id: "batch",
          importedAt: NOW,
          hash: "synthetic:2025:1",
          fileName: "fixture.csv",
          counts: { imported: 2 },
        },
      ],
    });
    month.transactions[0].importBatchId = "batch";
    month.transactions[0].notes = "Removed note";
    month.transactions.push({
      ...copy(month.transactions[0]),
      id: "other",
      tag: "Payroll",
      tagItemId: "pay",
      amount: 15,
    });
    config.imports.appliedHashes = ["synthetic:2025:1"];
    config.tagHealthWarnings = [
      { id: "old", year: 2025, targetItem: "Groceries", manualAmount: -11 },
    ];
    const next = remove(config);
    expect(next.years[2025].months[1].transactions.map((tx) => tx.id)).toEqual(["other"]);
    for (const key of ["manualEntries", "manualEntryItemIds", "manualEntryMeta"])
      expect(next.years[2025].months[1][key]).not.toHaveProperty("Groceries");
    expect(next.years[2025].months[1].imports).toEqual(month.imports);
    expect(next.imports).toEqual(config.imports);
    expect(next.tagHealthWarnings).toEqual([]);
    expect(next.years[2025].rowDeletionTombstones.groceries).toEqual({
      kind: "item",
      deletedAt: NOW,
      alias: "Groceries",
      transactionIds: ["bank-row"],
      causeIds: [next.deletionEvents[0].id],
    });
  });

  it.each(merges)(
    "%s blocks later stale row edits, phantom children and changed financial amounts in both delivery orders",
    (_, merge) => {
      const config = libraryFixture();
      const removed = remove(config, placement("group"));
      const peer = copy(config);
      const group = peer.years[2025].groups[1];
      group.updatedAt = LATER;
      group.categories[0].items.push({ id: "unseen", name: "Unseen", updatedAt: LATER });
      const month = peer.years[2025].months[1];
      month.transactions[0].updatedAt = LATER;
      month.transactions[0].amount = -999;
      month.transactions.push({
        ...copy(month.transactions[0]),
        id: "unseen-tx",
        tag: "Unseen",
        tagItemId: "unseen",
      });
      for (const pair of [
        [removed, peer],
        [peer, removed],
      ]) {
        const next = merge(...pair);
        expect(next.years[2025].groups.map((entry) => entry.id)).toEqual(["income"]);
        expect(next.years[2025].months[1].transactions).toEqual([]);
        expect(next.years[2025].rowDeletionTombstones.unseen.kind).toBe("item");
        expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
        expect(amounts(next)[2024]).toEqual(amounts(config)[2024]);
      }
    }
  );

  it.each(merges)(
    "%s preserves static namespace parity and terminal barriers across replay",
    (_, merge) => {
      const config = libraryFixture();
      const removed = remove(config, placement("item", 2024));
      const peer = copy(config);
      peer.years[2024].values.Groceries[0] = -999;
      peer.years[2024].staticValueMeta.Groceries[0] = LATER;
      for (const next of [merge(removed, peer), merge(peer, removed)]) {
        for (const key of ["values", "valueItemIds", "staticValueMeta"])
          expect(next.years[2024][key]).not.toHaveProperty("Groceries");
        expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
      }
    }
  );

  it.each(merges)(
    "%s globally deletes a custom purpose plus concurrent new uses, but never defaults",
    (_, merge) => {
      const config = prepareBudgetLibrary(libraryFixture());
      const id = definition(config);
      const impact = getBudgetLibraryDefinitionImpact(config, id);
      expect(impact.years).toEqual(["2024", "2025"]);
      const removed = deleteBudgetLibraryDefinition(config, id, {
        timestamp: NOW,
        expectedImpact: impact.signature,
      }).config;
      const peer = addBudgetLibraryPlacement(
        config,
        { year: 2025, kind: "category", definitionId: id, parentId: "expenses" },
        { timestamp: LATER, createId: ids("later") }
      ).config;
      peer.catalogLibrary.definitions.find((entry) => entry.id === id).updatedAt = LATER;
      for (const next of [merge(removed, peer), merge(peer, removed)]) {
        expect(
          getBudgetLibraryView(next).placements.filter((entry) => entry.definitionId === id)
        ).toEqual([]);
        expect(next.catalogLibrary.definitions.find((entry) => entry.id === id).deletedAt).toBe(
          NOW
        );
        expect(next.years[2025].months[1].transactions).toEqual([]);
        expect(next.years[2024].values).not.toHaveProperty("Groceries");
        expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
      }
      expect(getBudgetLibraryDefinitionImpact(config, "builtin:category:income.salary")).toBeNull();
    }
  );

  it("rejects stale confirmation after amount, note, membership, incarnation, or replacement changes", () => {
    const config = libraryFixture();
    const request = placement("group");
    const expectedImpact = getBudgetLibraryPlacementImpact(config, request).signature;
    const mutations = [
      (value) => {
        value.years[2025].months[1].transactions[0].amount = -99;
      },
      (value) => {
        value.years[2025].months[1].transactions[0].notes = "Changed";
      },
      (value) => {
        value.years[2025].groups[1].categories[0].items.push({ id: "child", name: "Child" });
      },
      (value) => {
        value.years[2025].incarnationId = "replacement";
      },
      (value) => {
        value.replacementId = "replacement";
      },
    ];
    for (const mutate of mutations) {
      const changed = copy(config);
      mutate(changed);
      expect(
        deleteBudgetLibraryPlacement(changed, request, { timestamp: NOW, expectedImpact })
      ).toBeNull();
    }
  });

  it("does not reinterpret legacy retirement, archive, schema tombstones, or unbound money", () => {
    const config = prepareBudgetLibrary(libraryFixture());
    const id = definition(config);
    const retired = setBudgetLibraryDefinitionRetired(config, id, true, NOW);
    retired.years[2024].schemaTombstones = { groceries: NOW };
    retired.years[2024].groups[1].categories[0].items[0].archived = true;
    const money = copy(amounts(retired));
    expect(amounts(reconcileBudgetFinancialIdentities(retired))).toEqual(money);
    const unbound = libraryFixture();
    unbound.years[2025].months[1].transactions[0].tagItemId = null;
    expect(remove(unbound).years[2025].months[1].transactions).toHaveLength(1);
  });

  it("does not remove unrelated warning records when a deleted item has no alias metadata", () => {
    const config = libraryFixture();
    config.years[2025].rowDeletionTombstones = { missing: { kind: "item", deletedAt: NOW } };
    config.tagHealthWarnings = [{ id: "unrelated", year: 2025, message: "Unrelated" }];
    expect(reconcileBudgetFinancialIdentities(config).tagHealthWarnings).toEqual(
      config.tagHealthWarnings
    );
  });

  it("atomically deselects both builtin reference kinds and retains a clean reusable purpose", () => {
    const config = libraryFixture();
    for (const kind of ["category", "item"]) {
      const node =
        kind === "category"
          ? config.years[2025].groups[1].categories[0]
          : config.years[2025].groups[1].categories[0].items[0];
      node.libraryDefinitionId = `builtin:${kind}:food.groceries`;
    }
    const impact = getBudgetLibraryDefinitionUsesImpact(
      config,
      2025,
      "builtin:item:food.groceries"
    );
    expect(impact.rowCount).toBe(2);
    const next = deleteBudgetLibraryDefinitionUses(
      config,
      2025,
      "builtin:category:food.groceries",
      { timestamp: NOW, expectedImpact: impact.signature }
    ).config;
    expect(next.years[2025].groups[1].categories).toEqual([]);
    const added = addBudgetLibraryPlacement(
      next,
      {
        year: 2025,
        kind: "item",
        definitionId: "builtin:category:food.groceries",
        parentId: "salary",
      },
      { timestamp: LATER, createId: ids() }
    );
    expect(added).toBeNull();
  });
});
