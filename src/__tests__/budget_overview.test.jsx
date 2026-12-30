import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import BudgetOverview from "../features/budget/BudgetOverview";
import { applyLang } from "../i18n";
import { validateBudgetConfig } from "../features/budget/schema";

function config() {
  const groups = [
    { name: "Work", type: "income", categories: [{ name: "Income", items: [{ name: "Salary" }] }] },
    { name: "Home", type: "expense", categories: [{ name: "Costs", items: [{ name: "Rent" }] }] },
  ];
  const year = () => ({
    type: "dynamic",
    groups,
    months: { 1: { transactions: [], manualEntries: { Salary: 1000 } } },
  });
  const cfg = {
    baseCurrency: "EUR",
    decimals: 2,
    availableTags: [],
    tagHealthWarnings: [],
    imports: { appliedHashes: [] },
    importRules: [],
    yearTombstones: {},
    fxRates: {},
    fxRatesByDate: {},
    years: { 2024: year(), 2025: year() },
  };
  expect(validateBudgetConfig(cfg)).toEqual([]);
  return cfg;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  applyLang("en");
});

describe("Overview audit regressions", () => {
  it("keeps chart filtering separate from the exact all-years figures", () => {
    const cfg = config();
    render(<BudgetOverview cfg={cfg} selectedYear={2025} />);
    const report = screen.getAllByRole("table")[0];
    const original = report.textContent;
    fireEvent.click(screen.getByRole("button", { name: "Chart All selected (2)" }));
    fireEvent.click(
      within(screen.getByRole("group", { name: "Chart" })).getByRole("checkbox", { name: "Income" })
    );
    expect(report.textContent).toBe(original);
    expect(screen.getByRole("img", { name: "Net spending by year · Total" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("group", { name: "Chart" })).getByRole("checkbox", {
        name: "Net spending",
      })
    ).toBeDisabled();
    fireEvent.click(
      within(screen.getByRole("group", { name: "Chart" })).getByRole("checkbox", { name: "Income" })
    );
    fireEvent.click(
      within(screen.getByRole("group", { name: "Chart" })).getByRole("checkbox", {
        name: "Net spending",
      })
    );
    expect(screen.getByRole("img", { name: "Income by year · Total" })).toBeInTheDocument();
    expect(report.textContent).toBe(original);
  });

  it("puts chart checkboxes inside a multi-select dropdown with select-all and keyboard dismissal", () => {
    const cfg = config();
    const before = JSON.stringify(cfg);
    render(<BudgetOverview cfg={cfg} selectedYear={2025} />);
    const trigger = screen.getByRole("button", { name: "Chart All selected (2)" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("group", { name: "Chart" })).not.toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const choices = within(screen.getByRole("group", { name: "Chart" }));
    expect(choices.getByRole("checkbox", { name: "Income" })).toHaveFocus();
    expect(choices.getByRole("checkbox", { name: "Select all" })).toBeChecked();
    fireEvent.click(choices.getByRole("checkbox", { name: "Income" }));
    expect(trigger).toHaveAccessibleName("Chart Net spending");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(choices.getByRole("checkbox", { name: "Select all" })).toBePartiallyChecked();
    fireEvent.click(choices.getByRole("checkbox", { name: "Select all" }));
    expect(choices.getByRole("checkbox", { name: "Income" })).toHaveFocus();
    expect(trigger).toHaveAccessibleName("Chart All selected (2)");
    expect(choices.getByRole("checkbox", { name: "Income" })).toBeChecked();
    expect(choices.getByRole("checkbox", { name: "Net spending" })).toBeChecked();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("group", { name: "Chart" })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByRole("heading", { name: "All years", exact: true }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    fireEvent.blur(trigger, { relatedTarget: screen.getByRole("combobox", { name: "Measure" }) });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(JSON.stringify(cfg)).toBe(before);
  });

  it("chooses summary, classification, group and category columns without authoring Budget", () => {
    const cfg = config();
    cfg.years[2025].months[1].manualEntries.Rent = -300;
    const before = JSON.stringify(cfg);
    render(<BudgetOverview cfg={cfg} selectedYear={2025} />);
    const trigger = screen.getByRole("button", { name: "Columns (4)" });
    const picker = trigger.closest(".budget-overview-column-picker");
    fireEvent.click(trigger);
    const table = screen.getAllByRole("table")[0];
    fireEvent.click(within(picker).getByRole("checkbox", { name: "Other spending", hidden: true }));
    fireEvent.click(
      within(picker).getByRole("checkbox", { name: "Home › Costs · Other spending", hidden: true })
    );
    expect(
      within(table).getByRole("columnheader", { name: "Net spending · Total" })
    ).toBeInTheDocument();
    expect(
      within(table).getByRole("columnheader", { name: "Home › Costs · Other spending · Total" })
    ).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /2025/ })).toHaveTextContent(
      "100.0% · Annual share"
    );
    fireEvent.click(within(picker).getByRole("checkbox", { name: "Balance", hidden: true }));
    expect(
      within(table).queryByRole("columnheader", { name: "Balance · Total" })
    ).not.toBeInTheDocument();
    fireEvent.click(within(picker).getByRole("button", { name: "Reset columns", hidden: true }));
    expect(
      within(table).getByRole("columnheader", { name: "Balance · Total" })
    ).toBeInTheDocument();
    expect(
      within(table).queryByRole("columnheader", { name: "Other spending · Total" })
    ).not.toBeInTheDocument();
    expect(JSON.stringify(cfg)).toBe(before);
  });

  it("retains one column and recovers when a selected category disappears from the model", () => {
    const cfg = config();
    const { rerender } = render(<BudgetOverview cfg={cfg} selectedYear={2025} />);
    const trigger = screen.getByRole("button", { name: "Columns (4)" });
    const picker = trigger.closest(".budget-overview-column-picker");
    fireEvent.click(trigger);
    const category = within(picker).getByRole("checkbox", {
      name: "Home › Costs · Other spending",
      hidden: true,
    });
    fireEvent.click(category);
    for (const name of ["Income", "Net spending", "Balance", "Annual savings rate"]) {
      fireEvent.click(within(picker).getByRole("checkbox", { name, hidden: true }));
    }
    expect(category).toBeDisabled();
    const next = {
      ...cfg,
      years: Object.fromEntries(
        Object.entries(cfg.years).map(([key, year]) => [
          key,
          { ...year, groups: year.groups.filter((group) => group.type === "income") },
        ])
      ),
    };
    rerender(<BudgetOverview cfg={next} selectedYear={2025} />);
    expect(screen.getByText("Columns (4)")).toBeInTheDocument();
    expect(
      within(screen.getAllByRole("table")[0]).getByRole("columnheader", {
        name: "Net spending · Total",
      })
    ).toBeInTheDocument();
  });

  it("keeps the multi-select dropdown open for choices and dismisses without changing them", () => {
    const cfg = config();
    const before = JSON.stringify(cfg);
    render(<BudgetOverview cfg={cfg} selectedYear={2025} />);
    const trigger = screen.getByRole("button", { name: "Columns (4)" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    const search = screen.getByRole("searchbox", { name: "Find a column" });
    expect(search).toHaveFocus();
    fireEvent.click(screen.getByRole("checkbox", { name: "Other spending", exact: true }));
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.getByRole("checkbox", { name: "Other spending", exact: true })).toBeChecked();
    fireEvent.pointerDown(screen.getByRole("heading", { name: "All years", exact: true }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(JSON.stringify(cfg)).toBe(before);
  });

  it("visualizes signed category contributions without clamping refunds or shares", () => {
    const cfg = config();
    cfg.years[2025].groups = [
      ...cfg.years[2025].groups,
      {
        name: "Refunds",
        type: "expense",
        categories: [{ name: "Returns", items: [{ name: "Refund" }] }],
      },
    ];
    cfg.years[2025].months[1].manualEntries = { Salary: 1000, Rent: -300, Refund: 100 };
    const before = JSON.stringify(cfg);
    render(<BudgetOverview cfg={cfg} selectedYear={2025} />);
    const breakdown = screen.getByRole("region", { name: "Categories · Net spending" });
    expect(breakdown).toHaveTextContent("300.00 EUR");
    expect(breakdown).toHaveTextContent("150.0%");
    expect(breakdown).toHaveTextContent("-100.00 EUR");
    expect(breakdown).toHaveTextContent("-50.0%");
    expect(breakdown.querySelector('[data-direction="negative"]')).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Measure" }), {
      target: { value: "median" },
    });
    expect(breakdown).not.toHaveTextContent("%");
    expect(screen.getByText(/these summaries need not add up/)).toBeInTheDocument();
    expect(JSON.stringify(cfg)).toBe(before);
  });

  it("revalues the same config at the shared real instant when provisional FX matures", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-12-31T10:00:00Z"));
    const cfg = config();
    cfg.years = { 2026: cfg.years[2025] };
    cfg.years[2026].months[1].transactions = [
      { id: "foreign", date: "2026-01-01", amount: -100, currency: "USD", tag: "Rent" },
    ];
    cfg.fxRatesByDate = {
      "USD/EUR": {
        "2026-01-01": {
          rate: 0.9,
          date: "2025-12-31",
          fetchedAt: "2025-12-31T09:00:00Z",
          provisional: true,
        },
      },
    };
    const { rerender } = render(
      <BudgetOverview
        cfg={cfg}
        selectedYear={2026}
        valuationTime={Date.parse("2025-12-31T23:59:59Z")}
      />
    );
    expect(screen.getAllByText("910.00 EUR").length).toBeGreaterThan(0);
    rerender(
      <BudgetOverview
        cfg={cfg}
        selectedYear={2026}
        valuationTime={Date.parse("2026-01-01T00:30:00Z")}
      />
    );
    expect(screen.queryByText("910.00 EUR")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading dated exchange rates");
  });

  it("discloses nonselected exclusions per year and in aggregate without changing classified totals", () => {
    const cfg = config();
    cfg.years[2024].months[1].transactions = [
      { id: "excluded", date: "2024-01-01", amount: -900, currency: "EUR", tag: null },
    ];
    render(<BudgetOverview cfg={cfg} selectedYear={2025} />);
    const report = screen.getAllByRole("table")[0];
    expect(within(report).getByRole("row", { name: /2024/ })).toHaveTextContent(
      "Excluded / uncategorized: 1"
    );
    expect(screen.getByTestId("overview-exclusions")).toHaveTextContent("-900.00 EUR");
    expect(report.querySelector("tfoot")).toHaveTextContent("2,000.00 EUR");
  });

  it("shows all-years failure and retry for a nonselected year, then pending without a false alert", () => {
    const cfg = config();
    cfg.years[2024].months[1].transactions = [
      { id: "foreign", date: "2024-01-01", amount: -100, currency: "USD", tag: "Rent" },
    ];
    const retry = vi.fn();
    const { rerender } = render(
      <BudgetOverview
        cfg={cfg}
        selectedYear={2025}
        retryMissingFxRates={retry}
        fxFetchFailures={{ "USD/EUR|2024-01-01": { attempts: 3 } }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("2024");
    fireEvent.click(screen.getByRole("button", { name: "Retry FX" }));
    expect(retry).toHaveBeenCalledOnce();
    rerender(
      <BudgetOverview
        cfg={cfg}
        selectedYear={2025}
        retryMissingFxRates={retry}
        fxFetchFailures={{}}
      />
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("2024");
  });
});
