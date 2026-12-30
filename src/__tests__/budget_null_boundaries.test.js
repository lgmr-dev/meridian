import { expect, it } from "vitest";
import paths from "../../tests/fixtures/budget_null_boundaries.json";
import {
  DEFAULT_BUDGET_CFG,
  prepareBudgetPersistedBoundary,
} from "../features/budget/useBudgetConfig";
import { migrateBudgetSchema, validateBudgetConfig } from "../features/budget/schema";

it.each(paths.map((path) => ({ path, name: path.join(".") })))(
  "rejects explicit null at $name before hydration",
  ({ path }) => {
    const cfg = migrateBudgetSchema({
      ...globalThis.structuredClone(DEFAULT_BUDGET_CFG),
      schemaVersion: 1,
      years: {
        2026: {
          type: "static",
          groups: [
            {
              name: "Income",
              type: "income",
              categories: [{ name: "Work", items: [{ name: "Salary" }] }],
            },
          ],
          values: { Salary: Array(12).fill(100) },
        },
      },
    });
    expect(validateBudgetConfig(cfg, { allowLegacy: false })).toEqual([]);
    let target = cfg;
    for (const key of path.slice(0, -1)) target = target[key];
    target[path.at(-1)] = null;
    const original = JSON.stringify(cfg);
    expect(validateBudgetConfig(cfg, { allowLegacy: false }).length).toBeGreaterThan(0);
    expect(() => prepareBudgetPersistedBoundary(cfg, cfg)).toThrow();
    expect(JSON.stringify(cfg)).toBe(original);
  }
);
