import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import BudgetTab from "../features/budget/BudgetTab";
import { BudgetTestProvider, installBudgetTestBackend } from "./helpers/budgetCanonical";

vi.mock("../components/ui/ResizableSidebar", () => ({
  default: ({ children }) => <aside>{children}</aside>,
}));
vi.mock("../features/budget/BudgetSidebar", () => ({
  default: () => <div data-testid="budget-sidebar" />,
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

function budgetConfig() {
  return {
    schemaVersion: 2,
    baseCurrency: "EUR",
    fxRates: {},
    fxRatesByDate: {},
    decimals: 0,
    availableTags: [],
    tagHealthWarnings: [],
    imports: { appliedHashes: [] },
    importRules: [],
    yearTombstones: {},
    years: {
      2026: {
        type: "dynamic",
        groups: [
          {
            id: "group-1",
            name: "Income",
            type: "income",
            order: 0,
            updatedAt: "2026-08-09T00:00:00.000Z",
            categories: [
              {
                id: "category-1",
                name: "Salary",
                order: 0,
                updatedAt: "2026-08-09T00:00:00.000Z",
                items: [
                  {
                    id: "item-1",
                    name: "Base salary",
                    order: 0,
                    updatedAt: "2026-08-09T00:00:00.000Z",
                  },
                ],
              },
            ],
          },
        ],
        months: {},
        schemaTombstones: {},
      },
    },
  };
}

beforeEach(() => {
  installLocalStorage();
  installBudgetTestBackend(budgetConfig());
  localStorage.setItem("meridian:budget:layout:selectedYear", JSON.stringify(2026));
  localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function createDraft(button) {
  fireEvent.click(await screen.findByRole("button", { name: button }));
  fireEvent.click(screen.getByRole("button", { name: "Create custom", exact: true }));
  return screen.getByRole("textbox", { name: "Custom name" });
}

const mount = () => render(<BudgetTab />, { wrapper: BudgetTestProvider });

describe("Budget structure creation", () => {
  it("keeps a new group local until a valid name commits and cancels without mutation", async () => {
    mount();
    const input = await createDraft("+ Group");
    const typeSelect = screen.getByLabelText("Financial type", { selector: "select" });
    fireEvent.change(typeSelect, { target: { value: "expense" } });
    expect(screen.queryByText("Budget data needs repair")).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Custom name" })).not.toBeInTheDocument();
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();

    const committed = await createDraft("+ Group");
    expect(screen.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
    fireEvent.change(committed, { target: { value: "Living costs" } });
    expect(screen.getByRole("button", { name: "Add", exact: true })).toBeEnabled();
    expect(screen.queryByText("Living costs")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Financial type", { selector: "select" })).toHaveValue("expense");
    fireEvent.click(screen.getByRole("button", { name: "Add", exact: true }));

    expect(screen.getByText("Living costs")).toBeInTheDocument();
    expect(screen.queryByText("Budget data needs repair")).not.toBeInTheDocument();
  });

  it("keeps the name draft when focus moves to the creation controls", async () => {
    mount();
    const input = await createDraft("+ Item");
    fireEvent.change(input, { target: { value: "Bonus" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Add to" }), {
      target: { value: "category-1" },
    });
    const create = screen.getByRole("button", { name: "Add", exact: true });
    fireEvent.blur(input, { relatedTarget: create });
    expect(input).toBeInTheDocument();
    fireEvent.click(create);
    expect(screen.getByText("Bonus")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ Item" })).toHaveFocus();
  });

  it("commits a category only after a non-empty name and a valid parent", async () => {
    mount();
    await screen.findByText("Base salary");
    const input = await createDraft("+ Category");
    expect(screen.queryByText("Budget data needs repair")).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "Bonus" } });
    expect(screen.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
    fireEvent.change(screen.getByRole("combobox", { name: "Add to" }), {
      target: { value: "group-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add", exact: true }));
    expect(screen.getByText("Bonus")).toBeInTheDocument();
  });
});
