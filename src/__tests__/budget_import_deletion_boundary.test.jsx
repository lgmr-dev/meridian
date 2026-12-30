import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useBudgetConfig } from "../features/budget/useBudgetConfig";
import { PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { copy, libraryFixture, NOW } from "./fixtures/budgetLibrary";
import { getBudgetLibraryView, prepareBudgetLibrary } from "../features/budget/library";
import { validateBudgetConfig } from "../features/budget/schema";

const identity = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: "11111111-1111-4111-8111-111111111111",
  sourceFingerprint: "a".repeat(64),
  createdAt: NOW,
};

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Budget JSON import validates before applying deletion authority", () => {
  const cases = [
    { version: undefined, authority: "row", money: "transaction" },
    { version: 1, authority: "definition", money: "transaction" },
    { version: 2, authority: "row", money: "manual" },
    { version: undefined, authority: "definition", money: "manual" },
    { version: 1, authority: "row", money: "static" },
    { version: 2, authority: "definition", money: "static" },
  ];
  it.each(cases)(
    "rejects corrupt $money concealed by $authority deletion in schema $version without replacing state",
    ({ version, authority, money }) => {
      const original = prepareBudgetLibrary({ ...libraryFixture(), _budgetDataset: identity });
      localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(original));
      const { result } = renderHook(() => useBudgetConfig(PREVIEW_BUDGET_KEY, identity.id));
      const before = copy(result.current.cfg);
      const stored = localStorage.getItem(PREVIEW_BUDGET_KEY);
      const incoming = copy(original);
      if (version === undefined) delete incoming.schemaVersion;
      else incoming.schemaVersion = version;
      const year = money === "static" ? 2024 : 2025;
      const id = money === "manual" ? "pay" : "groceries";
      if (authority === "row") {
        incoming.years[year].rowDeletionTombstones = {
          [id]: { kind: "item", deletedAt: NOW },
        };
      } else {
        const placement = getBudgetLibraryView(incoming).placements.find(
          (entry) => entry.year === String(year) && entry.kind === "item" && entry.id === id
        );
        Object.assign(
          incoming.catalogLibrary.definitions.find((entry) => entry.id === placement.definitionId),
          { deletedAt: NOW, updatedAt: NOW, retired: true }
        );
      }
      expect(validateBudgetConfig(incoming)).toEqual([]);
      if (money === "static") incoming.years[2024].values.Groceries[0] = "corrupt";
      else if (money === "manual") incoming.years[2025].months[1].manualEntries.Payroll = "corrupt";
      else incoming.years[2025].months[1].transactions[0].amount = "corrupt";
      let imported;
      act(() => {
        imported = result.current.importJSON(incoming);
      });
      expect(imported).toBe(false);
      expect(result.current.cfg).toEqual(before);
      expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(stored);
      expect(result.current.isDirty).toBe(false);
    }
  );
});
