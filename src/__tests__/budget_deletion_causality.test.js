import { describe, expect, it } from "vitest";
import * as deletion from "../features/budget/deletion";
import {
  addBudgetLibraryPlacement,
  deleteBudgetLibraryDefinition,
  deleteBudgetLibraryPlacement,
  getBudgetLibraryDefinitionImpact,
  getBudgetLibraryPlacementImpact,
  getBudgetLibraryView,
  prepareBudgetLibrary,
  renameBudgetLibraryPlacement,
} from "../features/budget/library";
import { validateBudgetConfig } from "../features/budget/schema";
import { mergeBudget } from "../features/budget/persistedMerge";
import {
  computeBudgetYearStats,
  mergeBudgetDraftWithIncoming,
  prepareBudgetPersistedBoundary,
} from "../features/budget/useBudgetConfig";
import { BEFORE, copy, ids, libraryFixture } from "./fixtures/budgetLibrary";

const ADDED = "2000-01-05T00:00:00.000Z";
const MOVED = "2000-01-07T00:00:00.000Z";
const DELETED = "2000-01-09T00:00:00.000Z";
const permutations = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];
const mergers = [
  ["persisted", mergeBudget],
  ["dirty draft", mergeBudgetDraftWithIncoming],
];

function baseFixture() {
  const cfg = libraryFixture();
  cfg.years[2025].groups[1].categories.push({
    id: "elsewhere",
    name: "Elsewhere",
    items: [],
    updatedAt: BEFORE,
  });
  return prepareBudgetLibrary(cfg);
}

function removeRow(cfg, kind = "item", id = "groceries") {
  const request = { year: 2025, kind, id };
  const impact = getBudgetLibraryPlacementImpact(cfg, request);
  expect(impact).not.toBeNull();
  const result = deleteBudgetLibraryPlacement(cfg, request, {
    timestamp: DELETED,
    expectedImpact: impact.signature,
  });
  expect(result.deleted).toBe(true);
  return result.config;
}

function removeDefinition(cfg, definitionId) {
  const impact = getBudgetLibraryDefinitionImpact(cfg, definitionId);
  expect(impact).not.toBeNull();
  const result = deleteBudgetLibraryDefinition(cfg, definitionId, {
    timestamp: DELETED,
    expectedImpact: impact.signature,
  });
  expect(result.deleted).toBe(true);
  return result.config;
}

function lateTransaction(cfg, itemId = "groceries", alias = "Groceries") {
  const next = copy(cfg);
  next.years[2025].months[1].transactions.push({
    ...copy(next.years[2025].months[1].transactions[0]),
    id: "late",
    amount: -25.75,
    tag: alias,
    tagItemId: itemId,
    updatedAt: ADDED,
  });
  return next;
}

function retag(cfg, timestamp = MOVED) {
  const next = copy(cfg);
  Object.assign(
    next.years[2025].months[1].transactions.find(({ id }) => id === "late"),
    {
      tag: "Payroll",
      tagItemId: "pay",
      updatedAt: timestamp,
    }
  );
  return next;
}

function everyDelivery(merge, inputs, check) {
  const originals = copy(inputs);
  let canonical;
  for (const input of inputs)
    expect(validateBudgetConfig(input, { allowLegacy: false })).toEqual([]);
  for (const [i, j, k] of permutations) {
    const outcomes = [
      merge(merge(inputs[i], inputs[j]), inputs[k]),
      merge(inputs[i], merge(inputs[j], inputs[k])),
    ];
    for (const result of outcomes) {
      expect(validateBudgetConfig(result, { allowLegacy: false })).toEqual([]);
      check(result);
      if (canonical === undefined) canonical = copy(result);
      else expect(result).toEqual(canonical);
    }
  }
  expect(inputs).toEqual(originals);
}

