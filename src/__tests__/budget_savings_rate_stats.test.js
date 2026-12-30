import { describe, expect, it } from "vitest";
import { computeBudgetYearStats } from "../features/budget/useBudgetConfig";

function twelve(values) {
  return Array.from({ length: 12 }, (_, idx) => values[idx] || 0);
}

function staticYear(income, expenses) {
  return {
    type: "static",
    groups: [
      {
        name: "Income",
        type: "income",
        categories: [{ name: "Salary", items: [{ name: "Salary" }] }],
      },
      {
        name: "Expenses",
        type: "expense",
        categories: [{ name: "Spending", items: [{ name: "Spending" }] }],
      },
    ],
    values: {
      Salary: twelve(income),
      Spending: twelve(expenses),
    },
  };
}

describe("Budget savings-rate monthly summaries", () => {
  it("keeps an overflowing expense average unavailable instead of coercing it to zero", () => {
    const stats = computeBudgetYearStats(
      staticYear([], [-1e308, -1e308]),
      {},
      "EUR",
      {},
      2026,
      new Date("2026-12-31")
    );
    expect(stats.totalExpenses.slice(0, 2)).toEqual([-1e308, -1e308]);
    expect(stats.monthlyAvgExpenses).toBeNull();
  });

  it("computes average and median over monthly rates including real 0% months", () => {
    const stats = computeBudgetYearStats(staticYear([100, 100, 100], [-50, -100, 0]), {});

    expect(stats.savingsRateStats.count).toBe(3);
    expect(stats.savingsRateStats.average).toBeCloseTo(0.5, 6);
    expect(stats.savingsRateStats.median).toBeCloseTo(0.5, 6);
  });

  it("excludes months whose income is zero instead of treating them as 0% savings", () => {
    const stats = computeBudgetYearStats(staticYear([100, 0, 100], [-50, -100, -100]), {});

    expect(stats.savingsRateStats.count).toBe(2);
    expect(stats.savingsRateStats.average).toBeCloseTo(0.25, 6);
    expect(stats.savingsRateStats.median).toBeCloseTo(0.25, 6);
  });

  it("keeps annual Total as the ratio of summed saldo to summed income", () => {
    const stats = computeBudgetYearStats(staticYear([1000, 100], [-500, 0]), {});

    expect(stats.savingsRateStats.average).toBeCloseTo(0.75, 6);
    expect(stats.savingsRateStats.median).toBeCloseTo(0.75, 6);
    expect(stats.savingsRate).toBeCloseTo(600 / 1100, 6);
  });

  it("handles a single populated income month", () => {
    const stats = computeBudgetYearStats(staticYear([1000], [-250]), {});

    expect(stats.savingsRateStats.count).toBe(1);
    expect(stats.savingsRateStats.average).toBeCloseTo(0.75, 6);
    expect(stats.savingsRateStats.median).toBeCloseTo(0.75, 6);
    expect(stats.savingsRate).toBeCloseTo(0.75, 6);
  });
});
