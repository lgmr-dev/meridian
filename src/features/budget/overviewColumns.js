import { computeStats } from "./useBudgetConfig";
import { safeBudgetMultiply, safeBudgetSum } from "./arithmetic";
import { budgetAnnualShare } from "./analytics";
import { getBudgetCatalogLabel } from "./catalog";

export const DEFAULT_OVERVIEW_COLUMNS = ["income", "expenses", "balance", "savingsRate"];

export function buildOverviewColumns(years, lang = "en") {
  const columns = new Map();
  for (const year of years) {
    for (const group of year.breakdown) {
      const nodes = [
        {
          kind: "group",
          node: group,
          path: [group.name],
          displayPath: [getBudgetCatalogLabel(group, lang)],
        },
        ...group.categories.map((node) => ({
          kind: "category",
          node,
          path: [group.name, node.name],
          displayPath: [getBudgetCatalogLabel(group, lang), getBudgetCatalogLabel(node, lang)],
        })),
      ];
      for (const { kind, node, path, displayPath } of nodes) {
        const key = JSON.stringify([kind, group.type, ...path]);
        if (!columns.has(key))
          columns.set(key, { key, kind, type: group.type, path, displayPath, years: new Map() });
        const column = columns.get(key);
        const matches = column.years.get(year.year) || [];
        column.years.set(year.year, [...matches, node]);
      }
    }
  }
  return [...columns.values()].flatMap((column) =>
    [...column.years.values()].some((nodes) => nodes.length > 1)
      ? [...column.years].flatMap(([year, nodes]) =>
          nodes.map((node, index) => ({
            ...column,
            key: JSON.stringify([column.key, year, node.id]),
            qualifier: `${year} · ${index + 1}`,
            years: new Map([[year, [node]]]),
          }))
        )
      : [column]
  );
}

export function overviewColumnValue(row, column, metric) {
  if (row.status !== "available") return { value: null, count: null };
  const key = column.key;
  if (key === "savingsRate") return { value: row.savingsRate, count: null };
  if (["income", "expenses", "balance"].includes(key)) {
    const value = metric === "total" ? row[key] : row.monthly[key][metric];
    return {
      value: key === "expenses" ? safeBudgetMultiply(value, -1) : value,
      count: row.monthly[key].count,
    };
  }
  let node;
  if (column.kind === "type") {
    node = row.orderedClassification?.[column.type];
    if (!node) {
      const groups = row.breakdown.filter((group) => group.type === column.type);
      const values = Array.from({ length: 12 }, (_, month) =>
        safeBudgetSum(groups.map((group) => group.monthlyValues[month]))
      );
      node = {
        ...computeStats(values),
        total: safeBudgetSum(groups.map((group) => group.total)),
        count: values.filter((value) => Number.isFinite(value) && value !== 0).length,
      };
    }
  } else {
    node = column.years.get(row.year)?.[0];
  }
  if (!node) return { value: null, count: null };
  return {
    value: column.type === "income" ? node[metric] : safeBudgetMultiply(node[metric], -1),
    count: node.count,
    share: metric === "total" ? budgetAnnualShare(row, column.type, node.total) : null,
  };
}