function assertFinancials(
  cfg,
  { lateItem = null, lateYear = 2025, deletedDefinition = false, payrollDeleted = false } = {}
) {
  const transactions = Object.entries(cfg.years).flatMap(([year, data]) =>
    Object.values(data.months || {}).flatMap((month) =>
      month.transactions.map(({ id, amount, tagItemId }) => ({
        year: Number(year),
        id,
        amount,
        tagItemId,
      }))
    )
  );
  expect(transactions).toEqual(
    lateItem ? [{ year: lateYear, id: "late", amount: -25.75, tagItemId: lateItem }] : []
  );
  expect(cfg.years[2025].months[1].manualEntries).toEqual(payrollDeleted ? {} : { Payroll: 1200 });
  expect(cfg.years[2024].values.Payroll[0]).toBe(1000);
  if (deletedDefinition) expect(cfg.years[2024].values).not.toHaveProperty("Groceries");
  else expect(cfg.years[2024].values.Groceries[0]).toBe(-40);
  for (const year of [2025, ...(cfg.years[2026] ? [2026] : [])]) {
    const stats = computeBudgetYearStats(
      cfg.years[year],
      {},
      "EUR",
      {},
      year,
      new Date("2027-01-01")
    );
    const incomeItem = ["pay", "other-pay"].includes(lateItem);
    expect(stats.totalIncome[0]).toBe(
      (payrollDeleted && year === 2025 ? 0 : 1200) - (incomeItem && lateYear === year ? 25.75 : 0)
    );
    expect(stats.totalExpenses[0]).toBe(lateItem && !incomeItem && lateYear === year ? -25.75 : 0);
  }
}

function withoutCausalMetadata(cfg) {
  const legacy = copy(cfg);
  delete legacy.deletionEvents;
  for (const data of Object.values(legacy.years)) {
    delete data.deletionRelations;
    for (const row of Object.values(data.rowDeletionTombstones || {})) delete row.causeIds;
  }
  return legacy;
}

