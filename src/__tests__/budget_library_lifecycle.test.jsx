import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useBudgetConfig } from "../features/budget/useBudgetConfig";
import { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { getBudgetItemLabel, getBudgetCatalogLabel } from "../features/budget/catalog";
import {
  getBudgetLibraryHiddenIds,
  getBudgetLibraryDefinitionImpact,
  getBudgetLibraryPlacementImpact,
  getBudgetLibraryUsageSignature,
  getBudgetLibraryView,
  prepareBudgetLibrary,
} from "../features/budget/library";
import { budgetYearIncarnationIdentity, validateBudgetConfig } from "../features/budget/schema";
import { amounts, copy, datasetId, libraryFixture } from "./fixtures/budgetLibrary";

let originalBytes;
let previewBytes;
beforeEach(() => {
  localStorage.clear();
  const value = libraryFixture();
  const current = copy(value);
  delete current._budgetDataset;
  originalBytes = JSON.stringify(current);
  previewBytes = JSON.stringify(value);
  localStorage.setItem(CURRENT_BUDGET_KEY, originalBytes);
  localStorage.setItem(PREVIEW_BUDGET_KEY, previewBytes);
});
afterEach(cleanup);
const hook = () => renderHook(() => useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId));
const context = (current, year = 2025) => ({
  expectedYearIncarnation: budgetYearIncarnationIdentity(current.cfg.years[year]),
});
const findDefinition = (cfg, kind, id, year = "2025") =>
  getBudgetLibraryView(cfg).placements.find(
    (entry) => entry.year === year && entry.kind === kind && entry.id === id
  ).definitionId;
const usage = (cfg, id) => ({ expectedUsage: getBudgetLibraryUsageSignature(cfg, id) });

