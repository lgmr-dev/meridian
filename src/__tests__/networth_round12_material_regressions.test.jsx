import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }) => children,
  Droppable: ({ children }) =>
    children({ innerRef: () => {}, droppableProps: {}, placeholder: null }),
  Draggable: ({ children }) =>
    children(
      { innerRef: () => {}, draggableProps: { style: {} }, dragHandleProps: {} },
      { isDragging: false }
    ),
}));

vi.mock("../features/networth/ibkr/ImportModal", () => ({ default: () => null }));

import AccountDetail from "../features/networth/AccountDetail";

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

function netWorthConfig(snapshots = []) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: ["Stocks", "Bonds"],
    groupTagWeights: {},
    snapshots,
  };
}

function snapshot(accounts) {
  return {
    id: "snapshot-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: null },
    persons: {},
    fxRates: {},
    cashflows: [],
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    accounts,
  };
}

function holding(id, value, target) {
  return {
    id,
    ticker: id.toUpperCase(),
    currency: "EUR",
    qty: id === "holding-a" ? 123.456 : 1,
    costBasis: id === "holding-a" ? 789.12 : value,
    costBasisKnown: true,
    currentValue: value,
    target,
  };
}

function holdingsAccount(patch = {}) {
  return {
    id: "account-1",
    person: "Synthetic",
    category: "Broker",
    name: "Synthetic account",
    baseCurrency: "EUR",
    cashCurrency: "EUR",
    cash: 321.09,
    cashKnown: true,
    EUR: 421.09,
    targetMode: "pct",
    rebalanceMode: "full",
    assetClasses: [
      { id: "class-a", name: "Stocks", target: 50, holdings: [holding("holding-a", 100, 100)] },
      { id: "class-b", name: "Bonds", target: 50, holdings: [holding("holding-b", 0, 100)] },
    ],
    ...patch,
  };
}

function accountDetailConfig(cfg, overrides = {}) {
  return {
    cfg,
    upd: vi.fn(),
    addAssetClass: vi.fn(),
    updateAssetClass: vi.fn(),
    removeAssetClass: vi.fn(),
    addHolding: vi.fn(),
    updateHolding: vi.fn(),
    removeHolding: vi.fn(),
    moveHolding: vi.fn(),
    reorderAssetClass: vi.fn(),
    updateAccountCash: vi.fn(),
    recomputeTotals: vi.fn(),
    updateAccount: vi.fn(),
    addAvailableAssetClass: vi.fn(),
    applyIbkrImport: vi.fn(),
    ...overrides,
  };
}

function renderAccount(account, { privacy = false, configOverrides = {} } = {}) {
  const cfg = netWorthConfig([snapshot([account])]);
  const config = accountDetailConfig(cfg, configOverrides);
  const view = render(
    <table>
      <tbody>
        <AccountDetail
          account={account}
          snapIdx={0}
          accountIdx={0}
          config={config}
          fxRates={{}}
          privacy={privacy}
          dirtyMap={{ holdings: {} }}
        />
      </tbody>
    </table>
  );
  return { ...view, config, cfg };
}

