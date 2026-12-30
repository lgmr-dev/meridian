import { describe, expect, it } from "vitest";
import { buildBudgetAnalytics, buildBudgetYearComposition } from "../features/budget/analytics";
import { applyBudgetCatalogMapping } from "../features/budget/catalog";
import { formatBudgetNumber } from "../features/budget/format";
import { overviewColumnValue } from "../features/budget/overviewColumns";
import { migrateBudgetSchema, validateBudgetConfig } from "../features/budget/schema";

const timestamp = "2020-01-01T00:00:00.000Z";
const asOfDate = new Date("2026-06-15T12:00:00.000Z");
const copy = (value) => globalThis.structuredClone(value);
const series = (...values) => [...values, ...Array(12 - values.length).fill(0)];
const analyze = (cfg) => {
  expect(validateBudgetConfig(cfg)).toEqual([]);
  return buildBudgetAnalytics(cfg, { asOfDate });
};

function fixture(yearGroups = { 2020: [[[-10], [-0.001, -0.004]]] }) {
  const years = Object.fromEntries(
    Object.entries(yearGroups).map(([year, groups]) => {
      const values = {};
      return [
        year,
        {
          type: "static",
          groups: groups.map((categories, gi) => ({
            id: `g${gi}`,
            name: `Group ${gi}`,
            type: "expense",
            categories: categories.map((amounts, ci) => ({
              id: `g${gi}c${ci}`,
              name: `Category ${gi} ${ci}`,
              items: amounts.map((amount, ii) => {
                const id = `g${gi}c${ci}i${ii}`;
                const name = `Source ${gi} ${ci} ${ii}`;
                values[name] = series(amount);
                return { id, name };
              }),
            })),
          })),
          values,
        },
      ];
    })
  );
  return migrateBudgetSchema({
    baseCurrency: "EUR",
    decimals: 2,
    availableTags: [],
    fxRates: {},
    fxRatesByDate: {},
    imports: { appliedHashes: [] },
    importRules: [],
    tagHealthWarnings: [],
    yearTombstones: {},
    years,
  });
}

function map(source, merge = false) {
  return applyBudgetCatalogMapping(
    source,
    {
      schemaVersion: 1,
      id: "synthetic-hierarchy",
      years: Object.fromEntries(
        Object.entries(source.years).map(([year, data]) => [
          year,
          data.groups.flatMap((group) =>
            group.categories.flatMap((category) =>
              category.items.map((item) => ({
                itemId: item.id,
                ...(merge ? { catalogId: "leisure.entertainment" } : { preserve: true }),
              }))
            )
          ),
        ])
      ),
    },
    { timestamp }
  );
}

function dynamic(source) {
  const result = copy(source);
  delete result.schemaVersion;
  for (const data of Object.values(result.years)) {
    data.type = "dynamic";
    data.months = {};
    for (let month = 0; month < 12; month += 1) {
      const manualEntries = Object.fromEntries(
        Object.entries(data.values)
          .filter(([, values]) => values[month] !== 0)
          .map(([name, values]) => [name, values[month]])
      );
      if (Object.keys(manualEntries).length)
        data.months[month + 1] = { transactions: [], manualEntries };
    }
    delete data.values;
    delete data.valueItemIds;
    delete data.staticValueMeta;
  }
  return migrateBudgetSchema(result);
}

function assertUnchangedTotals(source, mapped) {
  const before = analyze(source);
  const after = analyze(mapped);
  expect(after.totals).toEqual(before.totals);
  expect(after.classification).toEqual(before.classification);
  before.years.forEach((year, index) => {
    const result = after.years[index];
    expect(result.monthly).toEqual(year.monthly);
    expect(buildBudgetYearComposition(result)).toEqual(buildBudgetYearComposition(year));
    for (const metric of ["total", "average", "median"])
      expect(overviewColumnValue(result, { kind: "type", type: "expense" }, metric)).toEqual(
        overviewColumnValue(year, { kind: "type", type: "expense" }, metric)
      );
    for (const group of year.breakdown) {
      const next = result.breakdown.find(({ id }) => id === group.id);
      for (const field of ["monthlyValues", "total", "average", "median", "count"])
        expect(next[field]).toEqual(group[field]);
    }
  });
  return after;
}

