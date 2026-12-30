import { describe, expect, it, vi } from "vitest";
import {
  budgetCausalTimestamp,
  budgetMergeTieKey,
  isValidBudgetTimestamp,
  makeLegacyBudgetId,
  migrateBudgetSchema,
  isBudgetItemNameReserved,
  reconcileBudgetFinancialIdentities,
  reconcileBudgetStructureTagIdentities,
  reconcileBudgetTransactionLocations,
  mergeBudgetSchemaTrees,
  mergeBudgetStaticValues,
  serializeLegacyBudgetIdParts,
  validateBudgetConfig,
} from "../features/budget/schema";
import { formatBudgetCurrency } from "../features/budget/BudgetContent";
import { formatBudgetDate, formatBudgetNumber } from "../features/budget/format";
import {
  applyBudgetMountMigration,
  prepareBudgetPersistedBoundary,
} from "../features/budget/useBudgetConfig";
import { isoTimestampMicroseconds } from "../utils/isoTimestamp";
import legacyIdVectors from "../../tests/fixtures/budget_legacy_id_vectors.json";

const clone = (value) => JSON.parse(JSON.stringify(value));
const TEST_CLOCK = "2000-01-01T00:00:00.000Z";

function validConfig() {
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
    years: {
      2026: {
        type: "dynamic",
        groups: [
          {
            id: "group-income",
            name: "Income",
            type: "income",
            updatedAt: TEST_CLOCK,
            categories: [
              {
                id: "category-work",
                name: "Work",
                updatedAt: TEST_CLOCK,
                items: [{ id: "item-salary", name: "Salary", updatedAt: TEST_CLOCK }],
              },
            ],
          },
        ],
        months: {
          1: {
            transactions: [
              {
                id: "tx-1",
                date: "2026-01-31",
                amount: 1000,
                currency: "EUR",
                tag: "Salary",
                tagItemId: "item-salary",
                updatedAt: TEST_CLOCK,
              },
            ],
            manualEntries: {},
            manualEntryItemIds: {},
            manualEntryMeta: {},
          },
        },
      },
    },
  };
}

function validStaticConfig() {
  const config = validConfig();
  config.years[2026] = {
    ...config.years[2026],
    type: "static",
    values: { Salary: [5000, ...new Array(11).fill(0)] },
    valueItemIds: { Salary: "item-salary" },
    staticValueMeta: { Salary: [TEST_CLOCK, ...new Array(11).fill(null)] },
  };
  delete config.years[2026].months;
  return config;
}