describe.each(mergers)("Budget deletion causality: %s", (_, merge) => {
  it("a static winner cannot retain losing dynamic transaction deletion evidence", () => {
    const base = baseFixture();
    const added = lateTransaction(base);
    const changed = copy(base);
    changed.years[2025] = copy(base.years[2024]);
    changed._mergeMeta = { years: { 2025: { __year: MOVED, type: MOVED } } };
    const authored = deletion.observeBudgetDeletionRelations(changed, added);
    everyDelivery(merge, [removeRow(base), added, authored], (cfg) => {
      expect(cfg.years[2025].type).toBe("static");
      expect(cfg.years[2025].values).toEqual({ Payroll: base.years[2024].values.Payroll });
      expect(cfg.years[2025].deletionRelations.transactions).toEqual([]);
      expect(cfg.years[2025].rowDeletionTombstones.groceries.transactionIds).toEqual([]);
    });
  });

  it.each([ADDED, MOVED])(
    "retains aliases for warning cleanup, not cascade authority: %s",
    (clock) => {
      const base = baseFixture();
      base.tagHealthWarnings = ["Zulu", "Alpha"].map((alias) => ({
        id: alias,
        year: 2025,
        code: "needs-review",
        message: "Synthetic warning",
        targetItem: alias,
        transactionAmount: -25.75,
      }));
      const added = lateTransaction(base, "late-child", "Zulu");
      added.years[2025].groups[1].categories[0].items.push({
        id: "late-child",
        name: "Zulu",
        updatedAt: ADDED,
      });
      const renamed = copy(added);
      Object.assign(renamed.years[2025].groups[1].categories[0].items[1], {
        name: "Alpha",
        updatedAt: clock,
      });
      const observed = deletion.observeBudgetDeletionRelations(renamed, added);
      everyDelivery(merge, [removeRow(base, "category", "food"), added, observed], (cfg) => {
        expect(cfg.years[2025].months[1].transactions).toEqual([]);
        expect(cfg.tagHealthWarnings).toEqual([]);
        expect(cfg.years[2025].rowDeletionTombstones["late-child"].alias).toBe("Zulu");
      });
    }
  );

  it.each(["group", "category", "item"])(
    "resolves implicit legacy %s deletion without inventing a fork",
    (kind) => {
      const original = libraryFixture();
      const id = { group: "expenses", category: "food", item: "groceries" }[kind];
      const view = getBudgetLibraryView(original);
      const definitionId = view.placements.find(
        (entry) => entry.year === "2025" && entry.id === id
      ).definitionId;
      original.catalogLibrary = {
        version: 1,
        definitions: [copy(view.definitions.find((definition) => definition.id === definitionId))],
      };
      const observed = deletion.observeBudgetDeletionRelations(original);
      const removed = copy(observed);
      Object.assign(removed.catalogLibrary.definitions[0], {
        deletedAt: DELETED,
        updatedAt: DELETED,
        retired: true,
      });
      deletion.applyBudgetDeletionBarriers(removed);
      everyDelivery(merge, [removed, original, observed], (cfg) => {
        expect(cfg.years[2025].months[1].transactions).toEqual([]);
        expect(cfg.years[2024].values.Groceries).toBeUndefined();
        expect(cfg.years[2025].months[1].manualEntries.Payroll).toBe(1200);
      });
      const forked = copy(observed);
      getBudgetLibraryView(forked).placements.find(
        (entry) => entry.year === "2025" && entry.id === id
      ).node.name = "New purpose";
      const authored = deletion.observeBudgetDeletionRelations(forked, observed);
      expect(() => merge(removed, authored)).toThrow(/ambiguous/);
      expect(() => merge(authored, removed)).toThrow(/ambiguous/);
    }
  );

  it("converges independent deletion and unseen legacy retag in all delivery orders", () => {
    const base = baseFixture();
    const added = lateTransaction(base);
    const moved = retag(added);
    everyDelivery(merge, [removeRow(base), added, moved], (cfg) => assertFinancials(cfg));
  });

  it.each([ADDED, MOVED])(
    "preserves a departure observed before deletion, including equal clocks: %s",
    (timestamp) => {
      const added = lateTransaction(baseFixture());
      const moved = deletion.observeBudgetDeletionRelations(retag(added, timestamp), added);
      const deleted = removeRow(moved);
      everyDelivery(merge, [deleted, added, moved], (cfg) =>
        assertFinancials(cfg, { lateItem: "pay" })
      );
    }
  );

  it.each([false, true])(
    "applies the parent deletion causal cut to an unseen moved child: observed=%s",
    (observed) => {
      const base = baseFixture();
      let added = copy(base);
      added.years[2025].groups[1].categories[0].items.push({
        id: "late-child",
        name: "Late child",
        updatedAt: ADDED,
        order: 1,
      });
      added = lateTransaction(added, "late-child", "Late child");
      const moved = copy(added);
      const categories = moved.years[2025].groups[1].categories;
      const child = categories[0].items.pop();
      categories[1].items.push({ ...child, updatedAt: MOVED, order: 0 });
      const authored = deletion.observeBudgetDeletionRelations(moved, added);
      const deleted = removeRow(observed ? authored : base, "category", "food");
      everyDelivery(merge, [deleted, added, authored], (cfg) => {
        assertFinancials(cfg, { lateItem: observed ? "late-child" : null });
        expect(getBudgetLibraryView(cfg).placements.some(({ id }) => id === "late-child")).toBe(
          observed
        );
      });
    }
  );

  it.each([false, true])(
    "applies shared-definition deletion to an unseen fork: observed=%s",
    (observed) => {
      const base = baseFixture();
      const definitionId = getBudgetLibraryView(base).placements.find(
        (entry) => entry.year === "2025" && entry.kind === "item" && entry.id === "groceries"
      ).definitionId;
      const placement = addBudgetLibraryPlacement(
        base,
        {
          year: 2025,
          kind: "item",
          definitionId,
          parentId: "food",
        },
        { timestamp: ADDED, createId: ids("unseen") }
      );
      const item = getBudgetLibraryView(placement.config).placements.find(
        (entry) => entry.year === "2025" && entry.id === placement.id
      ).node;
      const added = lateTransaction(placement.config, item.id, item.name);
      const renamed = renameBudgetLibraryPlacement(
        added,
        {
          year: 2025,
          kind: "item",
          id: item.id,
          name: "Forked purpose",
        },
        { timestamp: MOVED, createId: ids("fork") }
      );
      const forked = deletion.observeBudgetDeletionRelations(renamed, added);
      const deleted = removeDefinition(observed ? forked : base, definitionId);
      everyDelivery(merge, [deleted, added, forked], (cfg) => {
        assertFinancials(cfg, { lateItem: observed ? item.id : null, deletedDefinition: true });
        expect(getBudgetLibraryView(cfg).placements.some(({ id }) => id === item.id)).toBe(
          observed
        );
      });
    }
  );

  it("does not extend a year-local causal deletion into a retagged destination year", () => {
    const base = baseFixture();
    base.years[2026] = copy(base.years[2025]);
    base.years[2026].months[1].transactions = [];
    const added = lateTransaction(base);
    const moved = copy(added);
    const month = moved.years[2025].months[1];
    const tx = month.transactions.pop();
    Object.assign(tx, {
      date: "2026-01-05",
      movedFromPeriod: "2025-01",
      updatedAt: MOVED,
      tag: "Payroll",
      tagItemId: "pay",
    });
    moved.years[2026].months[1].transactions.push(tx);
    const authored = deletion.observeBudgetDeletionRelations(moved, added);
    everyDelivery(merge, [removeRow(base), added, authored], (cfg) => {
      assertFinancials(cfg, { lateItem: "pay", lateYear: 2026 });
    });
  });

  it("retains known terminal transaction IDs when legacy peers lack relationship metadata", () => {
    const base = baseFixture();
    const added = copy(base);
    Object.assign(added.years[2025].months[1].transactions[0], {
      tag: "Payroll",
      tagItemId: "pay",
      updatedAt: ADDED,
    });
    const newer = copy(added);
    Object.assign(newer.years[2025].months[1].transactions[0], { amount: -99, updatedAt: MOVED });
    everyDelivery(merge, [withoutCausalMetadata(removeRow(base)), added, newer], (cfg) =>
      assertFinancials(cfg)
    );
  });

  it("rejects ambiguous old deletion cuts without consuming the only financial evidence", () => {
    const base = baseFixture();
    const added = lateTransaction(base);
    const moved = deletion.observeBudgetDeletionRelations(retag(added), added);
    const legacyDelete = withoutCausalMetadata(removeRow(base));
    expect(validateBudgetConfig(legacyDelete, { allowLegacy: false })).toEqual([]);
    expect(validateBudgetConfig(moved, { allowLegacy: false })).toEqual([]);
    const before = copy([legacyDelete, moved]);
    expect(() => merge(legacyDelete, moved)).toThrow(/ambiguous/i);
    expect(() => merge(moved, legacyDelete)).toThrow(/ambiguous/i);
    expect([legacyDelete, moved]).toEqual(before);
    expect(moved.years[2025].months[1].transactions.find(({ id }) => id === "late").amount).toBe(
      -25.75
    );
  });

  it.each([false, true])(
    "keeps exemptions specific to each deletion event: both departures observed=%s",
    (bothObserved) => {
      const initial = baseFixture();
      initial.years[2025].groups[0].categories[0].items.push({
        id: "other-pay",
        name: "Other income",
        updatedAt: BEFORE,
        order: 1,
      });
      const base = prepareBudgetLibrary(initial);
      const added = lateTransaction(base);
      const payroll = deletion.observeBudgetDeletionRelations(retag(added), added);
      const next = copy(payroll);
      Object.assign(
        next.years[2025].months[1].transactions.find(({ id }) => id === "late"),
        {
          tag: "Other income",
          tagItemId: "other-pay",
          updatedAt: "2000-01-08T00:00:00.000Z",
        }
      );
      const moved = deletion.observeBudgetDeletionRelations(next, payroll);
      const firstDelete = removeRow(payroll);
      const secondDelete = removeRow(bothObserved ? moved : payroll, "item", "pay");
      everyDelivery(merge, [firstDelete, secondDelete, moved], (cfg) =>
        assertFinancials(cfg, { lateItem: bothObserved ? "other-pay" : null, payrollDeleted: true })
      );
    }
  );

  it("does not synthesize a cascade by crossing one event's deleted child with another event's transaction cut", () => {
    const originallyElsewhere = baseFixture();
    const originalCategories = originallyElsewhere.years[2025].groups[1].categories;
    originalCategories[1].items.push(originalCategories[0].items.pop());
    originallyElsewhere.years[2025].months[1].transactions = [];
    const backInFood = copy(originallyElsewhere);
    const categories = backInFood.years[2025].groups[1].categories;
    categories[0].items.push({ ...categories[1].items.pop(), updatedAt: ADDED });
    const observedMove = deletion.observeBudgetDeletionRelations(backInFood, originallyElsewhere);
    const secondDelete = removeRow(observedMove, "category", "elsewhere");
    const added = copy(observedMove);
    added.years[2025].months[1].transactions.push({
      ...copy(libraryFixture().years[2025].months[1].transactions[0]),
      id: "late",
      updatedAt: ADDED,
    });
    const moved = deletion.observeBudgetDeletionRelations(retag(added), added);
    const firstDelete = removeRow(moved, "category", "food");
    everyDelivery(merge, [firstDelete, secondDelete, moved], (cfg) => {
      assertFinancials(cfg, { lateItem: "pay" });
      expect(
        getBudgetLibraryView(cfg).placements.some(
          ({ year, id }) => year === "2025" && id === "groceries"
        )
      ).toBe(false);
    });
  });
});

