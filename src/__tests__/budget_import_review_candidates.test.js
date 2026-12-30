import { expect, it } from "vitest";
import {
  getBudgetImportCollisionCandidates,
  getBudgetImportReviewCandidates,
} from "../features/budget/useBudgetConfig";
import { getBudgetLibraryTagOptions } from "../features/budget/library";
import { copy, libraryFixture } from "./fixtures/budgetLibrary";

it.each(["en", "pt-BR"])(
  "reuses year-local review choices without altering collision data in %s",
  (lang) => {
    const cfg = libraryFixture();
    cfg.years[2026] = copy(cfg.years[2025]);
    cfg.years[2026].groups[1].categories[0].archived = true;
    for (const year of [2025, 2026]) {
      const template = cfg.years[year].months[1].transactions[0];
      cfg.years[year].months[1].transactions = Array.from({ length: 30 }, (_, index) => ({
        ...template,
        id: `transaction-${year}-${index}`,
        date: `${year}-01-05`,
      }));
    }
    const expected = getBudgetImportCollisionCandidates(cfg, 2026, 1).map((transaction) => {
      const options = getBudgetLibraryTagOptions(cfg, transaction.__budgetPeriod.slice(0, 4), lang);
      return {
        ...transaction,
        __budgetAvailableTags: options
          .filter(({ archived }) => !archived)
          .map(({ value }) => value),
        __budgetTagDisplayNames: Object.fromEntries(
          options.map(({ value, label }) => [value, label])
        ),
      };
    });
    const actual = getBudgetImportReviewCandidates(cfg, 2026, 1, lang);
    expect(actual).toEqual(expected);
    for (const year of [2025, 2026]) {
      const rows = actual.filter((row) => row.__budgetPeriod.startsWith(String(year)));
      expect(rows).toHaveLength(30);
    }
    expect(actual[0].__budgetAvailableTags).not.toContain("Groceries");
    expect(actual.at(-1).__budgetAvailableTags).toContain("Groceries");
  }
);
