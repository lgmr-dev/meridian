import { describe, expect, it } from "vitest";
import {
  applyBudgetCatalogMapping,
  BUDGET_CATALOG,
  BUDGET_COMPATIBLE_CATALOG,
  BUDGET_LEGACY_CATALOG,
  budgetCatalogMetadataIssues,
  getBudgetCatalogChoices,
  getBudgetCatalogLabel,
  getBudgetCatalogTagOptions,
  getBudgetItemLabel,
  getBudgetFinancialItems,
  getCanonicalBudgetCatalogId,
  makeBudgetCatalogCategory,
  makeBudgetCatalogGroup,
  mergeBudgetCatalogYearMetadata,
  reclassifyBudgetCatalogNode,
  setBudgetCatalogArchived,
} from "../features/budget/catalog";
import { en, ptBR } from "../features/budget/catalogMessages";
import { mergeBudgetSchemaTrees, validateBudgetConfig } from "../features/budget/schema";
import { safeBudgetSum } from "../features/budget/arithmetic";

const BEFORE = "2000-01-01T00:00:00.000Z";
const NOW = "2000-01-02T00:00:00.000Z";
const copy = (value) => JSON.parse(JSON.stringify(value));
const series = (amount) => [amount, ...new Array(11).fill(0)];

describe("posting destination labels", () => {
  it("keeps a previously combined Transport label intact but offers only Car and Other transport for new defaults", () => {
    const existing = { catalogId: "transport.transport", catalogLabelMode: "default" };
    expect(getBudgetCatalogLabel(existing, "en")).toBe("Transport");
    expect(BUDGET_COMPATIBLE_CATALOG.some((entry) => entry.id === existing.catalogId)).toBe(true);
    expect(
      getBudgetCatalogChoices("en")
        .filter((entry) => entry.id.startsWith("transport."))
        .map((entry) => entry.label)
    ).toEqual(["Car", "Other transport"]);
  });
  it("preserves an intentionally prefixed custom label instead of compacting it", () => {
    const category = { name: "Salary", catalogId: "income.salary", catalogLabelMode: "default" };
    for (const label of ["Salary: Annual", "Salary — Annual", "Salário — Anual"])
      for (const lang of ["en", "pt-BR"]) {
        expect(getBudgetItemLabel(category, { name: label }, lang)).toBe(label);
        expect(
          getBudgetItemLabel(
            category,
            { name: "Historical posting alias", localizedNames: { en: label, "pt-BR": label } },
            lang
          )
        ).toBe(label);
      }
  });
  it("uses reviewed standalone posting labels without repeating their category prefix", () => {
    const year = {
      groups: [
        {
          name: "Income",
          type: "income",
          categories: [
            {
              name: "Salary",
              catalogId: "income.salary",
              catalogLabelMode: "default",
              items: [
                {
                  id: "salary-a",
                  name: "Original payroll alias",
                  localizedNames: { en: "Salary — A", "pt-BR": "Salário — A" },
                },
              ],
            },
          ],
        },
      ],
    };
    expect(getBudgetCatalogTagOptions(year, "en")[0]).toMatchObject({
      label: "A",
      value: "Original payroll alias",
      itemId: "salary-a",
    });
    expect(getBudgetCatalogTagOptions(year, "pt-BR")[0].label).toBe("A");
  });

  it("resolves explicit bilingual display names without changing posting aliases", () => {
    const item = {
      id: "rent",
      name: "Original rental alias",
      localizedNames: { en: "Rent", "pt-BR": "Aluguel" },
    };
    const before = copy(item);
    expect(getBudgetCatalogLabel(item, "en")).toBe("Rent");
    expect(getBudgetCatalogLabel(item, "pt-BR")).toBe("Aluguel");
    expect(getBudgetCatalogLabel(item, "unknown")).toBe("Rent");
    expect(item).toEqual(before);
    expect(getBudgetCatalogLabel({ name: "Custom café 家" }, "pt-BR")).toBe("Custom café 家");
  });

  it.each([
    null,
    [],
    {},
    { en: "Rent" },
    { en: "", "pt-BR": "Aluguel" },
    { en: "Rent", "pt-BR": 1 },
    { en: "Rent", "pt-BR": "Aluguel", de: "Miete" },
    { en: "x".repeat(201), "pt-BR": "Aluguel" },
  ])("rejects malformed display translations: %j", (localizedNames) => {
    const value = fixture();
    value.years[2020].groups[0].localizedNames = localizedNames;
    expect(budgetCatalogMetadataIssues(value)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "years.2020.groups.0.localizedNames" }),
      ])
    );
  });

  it.each(["variable_essentials", "discretionary"])(
    "qualifies colliding defaults across fixed essentials and %s without changing aliases",
    (secondGroup) => {
      const year = {
        groups: ["fixed_essentials", secondGroup].map((planningGroup, index) => ({
          ...makeBudgetCatalogGroup(planningGroup, { id: `group-${index}`, timestamp: NOW }),
          categories: [
            makeBudgetCatalogCategory("food.work_meals", {
              id: `category-${index}`,
              itemId: `item-${index}`,
              timestamp: NOW,
              itemName: index ? "Work meals (2)" : "Work meals",
            }),
          ],
        })),
      };
      year.groups[0].categories.push(
        makeBudgetCatalogCategory("housing.rent", {
          id: "rent",
          itemId: "rent-item",
          timestamp: NOW,
        })
      );
      const before = copy(year);
      const english = getBudgetCatalogTagOptions(year, "en");
      const portuguese = getBudgetCatalogTagOptions(year, "pt-BR");
      expect(english.map(({ label }) => label)).toEqual([
        "Fixed essentials / Work meals",
        "Rent",
        `${secondGroup === "discretionary" ? "Discretionary" : "Variable essentials"} / Work meals`,
      ]);
      expect(portuguese.map(({ label }) => label)).toEqual([
        "Essenciais fixas / Alimentação no trabalho",
        "Aluguel",
        `${secondGroup === "discretionary" ? "Discricionárias" : "Essenciais variáveis"} / Alimentação no trabalho`,
      ]);
      for (const options of [english, portuguese]) {
        expect(options.map(({ value, itemId }) => ({ value, itemId }))).toEqual([
          { value: "Work meals", itemId: "item-0" },
          { value: "Rent", itemId: "rent-item" },
          { value: "Work meals (2)", itemId: "item-1" },
        ]);
      }
      expect(year).toEqual(before);
    }
  );

  it("uses verbatim aliases when repeated group/category paths still collide", () => {
    const year = {
      groups: [0, 1].map((index) => ({
        ...makeBudgetCatalogGroup("variable_essentials", {
          id: `group-${index}`,
          name: "Shared custom name",
          timestamp: NOW,
        }),
        categories: [
          makeBudgetCatalogCategory("food.work_meals", {
            id: `category-${index}`,
            itemId: `item-${index}`,
            timestamp: NOW,
            itemName: index ? "Work meals (2)" : "Work meals",
          }),
        ],
      })),
    };
    expect(getBudgetCatalogTagOptions(year, "pt-BR").map(({ label }) => label)).toEqual([
      "Shared custom name / Alimentação no trabalho / Work meals",
      "Shared custom name / Alimentação no trabalho / Work meals (2)",
    ]);
  });
});

