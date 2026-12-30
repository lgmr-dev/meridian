import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import BudgetYearlyTable from "../features/budget/BudgetYearlyTable";
import { getBudgetLibraryView } from "../features/budget/library";
import { computeBudgetYearStats } from "../features/budget/useBudgetConfig";
import { I18nProvider } from "../hooks/useI18n";
import { applyLang } from "../i18n";
import { C } from "../theme";
import { TABLE_PREFERENCE_OPTIONS } from "../features/budget/tablePreferences";

beforeEach(() => {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("meridian:budget:layout:table:")) localStorage.removeItem(key);
  }
});

afterEach(() => {
  localStorage.removeItem("meridian:lang");
  act(() => applyLang("en"));
});

function budgetConfig(data = yearlyData()) {
  return {
    cfg: {
      years: { 2026: data },
      baseCurrency: "EUR",
      fxRates: { "BRL/EUR": 0.165 },
      fxRatesByDate: {},
      decimals: 0,
      availableTags: ["Essential"],
    },
    updateStaticValue: vi.fn(),
    libraryDeletePlacement: vi.fn(() => ({ deleted: true })),
    libraryAddPlacement: vi.fn(() => "added"),
    get libraryView() {
      return getBudgetLibraryView(this.cfg, { year: 2026 });
    },
    renameGroup: vi.fn(),
    renameCategory: vi.fn(),
    renameItem: vi.fn(),
    reorderGroups: vi.fn(),
    reorderCategories: vi.fn(),
    reorderItems: vi.fn(),
    moveCategory: vi.fn(),
    moveItem: vi.fn(),
    setGroupType: vi.fn(),
    setGroupTags: vi.fn(),
    setCategoryTags: vi.fn(),
    setItemTags: vi.fn(),
  };
}

function yearlyData() {
  return {
    type: "dynamic",
    groups: [
      {
        id: "group-income",
        name: "Income",
        type: "income",
        categories: [
          {
            id: "category-salary",
            name: "Salary",
            items: [{ id: "item-salary", name: "Salary" }],
          },
        ],
      },
      {
        id: "group-expenses",
        name: "Expenses",
        type: "expense",
        categories: [
          {
            id: "category-coffee",
            name: "Coffee",
            items: [{ id: "item-coffee", name: "Coffee" }],
          },
        ],
      },
    ],
    months: {
      1: { transactions: [], manualEntries: { Salary: 123456, Coffee: -8 } },
      2: { transactions: [], manualEntries: { Salary: 12, Coffee: -3 } },
    },
  };
}