it("omits redundant new history but preserves equivalent history already authored by a peer", () => {
  const before = baseFixture();
  const current = copy(before);
  current.years[2025].catalogRevision = 2;
  const unchanged = deletion.observeBudgetDeletionRelations(current, before, current);
  expect(unchanged.years[2025].deletionRelations).toBeUndefined();
  const observed = deletion.observeBudgetDeletionRelations(before);
  const retained = deletion.observeBudgetDeletionRelations(current, before, observed);
  expect(retained.years[2025].deletionRelations).toEqual(observed.years[2025].deletionRelations);
});

it.each([
  "null",
  "version",
  "financial payload",
  "live row kind",
  "event target kind",
  "event cut kind",
])("rejects malformed causal relation metadata before legacy normalization: %s", (failure) => {
  const cfg = deletion.observeBudgetDeletionRelations(baseFixture());
  delete cfg.schemaVersion;
  if (failure === "null") cfg.years[2025].deletionRelations = null;
  else if (failure === "version") cfg.years[2025].deletionRelations.version = 2;
  else if (failure === "financial payload")
    cfg.years[2025].deletionRelations.transactions[0].amount = -25.75;
  else if (failure === "live row kind") {
    const relation = cfg.years[2025].deletionRelations.rows.find((row) => row.id === "pay");
    relation.kind = "category";
    relation.alias = null;
  } else {
    cfg.deletionEvents = removeRow(baseFixture()).deletionEvents;
    if (failure === "event target kind") cfg.deletionEvents[0].scope.targets[0].kind = "category";
    else {
      const relation = cfg.deletionEvents[0].contexts[0].preserveRows.find(
        (row) => row.id === "pay"
      );
      relation.kind = "category";
      relation.alias = null;
    }
  }
  const before = copy(cfg);
  expect(validateBudgetConfig(cfg).some(({ code }) => code === "catalog_library")).toBe(true);
  expect(() => prepareBudgetPersistedBoundary(cfg, cfg)).toThrow();
  expect(cfg).toEqual(before);
  expect(cfg.years[2025].months[1].transactions[0].amount).toBe(-25.75);
});
