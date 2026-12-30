import { describe, expect, it } from "vitest";
import legacy from "../../tests/fixtures/budget_legacy_savings.json";
import {
  migrateBudgetSchema,
  mergeBudgetStaticValues,
  validateBudgetConfig,
} from "../features/budget/schema";
import {
  computeBudgetYearStats,
  prepareBudgetPersistedBoundary,
} from "../features/budget/useBudgetConfig";
import { mergeBudget } from "../features/budget/persistedMerge";

const clone = (value) => globalThis.structuredClone(value);

describe("legacy Budget savings compatibility", () => {
  it.each([undefined, 1, 2])(
    "automatically reclassifies safe schema %s without changing statistics",
    (version) => {
      const input = clone(legacy);
      input.years[2022].values.Contribution[1] = 0;
      if (version === 2) migrateBudgetSchema(input);
      if (version !== undefined) input.schemaVersion = version;
      input.years[2022].groups[2].type = "savings";
      const before = clone(input);
      const result = prepareBudgetPersistedBoundary(input, input);
      expect(result.years[2022].groups[2].type).toBe("expense");
      expect(JSON.stringify(result.years[2022].values)).toBe(
        JSON.stringify(before.years[2022].values)
      );
      expect(computeBudgetYearStats(result.years[2022], {}, "EUR", {}, 2022)).toEqual(
        computeBudgetYearStats(before.years[2022], {}, "EUR", {}, 2022)
      );
      expect(prepareBudgetPersistedBoundary(result)).toEqual(result);
      expect(input).toEqual(before);
    }
  );

  it("does not let an older savings backup resurrect the classification", () => {
    const raw = clone(legacy);
    raw.years[2022].values.Contribution = Array(12).fill(0);
    const restored = prepareBudgetPersistedBoundary(raw, raw);
    const old = clone(restored);
    old.years[2022].groups[2].type = "savings";
    for (const [left, right] of [
      [old, restored],
      [restored, old],
    ]) {
      const merged = prepareBudgetPersistedBoundary(mergeBudget(left, right));
      expect(merged.years[2022].groups[2].type).toBe("expense");
      expect(merged.years[2022].values).toEqual(restored.years[2022].values);
    }
  });

  it("never turns a newer legacy credit into a debit when an expense classification wins", () => {
    const credit = prepareBudgetPersistedBoundary(clone(legacy), clone(legacy));
    const expense = clone(credit);
    expense.years[2022].values.Contribution[1] = 0;
    expense.years[2022].groups[2].type = "expense";
    expense.years[2022].groups[2].updatedAt = "2001-01-02T00:00:00.000Z";
    credit.years[2022].staticValueMeta.Contribution[1] = "2001-01-03T00:00:00.000Z";
    for (const [left, right] of [
      [expense, credit],
      [credit, expense],
    ]) {
      const selected = mergeBudgetStaticValues(
        left.years[2022],
        right.years[2022],
        expense.years[2022].groups
      );
      expect(selected.values.Contribution[1]).toBe(25);
      expect(() => mergeBudget(left, right)).toThrow(
        "Budget semantic merge produced invalid exact-v2 state"
      );
    }
  });
  it.each([undefined, 1, 2])(
    "round-trips schema %s without reclassifying or flipping historical cells",
    (version) => {
      const input = version === 2 ? migrateBudgetSchema(clone(legacy)) : clone(legacy);
      if (version !== undefined) input.schemaVersion = version;
      const before = clone(input);
      const restored = prepareBudgetPersistedBoundary(input, input);
      expect(restored.schemaVersion).toBe(2);
      expect(restored.years[2022].groups[2].type).toBe("savings");
      expect(restored.years[2022].values).toEqual(legacy.years[2022].values);
      expect(validateBudgetConfig(restored, { allowLegacy: false })).toEqual([]);
      expect(prepareBudgetPersistedBoundary(JSON.parse(JSON.stringify(restored)))).toEqual(
        restored
      );
      expect(input).toEqual(before);
    }
  );

  it("includes historical savings in outflows, balance, savings rate and non-discretionary reserve", () => {
    const year = migrateBudgetSchema(clone(legacy)).years[2022];
    const stats = computeBudgetYearStats(year, {}, "EUR", {}, 2022);
    expect(stats.totalIncome.slice(0, 2)).toEqual([1000, 1000]);
    expect(stats.totalExpenses.slice(0, 2)).toEqual([-450, -200]);
    expect(stats.totalDiscretionary.slice(0, 2)).toEqual([-50, -25]);
    expect(stats.saldo.slice(0, 2)).toEqual([550, 800]);
    expect(stats.ytdIncome).toBe(2000);
    expect(stats.ytdExpenses).toBe(-650);
    expect(stats.ytdSaldo).toBe(1350);
    expect(stats.annualSavingsRate).toBe(0.675);
    expect(stats.reserve).toBe(287.5);
    expect(stats.projectionAvailable).toBe(false);
  });

  it("preserves signed savings cells in both merge orders and on replay", () => {
    const current = migrateBudgetSchema(clone(legacy)).years[2022];
    const incoming = clone(current);
    incoming.values.Contribution[0] = -120;
    incoming.staticValueMeta.Contribution[0] = "2001-01-01T00:00:00.000Z";
    for (const [first, second] of [
      [current, incoming],
      [incoming, current],
    ]) {
      const merged = mergeBudgetStaticValues(first, second, current.groups);
      expect(merged.values.Contribution).toEqual([-120, 25, ...Array(10).fill(0)]);
    }
  });

  it("keeps savings debits and credits signed in dynamic years", () => {
    const input = clone(legacy);
    input.years[2022] = {
      type: "dynamic",
      groups: input.years[2022].groups,
      months: {
        1: {
          transactions: [
            {
              id: "saving-debit",
              date: "2022-01-06",
              currency: "EUR",
              amount: -100,
              tag: "Contribution",
            },
            {
              id: "saving-credit",
              date: "2022-01-07",
              currency: "EUR",
              amount: 25,
              tag: "Contribution",
            },
          ],
          manualEntries: { Salary: 1000, Rent: -300, Outings: -50 },
        },
      },
    };
    const restored = prepareBudgetPersistedBoundary(input, input);
    expect(validateBudgetConfig(restored, { allowLegacy: false })).toEqual([]);
    expect(restored.years[2022].months[1].transactions.map((tx) => tx.amount)).toEqual([-100, 25]);
    const stats = computeBudgetYearStats(restored.years[2022], {}, "EUR", {}, 2022);
    expect(stats.totalExpenses[0]).toBe(-425);
    expect(stats.saldo[0]).toBe(575);
    expect(stats.reserve).toBe(375);
  });

  it("accepts an empty savings group without inventing an income denominator", () => {
    const input = clone(legacy);
    input.years[2022].groups = [{ name: "Historical savings", type: "savings", categories: [] }];
    input.years[2022].values = {};
    const restored = prepareBudgetPersistedBoundary(input, input);
    expect(validateBudgetConfig(restored, { allowLegacy: false })).toEqual([]);
    const stats = computeBudgetYearStats(restored.years[2022], {}, "EUR", {}, 2022);
    expect(stats.totalExpenses).toEqual(Array(12).fill(0));
    expect(stats.annualSavingsRate).toBeNull();
  });

  it.each(["investment", "Savings", null].map((type) => [type]))(
    "does not bless unknown type %j as savings",
    (type) => {
      const input = migrateBudgetSchema(clone(legacy));
      input.years[2022].groups[2].type = type;
      expect(validateBudgetConfig(input).map((issue) => issue.code)).toContain("group_type");
      expect(() => prepareBudgetPersistedBoundary(input)).toThrow();
    }
  );

  it("retains ordinary static expense sign validation", () => {
    const input = migrateBudgetSchema(clone(legacy));
    input.years[2022].values.Rent[0] = 300;
    expect(validateBudgetConfig(input).map((issue) => issue.code)).toContain("static_value_sign");
  });
});
