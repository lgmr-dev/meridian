import { describe, expect, it } from "vitest";
import legacy from "../../tests/fixtures/budget_legacy_savings.json";
import {
  budgetAnnualShare,
  buildBudgetAnalytics,
  buildBudgetYearComposition,
} from "../features/budget/analytics";
import { migrateBudgetSchema } from "../features/budget/schema";

const now = new Date("2026-06-15T12:00:00Z");
const clone = (value) => globalThis.structuredClone(value);
const analyze = (cfg) => buildBudgetAnalytics(cfg, { asOfDate: now });
function dynamic(year = 2024) {
  const cfg = clone(legacy);
  cfg.years = {
    [year]: {
      type: "dynamic",
      groups: cfg.years[2022].groups,
      months: {
        1: { transactions: [], manualEntries: { Salary: 1000, Rent: -300 } },
        2: { transactions: [], manualEntries: { Salary: 2000, Rent: -500 } },
      },
    },
  };
  return cfg;
}

describe("Budget recorded-period analytics", () => {
  it("aggregates excluded records across years without folding them into classified totals", () => {
    const cfg = dynamic(2024);
    cfg.years[2024].months[1].manualEntries.Removed = -20;
    cfg.years[2024].months[1].transactions.push({
      id: "excluded",
      date: "2024-01-05",
      amount: -900,
      currency: "EUR",
      tag: null,
    });
    cfg.years[2025] = {
      type: "static",
      groups: cfg.years[2024].groups,
      values: { Removed: [-30, ...Array(11).fill(0)] },
    };
    const result = analyze(cfg);
    expect(result.excluded).toMatchObject({
      transactionCount: 1,
      manualEntryCount: 1,
      staticValueCount: 1,
      amount: -950,
    });
    expect(result.totals.balance).toBe(2200);
    cfg.years[2024].months[1].transactions[0].currency = "USD";
    expect(analyze(cfg).excluded).toMatchObject({ transactionCount: 1, amount: null });
    expect(analyze(cfg).totals.balance).toBe(2200);
  });
  it("computes canonical annual composition for legacy savings and signed refunds", () => {
    const row = analyze(migrateBudgetSchema(clone(legacy))).years[0];
    expect(buildBudgetYearComposition(row)).toEqual([
      { type: "income", total: 2000, amount: 2000, share: 1 },
      { type: "expense", total: -575, amount: 575, share: 575 / 650 },
      { type: "discretionary", total: -75, amount: 75, share: 75 / 650 },
    ]);
    const refundYear = {
      ...row,
      expenses: -100,
      breakdown: [
        { type: "expense", total: -150 },
        { type: "discretionary", total: 50 },
      ],
    };
    expect(buildBudgetYearComposition(refundYear).slice(1)).toEqual([
      { type: "expense", total: -150, amount: 150, share: 1.5 },
      { type: "discretionary", total: 50, amount: -50, share: -0.5 },
    ]);
    expect(budgetAnnualShare(row, "income", 500)).toBe(0.25);
    expect(budgetAnnualShare(row, "expense", -325)).toBe(0.5);
  });

  it("withholds shares for nonpositive bases, unavailable FX, and unsafe ratios", () => {
    const row = analyze(dynamic()).years[0];
    for (const total of [0, -100]) {
      expect(budgetAnnualShare({ ...row, income: total }, "income", 50)).toBeNull();
      expect(budgetAnnualShare({ ...row, expenses: -total }, "expense", -50)).toBeNull();
    }
    expect(
      budgetAnnualShare({ ...row, income: Number.MIN_VALUE }, "income", Number.MAX_VALUE)
    ).toBeNull();
    expect(
      buildBudgetYearComposition({ ...row, status: "unavailable", reasons: ["missing_fx"] })
    ).toEqual(
      ["income", "expense", "discretionary"].map((type) => ({
        type,
        total: null,
        amount: null,
        share: null,
      }))
    );
  });
  it("reuses signed legacy savings totals and nonzero monthly mean/median without mutation", () => {
    const cfg = migrateBudgetSchema(clone(legacy));
    const before = clone(cfg);
    const result = analyze(cfg);
    expect(result.validationIssues).toEqual([]);
    expect(result.years[0]).toMatchObject({
      status: "available",
      income: 2000,
      expenses: -650,
      balance: 1350,
      savingsRate: 0.675,
    });
    expect(result.years[0].monthly.expenses).toEqual({
      total: -650,
      average: -325,
      median: -325,
      count: 2,
    });
    expect(result.classification).toEqual([
      { type: "income", total: 2000 },
      { type: "expense", total: -575 },
      { type: "discretionary", total: -75 },
    ]);
    expect(result.years[0].coverage).toMatchObject({
      recordedMonths: [1, 2],
      completeness: "unknown",
    });
    expect(cfg).toEqual(before);
  });

  it("computes hand-checkable dynamic medians and all-years totals", () => {
    const cfg = dynamic();
    cfg.years[2025] = clone(cfg.years[2024]);
    cfg.years[2025].months[3] = { transactions: [], manualEntries: { Salary: 9000, Rent: -100 } };
    const result = analyze(cfg);
    expect(result.years[1].monthly.income).toEqual({
      total: 12000,
      average: 4000,
      median: 2000,
      count: 3,
    });
    expect(result.totals).toMatchObject({ income: 15000, expenses: -1700, balance: 13300 });
    expect(result.years[1].comparison).toMatchObject({
      previousYear: 2024,
      comparisonBasis: "recorded totals",
      coverageComparable: false,
      income: { difference: 9000, percent: 3 },
    });
  });

  it("exposes legacy recorded comparisons without claiming padded zeros establish full coverage", () => {
    const cfg = migrateBudgetSchema(clone(legacy));
    cfg.years[2023] = clone(cfg.years[2022]);
    expect(analyze(cfg).years[1].comparison).toMatchObject({
      coverageComparable: false,
      reasons: ["not_coverage_adjusted"],
      balance: { difference: 0, percent: 0 },
    });
    cfg.years[2024] = cfg.years[2023];
    delete cfg.years[2023];
    expect(analyze(cfg).years[1].comparison).toBeNull();
  });

  it("counts explicit zero manual entries but not empty dynamic containers or static padded zeros", () => {
    const cfg = dynamic();
    cfg.years[2024].months = {
      1: { transactions: [], manualEntries: { Salary: 0 } },
      2: { transactions: [], manualEntries: {} },
    };
    expect(analyze(cfg).years[0]).toMatchObject({
      status: "available",
      income: 0,
      savingsRate: null,
      coverage: { recordedMonths: [1], activeMonths: [] },
    });
    cfg.years[2024].months = {};
    expect(analyze(cfg).years[0]).toMatchObject({ status: "empty", income: null });
    const staticCfg = clone(legacy);
    Object.values(staticCfg.years[2022].values).forEach((values) => values.fill(0));
    expect(analyze(staticCfg).years[0].status).toBe("empty");
  });

  it("labels current and future recorded data without annualizing or trimming plans", () => {
    const cfg = dynamic(2026);
    cfg.years[2026].months[12] = { transactions: [], manualEntries: { Salary: 500 } };
    cfg.years[2027] = clone(cfg.years[2026]);
    const result = analyze(cfg);
    expect(result.years[0]).toMatchObject({
      periodKind: "current",
      income: 3500,
      coverage: { hasFutureEntries: true },
    });
    expect(result.years[1]).toMatchObject({
      periodKind: "future",
      income: 3500,
      comparison: { coverageComparable: false },
    });
  });

  it("preserves signed dynamic refunds and never makes zero-income savings a percentage", () => {
    const cfg = dynamic();
    cfg.years[2024].months = {
      1: {
        transactions: [
          { id: "refund", date: "2024-01-10", amount: 50, currency: "EUR", tag: "Rent" },
        ],
        manualEntries: { Rent: -100 },
      },
    };
    expect(analyze(cfg).years[0]).toMatchObject({
      status: "available",
      income: 0,
      expenses: -50,
      balance: -50,
      savingsRate: null,
    });
  });

  it("fails closed for missing dated FX instead of counting only known currency amounts", () => {
    const cfg = dynamic();
    cfg.years[2024].months[1].transactions.push({
      id: "usd",
      date: "2024-01-10",
      amount: 100,
      currency: "USD",
      tag: "Salary",
    });
    expect(analyze(cfg).years[0]).toMatchObject({
      status: "unavailable",
      reasons: ["missing_fx"],
      income: null,
    });
    expect(analyze(cfg).totals.income).toBeNull();
    cfg.fxRatesByDate = {
      "USD/EUR": {
        "2024-01-10": { rate: 0.9, date: "2024-01-10", fetchedAt: "2024-01-11T12:00:00Z" },
      },
    };
    expect(analyze(cfg).years[0]).toMatchObject({ status: "available", income: 3090 });
  });

  it.each([null, NaN, Infinity])(
    "rejects invalid amount %s through the production validator",
    (amount) => {
      const cfg = dynamic();
      cfg.years[2024].months[1].manualEntries.Salary = amount;
      cfg.years[2025] = dynamic(2025).years[2025];
      const result = analyze(cfg);
      expect(result.years[0]).toMatchObject({ status: "unavailable", reasons: ["invalid_data"] });
      expect(result.years[1].status).toBe("available");
      expect(result.totals.income).toBeNull();
    }
  );

  it("rejects positive static expenses, unknown types and arithmetic overflow", () => {
    const cfg = clone(legacy);
    cfg.years[2022].values.Rent[0] = 300;
    expect(analyze(cfg).years[0].status).toBe("unavailable");
    cfg.years[2022].groups[0].type = "unknown";
    expect(analyze(cfg).years[0].status).toBe("unavailable");
    const extreme = dynamic();
    extreme.years[2024].months[1].manualEntries.Salary = 1e308;
    extreme.years[2024].months[2].manualEntries.Salary = 1e308;
    expect(analyze(extreme).years[0]).toMatchObject({
      status: "unavailable",
      reasons: ["overflow"],
      income: null,
      expenses: null,
    });
  });

  it("keeps stable renamed identities and discloses removed records without adopting same-label replacements", () => {
    const cfg = migrateBudgetSchema(dynamic());
    const data = cfg.years[2024];
    const oldId = data.groups[0].categories[0].items[0].id;
    data.groups[0].categories[0].items[0].name = "Pay";
    for (const entry of Object.values(data.months)) {
      entry.manualEntries.Pay = entry.manualEntries.Salary;
      entry.manualEntryItemIds.Pay = entry.manualEntryItemIds.Salary;
      entry.manualEntryMeta.Pay = entry.manualEntryMeta.Salary;
      delete entry.manualEntries.Salary;
      delete entry.manualEntryItemIds.Salary;
      delete entry.manualEntryMeta.Salary;
    }
    expect(analyze(cfg).years[0].breakdown[0].categories[0].items[0]).toMatchObject({
      id: oldId,
      name: "Pay",
      total: 3000,
    });
    data.groups[0].categories[0].items = [];
    expect(analyze(cfg).years[0]).toMatchObject({
      income: 0,
      excluded: { manualEntryCount: 2, amount: 3000 },
    });
  });

  it("discloses uncategorized transactions separately without altering classified totals", () => {
    const cfg = dynamic();
    cfg.years[2024].months[1].transactions = [
      { id: "raw", date: "2024-01-10", amount: -50, currency: "EUR", tag: null },
    ];
    expect(analyze(cfg).years[0]).toMatchObject({
      income: 3000,
      expenses: -800,
      excluded: { transactionCount: 1, amount: -50 },
    });
  });

  it("returns unavailable totals for an entirely empty history", () => {
    const cfg = clone(legacy);
    cfg.years = {};
    expect(analyze(cfg)).toMatchObject({
      years: [],
      totals: { income: null, expenses: null, balance: null, savingsRate: null },
    });
  });

  it("does not mistake migrated static zero-cell clocks for recorded months", () => {
    const cfg = clone(legacy);
    Object.values(cfg.years[2022].values).forEach((values) => values.fill(0));
    const migrated = migrateBudgetSchema(cfg);
    expect(migrated.years[2022].staticValueMeta.Salary.every(Boolean)).toBe(true);
    expect(analyze(migrated).years[0]).toMatchObject({
      status: "empty",
      coverage: { recordedMonths: [], completeness: "unknown" },
    });
  });

  it("allows coverage-qualified changes only for consecutive past years with twelve recorded months", () => {
    const cfg = dynamic();
    for (let month = 3; month <= 12; month += 1)
      cfg.years[2024].months[month] = { transactions: [], manualEntries: { Salary: 1000 } };
    cfg.years[2025] = clone(cfg.years[2024]);
    expect(analyze(cfg).years[1].comparison).toMatchObject({
      coverageComparable: true,
      income: { difference: 0, percent: 0 },
    });
  });

  it("propagates all-years overflow without emitting nonfinite values", () => {
    const cfg = dynamic();
    cfg.years[2024].months = { 1: { transactions: [], manualEntries: { Salary: 1e308 } } };
    cfg.years[2025] = clone(cfg.years[2024]);
    const result = analyze(cfg);
    expect(result.years.every((row) => row.status === "available")).toBe(true);
    expect(result.totals.income).toBeNull();
    expect(result.totals.balance).toBeNull();
    expect(JSON.stringify(result)).not.toMatch(/Infinity|NaN/);
  });

  it("does not let an excluded missing-FX row taint classified totals or become an invented zero", () => {
    const cfg = dynamic();
    cfg.years[2024].months[1].transactions = [
      { id: "raw-foreign", date: "2024-01-10", amount: -50, currency: "USD", tag: null },
    ];
    expect(analyze(cfg).years[0]).toMatchObject({
      status: "available",
      income: 3000,
      excluded: { transactionCount: 1, amount: null },
    });
  });
});