describe("catalog Overview source hierarchy arithmetic", () => {
  it.each([false, true])(
    "preserves exact group and classification totals with merge=%s",
    (merge) => {
      const source = fixture();
      const original = copy(source);
      const result = assertUnchangedTotals(source, map(source, merge));
      const group = result.years[0].breakdown[0];
      expect(group.total).toBe(-10.005);
      expect(formatBudgetNumber(group.total, "en", 2)).toBe("-10.01");
      expect(result.years[0].expenses).toBe(-10.004999999999999);
      expect(source).toEqual(original);
    }
  );

  it("sums source category monthly subtotals before deriving a merged category's statistics", () => {
    const source = fixture();
    const values = source.years[2020].values;
    values["Source 0 0 0"][1] = -100;
    values["Source 0 1 0"][2] = -30;
    const result = assertUnchangedTotals(source, map(source, true));
    const category = result.years[0].breakdown[0].categories[0];
    expect(category.monthlyValues).toEqual(series(-10.005, -100, -30));
    expect(category.median).toBe(-30);
  });

  it.each([false, true])("preserves signed dynamic refunds with merge=%s", (merge) => {
    const source = dynamic(fixture());
    source.years[2020].months[1].manualEntries["Source 0 1 0"] = 0.001;
    source.years[2020].months[1].manualEntries["Source 0 1 1"] = 0.004;
    const result = assertUnchangedTotals(source, map(source, merge));
    expect(result.years[0].breakdown[0].total).toBe(-9.995);
  });

  it("retains live category parentheses when only financial order metadata exists", () => {
    const source = fixture();
    const ordered = copy(source);
    const data = ordered.years[2020];
    data.financialOrder = data.groups.flatMap((group) =>
      group.categories.flatMap((category) => category.items.map((item) => item.id))
    );
    data.groups[0].categories.reverse();
    assertUnchangedTotals(source, ordered);
  });

  it("keeps source category and group arithmetic after display reordering", () => {
    const source = fixture({ 2020: [[[-1e16]], [[-1]], [[-1, -1]]] });
    const mapped = map(source);
    mapped.years[2020].groups.reverse();
    mapped.years[2020].groups.forEach((group) => {
      group.categories.reverse();
      group.categories.forEach((category) => category.items.reverse());
    });
    assertUnchangedTotals(source, mapped);
  });

  it("retains the original across-years group fold instead of folding year classification subtotals", () => {
    const source = fixture({ 2020: [[[-1e16]]], 2021: [[[-1]], [[-1]]] });
    const result = assertUnchangedTotals(source, map(source));
    expect(result.classification.find(({ type }) => type === "expense").total).toBe(-1e16);
  });

  it.each([
    ["static", false],
    ["static", true],
    ["dynamic", false],
    ["dynamic", true],
  ])("same-type moves preserve exact classification totals: %s, new group=%s", (mode, newGroup) => {
    const source = fixture({ 2020: [[[-10]], [[-0.001, -0.004]]] });
    const mapped = map(mode === "dynamic" ? dynamic(source) : source);
    const before = analyze(mapped);
    const data = mapped.years[2020];
    const lineage = copy(data.catalogLineage);
    const moved = data.groups[1].categories[0].items.shift();
    const destination = newGroup
      ? {
          id: "periodic",
          name: "Non-monthly essentials",
          type: "expense",
          updatedAt: timestamp,
          categories: [],
        }
      : data.groups[0];
    if (newGroup) data.groups.push(destination);
    destination.categories.push({
      id: "taxes",
      name: "Taxes",
      updatedAt: timestamp,
      items: [moved],
    });

    const after = analyze(mapped);
    expect(after.totals).toEqual(before.totals);
    expect(after.classification).toEqual(before.classification);
    expect(after.years[0].monthly).toEqual(before.years[0].monthly);
    expect(after.years[0].orderedClassification).toEqual(before.years[0].orderedClassification);
    expect(buildBudgetYearComposition(after.years[0])).toEqual(
      buildBudgetYearComposition(before.years[0])
    );
    expect(formatBudgetNumber(after.classification[1].total, "en", 2)).toBe("-10.01");
    expect(after.years[0].breakdown.find((group) => group.id === "g1").total).toBe(-0.004);
    expect(
      after.years[0].breakdown.find((group) => group.id === destination.id).categories.at(-1).total
    ).toBe(-0.001);
    expect(data.catalogLineage).toEqual(lineage);
  });

  it("preserves classification folds across mixed legacy and mapped years", () => {
    const source = fixture({ 2020: [[[-1e16]]], 2021: [[[-1]], [[-1]]] });
    const mapped = map(source);
    mapped.years[2020] = copy(source.years[2020]);
    assertUnchangedTotals(source, mapped);
  });

  it("retains group-annual total order separately from classification monthly statistics", () => {
    const source = fixture({ 2020: [[[-1e16]], [[-1]]] });
    source.years[2020].values["Source 1 0 0"][1] = -1;
    const result = assertUnchangedTotals(source, map(source));
    const row = result.years[0];
    expect(buildBudgetYearComposition(row).find(({ type }) => type === "expense").total).toBe(
      -10000000000000002
    );
  });

  it("filters deleted and moved leaves by current membership without changing historical lineage", () => {
    const source = fixture();
    const mapped = map(source, true);
    const data = mapped.years[2020];
    const lineage = copy(data.catalogLineage);
    const category = data.groups[0].categories[0];
    const moved = category.items.splice(1, 1)[0];
    category.items.pop();
    data.groups.push({
      id: "new-group",
      name: "New group",
      type: "discretionary",
      updatedAt: timestamp,
      categories: [
        { id: "new-category", name: "New category", updatedAt: timestamp, items: [moved] },
      ],
    });
    const row = analyze(mapped).years[0];
    expect(row.breakdown[0].monthlyValues).toEqual(series(-10));
    expect(row.breakdown[1].monthlyValues).toEqual(series(-0.001));
    expect(row.orderedClassification.expense.total).toBe(-10);
    expect(row.orderedClassification.discretionary.total).toBe(-0.001);
    expect(data.catalogLineage).toEqual(lineage);
  });

  it("adds new posting leaves in one deterministic block after source blocks", () => {
    const source = fixture({ 2020: [[[-10]]] });
    const mapped = map(source, true);
    const data = mapped.years[2020];
    const category = data.groups[0].categories[0];
    for (const [id, amount] of [
      ["new-a", -0.001],
      ["new-b", -0.004],
    ]) {
      category.items.push({ id, name: id, updatedAt: timestamp });
      data.values[id] = series(amount);
      data.valueItemIds[id] = id;
      data.staticValueMeta[id] = Array(12).fill(timestamp);
    }
    const before = analyze(mapped);
    category.items.reverse();
    const after = analyze(mapped);
    expect(after.years[0].breakdown[0].monthlyValues).toEqual(series(-10.005));
    expect(after.years[0].breakdown[0].categories[0].monthlyValues).toEqual(series(-10.005));
    expect(after.classification).toEqual(before.classification);
    expect(after.years[0].monthly).toEqual(before.years[0].monthly);
  });
});
