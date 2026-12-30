import { describe, expect, it } from "vitest";
import { buildOverviewColumns, overviewColumnValue } from "../features/budget/overviewColumns";

const node = (id, name, values) => ({
  id,
  name,
  total: values.reduce((sum, v) => sum + v, 0),
  average: -20,
  median: -20,
  count: values.filter((v) => v !== 0).length,
  monthlyValues: [...values, ...Array(12 - values.length).fill(0)],
});
function year(number, name = "Housing") {
  const category = node(`category-${number}`, name, [-10, -30]);
  return {
    year: number,
    status: "available",
    income: 100,
    expenses: -40,
    breakdown: [
      { ...node(`group-${number}`, "Home", [-10, -30]), type: "expense", categories: [category] },
    ],
  };
}

describe("Overview presentation columns", () => {
  it("aligns exact label paths without requiring or changing cross-year IDs", () => {
    const rows = [year(2020), year(2021)];
    const before = JSON.stringify(rows);
    const columns = buildOverviewColumns(rows);
    const column = columns.find((c) => c.kind === "category");
    expect(columns).toHaveLength(2);
    expect(overviewColumnValue(rows[0], column, "total")).toEqual({
      value: 40,
      count: 2,
      share: 1,
    });
    expect(overviewColumnValue(rows[1], column, "median")).toEqual({
      value: 20,
      count: 2,
      share: null,
    });
    expect(JSON.stringify(rows)).toBe(before);
  });
  it("keeps renamed categories and unavailable years separate from known zero", () => {
    const rows = [year(2020), year(2021, "Shelter")];
    const column = buildOverviewColumns(rows).find((c) => c.kind === "category");
    expect(overviewColumnValue(rows[1], column, "total").value).toBeNull();
    expect(
      overviewColumnValue({ ...rows[0], status: "unavailable" }, column, "total").value
    ).toBeNull();
    column.years.get(2020)[0].total = 0;
    expect(overviewColumnValue(rows[0], column, "total").value).toBeCloseTo(0);
  });
  it("does not combine ambiguous same-name siblings", () => {
    const rows = [year(2020), year(2021)];
    rows[0].breakdown[0].categories.push(node("another", "Housing", [-5]));
    const columns = buildOverviewColumns(rows).filter((c) => c.kind === "category");
    expect(columns).toHaveLength(3);
    expect(new Set(columns.map((c) => c.key)).size).toBe(3);
    expect(columns.every((c) => c.years.size === 1)).toBe(true);
    expect(overviewColumnValue(rows[0], columns[1], "total").value).toBe(5);
  });
  it("summarizes classification monthly sums, not sums of independent medians", () => {
    const row = year(2020);
    row.breakdown.push({ ...node("second", "Travel", [0, -10]), type: "expense", categories: [] });
    const column = { key: "type:expense", kind: "type", type: "expense" };
    expect(overviewColumnValue(row, column, "median").value).toBe(25);
    expect(overviewColumnValue(row, column, "total").value).toBe(50);
  });
  it("retains negative refund contributions and unavailable shares", () => {
    const row = year(2020);
    row.breakdown[0].total = 10;
    row.expenses = 0;
    const column = buildOverviewColumns([row])[0];
    expect(overviewColumnValue(row, column, "total")).toMatchObject({ value: -10, share: null });
  });
});