function fixture(type = "static") {
  const values = { Alpha: series(-1), Beta: series(-1e16), Gamma: series(-1) };
  const year = {
    type,
    groups: [
      {
        id: "g",
        name: "Custom essentials",
        type: "expense",
        updatedAt: BEFORE,
        categories: ["Alpha", "Beta", "Gamma"].map((name, index) => ({
          id: `c${index}`,
          name: `${name} purpose`,
          order: index,
          updatedAt: BEFORE,
          items: [{ id: `i${index}`, name, order: 0, updatedAt: BEFORE }],
        })),
      },
    ],
    ...(type === "static"
      ? {
          values,
          valueItemIds: { Alpha: "i0", Beta: "i1", Gamma: "i2" },
          staticValueMeta: Object.fromEntries(
            Object.keys(values).map((name) => [name, new Array(12).fill(BEFORE)])
          ),
        }
      : {
          months: {
            1: {
              transactions: [
                {
                  id: "tx",
                  date: "2020-01-10",
                  amount: -12.345,
                  currency: "EUR",
                  payee: "Synthetic shop",
                  tag: "Alpha",
                  tagItemId: "i0",
                  updatedAt: BEFORE,
                  notes: "Synthetic note",
                  importFingerprint: "synthetic-fingerprint",
                  importSource: {
                    date: "2020-01-10",
                    amount: -20,
                    currency: "EUR",
                    bank: "Test",
                    payee: "Synthetic shop",
                    description: "Synthetic only",
                  },
                },
              ],
              manualEntries: { Gamma: 2 },
              manualEntryItemIds: { Gamma: "i2" },
              manualEntryMeta: { Gamma: { updatedAt: BEFORE } },
            },
          },
        }),
  };
  return {
    schemaVersion: 2,
    baseCurrency: "EUR",
    fxRates: {},
    fxRatesByDate: {},
    decimals: 2,
    availableTags: [],
    availableTagIds: {},
    tagHealthWarnings: [],
    imports: { appliedHashes: [] },
    importRules: [],
    yearTombstones: {},
    years: { 2020: year },
  };
}

