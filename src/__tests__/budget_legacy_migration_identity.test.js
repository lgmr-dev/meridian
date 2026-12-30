import { expect, it } from "vitest";
import { migrateBudgetSchema, makeLegacyBudgetId } from "../features/budget/schema";
import legacy from "../../tests/fixtures/budget_legacy_missing_currency.json";

it.each(["EUR", "BRL"])(
  "derives missing legacy identity before inherited %s currency",
  (baseCurrency) => {
    const normalized = migrateBudgetSchema({ ...JSON.parse(JSON.stringify(legacy)), baseCurrency });
    const tx = normalized.years[2026].months[1].transactions[0];
    expect(tx.currency).toBe(baseCurrency);
    expect(tx.id).toBe(
      makeLegacyBudgetId("transaction", "2026", "1", 0, "2026-01-01", 100, "", "", "")
    );
    expect(migrateBudgetSchema(JSON.parse(JSON.stringify(normalized)))).toEqual(normalized);
  }
);
