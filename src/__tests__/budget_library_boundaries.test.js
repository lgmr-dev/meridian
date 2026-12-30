import { describe, expect, it } from "vitest";
import { BUDGET_CATALOG, BUDGET_PLANNING_GROUPS } from "../features/budget/catalog";
import { mergeBudgetLibrary } from "../features/budget/library";
import {
  budgetCausalTimestamp,
  budgetConfigSemanticLatestTs,
  canonicalizeBudgetSavingsGroups,
  validateBudgetConfig,
} from "../features/budget/schema";
import { mergeBudget } from "../features/budget/persistedMerge";
import vectors from "../../tests/fixtures/budget_library_merge.json";

const STAMP = "2000-01-01T00:00:00.000Z";
const definition = (overrides = {}) => ({
  id: "custom:item",
  kind: "item",
  name: "Synthetic item",
  updatedAt: STAMP,
  ...overrides,
});
const config = () => ({
  schemaVersion: 2,
  baseCurrency: "EUR",
  decimals: 2,
  availableTags: [],
  fxRates: {},
  fxRatesByDate: {},
  imports: { appliedHashes: [] },
  importRules: [],
  yearTombstones: {},
  tagHealthWarnings: [],
  years: {
    2020: {
      type: "static",
      groups: [
        {
          id: "g",
          name: "Expenses",
          type: "expense",
          updatedAt: STAMP,
          categories: [
            {
              id: "c",
              name: "Purpose",
              updatedAt: STAMP,
              items: [{ id: "i", name: "Source alias", updatedAt: STAMP }],
            },
          ],
        },
      ],
      values: { "Source alias": [-12, ...Array(11).fill(0)] },
      valueItemIds: { "Source alias": "i" },
      staticValueMeta: { "Source alias": [STAMP, ...Array(11).fill(null)] },
    },
  },
});
const item = (value) => value.years[2020].groups[0].categories[0].items[0];
const libraryIssues = (value) =>
  validateBudgetConfig(value, { allowLegacy: false }).filter(
    (issue) => issue.code === "catalog_library"
  );

