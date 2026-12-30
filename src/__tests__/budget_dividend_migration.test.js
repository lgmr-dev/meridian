import { describe, expect, it } from "vitest";
import {
  applyBudgetMountMigration,
  computeMonthValues,
  mergeBudgetDraftWithIncoming,
} from "../features/budget/useBudgetConfig";
import { mergeBudget } from "../features/budget/persistedMerge";
import {
  migrateBudgetFinancialIdentity,
  migrateBudgetSchema,
  validateBudgetConfig,
} from "../features/budget/schema";

const MIGRATIONS = [
  ["Renda Passiva Alex", "Dividendos Alex", 120, "Synthetic Broker Alex"],
  ["Renda Passiva Sam", "Dividendos Sam", 60, "Synthetic Broker Sam"],
  ["Renda Passiva Conjunta", "Dividendos Joint", 30, "Synthetic Broker Joint"],
];

function tx(id, legacyTag, amount, payee) {
  return {
    id,
    date: "2026-01-15",
    bank: "IBKR",
    payee,
    description: "",
    amount,
    currency: "EUR",
    tag: legacyTag,
    note: "",
  };
}

function dynamicBudgetConfig(manualEntries = {}) {
  return {
    baseCurrency: "EUR",
    fxRates: { "BRL/EUR": 0.165 },
    decimals: 0,
    availableTags: [],
    imports: { appliedHashes: [] },
    yearTombstones: {},
    years: {
      2025: {
        type: "static",
        groups: [{ name: "Income", type: "income", categories: [] }],
        values: { "Renda Passiva Alex": new Array(12).fill(1) },
      },
      2026: {
        type: "dynamic",
        groups: [
          {
            name: "Income",
            type: "income",
            categories: [
              {
                name: "Dividends",
                items: MIGRATIONS.map(([, targetItem]) => ({ name: targetItem })),
              },
            ],
          },
        ],
        months: {
          1: {
            transactions: MIGRATIONS.map(([legacyTag, , amount, payee], idx) =>
              tx(`tx-${idx}`, legacyTag, amount, payee)
            ),
            manualEntries,
          },
        },
      },
    },
  };
}

