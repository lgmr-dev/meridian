import { describe, it, expect, beforeEach, vi } from "vitest";
import { render as rtlRender, cleanup } from "@testing-library/react";

const captured = vi.hoisted(() => ({ props: null }));
vi.mock("../features/networth/ibkr/ImportModal", () => ({
  default: (props) => {
    captured.props = props;
    return null;
  },
}));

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

import AccountDetail from "../features/networth/AccountDetail";

function render(ui, options) {
  return rtlRender(
    <table>
      <tbody>{ui}</tbody>
    </table>,
    options
  );
}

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

function makeConfig(pool, overrides = {}) {
  return {
    cfg: {
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      rebalanceThreshold: 5,
      availableAssetClasses: pool,
      ...overrides.cfg,
    },
    upd: () => {},
    addAssetClass: () => {},
    updateAssetClass: () => {},
    removeAssetClass: () => {},
    addHolding: () => {},
    updateHolding: () => {},
    removeHolding: () => {},
    moveHolding: () => {},
    updateAccountCash: () => {},
    recomputeTotals: () => {},
    updateAccount: () => {},
    addAvailableAssetClass: () => {},
    applyIbkrImport: () => {},
  };
}

function emptyAccount() {
  return {
    id: "acct-new",
    person: "Alex",
    category: "Broker",
    name: "Brand New",
    baseCurrency: "EUR",
    cashCurrency: "EUR",
    targetMode: "pct",
    rebalanceMode: "invest",
    cash: 0,
    EUR: 0,
    assetClasses: [],
  };
}

beforeEach(() => {
  installLocalStorage();
  captured.props = null;
  cleanup();
});

describe("IBKR import dropdown sources the global asset-class pool", () => {
  it("passes the global pool — not the empty account-local classes — for a brand-new account", () => {
    const pool = ["Stocks", "Bonds", "Cash"];
    render(
      <AccountDetail
        account={emptyAccount()}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig(pool)}
        fxRates={{}}
        privacy={false}
      />
    );

    expect(captured.props).not.toBeNull();
    expect(captured.props.availableAssetClasses).toEqual(pool);
  });
});