function manifest() {
  return {
    schemaVersion: 1,
    id: "synthetic-map",
    years: {
      2020: {
        items: [
          { itemId: "i0", catalogId: "leisure.entertainment" },
          { itemId: "i1", preserve: true },
          { itemId: "i2", catalogId: "leisure.entertainment" },
        ],
        groups: [{ groupId: "g", planningGroup: "fixed_essentials" }],
      },
    },
  };
}
const transform = (cfg = fixture(), map = manifest()) =>
  applyBudgetCatalogMapping(cfg, map, { timestamp: NOW });

describe("optional Budget category catalog", () => {
  it("gives a single mapped posting leaf the category label but retains its exact alias and money", () => {
    const original = fixture();
    const mapping = manifest();
    mapping.years[2020].items = [
      { itemId: "i0", catalogId: "food.groceries" },
      { itemId: "i1", preserve: true },
      { itemId: "i2", preserve: true },
    ];
    const result = applyBudgetCatalogMapping(original, mapping, { timestamp: NOW });
    const category = result.years[2020].groups[0].categories.find(
      (node) => node.catalogId === "food.groceries"
    );
    for (const lang of ["en", "pt-BR"])
      expect(getBudgetCatalogLabel(category.items[0], lang)).toBe(
        getBudgetCatalogLabel(category, lang)
      );
    expect(category.items[0]).toMatchObject({ id: "i0", name: "Alpha" });
    expect(result.years[2020].values).toEqual(original.years[2020].values);
  });

  it("contains only the 35 approved bilingual defaults while retaining every legacy ID", () => {
    expect(BUDGET_CATALOG).toHaveLength(35);
    expect(new Set(BUDGET_CATALOG.map((entry) => entry.id)).size).toBe(35);
    expect(BUDGET_LEGACY_CATALOG).toHaveLength(51);
    expect(new Set(BUDGET_LEGACY_CATALOG.map((entry) => entry.id)).size).toBe(51);
    const compatibleIds = new Set(BUDGET_COMPATIBLE_CATALOG.map((entry) => entry.id));
    for (const entry of [...BUDGET_LEGACY_CATALOG, ...BUDGET_CATALOG])
      expect(compatibleIds.has(entry.id)).toBe(true);
    expect(Object.keys(en.entries)).toEqual(Object.keys(ptBR.entries));
    for (const messages of [en, ptBR])
      for (const entry of Object.values(messages.entries)) {
        expect(entry.label).toBeTruthy();
        expect(entry.description).toBeTruthy();
        expect(entry.aliases.length).toBeGreaterThan(0);
      }
    expect(BUDGET_CATALOG.some((entry) => /mortgage|loan|repayment/.test(entry.id))).toBe(false);
    expect(en.entries["financial.bank_card_fees"].description).toContain(
      "not credit-card bill repayments"
    );
  });

  it("searches labels and aliases in both languages without changing stored records", () => {
    expect(
      getBudgetCatalogChoices("en", { query: "alimentação no trabalho" }).map((entry) => entry.id)
    ).toContain("food.eating_out");
    expect(
      getBudgetCatalogChoices("pt-BR", { query: "hosting" }).map((entry) => entry.id)
    ).toContain("technology.cloud");
    expect(getBudgetCatalogChoices("en", { type: "income" })).toHaveLength(8);
    expect(getBudgetCatalogChoices("pt-BR", { type: "discretionary" })).toHaveLength(27);
    expect(getBudgetCatalogChoices("pt-BR", { type: "savings" })).toEqual([]);
  });

  it("exposes the exact approved category list without predefined child choices", () => {
    expect(getBudgetCatalogChoices("en", { type: "income" }).map((entry) => entry.label)).toEqual([
      "Salary",
      "Business & freelance income",
      "Rental income",
      "Dividends",
      "Interest income",
      "Retirement income",
      "Benefits & support",
      "Other income",
    ]);
    const expenses = getBudgetCatalogChoices("en", { type: "expense" });
    expect(expenses.map((entry) => entry.label)).toEqual([
      "Rent & building fees",
      "Utilities",
      "Home maintenance",
      "Domestic services",
      "Household goods",
      "Internet",
      "Phone",
      "Software",
      "Cloud services",
      "Electronics",
      "Groceries",
      "Eating out",
      "Car",
      "Other transport",
      "Health & wellbeing",
      "Clothing",
      "Education",
      "Family support & care",
      "Pets",
      "Leisure",
      "Travel",
      "Outings",
      "Gifts & donations",
      "Insurance",
      "Taxes",
      "Documents & permits",
      "Financial costs",
    ]);
    expect([...new Set(expenses.map((entry) => entry.sectionLabel))]).toEqual([
      "Home",
      "Technology & communications",
      "Everyday living",
      "Family & education",
      "Leisure & giving",
      "Finances & administration",
    ]);
    expect(expenses.every((entry) => !entry.items && !entry.children)).toBe(true);
    for (const query of ["electricity", "água", "radiodifusão"])
      expect(getBudgetCatalogChoices("en", { query }).map((entry) => entry.id)).toContain(
        "utilities.household"
      );
    for (const query of ["accounting", "advogado", "financial advice"])
      expect(getBudgetCatalogChoices("pt-BR", { query }).map((entry) => entry.id)).toContain(
        "services.taxes"
      );
    expect(expenses.some((entry) => entry.id === "technology.electronics")).toBe(true);
  });

  it("resolves legacy purposes explicitly without relabeling or modifying historical rows", () => {
    const canonicalIds = new Set(BUDGET_CATALOG.map((entry) => entry.id));
    for (const entry of BUDGET_LEGACY_CATALOG) {
      const resolved = getCanonicalBudgetCatalogId(entry.id);
      expect(canonicalIds.has(resolved)).toBe(true);
      expect(BUDGET_CATALOG.find((candidate) => candidate.id === resolved).type).toBe(entry.type);
      for (const lang of ["en", "pt-BR"])
        expect(
          getBudgetCatalogChoices(lang, {
            query: (lang === "en" ? en : ptBR).entries[entry.id].label,
          }).map((candidate) => candidate.id)
        ).toContain(resolved);
    }
    for (const entry of BUDGET_CATALOG)
      expect(getCanonicalBudgetCatalogId(entry.id)).toBe(entry.id);
    for (const unknown of [null, undefined, {}, "__proto__", "future.unknown"])
      expect(getCanonicalBudgetCatalogId(unknown)).toBeNull();

    const node = makeBudgetCatalogCategory("utilities.electricity", {
      id: "legacy-electricity-category",
      itemId: "legacy-electricity-item",
      timestamp: NOW,
    });
    const original = copy(node);
    expect(getCanonicalBudgetCatalogId(node.catalogId)).toBe("utilities.household");
    expect(getBudgetCatalogLabel(node, "en")).toBe("Electricity");
    expect(getBudgetCatalogLabel(node, "pt-BR")).toBe("Eletricidade");
    expect(node).toEqual(original);
    expect(getBudgetCatalogChoices().some((entry) => entry.id === node.catalogId)).toBe(false);
    const current = fixture();
    current.years[2020].groups[0].categories.push(node);
    expect(validateBudgetConfig(current)).toEqual([]);
  });

  it("keeps financial classification validation independent of navigation topics", () => {
    for (const catalogId of [
      "housing.rent_building_fees",
      "utilities.household",
      "food.eating_out",
    ])
      expect(
        reclassifyBudgetCatalogNode(
          { name: "Original", catalogId, catalogLabelMode: "default" },
          "income",
          NOW
        )
      ).not.toHaveProperty("catalogId");
    const current = fixture();
    current.years[2020].groups[0].categories[0].catalogId = "income.business_freelance";
    current.years[2020].groups[0].categories[0].catalogLabelMode = "default";
    expect(budgetCatalogMetadataIssues(current)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "years.2020.groups.0.categories.0.catalogId" }),
      ])
    );
  });

  it("translates only explicitly default labels and preserves custom text verbatim", () => {
    const node = {
      name: "  __proto__ / detalhe  ",
      catalogId: "food.groceries",
      catalogLabelMode: "custom",
    };
    expect(getBudgetCatalogLabel(node, "pt-BR")).toBe(node.name);
    expect(getBudgetCatalogLabel({ ...node, catalogLabelMode: "default" }, "pt-BR")).toBe(
      "Supermercado"
    );
    expect(
      getBudgetCatalogLabel(
        { ...node, catalogId: "future.unknown", catalogLabelMode: "default" },
        "pt-BR"
      )
    ).toBe(node.name);
    expect(
      getBudgetCatalogLabel(
        { name: "Original", planningGroup: "income", catalogLabelMode: "default" },
        "pt-BR"
      )
    ).toBe("Receitas");
  });

  it("adds only an explicitly selected default plus one posting leaf, with independent alias", () => {
    const node = makeBudgetCatalogCategory("food.groceries", {
      id: "cat",
      itemId: "item",
      itemName: "Groceries - other plan",
      timestamp: NOW,
    });
    expect(node.items).toHaveLength(1);
    expect(node.items[0].name).toBe("Groceries - other plan");
    expect(getBudgetCatalogLabel(node.items[0], "pt-BR")).toBe("Supermercado");
    expect(node).not.toHaveProperty("values");
    expect(node).not.toHaveProperty("months");
    expect(
      makeBudgetCatalogGroup("non_monthly_essentials", { id: "new", timestamp: NOW }).type
    ).toBe("expense");
  });

  it("rejects unknown defaults and duplicate creation identities", () => {
    expect(() =>
      makeBudgetCatalogCategory("loan.unknown", { id: "c", itemId: "i", timestamp: NOW })
    ).toThrow();
    expect(() =>
      makeBudgetCatalogCategory("food.groceries", { id: "i", itemId: "i", timestamp: NOW })
    ).toThrow();
    expect(() => makeBudgetCatalogGroup("savings", { id: "g", timestamp: NOW })).toThrow();
  });

  it("regroups intact leaves while preserving all static amounts and financial clocks", () => {
    const source = fixture();
    const before = copy(source);
    const mapped = transform(source);
    expect(source).toEqual(before);
    const year = mapped.years[2020];
    expect(year.groups[0].id).toBe("g");
    expect(year.groups[0].name).toBe("Custom essentials");
    expect(year.groups[0].type).toBe("expense");
    expect(year.groups[0].categories).toHaveLength(2);
    expect(year.groups[0].categories[0].items.map((item) => [item.id, item.name])).toEqual([
      ["i0", "Alpha"],
      ["i2", "Gamma"],
    ]);
    for (const key of ["values", "valueItemIds", "staticValueMeta"])
      expect(year[key]).toEqual(before.years[2020][key]);
    expect(year.catalogLineage.sourceGroups).toEqual(before.years[2020].groups);
    expect(year.catalogLineage.assignments).toHaveLength(3);
    expect(Object.keys(year.schemaTombstones).sort()).toEqual(["c0", "c2"]);
    expect(validateBudgetConfig(mapped)).toEqual([]);
    expect(transform(mapped)).toEqual(mapped);
  });

  it("preserves dynamic transaction identity, source evidence, notes, corrections and manual data", () => {
    const source = fixture("dynamic");
    expect(transform(source).years[2020].months).toEqual(source.years[2020].months);
    expect(transform(source).imports).toEqual(source.imports);
  });

  it("retains exact financial order when regrouping would change floating-point totals", () => {
    const source = fixture();
    const mapped = transform(source).years[2020];
    const tree = mapped.groups.flatMap((group) =>
      group.categories.flatMap((category) => category.items)
    );
    expect(safeBudgetSum(tree.map((item) => mapped.values[item.name][0]))).not.toBe(
      safeBudgetSum(Object.values(source.years[2020].values).map((values) => values[0]))
    );
    expect(getBudgetFinancialItems(mapped).map(({ item }) => item.id)).toEqual(["i0", "i1", "i2"]);
    expect(
      safeBudgetSum(getBudgetFinancialItems(mapped).map(({ item }) => mapped.values[item.name][0]))
    ).toBe(safeBudgetSum(Object.values(source.years[2020].values).map((values) => values[0])));
  });

  it("keeps legacy traversal when absent and orders newly added identities deterministically", () => {
    const original = fixture().years[2020];
    expect(getBudgetFinancialItems(original).map(({ item }) => item.id)).toEqual([
      "i0",
      "i1",
      "i2",
    ]);
    const mapped = transform().years[2020];
    mapped.groups[0].categories[0].items.push({ id: "z", name: "Z" }, { id: "a", name: "A" });
    expect(getBudgetFinancialItems(mapped).map(({ item }) => item.id)).toEqual([
      "i0",
      "i1",
      "i2",
      "a",
      "z",
    ]);
  });

  it("archive and hide metadata cannot remove financial leaves", () => {
    const mapped = transform().years[2020];
    const category = mapped.groups[0].categories[0];
    expect(setBudgetCatalogArchived(category, false, NOW)).toBe(category);
    mapped.groups[0].categories[0] = setBudgetCatalogArchived(category, true, NOW);
    expect(getBudgetFinancialItems(mapped)).toHaveLength(3);
    const options = getBudgetCatalogTagOptions(mapped, "pt-BR");
    expect(options.find((row) => row.itemId === "i0")).toEqual({
      value: "Alpha",
      itemId: "i0",
      label: "Entretenimento / Alpha",
      archived: true,
    });
    expect(options.find((row) => row.itemId === "i1").archived).toBe(false);
  });

  it.each(["missing", "duplicate", "unknown", "split", "wrong-type", "missing-year"])(
    "rejects %s mappings",
    (failure) => {
      const map = manifest();
      const rows = map.years[2020].items;
      if (failure === "missing") rows.pop();
      if (failure === "duplicate") rows.push(rows[0]);
      if (failure === "unknown") rows[0].itemId = "missing";
      if (failure === "split") rows[0].catalogId = ["food.groceries", "food.dining_out"];
      if (failure === "wrong-type") rows[0].catalogId = "income.salary";
      if (failure === "missing-year") delete map.years[2020];
      expect(() => transform(fixture(), map)).toThrow();
    }
  );

  it("does not infer or move purpose categories across existing planning groups", () => {
    const source = fixture();
    const second = copy(source.years[2020].groups[0]);
    second.id = "second";
    second.name = "Other plan";
    second.categories = [
      {
        id: "other-cat",
        name: "Other",
        updatedAt: BEFORE,
        items: [{ id: "other-item", name: "Other", updatedAt: BEFORE }],
      },
    ];
    source.years[2020].groups.push(second);
    const map = manifest();
    map.years[2020].items.push({ itemId: "other-item", catalogId: "leisure.entertainment" });
    const result = transform(source, map);
    expect(result.years[2020].groups).toHaveLength(2);
    expect(result.years[2020].groups[1].categories[0].items[0].id).toBe("other-item");
    map.years[2020].groups[0].planningGroup = "discretionary";
    expect(() => transform(source, map)).toThrow(/classification/);
  });

  it("preserves group tag scope and rejects category-tag membership changes", () => {
    const source = fixture();
    source.years[2020].groups[0].tags = ["Scope"];
    expect(transform(source).years[2020].groups[0].tags).toEqual(["Scope"]);
    source.years[2020].groups[0].categories[0].tags = ["Scope"];
    expect(() => transform(source)).toThrow(/Tagged/);
    const map = manifest();
    map.years[2020].items[2] = { itemId: "i2", preserve: true };
    const result = transform(source, map).years[2020].groups[0].categories[0];
    expect(result.id).toBe("c0");
    expect(result.tags).toEqual(["Scope"]);
  });

  it("preserves custom fallbacks and empty source structure instead of activating defaults", () => {
    const source = fixture();
    source.years[2020].groups[0].categories.push({
      id: "empty",
      name: "Empty custom",
      items: [],
      updatedAt: BEFORE,
    });
    const result = transform(source);
    expect(result.years[2020].groups[0].categories.map((category) => category.name)).toContain(
      "Empty custom"
    );
    expect(
      result.years[2020].groups[0].categories.find((category) => category.id === "c1")
    ).not.toHaveProperty("catalogId");
  });

  it("fails a new localized destination collision without renaming either source", () => {
    const source = fixture();
    source.years[2020].groups[0].categories[1].name = "Entretenimento";
    expect(() => transform(source)).toThrow(/name collision/);
    expect(source.years[2020].groups[0].categories[1].name).toBe("Entretenimento");
  });

  it("retains already-existing duplicate custom category labels without inventing a merge", () => {
    const source = fixture();
    source.years[2020].groups[0].categories.forEach((category) => {
      category.name = "Existing custom purpose";
    });
    const map = manifest();
    map.years[2020].items = ["i0", "i1", "i2"].map((itemId) => ({ itemId, preserve: true }));
    const result = transform(source, map);
    expect(result.years[2020].groups[0].categories).toEqual(
      source.years[2020].groups[0].categories
    );
  });

  it("retires only incompatible catalog metadata on an explicit reclassification", () => {
    const source = {
      id: "i",
      name: "Exact custom alias",
      catalogId: "income.salary",
      catalogLabelMode: "custom",
      archived: true,
      updatedAt: BEFORE,
    };
    expect(reclassifyBudgetCatalogNode(source, "income", NOW)).toBe(source);
    expect(reclassifyBudgetCatalogNode(source, "expense", NOW)).toEqual({
      id: "i",
      name: "Exact custom alias",
      archived: true,
      updatedAt: NOW,
    });
    expect(source.catalogId).toBe("income.salary");
    const spending = { ...source, catalogId: "food.groceries" };
    expect(reclassifyBudgetCatalogNode(spending, "discretionary", NOW)).toBe(spending);
    expect(reclassifyBudgetCatalogNode(spending, "savings", NOW)).toBe(spending);
  });

  it("retains every moved leaf and deleted source container identity across schema merge", () => {
    const source = fixture();
    const mapped = transform(source);
    for (const operands of [
      [source, mapped],
      [mapped, source],
    ]) {
      const merged = mergeBudgetSchemaTrees(
        operands[0].years[2020],
        operands[1].years[2020],
        "2020"
      );
      expect(merged.groups[0].categories).toHaveLength(2);
      expect(
        merged.groups[0].categories
          .flatMap((category) => category.items.map((item) => item.id))
          .sort()
      ).toEqual(["i0", "i1", "i2"]);
    }
  });

  it("accepts untouched legacy metadata absence and later deletion without erasing lineage", () => {
    expect(budgetCatalogMetadataIssues(fixture())).toEqual([]);
    const mapped = transform();
    mapped.years[2020].groups[0].categories = [];
    expect(budgetCatalogMetadataIssues(mapped)).toEqual([]);
  });

  it("retains immutable baseline when a same-incarnation peer omits additive metadata", () => {
    const mapped = transform().years[2020];
    const legacy = fixture().years[2020];
    for (const sides of [
      [mapped, legacy],
      [legacy, mapped],
    ]) {
      const result = mergeBudgetCatalogYearMetadata(legacy, ...sides);
      expect(result.financialOrder).toEqual(mapped.financialOrder);
      expect(result.catalogLineage).toEqual(mapped.catalogLineage);
      expect(legacy).not.toHaveProperty("financialOrder");
    }
    const conflicting = { ...mapped, financialOrder: ["i2", "i1", "i0"] };
    expect(() => mergeBudgetCatalogYearMetadata(mapped, mapped, conflicting)).toThrow(
      /Conflicting/
    );
  });

  it.each([
    "archive",
    "mode",
    "planning",
    "order",
    "lineage",
    "duplicate-lineage",
    "missing-lineage",
    "null-version",
  ])("rejects malformed %s metadata at the ordinary schema boundary", (failure) => {
    const mapped = transform();
    const year = mapped.years[2020];
    if (failure === "archive") year.groups[0].archived = "false";
    if (failure === "mode") year.groups[0].catalogLabelMode = null;
    if (failure === "planning") year.groups[0].planningGroup = "income";
    if (failure === "order") year.financialOrder = ["i0", "i0", "i2"];
    if (failure === "lineage") year.catalogLineage.assignments[0].itemId = "missing";
    if (failure === "duplicate-lineage")
      year.catalogLineage.assignments.push(year.catalogLineage.assignments[0]);
    if (failure === "missing-lineage") year.catalogLineage.assignments.pop();
    if (failure === "null-version") year.catalogLineage.schemaVersion = null;
    expect(validateBudgetConfig(mapped).some((issue) => issue.code === "catalog_metadata")).toBe(
      true
    );
  });
});