describe("Budget dividend tag migration", () => {
  it("retags exact matches, removes duplicate manual entries, and preserves item totals", () => {
    const cfg = dynamicBudgetConfig({
      "Dividendos Alex": 120,
      "Dividendos Sam": 60,
      "Dividendos Joint": 30,
    });
    const before = computeMonthValues(cfg.years["2026"].months["1"], cfg.fxRates);

    const migrated = applyBudgetMountMigration(cfg);
    const month = migrated.years["2026"].months["1"];
    const after = computeMonthValues(month, migrated.fxRates);

    for (const [legacyTag, targetItem, amount] of MIGRATIONS) {
      expect(before[targetItem]).toBeCloseTo(amount, 6);
      expect(after[targetItem]).toBeCloseTo(amount, 6);
      expect(after[legacyTag]).toBeUndefined();
      expect(month.manualEntries[targetItem]).toBeUndefined();
      expect(month.transactions.some((candidate) => candidate.tag === legacyTag)).toBe(false);
      expect(month.transactions.some((candidate) => candidate.tag === targetItem)).toBe(true);
    }
    expect(migrated.tagHealthWarnings).toEqual([]);
  });

  it("atomically stamps dividend identity and a causally newer manual deletion", () => {
    const cfg = dynamicBudgetConfig({ "Dividendos Alex": 120 });
    cfg.years[2026].months[1].transactions = [
      {
        ...tx("tx-alex", "Renda Passiva Alex", 120, "Synthetic Broker Alex"),
        tagItemId: null,
        created: "1970-01-01T00:00:00.000Z",
        updatedAt: "1970-01-01T00:00:00.000Z",
      },
    ];
    cfg.years[2026].months[1].manualEntryMeta = {
      "Dividendos Alex": { updatedAt: "1970-01-01T00:00:00.000Z" },
    };
    const stale = migrateBudgetFinancialIdentity(
      migrateBudgetSchema(JSON.parse(JSON.stringify(cfg)))
    );
    const migrated = applyBudgetMountMigration(cfg);
    const month = migrated.years[2026].months[1];
    const target = migrated.years[2026].groups[0].categories[0].items[0];

    expect(month.transactions[0]).toMatchObject({
      tag: "Dividendos Alex",
      tagItemId: target.id,
    });
    expect(Date.parse(month.transactions[0].updatedAt)).toBeGreaterThan(0);
    expect(month.manualEntries["Dividendos Alex"]).toBeUndefined();
    expect(month.manualEntryItemIds["Dividendos Alex"]).toBe(target.id);
    expect(Date.parse(month.manualEntryMeta["Dividendos Alex"].deletedAt)).toBeGreaterThan(0);
    expect(validateBudgetConfig(migrated, { allowLegacy: false })).toEqual([]);

    for (const merged of [mergeBudget(stale, migrated), mergeBudget(migrated, stale)]) {
      const mergedMonth = merged.years[2026].months[1];
      expect(mergedMonth.transactions[0]).toMatchObject({
        tag: "Dividendos Alex",
        tagItemId: target.id,
      });
      expect(mergedMonth.manualEntries["Dividendos Alex"]).toBeUndefined();
      expect(mergedMonth.manualEntryMeta["Dividendos Alex"].deletedAt).toBeTruthy();
    }
  });

  it("keeps mismatched manual entries and records a tag-health warning", () => {
    const cfg = dynamicBudgetConfig({ "Dividendos Alex": 100 });
    cfg.years["2026"].months["1"].transactions = [
      tx("tx-alex", "Renda Passiva Alex", 120, "Synthetic Broker Alex"),
    ];

    const migrated = applyBudgetMountMigration(cfg);
    const month = migrated.years["2026"].months["1"];
    const values = computeMonthValues(month, migrated.fxRates);

    expect(month.transactions[0].tag).toBe("Dividendos Alex");
    expect(month.manualEntries["Dividendos Alex"]).toBe(100);
    expect(values["Dividendos Alex"]).toBeCloseTo(220, 6);
    expect(migrated.tagHealthWarnings).toHaveLength(1);
    expect(migrated.tagHealthWarnings[0]).toMatchObject({
      code: "dividend-tag-migration-manual-mismatch",
      year: 2026,
      month: 1,
      legacyTag: "Renda Passiva Alex",
      targetItem: "Dividendos Alex",
      transactionAmount: 120,
      manualAmount: 100,
    });
  });

  it("preserves a migrated mismatch warning across dirty-draft merge and save preparation", () => {
    const imported = dynamicBudgetConfig({ "Dividendos Alex": 100 });
    imported.years[2026].months[1].transactions = [
      tx("tx-alex", "Renda Passiva Alex", 120, "Synthetic Broker Alex"),
    ];
    const migrated = applyBudgetMountMigration(imported);
    const dirtyDraft = applyBudgetMountMigration({
      baseCurrency: "EUR",
      fxRates: { "BRL/EUR": 0.165 },
      decimals: 0,
      availableTags: [],
      imports: { appliedHashes: [] },
      yearTombstones: {},
      years: { 2027: { type: "static", groups: [], values: {} } },
    });

    const merged = mergeBudgetDraftWithIncoming(dirtyDraft, migrated);
    const month = merged.years[2026].months[1];
    const values = computeMonthValues(
      month,
      merged.fxRates,
      merged.baseCurrency,
      merged.fxRatesByDate,
      merged.years[2026]
    );

    expect(values["Dividendos Alex"]).toBeCloseTo(220, 6);
    expect(merged.tagHealthWarnings).toEqual(migrated.tagHealthWarnings);
    expect(applyBudgetMountMigration(merged).tagHealthWarnings).toEqual(migrated.tagHealthWarnings);
  });

  it("orders explicit mismatch-warning removal by its top-level clock", () => {
    const warning = applyBudgetMountMigration(
      (() => {
        const config = dynamicBudgetConfig({ "Dividendos Alex": 100 });
        config.years[2026].months[1].transactions = [
          tx("tx-alex", "Renda Passiva Alex", 120, "Synthetic Broker Alex"),
        ];
        return config;
      })()
    );
    warning._mergeMeta = {
      topLevel: { tagHealthWarnings: "2026-08-30T10:00:00.000Z" },
      years: {},
    };
    const removed = JSON.parse(JSON.stringify(warning));
    removed.tagHealthWarnings = [];
    removed._mergeMeta.topLevel.tagHealthWarnings = "2026-08-30T10:05:00.000Z";

    for (const [local, incoming] of [
      [warning, removed],
      [removed, warning],
    ]) {
      expect(mergeBudgetDraftWithIncoming(local, incoming).tagHealthWarnings).toEqual([]);
    }
  });

  it("compares foreign dividends in the configured base currency", () => {
    const cfg = dynamicBudgetConfig({ "Dividendos Alex": 20 });
    cfg.fxRatesByDate = {
      "BRL/EUR": {
        "2026-01-15": { rate: 0.2, date: "2026-01-15", fetchedAt: "2026-01-16T00:00:00Z" },
      },
    };
    cfg.years["2026"].months["1"].transactions = [
      { ...tx("tx-alex", "Renda Passiva Alex", 100, "Synthetic Broker Alex"), currency: "BRL" },
    ];

    const migrated = applyBudgetMountMigration(cfg);
    const month = migrated.years["2026"].months["1"];
    const values = computeMonthValues(
      month,
      migrated.fxRates,
      migrated.baseCurrency,
      migrated.fxRatesByDate,
      migrated.years["2026"]
    );

    expect(month.transactions[0].tag).toBe("Dividendos Alex");
    expect(month.manualEntries["Dividendos Alex"]).toBeUndefined();
    expect(values["Dividendos Alex"]).toBeCloseTo(20, 6);
    expect(migrated.tagHealthWarnings).toEqual([]);
  });

  it("does not use nominal cross-currency equality to delete a manual dividend", () => {
    const cfg = dynamicBudgetConfig({ "Dividendos Alex": 100 });
    cfg.fxRatesByDate = {
      "BRL/EUR": {
        "2026-01-15": { rate: 0.2, date: "2026-01-15", fetchedAt: "2026-01-16T00:00:00Z" },
      },
    };
    cfg.years["2026"].months["1"].transactions = [
      { ...tx("tx-alex", "Renda Passiva Alex", 100, "Synthetic Broker Alex"), currency: "BRL" },
    ];

    const migrated = applyBudgetMountMigration(cfg);

    expect(migrated.years["2026"].months["1"].manualEntries["Dividendos Alex"]).toBe(100);
    expect(migrated.tagHealthWarnings[0]).toMatchObject({
      code: "dividend-tag-migration-manual-mismatch",
      transactionAmount: 20,
      manualAmount: 100,
    });
    expect(validateBudgetConfig(migrated, { allowLegacy: false })).toEqual([]);
    expect(migrated.tagHealthWarnings[0].message).toContain("EUR 20.00");
  });

  it("defers a foreign dividend migration until its dated FX rate is available", () => {
    const cfg = dynamicBudgetConfig({ "Dividendos Alex": 20 });
    cfg.fxRatesByDate = {};
    cfg.years["2026"].months["1"].transactions = [
      { ...tx("tx-alex", "Renda Passiva Alex", 100, "Synthetic Broker Alex"), currency: "BRL" },
    ];

    const deferred = applyBudgetMountMigration(cfg);

    expect(deferred.years["2026"].months["1"].transactions[0].tag).toBe("Renda Passiva Alex");
    expect(deferred.years["2026"].months["1"].manualEntries["Dividendos Alex"]).toBe(20);
    expect(deferred.tagHealthWarnings[0]).toMatchObject({
      code: "dividend-tag-migration-fx-unavailable",
      legacyTag: "Renda Passiva Alex",
      targetItem: "Dividendos Alex",
    });
  });

  it("defers migration when converted dividend arithmetic exceeds the supported range", () => {
    const cfg = dynamicBudgetConfig({ "Dividendos Alex": 1 });
    cfg.fxRatesByDate = {
      "BRL/EUR": {
        "2026-01-15": { rate: 2, date: "2026-01-15", fetchedAt: "2026-01-16T00:00:00Z" },
      },
    };
    cfg.years["2026"].months["1"].transactions = [
      { ...tx("tx-alex", "Renda Passiva Alex", 1e308, "Synthetic Broker Alex"), currency: "BRL" },
    ];

    const deferred = applyBudgetMountMigration(cfg);

    expect(deferred.years["2026"].months["1"].transactions[0].tag).toBe("Renda Passiva Alex");
    expect(deferred.years["2026"].months["1"].manualEntries["Dividendos Alex"]).toBe(1);
    expect(deferred.tagHealthWarnings[0]).toMatchObject({
      code: "dividend-tag-migration-arithmetic-unavailable",
      legacyTag: "Renda Passiva Alex",
      targetItem: "Dividendos Alex",
    });
  });

  it("is idempotent when run more than once", () => {
    const cfg = dynamicBudgetConfig({
      "Dividendos Alex": 120,
      "Dividendos Sam": 60,
      "Dividendos Joint": 30,
    });

    const once = applyBudgetMountMigration(cfg);
    const twice = applyBudgetMountMigration(once);

    expect(twice).toEqual(once);
  });

  it("normalizes legacy string warning periods before strict validation", () => {
    const cfg = dynamicBudgetConfig();
    cfg.tagHealthWarnings = [
      {
        id: "legacy-warning",
        code: "dividend-tag-migration-manual-mismatch",
        year: "2026",
        month: "1",
        message: "Synthetic legacy warning",
      },
    ];

    const migrated = applyBudgetMountMigration(cfg);

    expect(migrated.tagHealthWarnings[0]).toMatchObject({ year: 2026, month: 1 });
    expect(validateBudgetConfig(migrated, { allowLegacy: false })).toEqual([]);
  });

  it("preserves static financial values while adding schema identity metadata", () => {
    const cfg = dynamicBudgetConfig({
      "Dividendos Alex": 120,
      "Dividendos Sam": 60,
      "Dividendos Joint": 30,
    });
    const staticBefore = JSON.parse(JSON.stringify(cfg.years["2025"]));

    const migrated = applyBudgetMountMigration(cfg);

    expect(migrated.years["2025"].type).toBe(staticBefore.type);
    expect(migrated.years["2025"].values).toEqual(staticBefore.values);
    expect(
      migrated.years["2025"].groups.map((group) => ({
        name: group.name,
        type: group.type,
        categories: group.categories.map((category) => ({
          name: category.name,
          items: category.items.map((item) => ({ name: item.name })),
        })),
      }))
    ).toEqual(staticBefore.groups);
    expect(migrated.years["2025"].groups[0].id).toMatch(/^legacy-group-/);
  });
});
