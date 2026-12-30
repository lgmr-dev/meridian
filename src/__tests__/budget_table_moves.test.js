import { describe, expect, it } from "vitest";
import { getBudgetDropIndicator } from "../features/budget/tableMoves";

describe("Budget year-local drag destinations", () => {
  it("marks an empty or collapsed parent without requiring visible descendants", () => {
    const source = { type: "category", groupId: "expenses", categoryId: "food" };
    for (const groupId of ["empty", "collapsed"]) {
      expect(getBudgetDropIndicator([source, { type: "group", groupId }], 0, 1)).toEqual({
        index: 1,
        edge: "after",
      });
    }
  });
  it("does not invent destinations for a missing row, an empty year or an item over a group", () => {
    expect(getBudgetDropIndicator([], 0, 1)).toBeNull();
    expect(getBudgetDropIndicator([{ type: "group", groupId: "only" }], 0, 5)).toBeNull();
    expect(
      getBudgetDropIndicator(
        [
          { type: "item", groupId: "a", categoryId: "food", itemId: "meal" },
          { type: "group", groupId: "b" },
        ],
        0,
        1
      )
    ).toBeNull();
  });
  it("uses identities rather than repeated display names for the destination edge", () => {
    const rows = [
      { type: "category", name: "Travel", groupId: "a", categoryId: "first" },
      { type: "category", name: "Travel", groupId: "a", categoryId: "second" },
      { type: "item", name: "Travel", groupId: "a", categoryId: "second", itemId: "detail" },
    ];
    expect(getBudgetDropIndicator(rows, 0, 1)).toEqual({ index: 2, edge: "after" });
    expect(getBudgetDropIndicator(rows, 1, 0)).toEqual({ index: 0, edge: "before" });
  });
  it("moves an implicit category as a whole subtree, not as a detail posting", () => {
    const rows = [
      { type: "item", moveKind: "category", groupId: "a", categoryId: "food", itemId: "meal" },
      { type: "group", groupId: "b" },
    ];
    expect(getBudgetDropIndicator(rows, 0, 1)).toEqual({ index: 1, edge: "after" });
  });

  it("marks the same edge as reorder and cross-parent subtree insertion", () => {
    const rows = [
      { type: "group", groupId: "a" },
      { type: "category", groupId: "a", categoryId: "c" },
      { type: "item", groupId: "a", categoryId: "c", itemId: "alpha" },
      { type: "item", groupId: "a", categoryId: "c", itemId: "beta" },
      { type: "group", groupId: "b" },
      { type: "category", groupId: "b", categoryId: "d" },
      { type: "item", groupId: "b", categoryId: "d", itemId: "gamma" },
    ];
    expect(getBudgetDropIndicator(rows, 2, 3)).toEqual({ index: 3, edge: "after" });
    expect(getBudgetDropIndicator(rows, 3, 2)).toEqual({ index: 2, edge: "before" });
    expect(getBudgetDropIndicator(rows, 1, 6)).toEqual({ index: 5, edge: "before" });
    expect(getBudgetDropIndicator(rows, 1, 4)).toEqual({ index: 6, edge: "after" });
    expect(getBudgetDropIndicator(rows, 0, 4)).toEqual({ index: 6, edge: "after" });
    expect(getBudgetDropIndicator(rows, 4, 0)).toEqual({ index: 0, edge: "before" });
    expect(getBudgetDropIndicator(rows, 2, 6)).toEqual({ index: 6, edge: "before" });
    expect(getBudgetDropIndicator(rows, 2, 2)).toBeNull();
  });
});
