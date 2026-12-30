import { describe, expect, it } from "vitest";
import {
  addBudgetLibraryPlacement,
  getBudgetLibraryHiddenIds,
  getBudgetLibraryUnavailableItemIds,
  getBudgetLibraryUsageSignature,
  getBudgetLibraryView,
  prepareBudgetLibrary,
  renameBudgetLibraryPlacement,
  setBudgetLibraryDefinitionRetired,
  setBudgetLibraryPlacementVisible,
} from "../features/budget/library";
import { applyBudgetCatalogMapping, getBudgetCatalogLabel } from "../features/budget/catalog";
import { mergeBudget } from "../features/budget/persistedMerge";
import { mergeBudgetDraftWithIncoming } from "../features/budget/useBudgetConfig";
import { validateBudgetConfig } from "../features/budget/schema";
import { amounts, BEFORE, copy, ids, libraryFixture, NOW } from "./fixtures/budgetLibrary";

const options = (prefix) => ({ timestamp: NOW, createId: ids(prefix) });
const merges = [
  ["persisted", mergeBudget],
  ["dirty draft", mergeBudgetDraftWithIncoming],
];
const definitionId = (config, kind, id, year = "2025") =>
  getBudgetLibraryView(config).placements.find(
    (entry) => entry.year === year && entry.kind === kind && entry.id === id
  ).definitionId;