beforeEach(() => {
  installLocalStorage();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Net Worth round-twelve material regressions", () => {
  it("keeps class and holding allocation targets inert in privacy", () => {
    const account = holdingsAccount();
    const { config } = renderAccount(account, { privacy: true });

    fireEvent.doubleClick(screen.getAllByText("50%")[0]);
    fireEvent.doubleClick(screen.getAllByText("100%")[0]);

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(config.updateAssetClass).not.toHaveBeenCalled();
    expect(config.updateHolding).not.toHaveBeenCalled();
  });

  it.each([
    ["null", null, "pct", "invest"],
    ["missing", undefined, "pct", "full"],
    ["invalid", "not-a-number", "cash", "invest"],
    ["null", null, "cash", "full"],
  ])(
    "keeps rebalance unavailable for %s explicit cash in %s/%s mode",
    (_cashShape, cash, targetMode, rebalanceMode) => {
      const account = holdingsAccount({
        cash,
        cashKnown: true,
        targetMode,
        rebalanceMode,
        assetClasses: [
          {
            id: "class-a",
            name: "Stocks",
            target: targetMode === "cash" ? 50 : 50,
            holdings: [holding("holding-a", 100, targetMode === "cash" ? 50 : 100)],
          },
          {
            id: "class-b",
            name: "Bonds",
            target: targetMode === "cash" ? 50 : 50,
            holdings: [holding("holding-b", 0, targetMode === "cash" ? 50 : 100)],
          },
        ],
      });

      renderAccount(account);

      expect(screen.getByRole("alert")).toHaveTextContent("Rebalance unavailable");
      for (const label of screen.getAllByText("action:")) {
        expect(label.nextElementSibling).toHaveTextContent("—");
      }
      expect(within(screen.getByTestId("account-cash-control")).getByText("—")).toBeInTheDocument();
    }
  );

  it.each([
    ["all-zero", 0, 0],
    ["offsetting zero-net", 50, -50],
    ["net-negative", 50, -100],
  ])("keeps percentage rebalance unavailable for a %s signed book", (_label, first, second) => {
    const account = holdingsAccount({
      cash: 0,
      cashKnown: true,
      targetMode: "pct",
      rebalanceMode: "full",
      assetClasses: [
        {
          id: "class-a",
          name: "Stocks",
          target: 50,
          holdings: [holding("holding-a", first, 100)],
        },
        {
          id: "class-b",
          name: "Bonds",
          target: 50,
          holdings: [holding("holding-b", second, 100)],
        },
      ],
    });

    renderAccount(account);

    expect(screen.getByRole("alert")).toHaveTextContent("Rebalance unavailable");
    for (const label of screen.getAllByText("action:")) {
      expect(label.nextElementSibling).toHaveTextContent("—");
    }
  });

  it("does not let masked protected values enter exact-value editors", () => {
    const account = holdingsAccount();
    renderAccount(account, { privacy: true });

    const protectedCells = [
      screen.getByTestId("holding-qty-holding-a"),
      screen.getByTestId("holding-cost-holding-a"),
      screen.getByTestId("holding-value-holding-a"),
      screen.getByTestId("account-cash-control"),
    ];
    for (const cell of protectedCells) {
      const masked = within(cell).getByText("•••");
      fireEvent.doubleClick(masked);
    }
    for (const exactValue of ["123.456", "789.12", "100", "321.09"]) {
      expect(screen.queryByDisplayValue(exactValue)).not.toBeInTheDocument();
    }

    cleanup();
    const direct = {
      ...holdingsAccount(),
      cash: undefined,
      cashKnown: undefined,
      costBasis: 1200,
      EUR: 1500,
      assetClasses: [],
    };
    renderAccount(direct, { privacy: true });
    const basisControl = screen.getByTestId("account-cost-basis-control");
    fireEvent.doubleClick(within(basisControl).getByText("•••"));
    expect(screen.queryByDisplayValue("1200")).not.toBeInTheDocument();
  });

  it("removes an active protected editor synchronously when privacy turns on", () => {
    const account = holdingsAccount();
    const updateHolding = vi.fn();
    const cfg = netWorthConfig([snapshot([account])]);
    const config = accountDetailConfig(cfg, { updateHolding });
    const view = render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={config}
            fxRates={{}}
            privacy={false}
            dirtyMap={{ holdings: {} }}
          />
        </tbody>
      </table>
    );
    fireEvent.doubleClick(screen.getByTestId("holding-qty-holding-a").firstElementChild);
    const input = screen.getByDisplayValue("123.456");
    fireEvent.change(input, { target: { value: "999" } });

    view.rerender(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={config}
            fxRates={{}}
            privacy
            dirtyMap={{ holdings: {} }}
          />
        </tbody>
      </table>
    );

    expect(screen.queryByDisplayValue("999")).not.toBeInTheDocument();
    expect(updateHolding).not.toHaveBeenCalled();
  });

  it.each(["full", "invest"])(
    "renders an action-overflowing %s cash-target plan as unavailable",
    (rebalanceMode) => {
      const account = holdingsAccount({
        cash: 1e308,
        cashKnown: true,
        targetMode: "cash",
        rebalanceMode,
        assetClasses: [
          {
            id: "class-a",
            name: "Stocks",
            target: 1e308,
            holdings: [holding("holding-a", -1e308, 1e308)],
          },
          {
            id: "class-b",
            name: "Bonds",
            target: 0,
            holdings: [holding("holding-b", 1e308, 0)],
          },
        ],
      });

      expect(() => renderAccount(account)).not.toThrow();
      expect(screen.getByRole("alert")).toHaveTextContent("Rebalance unavailable");
      expect(screen.getByRole("alert")).toHaveTextContent("supported numeric range");
      for (const label of screen.getAllByText("action:")) {
        expect(label.nextElementSibling).toHaveTextContent("—");
      }
    }
  );

  it("renders a holding-action overflow as unavailable before mapping the plan", () => {
    const account = holdingsAccount({
      cash: 1e308,
      cashKnown: true,
      targetMode: "cash",
      rebalanceMode: "full",
      assetClasses: [
        {
          id: "class-a",
          name: "Stocks",
          target: 1e308,
          holdings: [holding("holding-a", -1e308, 1e308), holding("holding-b", 1e308, 0)],
        },
      ],
    });

    expect(() => renderAccount(account)).not.toThrow();
    expect(screen.getByRole("alert")).toHaveTextContent("Rebalance unavailable");
    expect(screen.getByRole("alert")).toHaveTextContent("supported numeric range");
    for (const label of screen.getAllByText("action:")) {
      expect(label.nextElementSibling).toHaveTextContent("—");
    }
  });
});
