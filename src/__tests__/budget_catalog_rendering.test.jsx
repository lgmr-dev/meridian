import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import BudgetYearlyTable from "../features/budget/BudgetYearlyTable";
import BudgetMonthlyView from "../features/budget/BudgetMonthlyView";
import BudgetOverviewBreakdown from "../features/budget/BudgetOverviewBreakdown";
import { I18nProvider } from "../hooks/useI18n";
import { applyLang } from "../i18n";
import { buildBudgetAnalytics, buildBudgetYearComposition } from "../features/budget/analytics";
import { buildOverviewColumns, overviewColumnValue } from "../features/budget/overviewColumns";
import { migrateBudgetSchema, validateBudgetConfig } from "../features/budget/schema";
import { makeBudgetCatalogCategory, makeBudgetCatalogGroup } from "../features/budget/catalog";
import { en } from "../i18n/budgetOverviewMessages";

const timestamp = "2026-01-01T00:00:00.000Z";
const asOfDate = new Date("2026-06-15T12:00:00Z");

beforeEach(() => {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("meridian:budget:layout:table:")) localStorage.removeItem(key);
  }
});

function fixture() {
  const category = makeBudgetCatalogCategory("food.groceries", {
    id: "category-food",
    itemId: "item-food",
    timestamp,
  });
  const group = makeBudgetCatalogGroup("variable_essentials", { id: "group-home", timestamp });
  group.categories = [
    category,
    {
      id: "category-custom",
      name: "Custom café 家",
      updatedAt: timestamp,
      items: [{ id: "item-custom", name: "Custom café 家", updatedAt: timestamp }],
    },
  ];
  const cfg = migrateBudgetSchema({
    baseCurrency: "EUR",
    decimals: 2,
    availableTags: [],
    fxRates: {},
    fxRatesByDate: {},
    imports: { appliedHashes: [] },
    importRules: [],
    tagHealthWarnings: [],
    yearTombstones: {},
    years: {
      2024: {
        type: "dynamic",
        groups: [group],
        months: {
          1: { transactions: [], manualEntries: { Groceries: -25, "Custom café 家": -5 } },
        },
      },
    },
  });
  expect(validateBudgetConfig(cfg)).toEqual([]);
  const config = { cfg, valuationTime: asOfDate.getTime(), hiddenCategoryIds: new Set() };
  for (const name of [
    "updateStaticValue",
    "addGroup",
    "setGroupType",
    "removeGroup",
    "renameGroup",
    "addCategory",
    "removeCategory",
    "renameCategory",
    "addItem",
    "removeItem",
    "renameItem",
    "reorderGroups",
    "reorderCategories",
    "reorderItems",
    "moveCategory",
    "moveItem",
    "setGroupTags",
    "setCategoryTags",
    "setItemTags",
    "addTransactions",
    "updateTransaction",
    "removeTransaction",
    "clearMonth",
    "removeImportBatch",
    "updateManualEntry",
  ])
    config[name] = vi.fn();
  return { cfg, config, yearData: cfg.years[2024] };
}

afterEach(() => {
  localStorage.removeItem("meridian:lang");
  act(() => applyLang("en"));
});