describe("Budget library definitions and year-local placements", () => {
  it.each(["group", "category", "item"])(
    "commits an explicit %s rename to the other locale's label without changing money",
    (kind) => {
      const value = libraryFixture();
      const group = value.years[2025].groups[1];
      const node =
        kind === "group"
          ? group
          : kind === "category"
            ? group.categories[0]
            : group.categories[0].items[0];
      node.localizedNames = { en: "English label", "pt-BR": "Nome português" };
      const next = renameBudgetLibraryPlacement(
        value,
        { year: 2025, kind, id: node.id, name: "English label" },
        { ...options(kind), initialName: "Nome português" }
      );
      expect(next).not.toBe(value);
      const renamed = getBudgetLibraryView(next).placements.find(
        (entry) => entry.year === "2025" && entry.kind === kind && entry.id === node.id
      );
      expect(getBudgetCatalogLabel(renamed.node, "pt-BR")).toBe("English label");
      expect(amounts(next)).toEqual(amounts(value));
      expect(
        renameBudgetLibraryPlacement(
          value,
          { year: 2025, kind, id: node.id, name: "Nome português" },
          { ...options(), initialName: "Nome português" }
        )
      ).toBe(value);
    }
  );
  it("rejects invalid and unchanged rename requests without materializing legacy definitions", () => {
    const value = libraryFixture();
    const before = copy(value);
    const request = { year: 2025, kind: "item", id: "groceries" };
    expect(
      renameBudgetLibraryPlacement(value, { ...request, name: " Groceries " }, options())
    ).toBe(value);
    for (const name of ["", "  ", "x".repeat(201), "New\nname", null, 3]) {
      expect(renameBudgetLibraryPlacement(value, { ...request, name }, options())).toBeNull();
    }
    expect(value).toEqual(before);
    expect(value).not.toHaveProperty("catalogLibrary");
  });

  it("only authors the forked definition and retains the source tree's semantic clocks", () => {
    const value = libraryFixture();
    const beforeView = getBudgetLibraryView(value);
    const original = definitionId(value, "item", "groceries");
    const next = renameBudgetLibraryPlacement(
      value,
      { year: 2025, kind: "item", id: "groceries", name: "New purpose" },
      options("rename")
    );
    expect(amounts(next)).toEqual(amounts(value));
    const after = getBudgetLibraryView(next);
    expect(after.definitions.find((entry) => entry.id === original)).toEqual(
      beforeView.definitions.find((entry) => entry.id === original)
    );
    const changed = after.placements.find(
      (entry) => entry.year === "2025" && entry.id === "groceries"
    );
    expect(changed.node.name).toBe("Groceries");
    expect(changed.node.updatedAt).toBe(NOW);
    expect(after.definitions.find((entry) => entry.id === changed.definitionId)).toMatchObject({
      name: "New purpose",
      updatedAt: NOW,
    });
    expect(next.years[2024].groups[1].updatedAt).toBe(value.years[2024].groups[1].updatedAt);
    expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
  });

  it("leaves immutable accounting lineage and financial ordering unchanged through all rename levels", () => {
    const source = libraryFixture();
    const manifest = {
      schemaVersion: 1,
      id: "synthetic-rename-lineage",
      years: Object.fromEntries(
        Object.keys(source.years).map((year) => [
          year,
          [
            { itemId: "pay", catalogId: "income.salary" },
            { itemId: "groceries", catalogId: "food.groceries" },
          ],
        ])
      ),
    };
    let next = applyBudgetCatalogMapping(source, manifest, { timestamp: BEFORE });
    const baseline = copy(next);
    const categoryId = next.years[2025].groups[1].categories[0].id;
    for (const [kind, id] of [
      ["group", "expenses"],
      ["category", categoryId],
      ["item", "groceries"],
    ]) {
      next = renameBudgetLibraryPlacement(
        next,
        { year: 2025, kind, id, name: `Custom ${kind}` },
        options(kind)
      );
    }
    for (const year of [2024, 2025]) {
      expect(next.years[year].catalogLineage).toEqual(baseline.years[year].catalogLineage);
      expect(next.years[year].financialOrder).toEqual(baseline.years[year].financialOrder);
    }
    expect(amounts(next)).toEqual(amounts(baseline));
    expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
  });

  it("accepts an unchanged long legacy label as a no-op and preserves it when forking a concise name", () => {
    const value = libraryFixture();
    const name = "Historical ".repeat(30).trim();
    value.years[2025].groups[1].categories[0].name = name;
    const request = { year: 2025, kind: "category", id: "food" };
    const original = definitionId(value, "category", "food");
    expect(renameBudgetLibraryPlacement(value, { ...request, name }, options())).toBe(value);
    const next = renameBudgetLibraryPlacement(value, { ...request, name: "Concise" }, options());
    expect(next.catalogLibrary.definitions.find((entry) => entry.id === original).name).toBe(name);
    expect(getBudgetCatalogLabel(next.years[2025].groups[1].categories[0])).toBe("Concise");
    expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
  });

  it("keeps archived-only implicit definitions retired instead of offering new posting destinations", () => {
    const value = libraryFixture();
    for (const year of Object.values(value.years)) year.groups[1].categories[0].archived = true;
    const id = definitionId(value, "category", "food");
    const view = getBudgetLibraryView(value);
    expect(view.definitions.find((entry) => entry.id === id).retired).toBe(true);
    const itemId = definitionId(value, "item", "groceries");
    expect(view.definitions.find((entry) => entry.id === itemId).retired).toBe(true);
    expect(
      addBudgetLibraryPlacement(
        value,
        { year: 2025, kind: "category", parentId: "expenses", definitionId: id },
        options()
      )
    ).toBeNull();
    const next = prepareBudgetLibrary(value);
    expect(amounts(next)).toEqual(amounts(value));
    expect(next.catalogLibrary.definitions.find((entry) => entry.id === id).retired).toBe(true);
  });

  it("does not retire a shared implicit definition if another year's placement remains active", () => {
    const value = libraryFixture();
    value.years[2024].groups[1].categories[0].archived = true;
    const id = definitionId(value, "category", "food");
    expect(
      getBudgetLibraryView(value).definitions.find((entry) => entry.id === id).retired
    ).toBeUndefined();
  });

  it("discovers reusable custom definitions without modifying legacy budgets", () => {
    const value = libraryFixture();
    const original = copy(value);
    const view = getBudgetLibraryView(value);
    expect(definitionId(value, "item", "groceries", "2024")).toBe(
      definitionId(value, "item", "groceries")
    );
    expect(view.definitions.filter((entry) => !entry.builtin)).toHaveLength(5);
    expect(value).toEqual(original);
    expect(value).not.toHaveProperty("catalogLibrary");
  });

  it("materializes only on explicit editing and preserves all monetary bytes", () => {
    const value = libraryFixture();
    const next = prepareBudgetLibrary(value, NOW);
    expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
    expect(amounts(next)).toEqual(amounts(value));
    expect(
      getBudgetLibraryView(next).placements.every((entry) => entry.node.libraryDefinitionId)
    ).toBe(true);
    expect(value).not.toHaveProperty("catalogLibrary");
    expect(prepareBudgetLibrary(next, "2000-01-04T00:00:00Z")).toEqual(next);
  });

  it("hides/restores one year's row independently and retains the entire shared history", () => {
    const value = libraryFixture();
    const hidden = setBudgetLibraryPlacementVisible(
      value,
      { year: 2025, kind: "category", id: "food", visible: false },
      NOW
    );
    expect(getBudgetLibraryHiddenIds(hidden, 2025).items.has("groceries")).toBe(true);
    expect(getBudgetLibraryHiddenIds(hidden, 2024).items.has("groceries")).toBe(false);
    expect(getBudgetLibraryUnavailableItemIds(hidden, 2025).has("groceries")).toBe(true);
    expect(amounts(hidden)).toEqual(amounts(value));
    const restored = setBudgetLibraryPlacementVisible(
      hidden,
      { year: 2025, kind: "item", id: "groceries", visible: true },
      "2000-01-04T00:00:00Z"
    );
    expect(getBudgetLibraryHiddenIds(restored, 2025).items.size).toBe(0);
    expect(restored.years[2025].groups[1].categories[0].updatedAt).toBe("2000-01-04T00:00:00Z");
    expect(amounts(restored)).toEqual(amounts(value));
    expect(mergeBudget(hidden, restored).years[2025].groups[1].categories[0].tableHidden).toBe(
      false
    );
  });

  it("retires/restores custom definitions globally without deleting placements or amounts", () => {
    const value = libraryFixture();
    const id = definitionId(value, "category", "food");
    const retired = setBudgetLibraryDefinitionRetired(value, id, true, NOW);
    for (const year of [2024, 2025])
      expect(getBudgetLibraryHiddenIds(retired, year).items.has("groceries")).toBe(true);
    expect(amounts(retired)).toEqual(amounts(value));
    expect(
      setBudgetLibraryPlacementVisible(
        retired,
        { year: 2025, kind: "item", id: "groceries", visible: true },
        NOW
      )
    ).toBeNull();
    const restored = setBudgetLibraryDefinitionRetired(retired, id, false, "2000-01-04T00:00:00Z");
    for (const year of [2024, 2025])
      expect(getBudgetLibraryHiddenIds(restored, year).items.size).toBe(0);
    expect(amounts(restored)).toEqual(amounts(value));
  });

  it("cannot retire builtin definitions or place retired custom definitions", () => {
    const value = libraryFixture();
    expect(
      setBudgetLibraryDefinitionRetired(value, "builtin:category:income.salary", true, NOW)
    ).toBeNull();
    const id = definitionId(value, "item", "groceries");
    const retired = setBudgetLibraryDefinitionRetired(value, id, true, NOW);
    expect(
      addBudgetLibraryPlacement(
        retired,
        { year: 2025, kind: "item", definitionId: id, parentId: "food" },
        options()
      )
    ).toBeNull();
  });

  it("creates repeated placements with independent IDs and aliases but concise shared labels", () => {
    const value = libraryFixture();
    const id = definitionId(value, "item", "groceries");
    const createId = ids();
    const request = { year: 2025, kind: "item", definitionId: id, parentId: "food" };
    const first = addBudgetLibraryPlacement(value, request, { timestamp: NOW, createId });
    const second = addBudgetLibraryPlacement(first.config, request, { timestamp: NOW, createId });
    const rows = second.config.years[2025].groups[1].categories[0].items;
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
    expect(new Set(rows.map((row) => row.name)).size).toBe(3);
    expect(rows.map((row) => getBudgetCatalogLabel(row))).toEqual([
      "Groceries",
      "Groceries",
      "Groceries",
    ]);
    expect(amounts(second.config)).toEqual(amounts(value));
    expect(validateBudgetConfig(second.config, { allowLegacy: false })).toEqual([]);
  });

  it.each(merges)("preserves concurrent repeated placements through %s", (_name, merge) => {
    const value = libraryFixture();
    const request = {
      year: 2025,
      kind: "item",
      definitionId: definitionId(value, "item", "groceries"),
      parentId: "food",
    };
    const left = addBudgetLibraryPlacement(value, request, options("left")).config;
    const right = addBudgetLibraryPlacement(value, request, options("right")).config;
    const merged = merge(left, right);
    const rows = merged.years[2025].groups[1].categories[0].items;
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row.name)).size).toBe(3);
    expect(amounts(merged)).toEqual(amounts(value));
    expect(validateBudgetConfig(merged, { allowLegacy: false })).toEqual([]);
  });

  it("creates groups/categories/items inline while keeping defaults compatible with financial type", () => {
    let value = libraryFixture();
    const group = addBudgetLibraryPlacement(
      value,
      { year: 2025, kind: "group", customName: "Simple expenses", type: "expense" },
      options("g")
    );
    const category = addBudgetLibraryPlacement(
      group.config,
      { year: 2025, kind: "category", customName: "Custom purpose", parentId: group.id },
      options("c")
    );
    const item = addBudgetLibraryPlacement(
      category.config,
      { year: 2025, kind: "item", customName: "Family", parentId: category.id },
      options("i")
    );
    value = item.config;
    expect(
      getBudgetLibraryView(value).definitions.find((entry) => entry.id === item.definitionId).name
    ).toBe("Family");
    expect(validateBudgetConfig(value, { allowLegacy: false })).toEqual([]);
    expect(
      addBudgetLibraryPlacement(
        value,
        {
          year: 2025,
          kind: "category",
          definitionId: "builtin:category:income.salary",
          parentId: group.id,
        },
        options()
      )
    ).toBeNull();
    const rent = addBudgetLibraryPlacement(
      value,
      {
        year: 2025,
        kind: "category",
        definitionId: "builtin:category:housing.rent",
        parentId: group.id,
      },
      options("rent")
    );
    expect(rent.config.years[2025].groups.at(-1).categories.at(-1).items).toHaveLength(1);
  });

  it.each(merges)(
    "does not stamp unrelated definition edits during bootstrap in %s",
    (_name, merge) => {
      const initial = prepareBudgetLibrary(libraryFixture(), BEFORE);
      const id = definitionId(initial, "category", "food");
      const remote = copy(initial);
      Object.assign(
        remote.catalogLibrary.definitions.find((entry) => entry.id === id),
        { name: "Remote label", updatedAt: "2000-01-02T00:00:00Z" }
      );
      const local = setBudgetLibraryPlacementVisible(
        initial,
        { year: 2025, kind: "item", id: "groceries", visible: false },
        NOW
      );
      expect(
        merge(local, remote).catalogLibrary.definitions.find((entry) => entry.id === id).name
      ).toBe("Remote label");
    }
  );

  it("separates a custom parent named after a catalog ID from the actual built-in purpose", () => {
    const value = libraryFixture();
    const group = value.years[2025].groups[1];
    group.categories = [
      {
        id: "custom",
        name: "food.groceries",
        updatedAt: BEFORE,
        items: [{ id: "child-a", name: "Same name", updatedAt: BEFORE }],
      },
      {
        id: "default",
        name: "Groceries",
        catalogId: "food.groceries",
        catalogLabelMode: "default",
        updatedAt: BEFORE,
        items: [{ id: "child-b", name: "Same name", updatedAt: BEFORE }],
      },
    ];
    expect(definitionId(value, "item", "child-a")).not.toBe(definitionId(value, "item", "child-b"));
  });

  it("keeps a real single-digest legacy hash collision as separate definitions", () => {
    const value = libraryFixture();
    value.years[2025].groups = ["Synthetic 61489", "Synthetic 110642"].map((name, i) => ({
      id: `g${i}`,
      name,
      type: "expense",
      categories: [],
      updatedAt: BEFORE,
    }));
    const view = getBudgetLibraryView(value);
    const names = ["Synthetic 61489", "Synthetic 110642"];
    const definitions = view.definitions.filter((entry) => names.includes(entry.name));
    expect(definitions).toHaveLength(2);
    expect(definitions[0].id).not.toBe(definitions[1].id);
  });

  it.each(merges)(
    "does not resurrect a peer retirement when a stale legacy draft first materializes via %s",
    (_name, merge) => {
      const initial = libraryFixture();
      const id = definitionId(initial, "category", "food");
      const remote = setBudgetLibraryDefinitionRetired(initial, id, true, "2000-01-02T00:00:00Z");
      const local = setBudgetLibraryPlacementVisible(
        initial,
        { year: 2025, kind: "item", id: "pay", visible: false },
        NOW
      );
      const merged = merge(local, remote);
      expect(merged.catalogLibrary.definitions.find((entry) => entry.id === id).retired).toBe(true);
      expect(getBudgetLibraryHiddenIds(merged, 2025).items.has("groceries")).toBe(true);
      const renamedSource = copy(initial);
      renamedSource.years[2025].groups[1].categories[0].updatedAt = "2000-01-04T00:00:00Z";
      const later = setBudgetLibraryPlacementVisible(
        renamedSource,
        { year: 2025, kind: "item", id: "pay", visible: false },
        "2000-01-05T00:00:00Z"
      );
      expect(
        merge(later, remote).catalogLibrary.definitions.find((entry) => entry.id === id).retired
      ).toBe(true);
    }
  );

  it("preserves historically valid long labels and whitespace during an explicit operation", () => {
    const value = libraryFixture();
    const name = `  ${"Legacy ".repeat(400)}\n label  `;
    value.years[2025].groups[1].categories[0].name = name;
    expect(validateBudgetConfig(value, { allowLegacy: false })).toEqual([]);
    const next = setBudgetLibraryPlacementVisible(
      value,
      { year: 2025, kind: "category", id: "food", visible: false },
      NOW
    );
    expect(validateBudgetConfig(next, { allowLegacy: false })).toEqual([]);
    expect(next.years[2025].groups[1].categories[0].name).toBe(name);
    expect(
      getBudgetLibraryView(next).definitions.find(
        (entry) => entry.id === definitionId(next, "category", "food")
      ).name
    ).toBe(name);
  });

  it("reuses a valid long legacy definition as a new independent row without truncating display", () => {
    const value = libraryFixture();
    const name = "Legacy ".repeat(40).trim();
    value.years[2025].groups[1].categories[0].name = name;
    const id = definitionId(value, "category", "food");
    const result = addBudgetLibraryPlacement(
      value,
      { year: 2025, kind: "category", definitionId: id, parentId: "expenses" },
      options()
    );
    expect(validateBudgetConfig(result.config, { allowLegacy: false })).toEqual([]);
    expect(getBudgetCatalogLabel(result.config.years[2025].groups[1].categories.at(-1))).toBe(name);
  });

  it("confirmation signature observes affected descendants and recreated years", () => {
    const value = libraryFixture();
    const id = definitionId(value, "category", "food");
    const before = getBudgetLibraryUsageSignature(value, id);
    value.years[2025].groups[1].categories[0].items[0].updatedAt = NOW;
    expect(getBudgetLibraryUsageSignature(value, id)).not.toBe(before);
    const updated = getBudgetLibraryUsageSignature(value, id);
    value.years[2025].incarnationId = "recreated";
    expect(getBudgetLibraryUsageSignature(value, id)).not.toBe(updated);
  });
});