describe("Budget shared library boundaries", () => {
  it("retains immutable optional hints across older-peer records and uses terminal deletion clocks", () => {
    const current = {
      version: 1,
      definitions: [definition({ financialType: "expense", originKey: "legacy-origin" })],
    };
    const incoming = {
      version: 1,
      definitions: [definition({ name: "Later label", updatedAt: "2000-01-02T00:00:00Z" })],
    };
    for (const pair of [
      [current, incoming],
      [incoming, current],
    ])
      expect(mergeBudgetLibrary(...pair).definitions[0]).toMatchObject({
        name: "Later label",
        financialType: "expense",
        originKey: "legacy-origin",
      });
    const first = {
      version: 1,
      definitions: [
        definition({
          retired: true,
          deletedAt: "2000-01-02T00:00:00Z",
          updatedAt: "2000-01-05T00:00:00Z",
        }),
      ],
    };
    const second = {
      version: 1,
      definitions: [
        definition({
          retired: true,
          deletedAt: "2000-01-03T00:00:00Z",
          updatedAt: "2000-01-03T00:00:00Z",
        }),
      ],
    };
    for (const pair of [
      [first, second],
      [second, first],
    ])
      expect(mergeBudgetLibrary(...pair).definitions[0].deletedAt).toBe("2000-01-03T00:00:00Z");
  });

  it("allows only exact legacy-label copies to exceed translation bounds", () => {
    const value = config();
    const name = "Legacy ".repeat(40).trim();
    value.catalogLibrary = {
      version: 1,
      definitions: [definition({ name, originKey: JSON.stringify(["item", name]) })],
    };
    Object.assign(item(value), {
      libraryDefinitionId: "custom:item",
      localizedNames: { en: name, "pt-BR": name },
    });
    expect(validateBudgetConfig(value, { allowLegacy: false })).toEqual([]);
    item(value).localizedNames.en = name + " changed";
    expect(validateBudgetConfig(value).some((issue) => issue.code === "catalog_metadata")).toBe(
      true
    );
    item(value).localizedNames.en = name;
    delete value.catalogLibrary.definitions[0].originKey;
    expect(validateBudgetConfig(value).some((issue) => issue.code === "catalog_metadata")).toBe(
      true
    );
  });
  it("keeps equivalent legacy savings normalization compatible without rewriting shared meaning", () => {
    const value = config();
    value.catalogLibrary = {
      version: 1,
      definitions: [definition({ kind: "group", type: "savings" })],
    };
    Object.assign(value.years[2020].groups[0], {
      type: "savings",
      libraryDefinitionId: "custom:item",
    });
    const before = globalThis.structuredClone(value);
    canonicalizeBudgetSavingsGroups(value);
    expect(value.years[2020].groups[0].type).toBe("expense");
    expect(value.years[2020].groups[0]).not.toHaveProperty("libraryDefinitionId");
    expect(value.catalogLibrary).toEqual(before.catalogLibrary);
    expect(value.years[2020].values).toEqual(before.years[2020].values);
    expect(validateBudgetConfig(value, { allowLegacy: false })).toEqual([]);
  });
  it("leaves a legacy exact-v2 budget byte-for-byte unchanged during validation", () => {
    const value = config();
    const original = JSON.stringify(value);
    expect(validateBudgetConfig(value, { allowLegacy: false })).toEqual([]);
    expect(JSON.stringify(value)).toBe(original);
    expect(mergeBudget(value, value)).not.toHaveProperty("catalogLibrary");
  });

  it("accepts custom and retired references while preserving hidden recorded amounts", () => {
    const value = config();
    value.catalogLibrary = { version: 1, definitions: [definition({ retired: true })] };
    Object.assign(item(value), { libraryDefinitionId: "custom:item", tableHidden: true });
    const original = globalThis.structuredClone(value);
    expect(validateBudgetConfig(value, { allowLegacy: false })).toEqual([]);
    const merged = mergeBudget(value, value);
    expect(merged.years[2020]).toMatchObject(value.years[2020]);
    expect(value).toEqual(original);
  });

  it("accepts all shipped builtins but never stores their definitions as custom overrides", () => {
    for (const entry of BUDGET_CATALOG) {
      for (const kind of ["category", "item"]) {
        const value = config();
        const group = value.years[2020].groups[0];
        group.type = entry.type;
        const node = kind === "item" ? item(value) : group.categories[0];
        node.libraryDefinitionId = `builtin:${kind}:${entry.id}`;
        expect(libraryIssues(value), node.libraryDefinitionId).toEqual([]);
      }
    }
    for (const { id, type } of [...BUDGET_PLANNING_GROUPS, { id: "expenses", type: "expense" }]) {
      const value = config();
      Object.assign(value.years[2020].groups[0], {
        type,
        libraryDefinitionId: `builtin:group:${id}`,
      });
      expect(libraryIssues(value)).toEqual([]);
    }
  });

  it.each([
    null,
    [],
    {},
    { version: true, definitions: [] },
    { version: 2, definitions: [] },
    { version: 1, definitions: [], extra: true },
    { version: 1, definitions: null },
    {
      version: 1,
      definitions: Array.from({ length: 2001 }, (_, i) => definition({ id: `custom:${i}` })),
    },
  ])("rejects malformed or unbounded library container %j", (catalogLibrary) => {
    expect(libraryIssues({ ...config(), catalogLibrary }).length).toBeGreaterThan(0);
  });

  it.each([
    null,
    [],
    definition({ id: "builtin:item:food.groceries" }),
    definition({ id: "custom:" }),
    definition({ id: "custom:a/b" }),
    definition({ id: `custom:${"a".repeat(161)}` }),
    definition({ kind: [] }),
    definition({ kind: "unknown" }),
    definition({ name: "" }),
    definition({ name: " Label " }),
    definition({ name: "New\nline" }),
    definition({ name: "😀".repeat(201) }),
    definition({ retired: 1 }),
    definition({ updatedAt: true }),
    definition({ updatedAt: "2100-01-01T00:00:00Z" }),
    definition({ type: "expense" }),
    definition({ kind: "group" }),
    definition({ kind: "group", type: "unknown" }),
    definition({ localizedNames: { en: "Only" } }),
    definition({ localizedNames: { en: "A", "pt-BR": "B", de: "C" } }),
    definition({ localizedNames: { en: "😀".repeat(201), "pt-BR": "B" } }),
    definition({ originKey: "" }),
    definition({ originKey: [] }),
    definition({ unexpected: true }),
  ])("rejects malformed definition %j", (entry) => {
    expect(
      libraryIssues({ ...config(), catalogLibrary: { version: 1, definitions: [entry] } }).length
    ).toBeGreaterThan(0);
  });

  it("bounds names by Unicode points and preserves the legacy savings group type", () => {
    const value = config();
    const group = value.years[2020].groups[0];
    Object.assign(group, { type: "savings", libraryDefinitionId: "custom:item" });
    value.catalogLibrary = {
      version: 1,
      definitions: [
        definition({
          kind: "group",
          type: "savings",
          name: "😀".repeat(200),
          originKey: "😀".repeat(2000),
          localizedNames: { en: "😀".repeat(200), "pt-BR": "Nome" },
        }),
      ],
    };
    expect(libraryIssues(value)).toEqual([]);
  });

  it("rejects duplicate custom IDs", () => {
    expect(
      libraryIssues({
        ...config(),
        catalogLibrary: { version: 1, definitions: [definition(), definition()] },
      })
    ).toHaveLength(1);
  });

  it.each([
    null,
    [],
    "custom:missing",
    "builtin:item:future.unknown",
    "builtin:item:income.salary",
  ])("rejects unresolved or wrong-classification reference %j", (libraryDefinitionId) => {
    const value = config();
    item(value).libraryDefinitionId = libraryDefinitionId;
    expect(libraryIssues(value)).toHaveLength(1);
  });

  it("requires shared purposes to retain income-versus-expense compatibility across row kinds", () => {
    const value = config();
    value.catalogLibrary = {
      version: 1,
      definitions: [definition({ kind: "group", type: "income" })],
    };
    item(value).libraryDefinitionId = "custom:item";
    value.years[2020].groups[0].libraryDefinitionId = "custom:item";
    expect(libraryIssues(value)).toHaveLength(2);
  });

  it.each([null, 0, "false"])("requires strict placement visibility %j", (tableHidden) => {
    const value = config();
    item(value).tableHidden = tableHidden;
    expect(libraryIssues(value)).toHaveLength(1);
  });

  it("merges disjoint definitions and retirement with deterministic microsecond and Unicode ties", () => {
    for (const [left, right] of [
      [vectors.current, vectors.incoming],
      [vectors.incoming, vectors.current],
    ]) {
      const before = globalThis.structuredClone([left, right]);
      expect(mergeBudgetLibrary(left, right)).toEqual(vectors.expected);
      const current = {
        ...config(),
        catalogLibrary: left,
        _mergeMeta: { topLevel: { catalogLibrary: "2000-02-01T00:00:00Z" } },
      };
      const incoming = {
        ...config(),
        catalogLibrary: right,
        _mergeMeta: { topLevel: { catalogLibrary: STAMP } },
      };
      expect(mergeBudget(current, incoming).catalogLibrary).toEqual(vectors.expected);
      expect([left, right]).toEqual(before);
    }
  });

  it("retains definitions when a legacy replica lacks the field", () => {
    const current = { ...config(), catalogLibrary: vectors.expected };
    for (const [left, right] of [
      [current, config()],
      [config(), current],
    ]) {
      expect(mergeBudget(left, right).catalogLibrary).toEqual(vectors.expected);
    }
  });

  it("includes library record clocks in causal authoring without top-level metadata", () => {
    const value = {
      ...config(),
      catalogLibrary: {
        version: 1,
        definitions: [definition({ updatedAt: "2000-01-02T00:00:00.000002Z" })],
      },
    };
    expect(budgetConfigSemanticLatestTs(value)).toBe(946771200000002n);
    expect(budgetCausalTimestamp(value, Date.parse(STAMP))).toBe("2000-01-02T00:00:00.001Z");
  });

  it.each([
    { kind: "category" },
    { kind: "group", type: "income" },
    { originKey: "different meaning" },
  ])("rejects conflicting immutable definition identity %j", (overrides) => {
    const left = {
      ...config(),
      catalogLibrary: { version: 1, definitions: [definition({ originKey: "original meaning" })] },
    };
    const right = {
      ...config(),
      catalogLibrary: {
        version: 1,
        definitions: [
          definition({
            originKey: "original meaning",
            updatedAt: "2000-01-02T00:00:00Z",
            ...overrides,
          }),
        ],
      },
    };
    for (const [current, incoming] of [
      [left, right],
      [right, left],
    ]) {
      expect(() => mergeBudget(current, incoming)).toThrow(/identity|meaning/i);
    }
  });
});
