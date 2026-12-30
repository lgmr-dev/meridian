import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import BudgetContent from "../features/budget/BudgetContent";
import { computeBudgetYearStats } from "../features/budget/useBudgetConfig";

vi.mock("recharts", () => ({
  PieChart: ({ children }) => <div>{children}</div>,
  Pie: ({ children }) => <div>{children}</div>,
  Cell: () => null,
  ResponsiveContainer: ({ children }) => <div>{children}</div>,
  Tooltip: () => null,
}));

function baseConfig() {
  return {
    cfg: {
      decimals: 0,
      fxRates: { "BRL/EUR": 0.165 },
      availableTags: [],
      years: {
        2025: { type: "static", groups: [], values: {} },
        2026: { type: "dynamic", groups: [], months: {} },
      },
    },
    isDirty: false,
    saveDraft: vi.fn(),
    resetDraft: vi.fn(),
    sortedYears: [2025, 2026],
    addYear: vi.fn(),
    deleteYear: vi.fn(),
    getYearStats: vi.fn(() => null),
  };
}

describe("BudgetContent year and view validation", () => {
  it("uses the canonical single-row label in the tag chart without discarding its source label", () => {
    const item = {
      id: "meal",
      name: "Historical meal alias",
      tags: ["Essentials"],
      catalogId: "food.eating_out",
      catalogLabelMode: "default",
      localizedNames: { en: "Canteen meals", "pt-BR": "Refeições na cantina" },
    };
    const category = {
      id: "dining",
      name: "Eating out",
      catalogId: "food.eating_out",
      catalogLabelMode: "default",
      items: [item],
    };
    const year = {
      type: "static",
      groups: [
        {
          id: "expenses",
          name: "Expenses",
          type: "expense",
          categories: [
            category,
            {
              id: "food",
              name: "Groceries",
              items: [{ id: "groceries", name: "Groceries", tags: ["Essentials"] }],
            },
          ],
        },
      ],
      values: { [item.name]: [-20, ...Array(11).fill(0)], Groceries: [-40, ...Array(11).fill(0)] },
      valueItemIds: { [item.name]: item.id, Groceries: "groceries" },
    };
    const config = baseConfig();
    config.cfg = {
      ...config.cfg,
      baseCurrency: "EUR",
      fxRatesByDate: {},
      availableTags: ["Essentials"],
      years: { 2026: year },
    };
    config.getYearStats = () =>
      computeBudgetYearStats(year, {}, "EUR", {}, 2026, new Date("2026-12-31"));
    const before = globalThis.structuredClone(config.cfg);
    render(
      <BudgetContent
        config={config}
        selectedYear={2026}
        setSelectedYear={vi.fn()}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );
    expect(
      screen.getByRole("img", { name: /Essentials breakdown:.*Eating out/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Canteen meals/ })).toBeNull();
    expect(config.cfg).toEqual(before);
  });

  it("falls back to the latest sorted year when the stored selected year no longer exists", async () => {
    const setSelectedYear = vi.fn();

    render(
      <BudgetContent
        config={baseConfig()}
        selectedYear={2024}
        setSelectedYear={setSelectedYear}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(setSelectedYear).toHaveBeenCalledWith(2026);
    });
  });

  it("renders a static year as yearly without overwriting the stored monthly view", () => {
    const setView = vi.fn();

    render(
      <BudgetContent
        config={baseConfig()}
        selectedYear={2025}
        setSelectedYear={vi.fn()}
        view="monthly"
        setView={setView}
        selectedMonth={3}
        setSelectedMonth={vi.fn()}
      />
    );

    expect(setView).not.toHaveBeenCalled();
  });

  it("names year navigation and publishes a textual chart alternative", () => {
    const year = {
      type: "static",
      groups: [
        {
          id: "group-needs",
          name: "Needs",
          type: "expense",
          tags: ["Essentials"],
          categories: [
            {
              id: "category-housing",
              name: "Housing",
              items: [{ id: "item-rent", name: "Rent" }],
            },
          ],
        },
        {
          id: "group-wants",
          name: "Wants",
          type: "discretionary",
          tags: ["Essentials"],
          categories: [
            {
              id: "category-leisure",
              name: "Leisure",
              items: [{ id: "item-dining", name: "Dining" }],
            },
          ],
        },
      ],
      values: {
        Rent: [-1000, ...new Array(11).fill(0)],
        Dining: [-100, ...new Array(11).fill(0)],
      },
      valueItemIds: { Rent: "item-rent", Dining: "item-dining" },
    };
    const config = baseConfig();
    config.cfg = {
      ...config.cfg,
      baseCurrency: "EUR",
      fxRatesByDate: {},
      tagHealthWarnings: [],
      availableTags: ["Essentials"],
      years: { ...config.cfg.years, 2026: year },
    };
    config.getYearStats = () =>
      computeBudgetYearStats(year, config.cfg.fxRates, "EUR", {}, 2026, new Date("2026-12-31"));
    config.getYearFxIssues = () => [];

    render(
      <BudgetContent
        config={config}
        selectedYear={2026}
        setSelectedYear={vi.fn()}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "Previous year" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next year" })).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /Essentials breakdown:.*Needs.*Wants/ })
    ).toBeInTheDocument();
  });

  it("disables Add year at the four-digit upper boundary", () => {
    const config = baseConfig();
    config.cfg.years = { 9999: { type: "dynamic", groups: [], months: {} } };
    config.sortedYears = [9999];

    render(
      <BudgetContent
        config={config}
        selectedYear={9999}
        setSelectedYear={vi.fn()}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    const add = screen.getByRole("button", { name: "+ New Year" });
    expect(add).toBeDisabled();
    fireEvent.click(add);
    expect(config.addYear).not.toHaveBeenCalled();
  });

  it("shows a save blocker even when its path belongs to another year", () => {
    const config = baseConfig();
    config.isDirty = true;
    config.saveBlocker = { kind: "validation", path: "years.2025.groups.0.type" };

    render(
      <BudgetContent
        config={config}
        selectedYear={2026}
        setSelectedYear={vi.fn()}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/years\.2025\.groups\.0\.type/);
  });

  it("names historical group repairs without navigating away or resetting the imported draft", () => {
    const config = baseConfig();
    config.isDirty = true;
    config.cfg.years[2025].groups = [
      { id: "old", name: "Archived expenses", type: "unknown", categories: [] },
    ];
    config.validationIssues = [
      { code: "group_type", path: "years.2025.groups.0.type", repairable: true },
    ];
    config.saveBlocker = { kind: "validation", path: "years.2025.groups.0.type" };
    const navigate = vi.fn();
    render(
      <BudgetContent
        config={config}
        selectedYear={2026}
        setSelectedYear={navigate}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your imported transactions and other changes remain in this draft"
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("years.2025");
    fireEvent.click(screen.getByRole("button", { name: "Review group types" }));
    expect(
      screen.getByRole("combobox", { name: "Group type: 2025 — Archived expenses" })
    ).toHaveValue("");
    expect(navigate).not.toHaveBeenCalled();
    expect(config.resetDraft).not.toHaveBeenCalled();
    expect(config.saveDraft).not.toHaveBeenCalled();
  });

  it("moves focus into delete-year confirmation and restores it on Escape", () => {
    const config = baseConfig();
    render(
      <BudgetContent
        config={config}
        selectedYear={2026}
        setSelectedYear={vi.fn()}
        view="yearly"
        setView={vi.fn()}
        selectedMonth={1}
        setSelectedMonth={vi.fn()}
      />
    );

    const trigger = screen.getByRole("button", { name: "Delete Year" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "No" })).toHaveFocus();

    fireEvent.keyDown(screen.getByText("Delete 2026?"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Delete Year" })).toHaveFocus();
    expect(config.deleteYear).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete Year" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(config.deleteYear).toHaveBeenCalledWith(2026, {
      expectedYearIncarnation: "legacy",
      preserveLastYear: true,
    });
    expect(screen.getByRole("button", { name: "+ New Year" })).toHaveFocus();
  });

  it("cancels a pending delete when the selected year is remotely recreated", () => {
    const config = baseConfig();
    config.cfg.years[2026] = {
      type: "dynamic",
      incarnationId: "incarnation-old",
      incarnationCreatedAt: "2026-08-30T10:00:00.000Z",
      groups: [],
      months: {},
    };
    const props = {
      config,
      selectedYear: 2026,
      setSelectedYear: vi.fn(),
      view: "yearly",
      setView: vi.fn(),
      selectedMonth: 1,
      setSelectedMonth: vi.fn(),
    };
    const rendered = render(<BudgetContent {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete Year" }));
    expect(screen.getByText("Delete 2026?")).toBeInTheDocument();

    config.cfg = {
      ...config.cfg,
      years: {
        ...config.cfg.years,
        2026: {
          type: "dynamic",
          incarnationId: "incarnation-new",
          incarnationCreatedAt: "2026-08-30T11:00:00.000Z",
          groups: [],
          months: {},
        },
      },
    };
    rendered.rerender(<BudgetContent {...props} />);

    expect(screen.queryByText("Delete 2026?")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "A pending Budget action was canceled because its target changed elsewhere."
    );
    expect(config.deleteYear).not.toHaveBeenCalled();
  });
});