describe("Budget catalog presentation boundaries", () => {
  it("localizes category disclosure actions, not only the visible Portuguese labels", () => {
    localStorage.setItem("meridian:lang", JSON.stringify("pt-BR"));
    act(() => applyLang("pt-BR"));
    const { config, yearData } = fixture();
    yearData.groups[0].categories[0].items.push({
      id: "second",
      name: "Second shop",
      updatedAt: timestamp,
    });
    render(
      <I18nProvider>
        <BudgetYearlyTable
          config={{ ...config, datasetId: "preview" }}
          year={2024}
          yearData={yearData}
        />
      </I18nProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Expandir Supermercado", exact: true }));
    expect(
      screen.getByRole("button", { name: "Recolher Supermercado", exact: true })
    ).toBeVisible();
  });

  it("keeps an implicit posting row visible after its former category was collapsed", () => {
    const { config, yearData } = fixture();
    const category = yearData.groups[0].categories[0];
    category.items.push({ id: "second", name: "Second shop", updatedAt: timestamp });
    const mounted = render(<BudgetYearlyTable config={config} year={2024} yearData={yearData} />);
    fireEvent.click(screen.getByRole("button", { name: "Expand Groceries", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Collapse Groceries", exact: true }));
    category.items.pop();
    mounted.rerender(<BudgetYearlyTable config={config} year={2024} yearData={{ ...yearData }} />);
    expect(screen.getByRole("button", { name: "Groceries", exact: true })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Expand Groceries", exact: true })
    ).not.toBeInTheDocument();
  });

  it("shows one Overview row for an equivalent category and posting leaf", () => {
    const { cfg } = fixture();
    const year = buildBudgetAnalytics(cfg, { asOfDate }).years[0];
    render(
      <BudgetOverviewBreakdown year={year} metric="total" money={String} lang="en" labels={en} />
    );
    expect(screen.getAllByText("Groceries", { exact: true })).toHaveLength(1);
    expect(screen.getByText("Groceries", { exact: true }).closest("details")).toBeNull();
  });

  it("starts multi-source categories collapsed and restores independent dataset disclosure choices", () => {
    const { cfg, config, yearData } = fixture();
    const category = yearData.groups[0].categories[0];
    category.items[0].name = "Original market";
    category.items[0].catalogLabelMode = "custom";
    category.items.push({ id: "item-food-second", name: "Second market", updatedAt: timestamp });
    const before = JSON.stringify(cfg);
    const mounted = render(
      <BudgetYearlyTable key="namespace-a" config={config} year={2024} yearData={yearData} />
    );
    expect(screen.getByRole("button", { name: "Expand Groceries", exact: true })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Expand Groceries", exact: true }));
    expect(screen.getByRole("button", { name: "Original market", exact: true })).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "Collapse Variable essentials", exact: true })
    );

    const preview = { ...config, datasetId: "preview-generation" };
    mounted.rerender(
      <BudgetYearlyTable key="namespace-b" config={preview} year={2024} yearData={yearData} />
    );
    expect(
      screen.getByRole("button", { name: "Collapse Variable essentials", exact: true })
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Expand Groceries", exact: true })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Original market", exact: true })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Expand Groceries", exact: true }));
    expect(screen.getByRole("button", { name: "Original market", exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Second market", exact: true })).toBeVisible();
    mounted.rerender(
      <BudgetYearlyTable key="namespace-a" config={config} year={2024} yearData={yearData} />
    );
    expect(
      screen.getByRole("button", { name: "Expand Variable essentials", exact: true })
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Original market", exact: true })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Expand Variable essentials", exact: true })
    );
    expect(screen.getByRole("button", { name: "Collapse Groceries", exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Original market", exact: true })).toBeVisible();
    expect(JSON.stringify(cfg)).toBe(before);
  });

  it("marks the Monthly sort column with aria-sort", () => {
    const { config, yearData } = fixture();
    yearData.months[1].transactions = ["N26", "DKB"].map((bank, index) => ({
      id: `filter-${index}`,
      date: "2024-01-06",
      payee: `${bank} purchase`,
      amount: -10,
      currency: "EUR",
      bank,
      tag: null,
      updatedAt: timestamp,
    }));
    render(
      <BudgetMonthlyView
        config={config}
        year={2024}
        yearData={yearData}
        selectedMonth={1}
        setSelectedMonth={() => {}}
      />
    );
    expect(screen.getByRole("columnheader", { name: /Date/ })).toHaveAttribute(
      "aria-sort",
      "ascending"
    );
    expect(screen.getByRole("columnheader", { name: /Payee/ })).toHaveAttribute(
      "aria-sort",
      "none"
    );
    fireEvent.click(screen.getByRole("button", { name: "Payee", exact: true }));
    expect(screen.getByRole("columnheader", { name: /Payee/ })).toHaveAttribute(
      "aria-sort",
      "ascending"
    );
  });

  it("hides yearly category rows without changing their group total or stored names", () => {
    const { cfg, config, yearData } = fixture();
    config.hiddenCategoryIds = new Set(["category-food"]);
    const before = JSON.stringify(cfg);
    render(<BudgetYearlyTable config={config} year={2024} yearData={yearData} />);
    expect(
      screen.queryByRole("button", { name: "Groceries", exact: true })
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Custom café 家", exact: true })).toBeVisible();
    const row = screen
      .getByRole("button", { name: "Variable essentials", exact: true })
      .closest("tr");
    expect(row.querySelectorAll("td")[1]).toHaveTextContent("(30.00)");
    expect(JSON.stringify(cfg)).toBe(before);
  });

  it("translates default manual labels but commits the original storage alias and identity", () => {
    localStorage.setItem("meridian:lang", JSON.stringify("pt-BR"));
    const { config, yearData } = fixture();
    render(
      <I18nProvider>
        <BudgetMonthlyView
          config={config}
          year={2024}
          yearData={yearData}
          selectedMonth={1}
          setSelectedMonth={() => {}}
        />
      </I18nProvider>
    );
    const field = screen.getByRole("textbox", { name: /Supermercado/ });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "-32,50" } });
    fireEvent.blur(field);
    expect(config.updateManualEntry).toHaveBeenCalledWith(
      2024,
      1,
      "Groceries",
      -32.5,
      expect.objectContaining({ expectedItemId: "item-food", itemName: "Groceries" })
    );
    expect(screen.getAllByText("Custom café 家").length).toBeGreaterThan(0);
  });

  it("keeps archived transaction selections visible without offering them for new rows", () => {
    const { config, yearData } = fixture();
    yearData.groups[0].categories[0].archived = true;
    yearData.months[1].transactions = [
      {
        id: "existing",
        date: "2024-01-05",
        payee: "Existing purchase",
        bank: "N26",
        amount: -10,
        currency: "EUR",
        tag: "Groceries",
        tagItemId: "item-food",
        updatedAt: timestamp,
      },
      {
        id: "new",
        date: "2024-01-06",
        payee: "New purchase",
        bank: "N26",
        amount: -12,
        currency: "EUR",
        tag: null,
        updatedAt: timestamp,
      },
    ];
    config.hiddenCategoryIds = new Set(["category-food"]);
    render(
      <BudgetMonthlyView
        config={config}
        year={2024}
        yearData={yearData}
        selectedMonth={1}
        setSelectedMonth={() => {}}
      />
    );
    const existing = screen.getByRole("combobox", { name: "Category for Existing purchase" });
    expect(existing).toHaveValue("Groceries");
    expect(within(existing).getByRole("option", { name: "Groceries" })).toBeDisabled();
    const added = screen.getByRole("combobox", { name: "Category for New purchase" });
    expect(within(added).queryByRole("option", { name: "Groceries" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Manual amount for Groceries" })
    ).not.toBeInTheDocument();
    expect(screen.getByDisplayValue("Existing purchase")).toBeVisible();
  });

  it("keeps Overview category hiding and translations independent of financial column identity", () => {
    const { cfg } = fixture();
    const model = buildBudgetAnalytics(cfg, { asOfDate });
    const english = buildOverviewColumns(model.years, "en");
    const portuguese = buildOverviewColumns(model.years, "pt-BR");
    expect(portuguese.map(({ key }) => key)).toEqual(english.map(({ key }) => key));
    expect(portuguese.find((column) => column.kind === "category").displayPath).toEqual([
      "Essenciais variáveis",
      "Supermercado",
    ]);
    const before = JSON.stringify(model);
    render(
      <BudgetOverviewBreakdown
        year={model.years[0]}
        metric="total"
        money={String}
        lang="en"
        labels={en}
        hiddenCategoryIds={new Set(["category-food"])}
      />
    );
    expect(screen.queryByText("Groceries")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Variable essentials.*30/ })).toBeVisible();
    expect(JSON.stringify(model)).toBe(before);
  });

  it("uses preserved leaf order for regrouped Overview classifications and group totals", () => {
    const { cfg } = fixture();
    const data = cfg.years[2024];
    data.groups[0].categories = ["First", "Second", "Last"].map((name, index) => ({
      id: `category-${index}`,
      name,
      updatedAt: timestamp,
      items: [{ id: `item-${index}`, name, updatedAt: timestamp }],
    }));
    data.months[1] = {
      transactions: ["First", "Second", "Last"].map((tag, index) => ({
        id: `ordered-${index}`,
        date: "2024-01-05",
        amount: [-1e16, 1e16, -1][index],
        currency: "EUR",
        tag,
        tagItemId: `item-${index}`,
        updatedAt: timestamp,
      })),
      manualEntries: {},
      manualEntryItemIds: {},
      manualEntryMeta: {},
      imports: [],
    };
    data.financialOrder = ["item-0", "item-1", "item-2"];
    data.groups[0].categories = [
      data.groups[0].categories[0],
      data.groups[0].categories[2],
      data.groups[0].categories[1],
    ];
    const row = buildBudgetAnalytics(cfg, { asOfDate }).years[0];
    expect(validateBudgetConfig(cfg)).toEqual([]);
    expect(row.status).toBe("available");
    expect(row.breakdown[0].monthlyValues[0]).toBe(-1);
    expect(buildBudgetYearComposition(row).find(({ type }) => type === "expense").total).toBe(-1);
    expect(
      overviewColumnValue(row, { key: "type:expense", kind: "type", type: "expense" }, "total")
        .value
    ).toBe(1);
  });
});
