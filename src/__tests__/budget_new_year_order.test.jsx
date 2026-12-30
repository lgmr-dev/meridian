import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useBudgetConfig } from "../features/budget/useBudgetConfig";
import { buildBudgetAnalytics } from "../features/budget/analytics";
import { PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { validateBudgetConfig } from "../features/budget/schema";
import { BEFORE, copy, datasetId, libraryFixture } from "./fixtures/budgetLibrary";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it("gives each new year its own immutable accounting baseline across reorder and cross-parent moves", () => {
  const source = libraryFixture();
  const expenses = source.years[2025].groups[1];
  expenses.categories[0].items.push(
    { id: "fraction", name: "Fraction", updatedAt: BEFORE },
    { id: "refund", name: "Refund", updatedAt: BEFORE }
  );
  expenses.categories.push({
    id: "destination",
    name: "Destination",
    items: [],
    updatedAt: BEFORE,
  });
  source.years[2025].financialOrder = ["refund", "fraction", "groceries", "pay"];
  localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(source));
  const mounted = renderHook(() => useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId));
  let result = mounted.result;
  const previousYears = copy(result.current.cfg.years);
  act(() => result.current.addYear(2026));
  const baseline = copy(result.current.cfg.years[2026]);
  expect(baseline.financialOrder).toEqual(["pay", "groceries", "fraction", "refund"]);
  expect(baseline.catalogLineage.sourceGroups).toEqual(baseline.groups);
  expect(result.current.cfg.years[2025]).toEqual(previousYears[2025]);
  expect(result.current.cfg.years[2024]).toEqual(previousYears[2024]);
  act(() => {
    result.current.updateManualEntry(2026, 1, "Groceries", -100);
    result.current.updateManualEntry(2026, 1, "Fraction", -0.005);
    result.current.updateManualEntry(2026, 1, "Refund", 100);
  });
  const financials = () => {
    const overview = buildBudgetAnalytics(result.current.cfg, { asOfDate: new Date("2027-01-01") });
    const year = overview.years.find((entry) => entry.year === 2026);
    expect(overview.validationIssues).toEqual([]);
    return {
      table: result.current.getYearStats(2026),
      monthly: year.monthly,
      orderedClassification: year.orderedClassification,
      totals: overview.totals,
      classification: overview.classification,
    };
  };
  const before = financials();
  act(() => result.current.reorderItems(2026, "fraction", "refund"));
  expect(financials()).toEqual(before);
  act(() => result.current.moveItem(2026, "fraction", "destination"));
  expect(financials()).toEqual(before);
  expect(result.current.cfg.years[2026].financialOrder).toEqual(baseline.financialOrder);
  expect(result.current.cfg.years[2026].catalogLineage).toEqual(baseline.catalogLineage);
  expect(validateBudgetConfig(result.current.cfg)).toEqual([]);
  act(() => result.current.saveDraft());
  mounted.unmount();
  result = renderHook(() => useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId)).result;
  expect(financials()).toEqual(before);
  expect(result.current.cfg.years[2026].financialOrder).toEqual(baseline.financialOrder);
  expect(result.current.cfg.years[2026].catalogLineage).toEqual(baseline.catalogLineage);
});
