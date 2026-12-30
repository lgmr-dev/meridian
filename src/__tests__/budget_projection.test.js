import { describe, expect, it } from "vitest";
import { computeBudgetYearStats } from "../features/budget/useBudgetConfig";

function projectYear(
  totalIncome,
  totalExpenses,
  { selectedYear = 2026, asOfDate = new Date("2026-06-30T12:00:00Z") } = {}
) {
  return computeBudgetYearStats(
    {
      type: "static",
      groups: [
        {
          name: "Income",
          type: "income",
          categories: [{ name: "Income", items: [{ name: "Income" }] }],
        },
        {
          name: "Expenses",
          type: "expense",
          categories: [{ name: "Expenses", items: [{ name: "Expenses" }] }],
        },
      ],
      values: { Income: totalIncome, Expenses: totalExpenses },
    },
    {},
    "EUR",
    {},
    selectedYear,
    asOfDate
  );
}

describe("Budget year-end projection", () => {
  it("scales 6 months to full year (×2)", () => {
    const income = [5000, 5000, 5000, 5000, 5000, 5000, 0, 0, 0, 0, 0, 0];
    const expenses = [-3000, -3000, -3000, -3000, -3000, -3000, 0, 0, 0, 0, 0, 0];
    const r = projectYear(income, expenses);

    expect(r.populatedMonths).toBe(6);
    expect(r.projectedIncome).toBe(60_000);
    expect(r.projectedExpenses).toBe(-36_000);
    expect(r.projectedSaldo).toBe(24_000);
    expect(r.projectedSavingsRate).toBeCloseTo(24_000 / 60_000, 5);
  });

  it("collapses to YTD totals when all 12 months populated", () => {
    const income = new Array(12).fill(5000);
    const expenses = new Array(12).fill(-3000);
    const r = projectYear(income, expenses, {
      selectedYear: 2026,
      asOfDate: new Date("2026-12-31T12:00:00Z"),
    });

    expect(r.populatedMonths).toBe(12);
    expect(r.projectedIncome).toBe(60_000);
    expect(r.projectedExpenses).toBe(-36_000);
    expect(r.projectedSaldo).toBe(24_000);
  });

  it("keeps a populated-month projection available for incomplete data in December", () => {
    const result = projectYear(
      [5000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [-3000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      { selectedYear: 2026, asOfDate: new Date("2026-12-01T12:00:00Z") }
    );

    expect(result.populatedMonths).toBe(1);
    expect(result.projectionAvailable).toBe(true);
    expect(result.projectedSaldo).toBe(24_000);
  });

  it("collapses to zero when no months populated", () => {
    const income = new Array(12).fill(0);
    const expenses = new Array(12).fill(0);
    const r = projectYear(income, expenses);

    expect(r.populatedMonths).toBe(0);
    expect(r.projectedIncome).toBe(0);
    expect(r.projectedExpenses).toBe(0);
    expect(r.projectedSaldo).toBe(0);
    expect(r.savingsRate).toBeNull();
    expect(r.projectedSavingsRate).toBeNull();
  });

  it("handles single populated month (×12)", () => {
    const income = [10_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const expenses = [-7_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const r = projectYear(income, expenses);

    expect(r.populatedMonths).toBe(1);
    expect(r.projectedIncome).toBe(120_000);
    expect(r.projectedExpenses).toBe(-84_000);
    expect(r.projectedSaldo).toBe(36_000);
  });

  it("treats expense-only month as populated", () => {
    const income = [5000, 5000, 5000, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const expenses = [-3000, -3000, -3000, -3000, -3000, -3000, 0, 0, 0, 0, 0, 0];
    const r = projectYear(income, expenses);

    expect(r.populatedMonths).toBe(6);
    expect(r.projectedIncome).toBe(30_000);
    expect(r.projectedExpenses).toBe(-36_000);
  });

  it("does not project a partial historical year", () => {
    const result = projectYear(
      [5000, 5000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [-3000, -3000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      { selectedYear: 2025, asOfDate: new Date("2026-06-15T12:00:00Z") }
    );

    expect(result.periodKind).toBe("historical");
    expect(result.projectionAvailable).toBe(false);
    expect(result.projectedSaldo).toBe(4000);
  });

  it("excludes future planned months from current-year YTD and projection inputs", () => {
    const result = projectYear(
      [5000, 5000, 0, 0, 0, 0, 50_000, 0, 0, 0, 0, 0],
      [-3000, -3000, 0, 0, 0, 0, -20_000, 0, 0, 0, 0, 0],
      { selectedYear: 2026, asOfDate: new Date("2026-06-15T12:00:00Z") }
    );

    expect(result.ytdIncome).toBe(10_000);
    expect(result.ytdExpenses).toBe(-6000);
    expect(result.projectedSaldo).toBe(24_000);
    expect(result.projectionAvailable).toBe(true);
  });

  it("labels future-year values as planned and never projects them", () => {
    const result = projectYear(
      [5000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      [-3000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      { selectedYear: 2027, asOfDate: new Date("2026-06-15T12:00:00Z") }
    );

    expect(result.periodKind).toBe("future");
    expect(result.projectionAvailable).toBe(false);
    expect(result.projectedSaldo).toBe(2000);
  });

  it("returns unavailable savings rates when projected income is zero", () => {
    const income = new Array(12).fill(0);
    const expenses = [-1000, -1000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const r = projectYear(income, expenses);

    expect(r.populatedMonths).toBe(2);
    expect(r.projectedIncome).toBe(0);
    expect(r.projectedExpenses).toBe(-12_000);
    expect(r.savingsRate).toBeNull();
    expect(r.projectedSavingsRate).toBeNull();
  });
});
