import { expect, it } from "vitest";
import { renameBudgetLibraryPlacement } from "../features/budget/library";
import { applyBudgetMountMigration } from "../features/budget/useBudgetConfig";
import { validateBudgetConfig } from "../features/budget/schema";
import { canonicalBudgetFixture } from "./helpers/budgetHookFixture";

function unnamedLegacyContainers() {
  return applyBudgetMountMigration(
    canonicalBudgetFixture({
      baseCurrency: "EUR",
      decimals: 2,
      availableTags: [],
      fxRates: {},
      yearTombstones: {},
      years: {
        2026: {
          type: "dynamic",
          groups: [
            {
              id: "legacy-group",
              name: "",
              type: "expense",
              categories: [
                {
                  id: "legacy-category",
                  name: "",
                  items: [{ id: "legacy-item", name: "Rent" }],
                },
              ],
            },
          ],
          months: { 1: { transactions: [], manualEntries: { Rent: -100.25 } } },
        },
      },
    })
  );
}

const renameOptions = {
  timestamp: "2026-09-24T00:00:00.000Z",
  createId: () => {
    throw new Error("Legacy name repair must not create a shared definition");
  },
};

it.each(["group", "category"])(
  "repairs only the selected unnamed legacy %s without materializing invalid definitions",
  (kind) => {
    const original = unnamedLegacyContainers();
    const before = globalThis.structuredClone(original);
    expect(validateBudgetConfig(original).map(({ code }) => code)).toEqual([
      "group_name",
      "category_name",
    ]);
    const repaired = renameBudgetLibraryPlacement(
      original,
      { year: 2026, kind, id: `legacy-${kind}`, name: " Recovered container " },
      renameOptions
    );
    expect(validateBudgetConfig(repaired).map(({ code }) => code)).toEqual([
      kind === "group" ? "category_name" : "group_name",
    ]);
    const group = repaired.years[2026].groups[0];
    const target = kind === "group" ? group : group.categories[0];
    expect(target).toMatchObject({
      id: `legacy-${kind}`,
      name: "Recovered container",
      updatedAt: renameOptions.timestamp,
    });
    expect(repaired).not.toHaveProperty("catalogLibrary");
    expect(target).not.toHaveProperty("libraryDefinitionId");
    expect(group.categories[0].items).toEqual(before.years[2026].groups[0].categories[0].items);
    expect(repaired.years[2026].months).toEqual(before.years[2026].months);
    expect(repaired._budgetDataset).toEqual(before._budgetDataset);
    expect(original).toEqual(before);
  }
);

it.each([" ", "Invalid\u0000name", "x".repeat(201)])(
  "rejects invalid repair labels without modifying legacy state: %j",
  (name) => {
    const original = unnamedLegacyContainers();
    const before = globalThis.structuredClone(original);
    expect(
      renameBudgetLibraryPlacement(
        original,
        { year: 2026, kind: "group", id: "legacy-group", name },
        renameOptions
      )
    ).toBeNull();
    expect(original).toEqual(before);
  }
);