describe("Budget yearly table layout", () => {
  it.each([
    ["group", "group", "group-expenses", "Move group Expenses", false],
    ["category", "category", "category-coffee", "Move category Coffee", true],
    ["item", "item", "item-coffee", "Move item Coffee", true],
    ["implicit category", "category", "category-coffee", "Move item Coffee", false],
  ])(
    "focuses the trailing drag handle when revealing %s",
    (_label, kind, id, target, hasDetails) => {
      const data = yearlyData();
      if (hasDetails) data.groups[1].categories[0].items.push({ id: "item-other", name: "Other" });
      const config = {
        ...budgetConfig(data),
        tableReveal: { request: "reveal-row", year: 2026, identity: "legacy", kind, id },
        consumeTableReveal: vi.fn(),
      };
      const original = JSON.stringify(data);
      const rendered = render(<BudgetYearlyTable config={config} year={2026} yearData={data} />);
      expect(rendered.getByRole("button", { name: target, exact: true })).toHaveFocus();
      expect(config.consumeTableReveal).toHaveBeenCalledWith("reveal-row");
      expect(JSON.stringify(data)).toBe(original);
    }
  );

  it("restores year-local choices and isolates dataset changes and recreated years", () => {
    const data = yearlyData();
    const config = { ...budgetConfig(data), datasetId: "first-budget" };
    const props = { config, year: 2026, yearData: data, stats: null, onMonthClick: vi.fn() };
    const rendered = render(<BudgetYearlyTable {...props} />);
    fireEvent.click(rendered.getByRole("button", { name: "Collapse all", exact: true }));
    rendered.rerender(<BudgetYearlyTable {...props} year={2025} />);
    expect(rendered.getByRole("button", { name: "Collapse Income", exact: true })).toBeVisible();
    rendered.rerender(<BudgetYearlyTable {...props} />);
    expect(rendered.getByRole("button", { name: "Expand Income", exact: true })).toBeVisible();
    rendered.rerender(
      <BudgetYearlyTable {...props} config={{ ...config, datasetId: "second-budget" }} />
    );
    expect(rendered.getByRole("button", { name: "Collapse Income", exact: true })).toBeVisible();
    rendered.rerender(<BudgetYearlyTable {...props} />);
    expect(rendered.getByRole("button", { name: "Expand Income", exact: true })).toBeVisible();
    rendered.rerender(
      <BudgetYearlyTable
        {...props}
        yearData={{
          ...data,
          incarnationId: "replacement",
          incarnationCreatedAt: "2026-09-25T12:00:00.000Z",
        }}
      />
    );
    expect(rendered.getByRole("button", { name: "Collapse Income", exact: true })).toBeVisible();
    expect(config.reorderGroups).not.toHaveBeenCalled();
  });

  it("hydrates a partial disclosure cache without rewriting it and reports malformed cache with retry", () => {
    const key = "meridian:budget:layout:table:local:unbound";
    const partial = { "2026:legacy": { groups: { "group-income": true } } };
    localStorage.setItem(key, JSON.stringify(partial));
    const props = { config: budgetConfig(), year: 2026, yearData: yearlyData(), stats: null };
    const first = render(<BudgetYearlyTable {...props} />);
    expect(first.getByRole("button", { name: "Expand Income", exact: true })).toBeVisible();
    expect(JSON.parse(localStorage.getItem(key))).toEqual(partial);
    first.unmount();
    localStorage.setItem(key, "{broken");
    const second = render(<BudgetYearlyTable {...props} />);
    expect(second.getByRole("alert")).toHaveTextContent("Table expansion preferences");
    expect(second.getByRole("button", { name: "Collapse Income", exact: true })).toBeVisible();
    fireEvent.click(second.getByRole("button", { name: "Retry saving preferences", exact: true }));
    expect(second.queryByRole("alert")).toBeNull();
    expect(JSON.parse(localStorage.getItem(key))).toEqual({});
  });

  it.each([
    null,
    [],
    true,
    { year: [] },
    { year: { groups: { row: "false" } } },
    { year: { categories: null } },
    { year: { extra: true } },
  ])("rejects invalid disclosure cache %j", (value) => {
    expect(TABLE_PREFERENCE_OPTIONS.validatePersistedValue(value)).toBe(false);
  });

  it("keeps expansion usable when storage is unavailable and retries the current choices", () => {
    const original = window.Storage.prototype.setItem;
    const storage = vi
      .spyOn(window.Storage.prototype, "setItem")
      .mockImplementation(function (key, value) {
        if (key.startsWith("meridian:budget:layout:table:"))
          throw new window.DOMException("Storage full", "QuotaExceededError");
        return original.call(this, key, value);
      });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const rendered = render(
        <BudgetYearlyTable
          config={budgetConfig()}
          year={2026}
          yearData={yearlyData()}
          stats={null}
        />
      );
      fireEvent.click(rendered.getByRole("button", { name: "Collapse all", exact: true }));
      expect(rendered.getByRole("button", { name: "Expand Income", exact: true })).toBeVisible();
      expect(rendered.getByRole("alert")).toHaveTextContent("Table expansion preferences");
      expect(warning).toHaveBeenCalled();
      storage.mockRestore();
      fireEvent.click(
        rendered.getByRole("button", { name: "Retry saving preferences", exact: true })
      );
      expect(rendered.queryByRole("alert")).toBeNull();
      expect(
        JSON.parse(localStorage.getItem("meridian:budget:layout:table:local:unbound"))[
          "2026:legacy"
        ].groups["group-income"]
      ).toBe(true);
    } finally {
      storage.mockRestore();
      warning.mockRestore();
    }
  });

  it("keeps an open deletion confirmation translated when the language changes", async () => {
    const config = { ...budgetConfig(), datasetId: "synthetic-preview" };
    const data = yearlyData();
    config.cfg.years = { 2026: data };
    data.groups[1].categories[0].localizedNames = { en: "Coffee", "pt-BR": "Café" };
    data.groups[1].categories[0].items[0].localizedNames = { en: "Coffee", "pt-BR": "Café" };
    const rendered = render(
      <I18nProvider>
        <BudgetYearlyTable config={config} year={2026} yearData={data} />
      </I18nProvider>
    );
    fireEvent.click(rendered.getByRole("button", { name: "Delete Coffee", exact: true }));
    expect(rendered.getByRole("group", { name: "Delete Coffee", exact: true })).toBeVisible();
    act(() => {
      window.dispatchEvent(
        new window.StorageEvent("storage", {
          key: "meridian:lang",
          newValue: JSON.stringify("pt-BR"),
        })
      );
    });
    await waitFor(() =>
      expect(rendered.getByRole("group", { name: "Excluir Café", exact: true })).toBeVisible()
    );
    expect(rendered.queryByText("Delete Coffee")).toBeNull();
    fireEvent.click(rendered.getByRole("button", { name: "Cancelar", exact: true }));
  });
  it.each(["static", "dynamic"])("shows every category's annual summaries in a %s year", (type) => {
    const data = yearlyData();
    data.type = type;
    data.groups[0].categories[0].name = "Earnings category";
    data.groups[0].categories[0].items.push({ id: "item-bonus", name: "Bonus" });
    const series = [10, 30, ...Array(10).fill(0)];
    if (type === "static") {
      data.values = { Salary: series, Bonus: series, Coffee: series.map((v) => -v) };
      data.valueItemIds = { Salary: "item-salary", Bonus: "item-bonus", Coffee: "item-coffee" };
      delete data.months;
    } else {
      data.months = {
        1: { transactions: [], manualEntries: { Salary: 10, Bonus: 10, Coffee: -10 } },
        2: { transactions: [], manualEntries: { Salary: 30, Bonus: 30, Coffee: -30 } },
      };
    }
    data.groups[1].categories[0].name = "Single detail category";
    const rendered = render(
      <BudgetYearlyTable config={budgetConfig()} year={2026} yearData={data} />
    );
    const summaries = (name) =>
      within(rendered.getByRole("button", { name, exact: true }).closest("tr"))
        .getAllByRole("cell")
        .slice(12, 15)
        .map((cell) => cell.textContent);
    expect(summaries("Earnings category")).toEqual(["40", "40", "80"]);
    expect(summaries("Single detail category")).toEqual(["(20)", "(20)", "(40)"]);
  });

  it("expands default-collapsed preview categories and collapses both hierarchy levels without writes", () => {
    const config = { ...budgetConfig(), datasetId: "synthetic-preview" };
    const data = yearlyData();
    data.groups[0].categories[0].catalogId = "income.salary";
    data.groups[0].categories[0].items.push({ id: "item-bonus", name: "Bonus" });
    const before = JSON.stringify(data);
    const rendered = render(<BudgetYearlyTable config={config} year={2026} yearData={data} />);
    expect(rendered.queryByRole("button", { name: "Bonus", exact: true })).toBeNull();
    fireEvent.click(rendered.getByRole("button", { name: "Expand all", exact: true }));
    expect(rendered.getByRole("button", { name: "Bonus", exact: true })).toBeVisible();
    fireEvent.click(rendered.getByRole("button", { name: "Collapse all", exact: true }));
    expect(rendered.queryByRole("button", { name: "Salary", exact: true })).toBeNull();
    fireEvent.click(rendered.getByRole("button", { name: "Expand all", exact: true }));
    expect(rendered.getByRole("button", { name: "Bonus", exact: true })).toBeVisible();
    expect(JSON.stringify(data)).toBe(before);
    fireEvent.click(rendered.getByRole("button", { name: "Collapse all", exact: true }));
    rendered.rerender(<BudgetYearlyTable config={config} year={2025} yearData={data} />);
    expect(rendered.getByRole("button", { name: "Expand Salary", exact: true })).toBeVisible();
  });

  it.each([
    [{ Coffee: -50, Refund: 20 }, ["(30)", "(30)", "(30)"]],
    [{ Coffee: 0, Refund: 0 }, ["0", "0", "0"]],
    [{ Coffee: 1e308, Refund: 1e308 }, ["—", "—", "—"]],
  ])(
    "category statistics net refunds, preserve zero and fail closed on overflow",
    (amounts, expected) => {
      const data = yearlyData();
      data.groups[1].categories[0].name = "Expense category";
      data.groups[1].categories[0].items.push({ id: "refund", name: "Refund" });
      data.months = { 1: { transactions: [], manualEntries: amounts } };
      const rendered = render(
        <BudgetYearlyTable config={budgetConfig()} year={2026} yearData={data} />
      );
      const cells = within(
        rendered.getByRole("button", { name: "Expense category", exact: true }).closest("tr")
      ).getAllByRole("cell");
      expect(cells.slice(12, 15).map((cell) => cell.textContent)).toEqual(expected);
    }
  );

  it("opens group type on one click without publishing canceled or no-op edits", () => {
    const data = yearlyData();
    const config = budgetConfig(data);
    const rendered = render(<BudgetYearlyTable config={config} year={2026} yearData={data} />);
    const name = "Group type: Income";
    const label = () => rendered.getByRole("button", { name });
    const editor = () => rendered.getByRole("combobox", { name });
    fireEvent.click(label(), { detail: 1 });
    expect(editor()).toHaveFocus();
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(label()).toHaveFocus();
    fireEvent.click(label(), { detail: 1 });
    fireEvent.blur(editor());
    expect(rendered.queryByRole("combobox", { name })).not.toBeInTheDocument();
    fireEvent.keyDown(label(), { key: "F2" });
    fireEvent.change(editor(), { target: { value: "income" } });
    expect(config.setGroupType).not.toHaveBeenCalled();
    fireEvent.click(label(), { detail: 1 });
    fireEvent.change(editor(), { target: { value: "expense" } });
    expect(config.setGroupType).toHaveBeenCalledExactlyOnceWith(2026, "group-income", "expense");
    expect(label()).toHaveFocus();
  });

  it.each([
    { lang: "en", preview: false, collapsed: false },
    { lang: "pt-BR", preview: true, collapsed: true },
  ])(
    "opens financial classification in $lang with preview=$preview and collapsed=$collapsed",
    ({ lang, preview, collapsed }) => {
      act(() => applyLang(lang));
      localStorage.setItem("meridian:lang", JSON.stringify(lang));
      const data = yearlyData();
      const config = budgetConfig(data);
      if (preview) {
        config.datasetId = "synthetic-group-type-preview";
        Object.assign(data.groups[1], {
          planningGroup: "variable_essentials",
          catalogLabelMode: "default",
        });
      }
      const snapshot = JSON.stringify(data);
      const group = preview
        ? lang === "en"
          ? "Variable essentials"
          : "Essenciais variáveis"
        : "Expenses";
      const name = `${lang === "en" ? "Group type" : "Tipo de grupo"}: ${group}`;
      const rendered = render(
        <I18nProvider>
          <BudgetYearlyTable config={config} year={2026} yearData={data} />
        </I18nProvider>
      );
      if (collapsed)
        fireEvent.click(
          rendered.getByRole("button", {
            name: `${lang === "en" ? "Collapse" : "Recolher"} ${group}`,
            exact: true,
          })
        );
      const trigger = rendered.getByRole("button", { name, exact: true });
      expect(trigger).toHaveAccessibleDescription(
        expect.stringContaining(lang === "en" ? "financial type" : "tipo financeiro")
      );
      expect(trigger.getAttribute("title")).not.toContain("—");
      fireEvent.click(trigger, { detail: 1 });
      const editor = rendered.getByRole("combobox", { name, exact: true });
      expect(editor).toHaveFocus();
      expect(editor).toHaveValue("expense");
      fireEvent.keyDown(editor, { key: "Escape" });
      expect(rendered.getByRole("button", { name, exact: true })).toHaveFocus();
      expect(config.setGroupType).not.toHaveBeenCalled();
      expect(JSON.stringify(data)).toBe(snapshot);
    }
  );

  it.each(["restored year", "changed type", "deleted group"])(
    "cancels an open group type editor after a peer %s",
    (change) => {
      const data = yearlyData();
      const config = budgetConfig(data);
      const rendered = render(<BudgetYearlyTable config={config} year={2026} yearData={data} />);
      const name = "Group type: Income";
      fireEvent.doubleClick(rendered.getByRole("button", { name }));
      expect(rendered.getByRole("combobox", { name })).toHaveFocus();
      const next = globalThis.structuredClone(data);
      if (change === "restored year") {
        next.incarnationId = "replacement-year";
        next.incarnationCreatedAt = "2026-01-01T00:00:00.000Z";
      } else if (change === "changed type") next.groups[0].type = "expense";
      else next.groups.shift();
      rendered.rerender(<BudgetYearlyTable config={config} year={2026} yearData={next} />);
      expect(rendered.queryByRole("combobox", { name })).not.toBeInTheDocument();
      expect(config.setGroupType).not.toHaveBeenCalled();
    }
  );

  it("retains deliberate repair for a legacy group with no type", () => {
    const data = yearlyData();
    const config = budgetConfig(data);
    delete data.groups[0].type;
    const rendered = render(<BudgetYearlyTable config={config} year={2026} yearData={data} />);
    const name = "Group type: Income";
    const label = rendered.getByRole("button", { name });
    expect(label).toHaveAttribute("aria-invalid", "true");
    expect(label).toHaveAccessibleDescription(expect.stringContaining("Choose type…"));
    fireEvent.doubleClick(label);
    fireEvent.change(rendered.getByRole("combobox", { name }), { target: { value: "income" } });
    expect(config.setGroupType).toHaveBeenCalledExactlyOnceWith(2026, "group-income", "income");
  });

  it.each([
    { lang: "en", value: 1e21 },
    { lang: "pt-BR", value: 1e-7 },
  ])("edits a round-trippable static decimal at $value in $lang", ({ lang, value }) => {
    localStorage.setItem("meridian:lang", JSON.stringify(lang));
    const data = {
      ...yearlyData(),
      type: "static",
      values: { Salary: Array(12).fill(100), Coffee: [-value, ...Array(11).fill(0)] },
      valueItemIds: { Salary: "item-salary", Coffee: "item-coffee" },
    };
    delete data.months;
    const config = budgetConfig(data);
    const rendered = render(
      <I18nProvider>
        <BudgetYearlyTable
          config={config}
          year={2026}
          yearData={data}
          stats={computeBudgetYearStats(data, {}, "EUR", {})}
          onMonthClick={vi.fn()}
        />
      </I18nProvider>
    );
    const name = lang === "en" ? "Edit Coffee, January" : "Editar Coffee, Janeiro";
    fireEvent.click(rendered.getByRole("button", { name }));
    const editor = rendered.getByRole("textbox", { name });
    expect(editor.value).not.toMatch(/[eE]/);
    fireEvent.change(editor, { target: { value: editor.value.replace("1", "2") } });
    fireEvent.blur(editor);
    expect(config.updateStaticValue).toHaveBeenCalledWith(2026, "item-coffee", 0, -value * 2);
  });

  it("retains assigned-tag editing even without vocabulary", () => {
    const data = yearlyData();
    data.groups[0].tags = ["Essential"];
    const config = budgetConfig(data);
    config.cfg.availableTags = [];
    const rendered = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={computeBudgetYearStats(data, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );
    fireEvent.click(rendered.getByLabelText("Edit structure tags for Income"));
    fireEvent.click(rendered.getByLabelText("Remove Essential from Income"));
    expect(config.setGroupTags).toHaveBeenCalledWith(2026, "group-income", []);
  });

  it("does not publish percentage ratios when monthly income is negative", () => {
    const data = yearlyData();
    data.months = {
      1: { transactions: [], manualEntries: { Salary: -100, Coffee: -20 } },
    };
    const stats = computeBudgetYearStats(data, { "BRL/EUR": 0.165 }, "EUR", {});

    const { queryByText } = render(
      React.createElement(BudgetYearlyTable, {
        config: budgetConfig(),
        year: 2026,
        yearData: data,
        stats,
        onMonthClick: vi.fn(),
      })
    );

    expect(queryByText("-20.0%")).toBeNull();
    expect(queryByText("120.0%")).toBeNull();
  });

  it("does not coerce an unavailable checked total into a zero percentage", () => {
    const data = yearlyData();
    data.groups[1].categories[0].items.push({ id: "item-overflow", name: "Overflow" });
    data.months = {
      1: {
        transactions: [],
        manualEntries: { Salary: 100, Coffee: 1e308, Overflow: 1e308 },
      },
    };
    const stats = computeBudgetYearStats(data, {}, "EUR", {});

    const { getByRole } = render(
      <BudgetYearlyTable
        config={budgetConfig()}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );

    const ratio = getByRole("rowheader", { name: "% of Income" }).closest("tr");
    expect(ratio.cells[1]).toHaveTextContent("—");
    const savings = getByRole("rowheader", { name: "Savings Rate" }).closest("tr");
    expect(savings.cells[1]).toHaveTextContent("—");
  });

  it("nets refunds in annual expense statistics and expense-to-income ratios", () => {
    const data = {
      type: "static",
      groups: [
        {
          id: "group-income-refund",
          name: "Income",
          type: "income",
          categories: [
            {
              id: "category-salary-refund",
              name: "Salary",
              items: [{ id: "item-salary-refund", name: "Salary" }],
            },
          ],
        },
        {
          id: "group-expenses-refund",
          name: "Expenses",
          type: "expense",
          categories: [
            {
              id: "category-spending-refund",
              name: "Spending",
              items: [{ id: "item-spending-refund", name: "Spending" }],
            },
          ],
        },
      ],
      values: {
        Salary: [1000, 1000, ...new Array(10).fill(0)],
        Spending: [-100, 100, ...new Array(10).fill(0)],
      },
      valueItemIds: {
        Salary: "item-salary-refund",
        Spending: "item-spending-refund",
      },
    };
    const stats = computeBudgetYearStats(data, {}, "EUR", {}, 2026, new Date("2026-12-31"));
    const { getByRole, getAllByRole } = render(
      <BudgetYearlyTable
        config={budgetConfig()}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );

    const expenseSummary = getByRole("rowheader", { name: "Total Expenses" }).closest("tr");
    expect(expenseSummary.cells[15]).toHaveTextContent("0");
    const ratio = getAllByRole("rowheader", { name: "% of Income" })[0].closest("tr");
    expect(ratio.cells[1]).toHaveTextContent("10.0%");
    expect(ratio.cells[2]).toHaveTextContent("-10.0%");
    expect(stats.monthlyAvgExpenses).toBe(0);
    expect(stats.reserve).toBe(100);
  });

  it("shows the full-year savings rate in the full-year Total column", () => {
    const data = {
      type: "static",
      groups: [
        {
          id: "group-income-savings",
          name: "Income",
          type: "income",
          categories: [
            {
              id: "category-salary-savings",
              name: "Salary",
              items: [{ id: "item-salary-savings", name: "Salary" }],
            },
          ],
        },
        {
          id: "group-expenses-savings",
          name: "Expenses",
          type: "expense",
          categories: [
            {
              id: "category-spending-savings",
              name: "Spending",
              items: [{ id: "item-spending-savings", name: "Spending" }],
            },
          ],
        },
      ],
      values: {
        Salary: [100, 100, ...new Array(10).fill(0)],
        Spending: [-50, -100, ...new Array(10).fill(0)],
      },
      valueItemIds: {
        Salary: "item-salary-savings",
        Spending: "item-spending-savings",
      },
    };
    const stats = computeBudgetYearStats(data, {}, "EUR", {}, 2026, new Date("2026-01-31"));
    const { getByRole } = render(
      <BudgetYearlyTable
        config={budgetConfig()}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );

    expect(stats.savingsRate).toBe(0.5);
    expect(stats.annualSavingsRate).toBe(0.25);
    const savings = getByRole("rowheader", { name: "Savings Rate" }).closest("tr");
    expect(savings.cells[15]).toHaveTextContent("25.0%");
  });

  it("rejects numeric prefixes instead of partially committing static values", () => {
    const data = {
      ...yearlyData(),
      type: "static",
      values: { Salary: [100, ...new Array(11).fill(0)], Coffee: [-8, ...new Array(11).fill(0)] },
      valueItemIds: { Salary: "item-salary", Coffee: "item-coffee" },
    };
    delete data.months;
    const config = budgetConfig(data);
    const stats = computeBudgetYearStats(data, {}, "EUR", {}, 2026, new Date("2026-12-31"));
    const { getByRole } = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );

    fireEvent.click(getByRole("button", { name: "Edit Coffee, January" }));
    const input = getByRole("textbox", { name: "Edit Coffee, January" });
    fireEvent.change(input, { target: { value: "12abc" } });
    fireEvent.blur(input);

    expect(config.updateStaticValue).not.toHaveBeenCalled();
  });

  it("does not restamp an unchanged static value on blur", () => {
    const data = {
      ...yearlyData(),
      type: "static",
      values: { Salary: [100, ...new Array(11).fill(0)], Coffee: [-8, ...new Array(11).fill(0)] },
      valueItemIds: { Salary: "item-salary", Coffee: "item-coffee" },
    };
    delete data.months;
    const config = budgetConfig(data);
    const stats = computeBudgetYearStats(data, {}, "EUR", {}, 2026, new Date("2026-12-31"));
    const { getByRole } = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );

    fireEvent.click(getByRole("button", { name: "Edit Coffee, January" }));
    fireEvent.blur(getByRole("textbox", { name: "Edit Coffee, January" }));
    expect(config.updateStaticValue).not.toHaveBeenCalled();
  });

  it("preserves intentional clearing of an existing static value", () => {
    const data = {
      ...yearlyData(),
      type: "static",
      values: { Salary: [100, ...new Array(11).fill(0)], Coffee: [-8, ...new Array(11).fill(0)] },
      valueItemIds: { Salary: "item-salary", Coffee: "item-coffee" },
    };
    delete data.months;
    const config = budgetConfig(data);
    const stats = computeBudgetYearStats(data, {}, "EUR", {}, 2026, new Date("2026-12-31"));
    const { getByRole } = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );

    fireEvent.click(getByRole("button", { name: "Edit Coffee, January" }));
    const editor = getByRole("textbox", { name: "Edit Coffee, January" });
    fireEvent.change(editor, { target: { value: "" } });
    expect(editor).toHaveValue("");
    fireEvent.blur(editor);
    expect(config.updateStaticValue).toHaveBeenCalledWith(2026, "item-coffee", 0, 0);
  });

  it("keeps a static edit bound to the locale active when editing began", async () => {
    localStorage.setItem("meridian:lang", JSON.stringify("pt-BR"));
    const data = {
      ...yearlyData(),
      type: "static",
      values: { Salary: [100, ...new Array(11).fill(0)], Coffee: [-8, ...new Array(11).fill(0)] },
      valueItemIds: { Salary: "item-salary", Coffee: "item-coffee" },
    };
    delete data.months;
    const config = budgetConfig(data);
    const stats = computeBudgetYearStats(data, {}, "EUR", {}, 2026, new Date("2026-12-31"));
    const rendered = render(
      <I18nProvider>
        <BudgetYearlyTable
          config={config}
          year={2026}
          yearData={data}
          stats={stats}
          onMonthClick={vi.fn()}
        />
      </I18nProvider>
    );

    fireEvent.click(rendered.getByRole("button", { name: "Editar Coffee, Janeiro" }));
    const editor = rendered.getByRole("textbox", { name: "Editar Coffee, Janeiro" });
    fireEvent.change(editor, { target: { value: "1.234" } });
    act(() => {
      window.dispatchEvent(
        new window.StorageEvent("storage", {
          key: "meridian:lang",
          newValue: JSON.stringify("en"),
        })
      );
    });
    await waitFor(() =>
      expect(rendered.getByRole("textbox", { name: "Edit Coffee, January" })).toBe(editor)
    );
    fireEvent.blur(editor);

    expect(config.updateStaticValue).toHaveBeenCalledWith(2026, "item-coffee", 0, -1234);
  });

  it.each(
    ["__proto__", "constructor"].flatMap((id) =>
      ["group", "category"].map((kind) => ({ id, kind }))
    )
  )("collapses prototype-named $kind IDs on the first click: $id", ({ id, kind }) => {
    const data = yearlyData();
    data.groups[0].categories[0].name = "Work";
    if (kind === "group") data.groups[0].id = id;
    else data.groups[0].categories[0].id = id;
    const name = kind === "group" ? "Income" : "Work";
    const rendered = render(
      <BudgetYearlyTable config={budgetConfig()} year={2026} yearData={data} />
    );
    fireEvent.click(rendered.getByRole("button", { name: `Collapse ${name}`, exact: true }));
    expect(
      rendered.getByRole("button", { name: `Expand ${name}`, exact: true })
    ).toBeInTheDocument();
    fireEvent.click(rendered.getByRole("button", { name: `Expand ${name}`, exact: true }));
    expect(
      rendered.getByRole("button", { name: `Collapse ${name}`, exact: true })
    ).toBeInTheDocument();
  });

  it("keeps collapsed state attached to stable nodes after reorder", () => {
    const data = yearlyData();
    const config = budgetConfig(data);
    const stats = computeBudgetYearStats(data, {}, "EUR", {});
    const rendered = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );
    fireEvent.click(rendered.getByRole("button", { name: "Collapse Income" }));

    const reordered = { ...data, groups: [...data.groups].reverse() };
    config.cfg.years = { 2026: reordered };
    rendered.rerender(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={reordered}
        stats={computeBudgetYearStats(reordered, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );

    expect(rendered.getByRole("button", { name: "Expand Income" })).toBeInTheDocument();
    expect(rendered.getByRole("button", { name: "Collapse Expenses" })).toBeInTheDocument();
  });

  it("keeps a pending group deletion attached to its stable node after reorder", () => {
    const data = yearlyData();
    const config = budgetConfig(data);
    const rendered = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={computeBudgetYearStats(data, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );

    const incomeRow = rendered.getByRole("button", { name: "Income" }).closest("tr");
    fireEvent.click(within(incomeRow).getByRole("button", { name: "Delete Income" }));

    const reordered = { ...data, groups: [...data.groups].reverse() };
    config.cfg.years = { 2026: reordered };
    rendered.rerender(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={reordered}
        stats={computeBudgetYearStats(reordered, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );

    fireEvent.click(rendered.getByRole("button", { name: "Delete", exact: true }));
    expect(config.libraryDeletePlacement).toHaveBeenCalledWith(2026, "group", "group-income", {
      expectedImpact: expect.any(String),
      expectedYearIncarnation: "legacy",
    });
  });

  it("keeps pending rename and static-value edits attached to stable item IDs", () => {
    const data = {
      ...yearlyData(),
      type: "static",
      values: { Salary: [100, ...new Array(11).fill(0)], Coffee: [-8, ...new Array(11).fill(0)] },
      valueItemIds: { Salary: "item-salary", Coffee: "item-coffee" },
    };
    delete data.months;
    const config = budgetConfig(data);
    const rendered = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={computeBudgetYearStats(data, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );

    fireEvent.click(rendered.getByRole("button", { name: "Coffee" }));
    fireEvent.change(rendered.getByRole("textbox", { name: "Rename Coffee" }), {
      target: { value: "Cafe" },
    });
    const reordered = { ...data, groups: [...data.groups].reverse() };
    config.cfg.years = { 2026: reordered };
    rendered.rerender(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={reordered}
        stats={computeBudgetYearStats(reordered, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );
    fireEvent.keyDown(rendered.getByRole("textbox", { name: "Rename Coffee" }), { key: "Enter" });
    expect(config.renameItem).toHaveBeenCalledWith(2026, "item-coffee", "Cafe", "Coffee");

    fireEvent.click(rendered.getByRole("button", { name: "Edit Coffee, January" }));
    fireEvent.change(rendered.getByRole("textbox", { name: "Edit Coffee, January" }), {
      target: { value: "12" },
    });
    const restored = { ...data, groups: [...data.groups] };
    rendered.rerender(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={restored}
        stats={computeBudgetYearStats(restored, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );
    fireEvent.blur(rendered.getByRole("textbox", { name: "Edit Coffee, January" }));
    expect(config.updateStaticValue).toHaveBeenCalledWith(2026, "item-coffee", 0, -12);
  });

  it("keeps pending child creation attached to the original parent after reorder", () => {
    const data = yearlyData();
    const config = budgetConfig(data);
    const rendered = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={computeBudgetYearStats(data, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );

    fireEvent.click(rendered.getByRole("button", { name: "+ Category" }));
    fireEvent.click(rendered.getByRole("button", { name: "Create custom", exact: true }));
    fireEvent.change(rendered.getByRole("combobox", { name: "Add to" }), {
      target: { value: "group-expenses" },
    });
    fireEvent.change(rendered.getByRole("textbox", { name: "Custom name" }), {
      target: { value: "Utilities" },
    });
    const reordered = { ...data, groups: [...data.groups].reverse() };
    config.cfg.years = { 2026: reordered };
    rendered.rerender(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={reordered}
        stats={computeBudgetYearStats(reordered, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );
    fireEvent.click(rendered.getByRole("button", { name: "Add", exact: true }));
    expect(config.libraryAddPlacement).toHaveBeenCalledWith(
      2026,
      { kind: "category", parentId: "group-expenses", customName: "Utilities" },
      { expectedYearIncarnation: "legacy" }
    );
  });

  it("cancels and announces a pending intent when its stable target disappears", () => {
    const data = yearlyData();
    const config = budgetConfig(data);
    const rendered = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={computeBudgetYearStats(data, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );
    const incomeRow = rendered.getByRole("button", { name: "Income" }).closest("tr");
    fireEvent.click(within(incomeRow).getByRole("button", { name: "Delete Income" }));

    const remotelyDeleted = { ...data, groups: data.groups.slice(1) };
    config.cfg.years = { 2026: remotelyDeleted };
    rendered.rerender(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={remotelyDeleted}
        stats={computeBudgetYearStats(remotelyDeleted, {}, "EUR", {})}
        onMonthClick={vi.fn()}
      />
    );

    expect(rendered.getByRole("status")).toHaveTextContent(
      "A pending Budget action was canceled because its target changed elsewhere."
    );
    expect(rendered.getByRole("button", { name: "+ Group" })).toHaveFocus();
    expect(config.libraryDeletePlacement).not.toHaveBeenCalled();
  });

  it("colors the full-year Balance Total from the displayed full-year sign", () => {
    const data = yearlyData();
    data.months = {
      1: { transactions: [], manualEntries: { Salary: 100, Coffee: -200 } },
      2: { transactions: [], manualEntries: { Salary: 600, Coffee: -100 } },
    };
    const stats = computeBudgetYearStats(data, {}, "EUR", {}, 2026, new Date("2026-01-31"));
    const { getByRole } = render(
      <BudgetYearlyTable
        config={budgetConfig()}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );

    expect(stats.ytdSaldo).toBe(-100);
    const balance = getByRole("rowheader", { name: "Balance" }).closest("tr");
    expect(balance.cells[15]).toHaveTextContent("400");
    expect(balance.cells[15]).toHaveStyle({ color: C.accent3 });
  });

  it("authors structure tags through stable node-specific controls", () => {
    const data = yearlyData();
    const config = budgetConfig(data);
    const stats = computeBudgetYearStats(data, {}, "EUR", {});
    const { getByLabelText } = render(
      <BudgetYearlyTable
        config={config}
        year={2026}
        yearData={data}
        stats={stats}
        onMonthClick={vi.fn()}
      />
    );

    fireEvent.click(getByLabelText("Edit structure tags for Expenses"));
    fireEvent.change(getByLabelText("Add tag to Expenses"), {
      target: { value: "Essential" },
    });

    expect(config.setGroupTags).toHaveBeenCalledWith(2026, "group-expenses", ["Essential"]);
  });

  it.each([
    ["group", "Delete Income", "button", "+ Group"],
    ["category", "Delete Salary", "button", "+ Category"],
    ["item", "Delete Bonus", "button", "+ Item"],
  ])(
    "keeps %s deletion inside the inline confirmation focus cycle",
    (_type, deleteName, fallbackRole, fallbackName) => {
      const data = yearlyData();
      if (_type !== "group") {
        data.groups[0].categories[0].items.push({ id: "item-bonus", name: "Bonus" });
      }
      const config = budgetConfig(data);
      const stats = computeBudgetYearStats(data, {}, "EUR", {});
      const rendered = render(
        <BudgetYearlyTable
          config={config}
          year={2026}
          yearData={data}
          stats={stats}
          onMonthClick={vi.fn()}
        />
      );
      const trigger = rendered.getAllByRole("button", { name: deleteName })[0];

      trigger.focus();
      fireEvent.click(trigger);
      const cancel = rendered.getByRole("button", { name: "Cancel", exact: true });
      expect(cancel).toHaveFocus();

      fireEvent.click(cancel);
      expect(trigger).toHaveFocus();

      fireEvent.click(trigger);
      fireEvent.keyDown(document, { key: "Escape" });
      expect(trigger).toHaveFocus();

      fireEvent.click(trigger);
      fireEvent.click(rendered.getByRole("button", { name: "Delete", exact: true }));
      expect(rendered.getByRole(fallbackRole, { name: fallbackName })).toHaveFocus();
      expect(document.body).not.toHaveFocus();
    }
  );
});
