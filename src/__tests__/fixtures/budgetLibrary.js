import {
  DEFAULT_BUDGET_CFG,
  applyBudgetMountMigration,
} from "../../features/budget/useBudgetConfig";

export const BEFORE = "2000-01-01T00:00:00.000Z";
export const NOW = "2000-01-03T00:00:00.000Z";
export const copy = (value) => globalThis.structuredClone(value);
export const datasetId = "11111111-1111-4111-8111-111111111111";
export const identity = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: datasetId,
  sourceFingerprint: "a".repeat(64),
  createdAt: BEFORE,
};

export function libraryFixture() {
  const groups = [
    {
      id: "income",
      name: "Income",
      type: "income",
      categories: [
        {
          id: "salary",
          name: "Salary",
          catalogId: "income.salary",
          catalogLabelMode: "default",
          items: [
            { id: "pay", name: "Payroll", localizedNames: { en: "Owner", "pt-BR": "Titular" } },
          ],
        },
      ],
    },
    {
      id: "expenses",
      name: "Essentials",
      type: "expense",
      categories: [{ id: "food", name: "Food", items: [{ id: "groceries", name: "Groceries" }] }],
    },
  ];
  return applyBudgetMountMigration({
    ...copy(DEFAULT_BUDGET_CFG),
    schemaVersion: undefined,
    _budgetDataset: identity,
    years: {
      2024: {
        type: "static",
        groups: copy(groups),
        values: {
          Payroll: [1000, ...Array(11).fill(0)],
          Groceries: [-40, ...Array(11).fill(0)],
        },
      },
      2025: {
        type: "dynamic",
        groups: copy(groups),
        months: {
          1: {
            transactions: [
              {
                id: "bank-row",
                date: "2025-01-05",
                bank: "DKB",
                payee: "Market",
                description: "Purchase",
                amount: -25.75,
                currency: "EUR",
                tag: "Groceries",
              },
            ],
            manualEntries: { Payroll: 1200 },
            imports: [],
          },
        },
      },
    },
  });
}

export const amounts = (config) =>
  Object.fromEntries(
    Object.entries(config.years).map(([year, data]) => [
      year,
      data.type === "static"
        ? {
            values: data.values,
            valueItemIds: data.valueItemIds,
            staticValueMeta: data.staticValueMeta,
          }
        : { months: data.months },
    ])
  );
export const ids = (prefix = "created") => {
  let index = 0;
  return () => `${prefix}-${++index}`;
};