describe("Budget reusable library draft lifecycle", () => {
  it("does not allow a destructive row operation to conceal invalid input behind the deleted row", () => {
    const { result } = hook();
    act(() =>
      result.current.setCfg((current) => {
        const next = copy(current);
        next.years[2025].months[1].transactions[0].amount = "corrupt";
        return next;
      })
    );
    const before = copy(result.current.cfg);
    const impact = getBudgetLibraryPlacementImpact(before, {
      year: 2025,
      kind: "item",
      id: "groceries",
    });
    let outcome;
    act(() => {
      outcome = result.current.libraryDeletePlacement(2025, "item", "groceries", {
        expectedImpact: impact.signature,
      });
    });
    expect(outcome).toEqual({ deleted: false, reason: "invalid_config" });
    expect(result.current.cfg).toEqual(before);
  });

  it("detaches incompatible purposes only for an explicit group classification change", () => {
    localStorage.setItem(
      PREVIEW_BUDGET_KEY,
      JSON.stringify(prepareBudgetLibrary(libraryFixture()))
    );
    const { result } = hook();
    const definitions = copy(result.current.cfg.catalogLibrary);
    const originalYear = copy(amounts(result.current.cfg)[2024]);
    act(() => {
      result.current.setGroupType(2025, "expenses", "income");
    });
    expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
    expect(result.current.cfg.catalogLibrary).toEqual(definitions);
    expect(amounts(result.current.cfg)[2024]).toEqual(originalYear);
    expect(result.current.cfg.years[2025].months[1].transactions[0].amount).toBe(-25.75);
    expect(result.current.cfg.years[2025].groups[1].type).toBe("income");
  });

  it.each(["category", "item"])(
    "rejects a %s move that would silently change financial type",
    (kind) => {
      const { result } = hook();
      const before = copy(result.current.cfg);
      act(() => {
        if (kind === "category") result.current.moveCategory(2025, "food", "income");
        else result.current.moveItem(2025, "groceries", "salary");
      });
      expect(result.current.cfg).toEqual(before);
      expect(result.current.isDirty).toBe(false);
    }
  );

  it("keeps each year's entire tree unchanged when another year adds, renames or deletes a row", () => {
    const { result } = hook();
    const originalYear = copy(result.current.cfg.years[2024]);
    let added;
    act(() => {
      added = result.current.libraryAddPlacement(2025, {
        kind: "category",
        definitionId: "builtin:category:utilities.household",
        parentId: "expenses",
      });
    });
    expect(result.current.cfg.years[2024]).toEqual(originalYear);
    act(() => result.current.renameCategory(2025, added, "Selected-year utility"));
    expect(result.current.cfg.years[2024]).toEqual(originalYear);
    const impact = getBudgetLibraryPlacementImpact(result.current.cfg, {
      year: 2025,
      kind: "category",
      id: added,
    });
    act(() =>
      result.current.libraryDeletePlacement(2025, "category", added, {
        expectedImpact: impact.signature,
      })
    );
    expect(result.current.cfg.years[2024]).toEqual(originalYear);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it.each(["category", "item"])(
    "positions a %s before an exact sibling, at the end and in empty destinations within one year",
    (kind) => {
      const { result } = hook();
      const originalYear = copy(result.current.cfg.years[2024]);
      const originalMoney = copy(amounts(result.current.cfg));
      let destination;
      act(() => {
        destination = result.current.libraryAddPlacement(2025, {
          kind: kind === "category" ? "group" : "category",
          customName: "Destination",
          type: "expense",
          parentId: "expenses",
        });
      });
      const initialParent = kind === "category" ? "expenses" : "food";
      const originalId = kind === "category" ? "food" : "groceries";
      let sibling;
      act(() => {
        sibling = result.current.libraryAddPlacement(2025, {
          kind,
          customName: "Sibling",
          parentId: initialParent,
        });
      });
      const move = kind === "category" ? "moveCategory" : "moveItem";
      const rowIds = (parent) =>
        getBudgetLibraryView(result.current.cfg)
          .placements.filter(
            (entry) =>
              entry.year === "2025" &&
              entry.kind === kind &&
              (kind === "category" ? entry.groupId : entry.categoryId) === parent
          )
          .map((entry) => entry.id);
      act(() => result.current[move](2025, sibling, initialParent, { beforeId: originalId }));
      expect(rowIds(initialParent)).toEqual([sibling, originalId]);
      act(() => result.current[move](2025, sibling, initialParent, { beforeId: null }));
      expect(rowIds(initialParent)).toEqual([originalId, sibling]);
      const beforeInvalid = copy(result.current.cfg);
      act(() => result.current[move](2025, sibling, destination, { beforeId: "missing" }));
      expect(result.current.cfg).toEqual(beforeInvalid);
      act(() =>
        result.current[move](2025, sibling, destination, {
          beforeId: null,
          expectedYearIncarnation: "replaced-year",
        })
      );
      expect(result.current.cfg).toEqual(beforeInvalid);
      act(() => result.current[move](2025, originalId, destination, { beforeId: null }));
      expect(rowIds(destination)).toEqual([originalId]);
      act(() => result.current[move](2025, sibling, destination, { beforeId: originalId }));
      expect(rowIds(destination)).toEqual([sibling, originalId]);
      expect(result.current.cfg.years[2024]).toEqual(originalYear);
      expect(amounts(result.current.cfg)).toEqual(originalMoney);
      expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
    }
  );

  it("deletes one year's selected row and money, saves and reloads without touching Current or the other year", async () => {
    const { result, unmount } = hook();
    const request = { year: 2025, kind: "item", id: "groceries" };
    const before = result.current.getYearStats(2025);
    const other = copy(amounts(result.current.cfg)[2024]);
    const impact = getBudgetLibraryPlacementImpact(result.current.cfg, request);
    let outcome;
    act(() => {
      outcome = result.current.libraryDeletePlacement(2025, "item", "groceries", {
        ...context(result.current),
        expectedImpact: impact.signature,
      });
    });
    expect(outcome).toMatchObject({ deleted: true, rowCount: 1 });
    expect(result.current.cfg.years[2025].months[1].transactions).toEqual([]);
    expect(result.current.getYearStats(2025)).not.toEqual(before);
    expect(amounts(result.current.cfg)[2024]).toEqual(other);
    act(() => result.current.saveDraft());
    await waitFor(() => expect(result.current.isDirty).toBe(false));
    unmount();
    const mounted = hook();
    expect(mounted.result.current.cfg.years[2025].months[1].transactions).toEqual([]);
    expect(mounted.result.current.cfg.years[2025].rowDeletionTombstones.groceries).toMatchObject({
      kind: "item",
    });
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("rejects stale destructive confirmation without changing either saved dataset", () => {
    const { result } = hook();
    const request = { year: 2024, kind: "item", id: "groceries" };
    const impact = getBudgetLibraryPlacementImpact(result.current.cfg, request);
    act(() => result.current.updateStaticValue(2024, "groceries", 0, -55));
    const before = copy(result.current.cfg);
    let outcome;
    act(() => {
      outcome = result.current.libraryDeletePlacement(2024, "item", "groceries", {
        expectedImpact: impact.signature,
      });
    });
    expect(outcome).toEqual({ deleted: false, reason: "stale_intent" });
    expect(result.current.cfg).toEqual(before);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(previewBytes);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("deletes a custom shared purpose and every year's financial uses only after a fresh impact confirmation", () => {
    const { result } = hook();
    const id = findDefinition(result.current.cfg, "item", "groceries");
    const impact = getBudgetLibraryDefinitionImpact(result.current.cfg, id);
    let outcome;
    act(() => {
      outcome = result.current.libraryDeleteDefinition(id, { expectedImpact: impact.signature });
    });
    expect(outcome).toEqual({ deleted: true, rowCount: 2 });
    expect(result.current.cfg.years[2024].values).not.toHaveProperty("Groceries");
    expect(result.current.cfg.years[2025].months[1].transactions).toEqual([]);
    expect(
      result.current.cfg.catalogLibrary.definitions.find((entry) => entry.id === id)
    ).toMatchObject({ retired: true, deletedAt: expect.any(String) });
    expect(
      result.current.libraryAddPlacement(2025, { kind: "item", definitionId: id, parentId: "food" })
    ).toBe(false);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it.each([
    ["builtin", "group", "expenses", "renameGroup"],
    ["builtin", "item", "groceries", "renameItem"],
    ["custom", "category", "food", "renameCategory"],
  ])("forks a renamed %s %s into its own reusable definition", (source, kind, rowId, method) => {
    const value = libraryFixture();
    if (source === "builtin") {
      for (const year of Object.values(value.years)) {
        const group = year.groups[1];
        const node =
          kind === "group"
            ? group
            : kind === "category"
              ? group.categories[0]
              : group.categories[0].items[0];
        Object.assign(
          node,
          kind === "group"
            ? { planningGroup: "fixed_essentials", catalogLabelMode: "default" }
            : { catalogId: "food.groceries", catalogLabelMode: "default" }
        );
      }
    }
    localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(value));
    const { result } = hook();
    const originalDefinition = findDefinition(result.current.cfg, kind, rowId);
    const originalLibraryEntry = getBudgetLibraryView(result.current.cfg).definitions.find(
      (entry) => entry.id === originalDefinition
    );
    const money = copy(amounts(result.current.cfg));
    const stats = [2024, 2025].map((year) => result.current.getYearStats(year));
    act(() => result.current[method](2025, rowId, "Pet care"));
    const view = getBudgetLibraryView(result.current.cfg);
    const changed = view.placements.find(
      (entry) => entry.year === "2025" && entry.kind === kind && entry.id === rowId
    );
    const untouched = view.placements.find(
      (entry) => entry.year === "2024" && entry.kind === kind && entry.id === rowId
    );
    expect(changed.definitionId).not.toBe(originalDefinition);
    expect(untouched.definitionId).toBe(originalDefinition);
    expect(view.definitions.find((entry) => entry.id === changed.definitionId)).toMatchObject({
      kind,
      name: "Pet care",
    });
    expect(view.definitions.find((entry) => entry.id === originalDefinition)).toEqual(
      originalLibraryEntry
    );
    expect(changed.node).not.toHaveProperty("catalogId");
    expect(changed.node).not.toHaveProperty("planningGroup");
    expect(changed.node).not.toHaveProperty("catalogLabelMode");
    expect(getBudgetCatalogLabel(changed.node, "en")).toBe("Pet care");
    expect(getBudgetCatalogLabel(changed.node, "pt-BR")).toBe("Pet care");
    if (kind === "item") expect(changed.node.name).toBe("Groceries");
    expect(amounts(result.current.cfg)).toEqual(money);
    expect([2024, 2025].map((year) => result.current.getYearStats(year))).toEqual(stats);
    if (source === "custom") {
      act(() =>
        result.current.libraryRetireDefinition(
          originalDefinition,
          true,
          usage(result.current.cfg, originalDefinition)
        )
      );
      const afterRetire = getBudgetLibraryView(result.current.cfg);
      expect(
        afterRetire.placements.find((entry) => entry.year === "2025" && entry.id === rowId).hidden
      ).toBe(false);
      expect(
        afterRetire.placements.find((entry) => entry.year === "2024" && entry.id === rowId).hidden
      ).toBe(true);
    }
    expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("permits repeated custom display labels while all posting aliases and amounts stay independent", () => {
    const { result } = hook();
    const id = findDefinition(result.current.cfg, "item", "groceries");
    let extra;
    act(() => {
      extra = result.current.libraryAddPlacement(
        2025,
        { kind: "item", definitionId: id, parentId: "food" },
        context(result.current)
      );
    });
    const before = copy(amounts(result.current.cfg));
    const aliases = getBudgetLibraryView(result.current.cfg)
      .placements.filter((entry) => entry.year === "2025" && entry.kind === "item")
      .map((entry) => entry.node.name);
    act(() => result.current.renameItem(2025, "groceries", "Shared display"));
    act(() => result.current.renameItem(2025, extra, "Shared display"));
    const after = getBudgetLibraryView(result.current.cfg).placements.filter(
      (entry) => entry.year === "2025" && entry.kind === "item"
    );
    expect(after.map((entry) => entry.node.name)).toEqual(aliases);
    expect(
      after.filter((entry) => getBudgetCatalogLabel(entry.node) === "Shared display")
    ).toHaveLength(2);
    expect(amounts(result.current.cfg)).toEqual(before);
    expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
  });

  it("does not dirty or materialize the library for rejected or unchanged renames", () => {
    const { result } = hook();
    const before = copy(result.current.cfg);
    for (const value of ["Groceries", "", "x".repeat(201), "New\nname"])
      act(() => result.current.renameItem(2025, "groceries", value));
    expect(result.current.cfg).toEqual(before);
    expect(result.current.isDirty).toBe(false);
    expect(result.current.cfg).not.toHaveProperty("catalogLibrary");
  });

  it("renames canonical display labels without rewriting historical posting aliases", () => {
    const { result } = hook();
    const before = [2024, 2025].map((year) => result.current.getYearStats(year));
    act(() => result.current.renameItem(2024, "groceries", "Renamed static source"));
    act(() => result.current.renameItem(2025, "groceries", "Renamed dynamic source"));
    expect(result.current.cfg.years[2024].values.Groceries[0]).toBe(-40);
    expect(result.current.cfg.years[2024].values).not.toHaveProperty("Renamed static source");
    expect(result.current.cfg.years[2025].months[1].transactions[0].tag).toBe("Groceries");
    for (const [year, label] of [
      [2024, "Renamed static source"],
      [2025, "Renamed dynamic source"],
    ]) {
      const category = result.current.cfg.years[year].groups[1].categories[0];
      expect(getBudgetItemLabel(category, category.items[0], "en")).toBe(label);
    }
    expect([2024, 2025].map((year) => result.current.getYearStats(year))).toEqual(before);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });
  it("reuses a long legacy name exactly and permits an explicit concise row rename", () => {
    const value = libraryFixture();
    const name = "Legacy ".repeat(40).trim();
    value.years[2025].groups[1].categories[0].name = name;
    localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(value));
    const { result } = hook();
    const id = findDefinition(result.current.cfg, "category", "food");
    let rowId;
    act(() => {
      rowId = result.current.libraryAddPlacement(
        2025,
        { kind: "category", definitionId: id, parentId: "expenses" },
        context(result.current)
      );
    });
    expect(rowId).toBeTruthy();
    let node = getBudgetLibraryView(result.current.cfg).placements.find(
      (entry) => entry.id === rowId
    ).node;
    expect(getBudgetCatalogLabel(node)).toBe(name);
    act(() => result.current.renameCategory(2025, rowId, "Concise label"));
    node = getBudgetLibraryView(result.current.cfg).placements.find(
      (entry) => entry.id === rowId
    ).node;
    expect(getBudgetCatalogLabel(node)).toBe("Concise label");
    expect(node.localizedNames).toBeUndefined();
    expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
  });
  it("does not materialize a library, dirty or write a valid legacy preview on mount", async () => {
    const { result } = hook();
    await waitFor(() => expect(result.current.isDirty).toBe(false));
    expect(result.current.cfg).not.toHaveProperty("catalogLibrary");
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(previewBytes);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("hides/restores a category in one year without changing any totals or stored history", () => {
    const { result } = hook();
    const beforeAmounts = copy(amounts(result.current.cfg));
    const beforeStats = [2024, 2025].map((year) => result.current.getYearStats(year));
    let accepted;
    act(() => {
      accepted = result.current.librarySetPlacementVisible(
        2025,
        "category",
        "food",
        false,
        context(result.current)
      );
    });
    expect(accepted).toBe(true);
    expect(result.current.isDirty).toBe(true);
    expect(getBudgetLibraryHiddenIds(result.current.cfg, 2025).items.has("groceries")).toBe(true);
    expect(getBudgetLibraryHiddenIds(result.current.cfg, 2024).items.has("groceries")).toBe(false);
    expect(amounts(result.current.cfg)).toEqual(beforeAmounts);
    expect([2024, 2025].map((year) => result.current.getYearStats(year))).toEqual(beforeStats);
    act(() => {
      accepted = result.current.librarySetPlacementVisible(
        2025,
        "item",
        "groceries",
        true,
        context(result.current)
      );
    });
    expect(accepted).toBe(true);
    expect(getBudgetLibraryHiddenIds(result.current.cfg, 2025).items.size).toBe(0);
    expect(amounts(result.current.cfg)).toEqual(beforeAmounts);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("retires and restores a shared custom definition in every year without erasing its money", () => {
    const { result } = hook();
    const id = findDefinition(result.current.cfg, "category", "food");
    const beforeAmounts = copy(amounts(result.current.cfg));
    const beforeStats = [2024, 2025].map((year) => result.current.getYearStats(year));
    let accepted;
    act(() => {
      accepted = result.current.libraryRetireDefinition(id, true, usage(result.current.cfg, id));
    });
    expect(accepted).toBe(true);
    for (const year of [2024, 2025])
      expect(getBudgetLibraryHiddenIds(result.current.cfg, year).items.has("groceries")).toBe(true);
    expect(amounts(result.current.cfg)).toEqual(beforeAmounts);
    expect([2024, 2025].map((year) => result.current.getYearStats(year))).toEqual(beforeStats);
    act(() => {
      accepted = result.current.librarySetPlacementVisible(
        2025,
        "item",
        "groceries",
        true,
        context(result.current)
      );
    });
    expect(accepted).toBe(false);
    act(() => {
      accepted = result.current.libraryRetireDefinition(id, false, usage(result.current.cfg, id));
    });
    expect(accepted).toBe(true);
    expect(amounts(result.current.cfg)).toEqual(beforeAmounts);
    expect([2024, 2025].map((year) => result.current.getYearStats(year))).toEqual(beforeStats);
    for (const year of [2024, 2025])
      expect(getBudgetLibraryHiddenIds(result.current.cfg, year).items.size).toBe(0);
  });

  it.each(["hidden", "retired"])(
    "refuses new financial assignments to %s placements but preserves historical note editing",
    (state) => {
      const { result } = hook();
      const id = findDefinition(result.current.cfg, "category", "food");
      act(() => {
        if (state === "hidden")
          result.current.librarySetPlacementVisible(
            2025,
            "category",
            "food",
            false,
            context(result.current)
          );
        else result.current.libraryRetireDefinition(id, true, usage(result.current.cfg, id));
      });
      const old = copy(result.current.cfg.years[2025].months[1].transactions[0]);
      let response;
      act(() => {
        response = result.current.addTransactions(2025, 1, [{ ...old, id: "new-bank-row" }]);
      });
      expect(response).toMatchObject({ applied: false, reason: "invalid_tag_target" });
      act(() => {
        response = result.current.updateTransaction(2025, 1, "bank-row", {
          note: "Historical receipt",
        });
      });
      expect(response.updated).toBe(true);
      const updated = result.current.cfg.years[2025].months[1].transactions[0];
      expect(updated.amount).toBe(old.amount);
      expect(updated.tagItemId).toBe(old.tagItemId);
      expect(updated.note).toBe("Historical receipt");
    }
  );

  it("creates custom group/category/item definitions inline and reuses them across years", () => {
    const { result } = hook();
    let groupId, categoryId, itemId;
    act(() => {
      groupId = result.current.libraryAddPlacement(
        2025,
        { kind: "group", customName: "Simple budget", type: "expense" },
        context(result.current)
      );
    });
    act(() => {
      categoryId = result.current.libraryAddPlacement(
        2025,
        { kind: "category", customName: "Purpose", parentId: groupId },
        context(result.current)
      );
    });
    act(() => {
      itemId = result.current.libraryAddPlacement(
        2025,
        { kind: "item", customName: "Person", parentId: categoryId },
        context(result.current)
      );
    });
    expect(groupId && categoryId && itemId).toBeTruthy();
    const id = findDefinition(result.current.cfg, "item", itemId);
    let historicalItemId;
    act(() => {
      historicalItemId = result.current.libraryAddPlacement(
        2024,
        { kind: "item", definitionId: id, parentId: "food" },
        context(result.current, 2024)
      );
    });
    const dynamic = getBudgetLibraryView(result.current.cfg).placements.find(
      (entry) => entry.id === itemId
    );
    const historical = getBudgetLibraryView(result.current.cfg).placements.find(
      (entry) => entry.id === historicalItemId
    );
    expect(dynamic.definitionId).toBe(historical.definitionId);
    expect(dynamic.node.name).not.toBe(historical.node.name);
    act(() => result.current.updateManualEntry(2025, 1, dynamic.node.name, -22));
    act(() => result.current.updateStaticValue(2024, historicalItemId, 0, -33));
    expect(result.current.cfg.years[2025].months[1].manualEntries[dynamic.node.name]).toBe(-22);
    expect(result.current.cfg.years[2024].values[historical.node.name][0]).toBe(-33);
    expect(result.current.cfg.years[2024].values).not.toHaveProperty(dynamic.node.name);
    expect(validateBudgetConfig(result.current.cfg, { allowLegacy: false })).toEqual([]);
  });

  it("selects/unselects all repeated placements of a definition only within the selected year", () => {
    const { result } = hook();
    const id = findDefinition(result.current.cfg, "item", "groceries");
    let repeated;
    act(() => {
      repeated = result.current.libraryAddPlacement(
        2025,
        { kind: "item", definitionId: id, parentId: "food" },
        context(result.current)
      );
    });
    act(() => result.current.librarySetDefinitionVisible(2025, id, false, context(result.current)));
    const hidden = getBudgetLibraryHiddenIds(result.current.cfg, 2025);
    expect(hidden.items.has("groceries")).toBe(true);
    expect(hidden.items.has(repeated)).toBe(true);
    expect(getBudgetLibraryHiddenIds(result.current.cfg, 2024).items.size).toBe(0);
    act(() => result.current.librarySetDefinitionVisible(2025, id, true, context(result.current)));
    expect(getBudgetLibraryHiddenIds(result.current.cfg, 2025).items.size).toBe(0);
  });

  it("blocks default retirement and stale confirmation after a new placement", () => {
    const { result } = hook();
    const builtin = "builtin:category:income.salary";
    let accepted;
    act(() => {
      accepted = result.current.libraryRetireDefinition(
        builtin,
        true,
        usage(result.current.cfg, builtin)
      );
    });
    expect(accepted).toBe(false);
    expect(result.current.isDirty).toBe(false);
    const id = findDefinition(result.current.cfg, "item", "groceries");
    const stale = usage(result.current.cfg, id);
    act(() =>
      result.current.libraryAddPlacement(
        2025,
        { kind: "item", definitionId: id, parentId: "food" },
        context(result.current)
      )
    );
    const before = copy(result.current.cfg);
    act(() => {
      accepted = result.current.libraryRetireDefinition(id, true, stale);
    });
    expect(accepted).toBe(false);
    expect(result.current.cfg).toEqual(before);
    act(() => {
      accepted = result.current.libraryRetireDefinition(id, true);
    });
    expect(accepted).toBe(false);
  });

  it("rejects year-bound actions after deletion/recreation of that year", () => {
    const { result } = hook();
    const stale = context(result.current);
    const id = findDefinition(result.current.cfg, "item", "groceries");
    act(() => result.current.deleteYear(2025, stale));
    act(() => result.current.addYear(2025));
    const before = copy(result.current.cfg);
    let accepted;
    act(() => {
      accepted = result.current.libraryAddPlacement(
        2025,
        { kind: "item", definitionId: id, parentId: "food" },
        stale
      );
    });
    expect(accepted).toBe(false);
    act(() => {
      accepted = result.current.librarySetPlacementVisible(2025, "item", "groceries", false, stale);
    });
    expect(accepted).toBe(false);
    act(() => {
      accepted = result.current.librarySetDefinitionVisible(2025, id, false, stale);
    });
    expect(accepted).toBe(false);
    expect(result.current.cfg).toEqual(before);
  });

  it.each([
    [CURRENT_BUDGET_KEY, datasetId],
    [CURRENT_BUDGET_KEY, undefined],
    [PREVIEW_BUDGET_KEY, undefined],
    [PREVIEW_BUDGET_KEY, "invalid"],
  ])("rejects unsupported hook authority before exposing any draft: %s / %s", (key, id) => {
    expect(() => renderHook(() => useBudgetConfig(key, id))).toThrow(
      "Budget requires the canonical dataset authority"
    );
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(previewBytes);
  });

  it("persists/reloads the shared library and year selection without touching Current", async () => {
    const mounted = hook();
    const beforeAmounts = copy(amounts(mounted.result.current.cfg));
    act(() =>
      mounted.result.current.librarySetPlacementVisible(
        2025,
        "category",
        "food",
        false,
        context(mounted.result.current)
      )
    );
    let saved;
    act(() => {
      saved = mounted.result.current.saveDraft();
    });
    expect(saved).toBe(true);
    await waitFor(() => expect(mounted.result.current.isDirty).toBe(false));
    mounted.unmount();
    const remounted = hook();
    expect(
      getBudgetLibraryHiddenIds(remounted.result.current.cfg, 2025).items.has("groceries")
    ).toBe(true);
    expect(
      getBudgetLibraryHiddenIds(remounted.result.current.cfg, 2024).items.has("groceries")
    ).toBe(false);
    expect(amounts(remounted.result.current.cfg)).toEqual(beforeAmounts);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
  });

  it("reconciles two independently dirty previews adding disjoint definitions before Save", async () => {
    const left = hook();
    const right = hook();
    const beforeAmounts = copy(amounts(left.result.current.cfg));
    let leftId, rightId;
    act(() => {
      leftId = left.result.current.libraryAddPlacement(
        2025,
        { kind: "item", customName: "First purpose", parentId: "food" },
        context(left.result.current)
      );
    });
    act(() => {
      rightId = right.result.current.libraryAddPlacement(
        2024,
        { kind: "item", customName: "Second purpose", parentId: "food" },
        context(right.result.current, 2024)
      );
    });
    expect(leftId && rightId).toBeTruthy();
    act(() => left.result.current.saveDraft());
    await waitFor(() => expect(left.result.current.isDirty).toBe(false));
    expect(right.result.current.isDirty).toBe(true);
    act(() => right.result.current.saveDraft());
    await waitFor(() => expect(right.result.current.isDirty).toBe(false));
    const saved = JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY));
    const view = getBudgetLibraryView(saved);
    expect(view.placements.some((entry) => entry.id === leftId)).toBe(true);
    expect(view.placements.some((entry) => entry.id === rightId)).toBe(true);
    expect(view.definitions.some((entry) => entry.name === "First purpose")).toBe(true);
    expect(view.definitions.some((entry) => entry.name === "Second purpose")).toBe(true);
    expect(amounts(saved)).toEqual(beforeAmounts);
    expect(validateBudgetConfig(saved, { allowLegacy: false })).toEqual([]);
  });
});