describe("Budget schema boundary", () => {
  it("matches the shared cross-runtime legacy identity vectors", () => {
    for (const vector of legacyIdVectors) {
      expect(serializeLegacyBudgetIdParts(vector.parts), vector.name).toBe(vector.payload);
      expect(makeLegacyBudgetId(vector.kind, ...vector.parts), vector.name).toBe(vector.expectedId);
    }
  });

  it("uses the same ASCII canonical key as the backend for equal-clock merge ties", () => {
    expect(budgetMergeTieKey({ z: [1, true, null], é: "😀" })).toBe(
      'o{"\\u00e9":s"\\ud83d\\ude00","z":a[d1,b1,n]}'
    );
  });

  it("formats authoritative totals in the configured base currency", () => {
    expect(formatBudgetCurrency(100, "USD", 0)).toContain("$");
    expect(formatBudgetCurrency(100, "USD", 0)).not.toContain("€");
    expect(formatBudgetCurrency(100, "BRL", 0)).toMatch(/R\$|BRL/);
    expect(formatBudgetCurrency(-0, "EUR", 2, "en")).not.toContain("-");
    expect(formatBudgetNumber(1234.5, "pt-BR", 2)).toBe("1.234,50");
    expect(formatBudgetDate("2026-01-31", "pt-BR")).toBe("31/01/2026");
  });
  it("accepts a valid complete config and rejects array-shaped years", () => {
    expect(validateBudgetConfig(validConfig(), { allowLegacy: false })).toEqual([]);
    expect(
      validateBudgetConfig({ ...validConfig(), years: [] }, { allowLegacy: false }).map(
        (entry) => entry.code
      )
    ).toContain("years_type");
  });

  it.each([
    [
      "empty static containers on a dynamic year",
      validConfig(),
      {
        values: {},
        valueItemIds: {},
        staticValueMeta: {},
      },
    ],
    [
      "populated static containers on a dynamic year",
      validConfig(),
      {
        values: { Dormant: [100, ...new Array(11).fill(0)] },
        valueItemIds: { Dormant: null },
        staticValueMeta: { Dormant: [TEST_CLOCK, ...new Array(11).fill(null)] },
      },
    ],
    ["an empty dynamic container on a static year", validStaticConfig(), { months: {} }],
    [
      "a populated dynamic container on a static year",
      validStaticConfig(),
      { months: clone(validConfig().years[2026].months) },
    ],
  ])("rejects exact-v2 %s", (_description, config, oppositeContainer) => {
    Object.assign(config.years[2026], oppositeContainer);

    expect(
      validateBudgetConfig(config, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("year_financial_container");

    delete config.schemaVersion;
    expect(
      validateBudgetConfig(config, { allowLegacy: true }).map((entry) => entry.code)
    ).not.toContain("year_financial_container");
  });

  it("additively migrates legacy structure-tag labels to stable generation references", () => {
    const config = validConfig();
    config.availableTags = ["Essential"];
    config.years[2026].groups[0].tags = ["Essential"];

    expect(validateBudgetConfig(config, { allowLegacy: false })).toEqual([]);
    expect(() => prepareBudgetPersistedBoundary(config, config)).not.toThrow();

    const migrated = applyBudgetMountMigration(config);
    const tagId = makeLegacyBudgetId("structure-tag", "Essential");
    expect(migrated.availableTagIds).toEqual({ Essential: tagId });
    expect(migrated.years[2026].groups[0].tagRefs).toEqual({ Essential: tagId });
    expect(validateBudgetConfig(migrated, { allowLegacy: false })).toEqual([]);
    expect(applyBudgetMountMigration(migrated)).toEqual(migrated);

    const invalid = clone(migrated);
    invalid.years[2026].groups[0].tagRefs.Essential = "superseded-generation";
    expect(
      validateBudgetConfig(invalid, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("structure_tag_reference");

    const partial = clone(migrated);
    delete partial.availableTagIds;
    expect(
      validateBudgetConfig(partial, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("structure_tag_reference");

    const hidden = validConfig();
    hidden.years[2026].groups[0].tags = ["Retired"];
    const hiddenMigrated = applyBudgetMountMigration(hidden);
    expect(hiddenMigrated.years[2026].groups[0].tagRefs).toEqual({
      Retired: makeLegacyBudgetId("structure-tag-orphan", "Retired"),
    });
    expect(validateBudgetConfig(hiddenMigrated, { allowLegacy: false })).toEqual([]);

    const readded = clone(hiddenMigrated);
    readded.availableTags = ["Retired"];
    readded.availableTagIds = { Retired: "tag-retired-v2" };
    expect(reconcileBudgetStructureTagIdentities(readded).years[2026].groups[0]).toMatchObject({
      tags: [],
      tagRefs: {},
    });
  });

  it.each([null, false, "", "100"])(
    "preserves an explicitly invalid legacy static cell for boundary rejection: %j",
    (invalidCell) => {
      const legacy = validStaticConfig();
      delete legacy.schemaVersion;
      legacy.years[2026].values.Salary[0] = invalidCell;

      const migrated = applyBudgetMountMigration(legacy);

      expect(migrated.years[2026].values.Salary[0]).toBe(invalidCell);
      expect(
        validateBudgetConfig(migrated, { allowLegacy: false }).map((entry) => entry.code)
      ).toContain("static_values");
      expect(() => prepareBudgetPersistedBoundary(legacy, legacy)).toThrow(TypeError);
    }
  );

  it.each([
    ["short", [5000]],
    ["long", new Array(13).fill(5000)],
  ])("preserves an explicitly %s legacy static series for boundary rejection", (_name, series) => {
    const legacy = validStaticConfig();
    delete legacy.schemaVersion;
    legacy.years[2026].values.Salary = series;

    const migrated = applyBudgetMountMigration(legacy);

    expect(migrated.years[2026].values.Salary).toHaveLength(series.length);
    expect(
      validateBudgetConfig(migrated, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("static_values");
    expect(() => prepareBudgetPersistedBoundary(legacy, legacy)).toThrow(TypeError);
  });

  it("rejects a static metadata-only alias before it can replace a live financial value", () => {
    const config = validStaticConfig();
    config.years[2026].valueItemIds["Former Salary"] = "item-salary";
    config.years[2026].staticValueMeta["Former Salary"] = [
      "2000-01-01T00:00:01.000Z",
      ...new Array(11).fill(null),
    ];

    expect(
      validateBudgetConfig(config, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("static_value_namespace");
    expect(reconcileBudgetFinancialIdentities(config).years[2026].values.Salary[0]).toBe(5000);
  });

  it("rejects an updated manual-entry alias without an owned value", () => {
    const config = validConfig();
    const month = config.years[2026].months[1];
    month.manualEntries.Salary = 5000;
    month.manualEntryItemIds.Salary = "item-salary";
    month.manualEntryMeta.Salary = { updatedAt: TEST_CLOCK };
    month.manualEntryItemIds["Former Salary"] = "item-salary";
    month.manualEntryMeta["Former Salary"] = { updatedAt: "2000-01-01T00:00:01.000Z" };

    expect(
      validateBudgetConfig(config, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("manual_entry_namespace");
    expect(
      reconcileBudgetFinancialIdentities(config).years[2026].months[1].manualEntries.Salary
    ).toBe(5000);
  });

  it("accepts legacy years without incarnation metadata and rejects partial incarnations", () => {
    expect(validateBudgetConfig(validConfig(), { allowLegacy: false })).toEqual([]);

    const complete = validConfig();
    complete.years[2026].incarnationId = "incarnation-2026";
    complete.years[2026].incarnationCreatedAt = TEST_CLOCK;
    expect(validateBudgetConfig(complete, { allowLegacy: false })).toEqual([]);

    const missingClock = validConfig();
    missingClock.years[2026].incarnationId = "incarnation-2026";
    expect(
      validateBudgetConfig(missingClock, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("year_incarnation");

    const missingId = validConfig();
    missingId.years[2026].incarnationCreatedAt = TEST_CLOCK;
    expect(
      validateBudgetConfig(missingId, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("year_incarnation");
  });

  it("rejects outer whitespace on every exact-v2 stable identity family", () => {
    const mutations = [
      (cfg) => {
        cfg.years[2026].incarnationId = " incarnation-2026 ";
        cfg.years[2026].incarnationCreatedAt = TEST_CLOCK;
      },
      (cfg) => {
        cfg.years[2026].groups[0].id = " group-income ";
      },
      (cfg) => {
        cfg.years[2026].groups[0].categories[0].id = " category-work ";
      },
      (cfg) => {
        cfg.years[2026].groups[0].categories[0].items[0].id = " item-salary ";
        cfg.years[2026].months[1].transactions[0].tagItemId = " item-salary ";
      },
      (cfg) => {
        cfg.years[2026].months[1].transactions[0].id = " tx-1 ";
      },
      (cfg) => {
        cfg.years[2026].months[1].transactions[0].tagItemId = " item-salary ";
      },
      (cfg) => {
        cfg.years[2026].months[1].imports = [
          { id: " batch-1 ", hash: "hash", importedAt: TEST_CLOCK },
        ];
      },
      (cfg) => {
        cfg.years[2026].months[1].transactions[0].importBatchId = " batch-1 ";
      },
    ];

    for (const mutate of mutations) {
      const cfg = validConfig();
      mutate(cfg);
      expect(validateBudgetConfig(cfg, { allowLegacy: false })).not.toEqual([]);
    }
  });

  it("rejects live financial labels bound to a missing or different stable item ID", () => {
    const transaction = validConfig();
    transaction.years[2026].months[1].transactions[0].tagItemId = "missing-item";
    expect(
      validateBudgetConfig(transaction, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("financial_reference_collision");

    const manual = validConfig();
    manual.years[2026].months[1].manualEntries.Salary = 1000;
    manual.years[2026].months[1].manualEntryItemIds = { Salary: "missing-item" };
    expect(
      validateBudgetConfig(manual, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("financial_reference_collision");

    const staticConfig = validConfig();
    staticConfig.years[2026] = {
      ...staticConfig.years[2026],
      type: "static",
      values: { Salary: [1000, ...new Array(11).fill(0)] },
      valueItemIds: { Salary: "missing-item" },
    };
    delete staticConfig.years[2026].months;
    expect(
      validateBudgetConfig(staticConfig, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("financial_reference_collision");
  });

  it("requires complete stable financial references in declared v2 payloads", () => {
    const transaction = validConfig();
    delete transaction.years[2026].months[1].transactions[0].tagItemId;
    expect(
      validateBudgetConfig(transaction, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("financial_reference_required");

    const manual = validConfig();
    manual.years[2026].months[1].manualEntries.Salary = 1000;
    expect(
      validateBudgetConfig(manual, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("financial_reference_required");

    const staticConfig = validConfig();
    staticConfig.years[2026] = {
      ...staticConfig.years[2026],
      type: "static",
      values: { Salary: [1000, ...new Array(11).fill(0)] },
      staticValueMeta: { Salary: [TEST_CLOCK, ...new Array(11).fill(null)] },
    };
    delete staticConfig.years[2026].months;
    expect(
      validateBudgetConfig(staticConfig, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("financial_reference_required");
  });

  it("requires semantic record clocks in declared v2 payloads", () => {
    const schema = validConfig();
    delete schema.years[2026].groups[0].updatedAt;
    expect(
      validateBudgetConfig(schema, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("schema_timestamp");

    const transaction = validConfig();
    delete transaction.years[2026].months[1].transactions[0].updatedAt;
    expect(
      validateBudgetConfig(transaction, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("transaction_timestamp");

    const manual = validConfig();
    manual.years[2026].months[1].manualEntries.Salary = 1000;
    manual.years[2026].months[1].manualEntryItemIds.Salary = "item-salary";
    expect(
      validateBudgetConfig(manual, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("manual_entry_meta");

    const staticConfig = validConfig();
    staticConfig.years[2026] = {
      ...staticConfig.years[2026],
      type: "static",
      values: { Salary: [1000, ...new Array(11).fill(0)] },
      valueItemIds: { Salary: "item-salary" },
      staticValueMeta: { Salary: new Array(12).fill(null) },
    };
    delete staticConfig.years[2026].months;
    expect(
      validateBudgetConfig(staticConfig, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("static_value_meta");

    const batch = validConfig();
    batch.years[2026].months[1].imports = [{ id: "batch-1", hash: "synthetic:2026-01" }];
    expect(
      validateBudgetConfig(batch, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("import_timestamp");
  });

  it("rejects ambiguous manual-entry lifecycle clocks", () => {
    const config = validConfig();
    config.years[2026].months[1].manualEntryItemIds.Salary = "item-salary";
    config.years[2026].months[1].manualEntryMeta.Salary = {
      updatedAt: "2000-01-01T00:00:01.000Z",
      deletedAt: "2000-01-01T00:00:02.000Z",
    };

    expect(
      validateBudgetConfig(config, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("manual_entry_meta");
  });

  it("rejects dated FX observed after its requested as-of date", () => {
    const impossible = validConfig();
    impossible.fxRatesByDate = {
      "USD/EUR": {
        "2026-01-04": {
          rate: 0.92,
          date: "2026-07-01",
          fetchedAt: "2026-01-04T10:00:00.000Z",
          provisional: false,
        },
      },
    };
    expect(
      validateBudgetConfig(impossible, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("dated_fx_provenance");

    const validEarlierObservation = clone(impossible);
    validEarlierObservation.fxRatesByDate["USD/EUR"]["2026-01-04"].date = "2026-01-02";
    expect(validateBudgetConfig(validEarlierObservation, { allowLegacy: false })).toEqual([]);
  });

  it("rejects an explicit false provisional flag that contradicts the FX fetch date", () => {
    const contradictory = validConfig();
    contradictory.fxRatesByDate = {
      "USD/EUR": {
        "2026-01-10": {
          rate: 0.92,
          date: "2026-01-07",
          fetchedAt: "2026-01-09T10:00:00.000Z",
          provisional: false,
        },
      },
    };
    expect(
      validateBudgetConfig(contradictory, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("dated_fx_provisional_coherence");

    const additiveLegacy = clone(contradictory);
    delete additiveLegacy.fxRatesByDate["USD/EUR"]["2026-01-10"].provisional;
    expect(validateBudgetConfig(additiveLegacy, { allowLegacy: false })).toEqual([]);

    const unsupportedFinality = clone(contradictory);
    delete unsupportedFinality.fxRatesByDate["USD/EUR"]["2026-01-10"].fetchedAt;
    expect(
      validateBudgetConfig(unsupportedFinality, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("dated_fx_provisional_coherence");

    const flaglessWithoutAcquisition = clone(unsupportedFinality);
    delete flaglessWithoutAcquisition.fxRatesByDate["USD/EUR"]["2026-01-10"].provisional;
    expect(validateBudgetConfig(flaglessWithoutAcquisition, { allowLegacy: false })).toEqual([]);

    const sameDayWithoutAcquisition = clone(unsupportedFinality);
    sameDayWithoutAcquisition.fxRatesByDate["USD/EUR"]["2026-01-10"].date = "2026-01-10";
    expect(validateBudgetConfig(sameDayWithoutAcquisition, { allowLegacy: false })).toEqual([]);

    const matureEarlierClose = clone(contradictory);
    matureEarlierClose.fxRatesByDate["USD/EUR"]["2026-01-10"].fetchedAt =
      "2026-01-10T10:00:00.000Z";
    expect(validateBudgetConfig(matureEarlierClose, { allowLegacy: false })).toEqual([]);

    const provenanceFreeFinality = validConfig();
    provenanceFreeFinality.fxRatesByDate = {
      "USD/EUR": {
        "2026-01-10": { rate: 0.92, provisional: false },
      },
    };
    expect(
      validateBudgetConfig(provenanceFreeFinality, { allowLegacy: false }).map(
        (entry) => entry.code
      )
    ).toContain("dated_fx_provisional_coherence");

    const additiveRateOnly = clone(provenanceFreeFinality);
    delete additiveRateOnly.fxRatesByDate["USD/EUR"]["2026-01-10"].provisional;
    expect(validateBudgetConfig(additiveRateOnly, { allowLegacy: false })).toEqual([]);

    const acquisitionOnly = clone(provenanceFreeFinality);
    acquisitionOnly.fxRatesByDate["USD/EUR"]["2026-01-10"].fetchedAt = "2026-01-10T10:00:00.000Z";
    expect(validateBudgetConfig(acquisitionOnly, { allowLegacy: false })).toEqual([]);
  });

  it("rejects exact-v2 semantic clocks beyond the bounded future-skew window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-09T00:00:00.000Z"));
    try {
      const bounded = validConfig();
      bounded.years[2026].groups[0].updatedAt = "2026-08-09T00:05:00.000Z";
      bounded.fxRatesByDate["BRL/EUR"] = {
        "2026-08-01": {
          rate: 0.165,
          date: "2026-08-01",
          fetchedAt: "2026-08-09T00:05:00.000Z",
          updatedAt: "2026-08-09T00:05:00.000Z",
        },
      };
      expect(validateBudgetConfig(bounded, { allowLegacy: false })).toEqual([]);

      const rejectedPaths = [
        [
          "years.2026.groups.0.updatedAt",
          (config, clock) => {
            config.years[2026].groups[0].updatedAt = clock;
          },
        ],
        [
          "years.2026.months.1.transactions.0.updatedAt",
          (config, clock) => {
            config.years[2026].months[1].transactions[0].updatedAt = clock;
          },
        ],
        [
          "years.2026.months.1.manualEntryMeta.Salary",
          (config, clock) => {
            config.years[2026].months[1].manualEntries.Salary = 1000;
            config.years[2026].months[1].manualEntryItemIds.Salary = "item-salary";
            config.years[2026].months[1].manualEntryMeta.Salary = { updatedAt: clock };
          },
        ],
        [
          "years.2026.months.1.imports.0.importedAt",
          (config, clock) => {
            config.years[2026].months[1].imports = [
              { id: "batch-1", hash: "synthetic:2026-01", importedAt: clock },
            ];
          },
        ],
        [
          "years.2026.staticValueMeta.Salary",
          (config, clock) => {
            config.years[2026] = {
              ...config.years[2026],
              type: "static",
              values: { Salary: [1000, ...new Array(11).fill(0)] },
              valueItemIds: { Salary: "item-salary" },
              staticValueMeta: { Salary: [clock, ...new Array(11).fill(null)] },
            };
            delete config.years[2026].months;
          },
        ],
        [
          "years.2026.schemaTombstones.retired-item",
          (config, clock) => {
            config.years[2026].schemaTombstones = { "retired-item": clock };
          },
        ],
        [
          "years.2026.months.1.transactionTombstones.retired-transaction",
          (config, clock) => {
            config.years[2026].months[1].transactionTombstones = {
              "retired-transaction": clock,
            };
          },
        ],
        [
          "yearTombstones.2025",
          (config, clock) => {
            config.yearTombstones[2025] = clock;
          },
        ],
        [
          "fxRates.BRL/EUR.fetchedAt",
          (config, clock) => {
            config.fxRates["BRL/EUR"] = { rate: 0.2, fetchedAt: clock };
          },
        ],
        [
          "fxRatesByDate.BRL/EUR.2026-08-01.updatedAt",
          (config, clock) => {
            config.fxRatesByDate["BRL/EUR"] = {
              "2026-08-01": {
                rate: 0.165,
                date: "2026-08-01",
                fetchedAt: TEST_CLOCK,
                updatedAt: clock,
              },
            };
          },
        ],
        [
          "importRules.0.updatedAt",
          (config, clock) => {
            config.importRules = [
              {
                id: "rule-1",
                action: "suppress_auto_tag",
                match: { merchant: "Synthetic Merchant" },
                updatedAt: clock,
              },
            ];
          },
        ],
        [
          "_mergeMeta.topLevel.decimals",
          (config, clock) => {
            config._mergeMeta = { topLevel: { decimals: clock }, years: {} };
          },
        ],
      ];
      for (const [path, mutate] of rejectedPaths) {
        const poisoned = validConfig();
        mutate(poisoned, "9999-01-01T00:00:00.000Z");
        expect(
          validateBudgetConfig(poisoned, { allowLegacy: false }).some(
            (entry) => entry.path === path
          ),
          path
        ).toBe(true);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("authors a causally later clock after accepting a bounded fast-device write", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-09T12:00:01.000Z"));
    try {
      const fast = validConfig();
      fast.years[2026].groups[0].updatedAt = "2026-08-09T12:04:00.000Z";
      const laterClock = budgetCausalTimestamp(fast);
      const later = clone(fast);
      later.years[2026].groups[0].name = "Causally later label";
      later.years[2026].groups[0].updatedAt = laterClock;

      expect(laterClock).toBe("2026-08-09T12:04:00.001Z");
      expect(validateBudgetConfig(later, { allowLegacy: false })).toEqual([]);
      expect(
        mergeBudgetSchemaTrees(fast.years[2026], later.years[2026], "2026").groups[0].name
      ).toBe("Causally later label");
      expect(
        mergeBudgetSchemaTrees(later.years[2026], fast.years[2026], "2026").groups[0].name
      ).toBe("Causally later label");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed on missing group type, duplicate financial names, invalid dates, and wrong buckets", () => {
    const config = validConfig();
    delete config.years[2026].groups[0].type;
    config.years[2026].groups.push({
      id: "group-other",
      name: "Other",
      type: "expense",
      categories: [
        { id: "category-other", name: "Other", items: [{ id: "item-copy", name: "Salary" }] },
      ],
    });
    config.years[2026].months[1].transactions.push({
      id: "tx-invalid",
      date: "2026-02-30",
      amount: -10,
      currency: "EUR",
      tag: "Salary",
    });
    config.years[2026].months[1].transactions.push({
      id: "tx-wrong-period",
      date: "2026-02-28",
      amount: -10,
      currency: "EUR",
      tag: "Salary",
    });

    const codes = validateBudgetConfig(config).map((entry) => entry.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "group_type",
        "duplicate_item_name",
        "transaction_date",
        "transaction_period",
      ])
    );
  });

  it("rejects missing and duplicate stable IDs across every merge namespace", () => {
    const config = validConfig();
    config.years[2026].groups[0].categories[0].id = "group-income";
    config.years[2026].months[2] = {
      transactions: [{ id: "tx-1", date: "2026-02-01", amount: -10, currency: "EUR", tag: null }],
      manualEntries: {},
      imports: [
        { id: "batch-1", hash: "a:2026-02" },
        { id: "batch-1", hash: "b:2026-02" },
      ],
    };
    delete config.years[2026].groups[0].categories[0].items[0].id;

    const codes = validateBudgetConfig(config, { allowLegacy: false }).map((entry) => entry.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "duplicate_schema_id",
        "schema_id",
        "duplicate_transaction_id",
        "duplicate_import_batch_id",
      ])
    );
  });

  it("requires every authoritative transaction to have a real accounting date", () => {
    for (const invalid of [undefined, null, "", " ", "2026-02-30"]) {
      const config = validConfig();
      config.years[2026].months[1].transactions[0].date = invalid;
      expect(validateBudgetConfig(config).map((entry) => entry.code)).toContain("transaction_date");
    }
    const leap = validConfig();
    leap.years[2026].months[1].transactions[0].date = "2024-02-29";
    expect(validateBudgetConfig(leap).map((entry) => entry.code)).toContain("transaction_period");
  });

  it("rejects render-unsafe presentation fields at the v2 boundary", () => {
    const warning = validConfig();
    warning.tagHealthWarnings = [{ id: "warning-1", code: "synthetic", message: { unsafe: true } }];
    expect(
      validateBudgetConfig(warning, { allowLegacy: false }).map((entry) => entry.code)
    ).toContain("tag_health_entry");

    const transaction = validConfig();
    transaction.years[2026].months[1].transactions[0].payee = { unsafe: true };
    expect(
      validateBudgetConfig(transaction, { allowLegacy: false }).map((entry) => entry.path)
    ).toContain("years.2026.months.1.transactions.0.payee");

    const batch = validConfig();
    batch.years[2026].months[1].imports = [
      { id: "batch-1", hash: "synthetic:2026-01", fileName: { unsafe: true } },
    ];
    expect(
      validateBudgetConfig(batch, { allowLegacy: false }).map((entry) => entry.path)
    ).toContain("years.2026.months.1.imports.0.fileName");
  });

  it("uses one strict timezone-qualified ISO timestamp contract", () => {
    for (const accepted of ["2026-01-01T00:00:00Z", "2026-01-01T00:00:00.123456+05:30"]) {
      const config = validConfig();
      config.years[2026].months[1].transactions[0].created = accepted;
      expect(validateBudgetConfig(config, { allowLegacy: false })).toEqual([]);
    }
    for (const rejected of [
      "Jan 1 2026",
      "2026/01/01",
      "2026-01-01",
      "2026-02-30T00:00:00Z",
      "2026-01-01T24:00:00Z",
      "2026-01-01T00:00:00",
    ]) {
      const config = validConfig();
      config.years[2026].months[1].transactions[0].created = rejected;
      expect(
        validateBudgetConfig(config, { allowLegacy: false }).map((entry) => entry.code)
      ).toContain("timestamp_field");
    }
  });

  it("orders every supported fractional precision without millisecond truncation", () => {
    expect(isoTimestampMicroseconds("2026-01-01T00:00:00.1Z")).toBe(
      isoTimestampMicroseconds("2026-01-01T01:00:00.100000+01:00")
    );
    expect(isoTimestampMicroseconds("2026-01-01T00:00:00.123400Z")).toBeLessThan(
      isoTimestampMicroseconds("2026-01-01T00:00:00.123499Z")
    );
    const now = Date.parse("2026-08-09T00:00:00.000Z");
    expect(isValidBudgetTimestamp("2026-08-09T00:05:00.000000Z", now)).toBe(true);
    expect(isValidBudgetTimestamp("2026-08-09T00:05:00.000001Z", now)).toBe(false);
  });

  it("assigns deterministic additive legacy IDs and is idempotent", () => {
    const legacy = validConfig();
    delete legacy.schemaVersion;
    for (const group of legacy.years[2026].groups) {
      delete group.id;
      for (const category of group.categories) {
        delete category.id;
        for (const item of category.items) delete item.id;
      }
    }
    delete legacy.years[2026].months[1].transactions[0].id;
    legacy.years[2026].months[1].imports = [{ hash: "legacy:2026-01" }];

    const first = migrateBudgetSchema(clone(legacy));
    const second = migrateBudgetSchema(clone(legacy));
    expect(first).toEqual(second);
    expect(migrateBudgetSchema(clone(first))).toEqual(first);
    expect(first.years[2026].groups[0].id).toMatch(/^legacy-group-/);
    expect(first.years[2026].months[1].transactions[0].id).toMatch(/^legacy-transaction-/);
    expect(first.years[2026].months[1].imports[0].id).toMatch(/^legacy-import-batch-/);
  });

  it("backfills stable record clocks from legacy container clocks", () => {
    const legacy = validConfig();
    delete legacy.schemaVersion;
    delete legacy.years[2026].groups[0].updatedAt;
    delete legacy.years[2026].groups[0].categories[0].updatedAt;
    delete legacy.years[2026].groups[0].categories[0].items[0].updatedAt;
    delete legacy.years[2026].months[1].transactions[0].updatedAt;
    legacy._mergeMeta = {
      years: {
        2026: {
          __year: "2026-08-09T10:00:00.000Z",
          months: { 1: "2026-08-09T10:01:00.000Z" },
        },
      },
    };
    legacy.years[2026].months[1].manualEntries.Salary = 100;

    const migrated = migrateBudgetSchema(clone(legacy));
    const year = migrated.years[2026];

    expect(year.groups[0].updatedAt).toBe("2026-08-09T10:00:00.000Z");
    expect(year.groups[0].categories[0].updatedAt).toBe("2026-08-09T10:00:00.000Z");
    expect(year.groups[0].categories[0].items[0].updatedAt).toBe("2026-08-09T10:00:00.000Z");
    expect(year.months[1].transactions[0].updatedAt).toBe("2026-08-09T10:01:00.000Z");
    expect(year.months[1].manualEntryMeta.Salary.updatedAt).toBe("2026-08-09T10:01:00.000Z");
    expect(migrateBudgetSchema(clone(migrated))).toEqual(migrated);
  });

  it("rejects static values whose sign conflicts with the live group type", () => {
    const expense = validConfig();
    expense.years[2026] = {
      type: "static",
      groups: [
        {
          id: "group-expense",
          name: "Expenses",
          type: "expense",
          updatedAt: TEST_CLOCK,
          categories: [
            {
              id: "category-home",
              name: "Home",
              updatedAt: TEST_CLOCK,
              items: [{ id: "item-rent", name: "Rent", updatedAt: TEST_CLOCK }],
            },
          ],
        },
      ],
      values: { Rent: [100, ...new Array(11).fill(0)] },
      valueItemIds: { Rent: "item-rent" },
      staticValueMeta: { Rent: [TEST_CLOCK, ...new Array(11).fill(null)] },
    };
    const income = clone(expense);
    income.years[2026].groups[0].type = "income";
    income.years[2026].values.Rent[0] = -100;
    const zero = clone(expense);
    zero.years[2026].values.Rent.fill(0);

    expect(
      validateBudgetConfig(expense, { allowLegacy: false }).map((issue) => issue.code)
    ).toContain("static_value_sign");
    expect(
      validateBudgetConfig(income, { allowLegacy: false }).map((issue) => issue.code)
    ).toContain("static_value_sign");
    expect(validateBudgetConfig(zero, { allowLegacy: false })).toEqual([]);
  });

  it("does not let a container clock resurrect a timestamp-absent schema node", () => {
    const deleted = validConfig().years[2026];
    const item = deleted.groups[0].categories[0].items[0];
    deleted.groups[0].categories[0].items = [];
    deleted.schemaTombstones = { [item.id]: "2026-08-09T10:00:01.000Z" };
    const stale = validConfig().years[2026];

    const merged = mergeBudgetSchemaTrees(
      deleted,
      stale,
      "2026",
      Date.parse("2026-08-09T10:00:01.000Z"),
      Date.parse("2026-08-09T10:00:02.000Z")
    );

    expect(merged.groups[0].categories[0].items).toEqual([]);
  });

  it("keeps one latest live destination for a concurrently moved transaction", () => {
    const config = validConfig();
    config.years[2026].months = {
      1: {
        transactions: [],
        manualEntries: {},
        transactionTombstones: { "tx-1": "2026-08-08T10:00:02.000Z" },
      },
      2: {
        transactions: [
          {
            id: "tx-1",
            date: "2026-02-01",
            amount: 1000,
            currency: "EUR",
            tag: "Salary",
            movedFromPeriod: "2026-01",
            updatedAt: "2026-08-08T10:00:01.000Z",
          },
        ],
        manualEntries: {},
      },
      3: {
        transactions: [
          {
            id: "tx-1",
            date: "2026-03-01",
            amount: 1000,
            currency: "EUR",
            tag: "Salary",
            movedFromPeriod: "2026-01",
            updatedAt: "2026-08-08T10:00:02.000Z",
          },
        ],
        manualEntries: {},
      },
    };

    const reconciled = reconcileBudgetTransactionLocations(config);
    expect(reconciled.years[2026].months[2].transactions).toEqual([]);
    expect(reconciled.years[2026].months[3].transactions).toHaveLength(1);
  });

  it("reconciles transaction identity across year boundaries", () => {
    const config = validConfig();
    config.years[2026].months = {
      1: {
        transactions: [],
        manualEntries: {},
        transactionTombstones: { "tx-1": "2026-08-08T10:00:02.000Z" },
      },
      12: {
        transactions: [
          {
            id: "tx-1",
            date: "2026-12-31",
            amount: 1000,
            currency: "EUR",
            tag: "Salary",
            movedFromPeriod: "2026-01",
            updatedAt: "2026-08-08T10:00:01.000Z",
          },
        ],
        manualEntries: {},
      },
    };
    config.years[2027] = {
      type: "dynamic",
      groups: [],
      months: {
        1: {
          transactions: [
            {
              id: "tx-1",
              date: "2027-01-01",
              amount: 1000,
              currency: "EUR",
              tag: "Salary",
              movedFromPeriod: "2026-01",
              updatedAt: "2026-08-08T10:00:02.000Z",
            },
          ],
          manualEntries: {},
        },
      },
    };

    const reconciled = reconcileBudgetTransactionLocations(config);
    expect(reconciled.years[2026].months[12].transactions).toEqual([]);
    expect(reconciled.years[2027].months[1].transactions).toHaveLength(1);
  });

  it("lets a later true deletion beat a prior move", () => {
    const config = validConfig();
    config.years[2026].months = {
      2: {
        transactions: [
          {
            id: "tx-1",
            date: "2026-02-01",
            amount: 1000,
            currency: "EUR",
            tag: "Salary",
            movedFromPeriod: "2026-01",
            updatedAt: "2026-08-08T10:00:01.000Z",
          },
        ],
        manualEntries: {},
        transactionTombstones: { "tx-1": "2026-08-08T10:00:03.000Z" },
      },
    };

    expect(reconcileBudgetTransactionLocations(config).years[2026].months[2].transactions).toEqual(
      []
    );
  });

  it("unions disjoint schema-node edits and honors node tombstones", () => {
    const current = validConfig().years[2026];
    current.groups[0].categories[0].items.push({
      id: "item-bonus",
      name: "Bonus",
      order: 1,
      updatedAt: "2026-08-08T10:00:01.000Z",
    });
    const incoming = validConfig().years[2026];
    incoming.groups.push({
      id: "group-expense",
      name: "Expenses",
      type: "expense",
      order: 1,
      updatedAt: "2026-08-08T10:00:02.000Z",
      categories: [],
    });
    incoming.schemaTombstones = { "item-salary": "2026-08-08T10:00:03.000Z" };

    const merged = mergeBudgetSchemaTrees(current, incoming, "2026");
    expect(merged.groups.map((group) => group.id)).toEqual(["group-income", "group-expense"]);
    expect(merged.groups[0].categories[0].items.map((item) => item.id)).toEqual(["item-bonus"]);
  });

  it("orders equal-position Unicode schema IDs with the cross-runtime canonical key", () => {
    const nodeIds = ["ä", "é", "😀", "\uE000", "e\u0301", "z"];
    const expected = ["ä", "é", "😀", "\uE000", "e\u0301", "z"];
    const makeGroup = (id) => ({
      id: `g-${id}`,
      name: `Group ${id}`,
      type: "expense",
      order: 0,
      updatedAt: TEST_CLOCK,
      categories: [],
    });
    const makeCategory = (id) => ({
      id: `c-${id}`,
      name: `Category ${id}`,
      order: 0,
      updatedAt: TEST_CLOCK,
      items: [],
    });
    const makeItem = (id) => ({
      id: `i-${id}`,
      name: `Item ${id}`,
      order: 0,
      updatedAt: TEST_CLOCK,
    });
    const replica = (ids) => ({
      type: "dynamic",
      groups: [
        ...ids.map(makeGroup),
        {
          id: "g-shared",
          name: "Shared",
          type: "expense",
          order: 1,
          updatedAt: TEST_CLOCK,
          categories: [
            ...ids.map(makeCategory),
            {
              id: "c-shared",
              name: "Shared",
              order: 1,
              updatedAt: TEST_CLOCK,
              items: ids.map(makeItem),
            },
          ],
        },
      ],
      schemaTombstones: {},
      months: {},
    });
    const left = replica(nodeIds.slice(0, 3));
    const right = replica(nodeIds.slice(3));

    for (const merged of [
      mergeBudgetSchemaTrees(left, right, "2026"),
      mergeBudgetSchemaTrees(right, left, "2026"),
    ]) {
      expect(merged.groups.slice(0, 6).map((node) => node.id)).toEqual(
        expected.map((id) => `g-${id}`)
      );
      const shared = merged.groups.find((node) => node.id === "g-shared");
      expect(shared.categories.slice(0, 6).map((node) => node.id)).toEqual(
        expected.map((id) => `c-${id}`)
      );
      const sharedCategory = shared.categories.find((node) => node.id === "c-shared");
      expect(sharedCategory.items.map((node) => node.id)).toEqual(expected.map((id) => `i-${id}`));
    }
  });

  it("converges equal-clock schema and static-cell writes in both merge orders", () => {
    const leftYear = validConfig().years[2026];
    const rightYear = clone(leftYear);
    leftYear.groups[0].name = "Left";
    rightYear.groups[0].name = "Right";
    expect(mergeBudgetSchemaTrees(leftYear, rightYear, "2026")).toEqual(
      mergeBudgetSchemaTrees(rightYear, leftYear, "2026")
    );

    const leftStatic = {
      values: { Rent: [-111, ...new Array(11).fill(0)] },
      valueItemIds: { Rent: "item-rent" },
      staticValueMeta: { Rent: [TEST_CLOCK, ...new Array(11).fill(null)] },
    };
    const rightStatic = clone(leftStatic);
    rightStatic.values.Rent[0] = -222;
    expect(mergeBudgetStaticValues(leftStatic, rightStatic)).toEqual(
      mergeBudgetStaticValues(rightStatic, leftStatic)
    );
  });

  it("merges disjoint static value cells by per-cell timestamp", () => {
    const current = {
      values: { Salary: [100, ...new Array(11).fill(0)] },
      staticValueMeta: { Salary: ["2026-08-08T10:00:01.000Z", ...new Array(11).fill(null)] },
    };
    const incoming = {
      values: { Salary: [0, 200, ...new Array(10).fill(0)] },
      staticValueMeta: {
        Salary: [null, "2026-08-08T10:00:02.000Z", ...new Array(10).fill(null)],
      },
    };

    const merged = mergeBudgetStaticValues(current, incoming);
    expect(merged.values.Salary.slice(0, 2)).toEqual([100, 200]);
  });

  it("reconciles concurrent obsolete labels through the stable item identity", () => {
    const config = validConfig();
    const year = config.years[2026];
    year.groups[0].categories[0].items[0].name = "Compensation";
    year.months[1] = {
      transactions: [
        {
          id: "tx-1",
          date: "2026-01-31",
          amount: 1200,
          currency: "EUR",
          tag: "Salary",
          tagItemId: "item-salary",
        },
      ],
      manualEntries: { Compensation: 1000, Salary: 1200 },
      manualEntryItemIds: {
        Compensation: "item-salary",
        Salary: "item-salary",
      },
      manualEntryMeta: {
        Compensation: { updatedAt: "2026-08-08T10:00:01.000Z" },
        Salary: { updatedAt: "2026-08-08T10:00:02.000Z" },
      },
    };

    const reconciled = reconcileBudgetFinancialIdentities(config);
    expect(reconciled.years[2026].months[1].manualEntries).toEqual({ Compensation: 1200 });
    expect(reconciled.years[2026].months[1].transactions[0]).toMatchObject({
      tag: "Compensation",
      tagItemId: "item-salary",
    });
  });

  it("keeps retained values bound to a deleted ID and reserves the old label", () => {
    const year = {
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
              items: [{ id: "item-new", name: "Rent" }],
            },
          ],
        },
      ],
      values: { Rent: [-1000, ...new Array(11).fill(0)] },
      valueItemIds: { Rent: "item-deleted" },
    };

    expect(isBudgetItemNameReserved(year, "Rent", "item-new")).toBe(true);
    expect(reconcileBudgetFinancialIdentities({ years: { 2026: year } }).years[2026]).toMatchObject(
      {
        values: { Rent: [-1000, ...new Array(11).fill(0)] },
        valueItemIds: { Rent: "item-deleted" },
      }
    );
  });

  it("rejects malformed complete-v2 presentation and denomination fields", () => {
    const invalidDecimals = { ...validConfig(), decimals: 3 };
    expect(
      validateBudgetConfig(invalidDecimals, { allowLegacy: false }).map((issue) => issue.code)
    ).toContain("decimals");

    const invalidCurrency = validConfig();
    invalidCurrency.years[2026].months[1].transactions[0].currency = { code: "BRL" };
    expect(
      validateBudgetConfig(invalidCurrency, { allowLegacy: false }).map((issue) => issue.code)
    ).toContain("transaction_currency");
  });

  it("migrates only legacy missing transaction currency to the then-current base", () => {
    const legacy = validConfig();
    delete legacy.schemaVersion;
    delete legacy.years[2026].months[1].transactions[0].currency;
    expect(migrateBudgetSchema(legacy).years[2026].months[1].transactions[0].currency).toBe("EUR");

    const malformed = validConfig();
    malformed.years[2026].months[1].transactions[0].currency = { code: "BRL" };
    const migrated = migrateBudgetSchema(malformed);
    expect(
      validateBudgetConfig(migrated, { allowLegacy: false }).map((issue) => issue.code)
    ).toContain("transaction_currency");
  });
});
