import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import BudgetTab from "../features/budget/BudgetTab";
import { BudgetTestProvider, installBudgetTestBackend } from "./helpers/budgetCanonical";

vi.mock("../components/ui/ResizableSidebar", () => ({
  default: ({ children }) => <aside>{children}</aside>,
}));

vi.mock("../features/budget/BudgetSidebar", () => ({
  default: () => <div data-testid="budget-sidebar" />,
}));

vi.mock("../features/budget/BudgetContent", () => ({
  default: ({ selectedYear, setSelectedYear, view, setView, selectedMonth, setSelectedMonth }) => (
    <div>
      <div data-testid="selected-year">{String(selectedYear)}</div>
      <div data-testid="view">{view}</div>
      <div data-testid="selected-month">{String(selectedMonth)}</div>
      <button onClick={() => setSelectedYear(2026)}>set year</button>
      <button onClick={() => setView("monthly")}>set monthly</button>
      <button onClick={() => setView("yearly")}>set yearly</button>
      <button onClick={() => setSelectedMonth(7)}>set month</button>
    </div>
  ),
}));

function installLocalStorage() {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

function budgetCfg() {
  return {
    baseCurrency: "EUR",
    fxRates: { "BRL/EUR": 0.165 },
    decimals: 0,
    availableTags: [],
    imports: { appliedHashes: [] },
    yearTombstones: {},
    years: {
      2026: { type: "dynamic", groups: [], months: {} },
    },
  };
}

beforeEach(() => {
  installLocalStorage();
  installBudgetTestBackend(budgetCfg());
});

describe("Budget layout persistence", () => {
  it("restores and persists the device-local selected year", async () => {
    localStorage.setItem("meridian:budget:layout:selectedYear", JSON.stringify(2025));

    render(<BudgetTab />, { wrapper: BudgetTestProvider });

    expect(await screen.findByTestId("selected-year")).toHaveTextContent("2025");
    fireEvent.click(screen.getByRole("button", { name: "set year" }));

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem("meridian:budget:layout:selectedYear"))).toBe(2026);
    });
  });

  it("restores and persists the view toggle together with the selected month", async () => {
    localStorage.setItem("meridian:budget:layout:view", JSON.stringify("monthly"));
    localStorage.setItem("meridian:budget:layout:selectedMonth", JSON.stringify(3));

    render(<BudgetTab />, { wrapper: BudgetTestProvider });

    expect(await screen.findByTestId("view")).toHaveTextContent("monthly");
    expect(screen.getByTestId("selected-month")).toHaveTextContent("3");

    fireEvent.click(screen.getByRole("button", { name: "set yearly" }));
    fireEvent.click(screen.getByRole("button", { name: "set month" }));

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem("meridian:budget:layout:view"))).toBe("yearly");
      expect(JSON.parse(localStorage.getItem("meridian:budget:layout:selectedMonth"))).toBe(7);
    });
  });
});
