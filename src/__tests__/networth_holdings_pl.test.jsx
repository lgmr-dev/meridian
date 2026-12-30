import { describe, it, expect, beforeEach, vi } from "vitest";
import { render as rtlRender, fireEvent, cleanup, within } from "@testing-library/react";
import AccountDetail, { holdingPnl, holdingPnlPct } from "../features/networth/AccountDetail";

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }) => children,
  Droppable: ({ children }) =>
    children({
      innerRef: () => {},
      droppableProps: {},
      placeholder: null,
    }),
  Draggable: ({ children }) =>
    children(
      {
        innerRef: () => {},
        draggableProps: { style: {} },
        dragHandleProps: {},
      },
      { isDragging: false }
    ),
}));

describe("holdingPnl / holdingPnlPct", () => {
  it("returns null when legacy costBasis 0 is not marked known", () => {
    expect(holdingPnl({ costBasis: 0, currentValue: 100 })).toBeNull();
    expect(holdingPnlPct({ costBasis: 0, currentValue: 100 })).toBeNull();
  });

  it("treats an explicit zero costBasis as known for absolute P/L", () => {
    expect(holdingPnl({ costBasis: 0, costBasisKnown: true, currentValue: 100 })).toBe(100);
    expect(holdingPnlPct({ costBasis: 0, costBasisKnown: true, currentValue: 100 })).toBeNull();
  });

  it("returns null when costBasis is missing", () => {
    expect(holdingPnl({ currentValue: 100 })).toBeNull();
    expect(holdingPnlPct({ currentValue: 100 })).toBeNull();
  });

  it("returns null when currentValue is missing or invalid", () => {
    expect(holdingPnl({ costBasis: 100, currentValue: "" })).toBeNull();
    expect(holdingPnlPct({ costBasis: 100, currentValue: "invalid" })).toBeNull();
  });

  it("computes value - costBasis in native currency", () => {
    expect(holdingPnl({ costBasis: 100, currentValue: 150 })).toBe(50);
    expect(holdingPnl({ costBasis: 100, currentValue: 80 })).toBe(-20);
  });

  it("computes percentage relative to costBasis", () => {
    expect(holdingPnlPct({ costBasis: 100, currentValue: 150 })).toBeCloseTo(0.5);
    expect(holdingPnlPct({ costBasis: 200, currentValue: 100 })).toBeCloseTo(-0.5);
  });

  it("treats negative currentValue correctly (unrealised loss exceeding basis)", () => {
    expect(holdingPnl({ costBasis: 100, currentValue: -10 })).toBe(-110);
    expect(holdingPnlPct({ costBasis: 100, currentValue: -10 })).toBeCloseTo(-1.1);
  });

  it("renders full-loss when currentValue is exactly 0 with a positive basis", () => {
    expect(holdingPnl({ costBasis: 100, currentValue: 0 })).toBe(-100);
    expect(holdingPnlPct({ costBasis: 100, currentValue: 0 })).toBeCloseTo(-1);
  });

  it("computes a loss for an IBKR short whose signed value moves farther negative", () => {
    expect(holdingPnl({ costBasis: -3000, currentValue: -3100 })).toBe(-100);
  });

  it("computes a gain for an IBKR short whose signed value moves toward zero", () => {
    expect(holdingPnl({ costBasis: -3500, currentValue: -3000 })).toBe(500);
  });

  it("computes a positive percentage for a winning short", () => {
    expect(holdingPnlPct({ costBasis: -3500, currentValue: -3000 })).toBeCloseTo(0.143, 3);
  });

  it("computes a negative percentage for a losing short", () => {
    expect(holdingPnlPct({ costBasis: -3500, currentValue: -4000 })).toBeCloseTo(-0.143, 3);
  });
});

function makeConfig(overrides = {}) {
  const cfg = {
    baseCurrency: "EUR",
    displayCurrencies: ["EUR", "BRL", "USD"],
    rebalanceThreshold: 5,
    availableAssetClasses: ["Stocks", "A", "B"],
    ...overrides.cfg,
  };
  return {
    cfg,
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
    ...overrides,
  };
}

function makeAccount({ holdings, base = "EUR" } = {}) {
  return {
    id: "acct-1",
    person: "Alex",
    category: "Broker",
    name: "IBKR",
    baseCurrency: base,
    cashCurrency: base,
    targetMode: "pct",
    rebalanceMode: "invest",
    cash: 0,
    EUR: 0,
    assetClasses: [
      {
        id: "cls-1",
        name: "Stocks",
        target: 100,
        holdings,
      },
    ],
  };
}

function makeDirectAccount({ value = 1500, costBasis, cash, assetClasses = [] } = {}) {
  const account = {
    id: "acct-1",
    person: "Alex",
    category: "Broker",
    name: "Manual Broker",
    baseCurrency: "EUR",
    EUR: value,
    assetClasses,
  };
  if (costBasis !== undefined) account.costBasis = costBasis;
  if (cash !== undefined) account.cash = cash;
  return account;
}

const fxRates = {
  "USD/EUR": 0.9,
  "BRL/EUR": 0.18,
};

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

beforeEach(() => {
  installLocalStorage();
  cleanup();
});

function render(ui, options) {
  return rtlRender(
    <table>
      <tbody>{ui}</tbody>
    </table>,
    options
  );
}

describe("AccountDetail — Holdings table P/L + cost basis columns", () => {
  it("hides holding Cost Basis / Value / P-L columns when aggregate layout toggles are off", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "SPY",
          currency: "EUR",
          qty: 10,
          costBasis: 100,
          currentValue: 150,
        },
      ],
    });
    const { queryByText, queryByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
        aggregateCols={{ showCostBasis: false, showValue: false, showPl: false }}
      />
    );
    expect(queryByText("Cost Basis")).toBeNull();
    expect(queryByText("Value")).toBeNull();
    expect(queryByText("P/L")).toBeNull();
    expect(queryByTestId("holding-cost-h1")).toBeNull();
    expect(queryByTestId("holding-value-h1")).toBeNull();
    expect(queryByTestId("holding-pl-h1")).toBeNull();
  });

  it("renders explicit Cost Basis zero as zero and computes absolute P/L", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "VWCE",
          currency: "EUR",
          qty: 1,
          costBasis: 0,
          costBasisKnown: true,
          currentValue: 75,
        },
      ],
    });
    const { getByTestId, queryByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    expect(getByTestId("holding-cost-h1").textContent).toContain("€0");
    expect(getByTestId("holding-cost-h1").textContent).not.toContain("—");
    expect(getByTestId("holding-pl-h1").textContent).toContain("€75");
    expect(queryByTestId("holdings-missing-cost-basis-warning")).toBeNull();
  });

  it("does not fabricate at-par basis from a user-authored Cash class label", () => {
    const account = {
      ...makeAccount({ holdings: [] }),
      assetClasses: [
        {
          id: "cls-1",
          name: "Cash",
          target: 100,
          holdings: [
            {
              id: "cash-h1",
              ticker: "EUR",
              currency: "EUR",
              qty: 0,
              costBasis: 0,
              currentValue: 5000,
            },
          ],
        },
      ],
    };
    const { getByTestId, queryByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    expect(getByTestId("holding-cost-cash-h1").textContent).toContain("—");
    expect(getByTestId("holding-pl-cash-h1").textContent).toContain("—");
    expect(queryByTestId("holdings-missing-cost-basis-warning")).not.toBeNull();
  });

  it("warns at account level for non-cash holdings missing cost basis", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "SPY",
          currency: "EUR",
          qty: 1,
          costBasis: 0,
          currentValue: 5000,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    expect(getByTestId("holdings-missing-cost-basis-warning").textContent).toContain(
      "1 holdings missing cost basis"
    );
    expect(getByTestId("holding-cost-h1").textContent).toContain("—");
    expect(getByTestId("holding-pl-h1").textContent).toBe("—");
  });

  it("warns and renders account cost basis for direct accounts without holdings", () => {
    const account = makeDirectAccount({ cash: 0 });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    expect(getByTestId("account-cost-basis-control").textContent).toContain("—");
    expect(getByTestId("account-missing-cost-basis-warning").textContent).toContain(
      "Account cost basis missing"
    );
  });

  it("warns and exposes basis repair for an exact-zero direct account", () => {
    const account = makeDirectAccount({ value: 0, cash: 0 });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    expect(getByTestId("account-cost-basis-control").textContent).toContain("—");
    expect(getByTestId("account-missing-cost-basis-warning").textContent).toContain(
      "Account cost basis missing"
    );
  });

  it("warns for a specified exact-zero holding with unknown basis", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h-loss",
          ticker: "LOSS",
          currency: "EUR",
          qty: 1,
          currentValue: 0,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    expect(getByTestId("holdings-missing-cost-basis-warning").textContent).toContain(
      "1 holdings missing cost basis"
    );
    expect(getByTestId("holding-pl-h-loss").textContent).toBe("—");
  });

  it("renders account cost basis when only empty asset-class shells and zero cash exist", () => {
    const account = makeDirectAccount({
      costBasis: 1200,
      cash: 0,
      assetClasses: [{ id: "cls-empty", name: "Stocks", target: 100, holdings: [] }],
    });
    const { getByTestId, queryByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    expect(getByTestId("account-cost-basis-control").textContent).toContain("€1.2K");
    expect(queryByTestId("account-missing-cost-basis-warning")).toBeNull();
  });

  it("renders dedicated cash separately from holding cost basis", () => {
    const account = {
      ...makeAccount({
        holdings: [{ id: "h1", ticker: "VWCE", currency: "EUR", costBasis: 80, currentValue: 100 }],
      }),
      cash: 500,
      cashKnown: true,
    };
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    expect(getByTestId("cash-native-value")).toHaveTextContent("500EUR");
    expect(getByTestId("cash-native-value")).not.toHaveTextContent("€");
    expect(getByTestId("holding-cost-h1")).toHaveTextContent("€80");
  });

  it("lets the holdings cash control select its source currency", () => {
    const account = {
      ...makeAccount({
        holdings: [{ id: "h1", ticker: "VWCE", currency: "EUR", costBasis: 80, currentValue: 100 }],
      }),
      cash: 500,
      cashKnown: true,
    };
    const updateAccountCash = vi.fn();
    const recomputeTotals = vi.fn();
    const { getByRole } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig({ updateAccountCash, recomputeTotals })}
        fxRates={fxRates}
        privacy={false}
      />
    );

    fireEvent.click(getByRole("button", { name: "EDIT" }));
    const currency = getByRole("combobox", { name: "Cash currency" });
    expect(currency).toHaveValue("EUR");
    fireEvent.change(currency, { target: { value: "USD" } });

    expect(updateAccountCash).toHaveBeenCalledWith(0, 0, 500, "USD");
    expect(recomputeTotals).toHaveBeenCalledWith(0);
  });

  it("changes an unknown cash source currency without inventing a zero amount", () => {
    const account = {
      ...makeAccount({
        holdings: [{ id: "h1", ticker: "VWCE", currency: "EUR", costBasis: 80, currentValue: 100 }],
      }),
      cash: null,
      cashKnown: true,
    };
    const updateAccountCash = vi.fn();
    const recomputeTotals = vi.fn();
    const { getByRole } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig({ updateAccountCash, recomputeTotals })}
        fxRates={fxRates}
        privacy={false}
      />
    );

    fireEvent.click(getByRole("button", { name: "EDIT" }));
    fireEvent.change(getByRole("combobox", { name: "Cash currency" }), {
      target: { value: "USD" },
    });

    expect(updateAccountCash).toHaveBeenCalledWith(0, 0, undefined, "USD");
    expect(recomputeTotals).toHaveBeenCalledWith(0);
  });

  it("restores an always-visible cash input when Reset keeps the persisted value", () => {
    const account = {
      ...makeAccount({
        holdings: [{ id: "h1", ticker: "VWCE", currency: "EUR", costBasis: 80, currentValue: 100 }],
      }),
      cash: 500,
      cashKnown: true,
    };
    const renderAccount = (draftResetVersion) => (
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={makeConfig({ draftResetVersion })}
            fxRates={fxRates}
            privacy={false}
          />
        </tbody>
      </table>
    );
    const view = rtlRender(renderAccount(0));

    fireEvent.click(view.getByRole("button", { name: "EDIT" }));
    const cashInput = view.getByTestId("account-cash-control").querySelector("input");
    fireEvent.change(cashInput, { target: { value: "1234" } });
    expect(cashInput).toHaveValue("1234");

    view.rerender(renderAccount(1));

    expect(view.getByTestId("account-cash-control").querySelector("input")).toHaveValue("500");
  });

  it("adds native-currency tooltip to Value cell when holding currency != base", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 10,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const valueCell = getByTestId("holding-value-h1");
    expect(valueCell.getAttribute("title")).toContain("USD");
  });

  it("does NOT add native-currency tooltip on Value when holding is in base currency", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "VWCE",
          currency: "EUR",
          qty: 10,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const valueCell = getByTestId("holding-value-h1");
    expect(valueCell.getAttribute("title")).toBeNull();
  });

  it("adds native-currency tooltip to Cost Basis cell when foreign + cost basis present", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 10,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    expect(getByTestId("holding-cost-h1").getAttribute("title")).toContain("USD");
  });

  it("omits Cost Basis tooltip when costBasis is 0 (no useful info to show)", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 10,
          costBasis: 0,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    expect(getByTestId("holding-cost-h1").getAttribute("title")).toBeNull();
  });

  it("tooltip uses currency CODE not a wrong symbol for exotic currencies (e.g. JPY)", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "TOPIX",
          currency: "JPY",
          qty: 1,
          costBasis: 1000,
          currentValue: 1500,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={{ "JPY/EUR": 0.006 }}
        privacy={false}
      />
    );
    const valueTitle = getByTestId("holding-value-h1").getAttribute("title");
    expect(valueTitle).toContain("JPY");
    expect(valueTitle).not.toContain("$");
  });

  it("P/L tooltip includes signed percentage (gain has +N%, loss has -N%)", () => {
    const gainAccount = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 1,
          costBasis: 100,
          currentValue: 150,
        },
      ],
    });
    const { getByTestId, unmount } = render(
      <AccountDetail
        account={gainAccount}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const gainTitle = getByTestId("holding-pl-h1").getAttribute("title");
    expect(gainTitle).toMatch(/\(\+\d/);
    expect(gainTitle).toMatch(/^\+/);
    unmount();

    const lossAccount = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 1,
          costBasis: 200,
          currentValue: 100,
        },
      ],
    });
    const { getByTestId: getByTestId2 } = render(
      <AccountDetail
        account={lossAccount}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const lossTitle = getByTestId2("holding-pl-h1").getAttribute("title");
    expect(lossTitle).toMatch(/\(-\d/);
    expect(lossTitle).toMatch(/^-/);
  });

  it("tooltip uses full-precision formatting (not K/M compaction)", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 1,
          costBasis: 125678,
          currentValue: 200000,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const costTitle = getByTestId("holding-cost-h1").getAttribute("title");
    expect(costTitle.replace(/[.,]/g, "")).toContain("125678");
    expect(costTitle).not.toContain("K");
    expect(costTitle).not.toContain("M");
  });
});

describe("AccountDetail — Native-currency subline (always visible)", () => {
  it("renders native value subline under Value when foreign", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "CDNS",
          currency: "USD",
          qty: 1,
          costBasis: 100,
          currentValue: 2130,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const sub = getByTestId("holding-value-native-h1");
    expect(sub.textContent.replace(/[.,]/g, "")).toContain("2130");
    expect(sub.textContent).toContain("USD");
  });

  it("does NOT render native Value/Cost sublines when holding is in base currency", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "VWCE",
          currency: "EUR",
          qty: 1,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { queryByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    expect(queryByTestId("holding-value-native-h1")).toBeNull();
    expect(queryByTestId("holding-cost-native-h1")).toBeNull();
    expect(queryByTestId("holding-pl-native-h1").textContent).toBe("+100.0%");
  });

  it("omits the native Cost Basis subline for unknown legacy zero basis", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "CDNS",
          currency: "USD",
          qty: 1,
          costBasis: 0,
          currentValue: 2130,
        },
      ],
    });
    const { queryByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    expect(queryByTestId("holding-cost-native-h1")).toBeNull();
    expect(queryByTestId("holding-value-native-h1")).not.toBeNull();
  });

  it("renders a signed native Cost Basis subline for a foreign-currency short", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "MSFT",
          currency: "USD",
          qty: -10,
          costBasis: -3000,
          costBasisKnown: true,
          currentValue: -3100,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    const subline = getByTestId("holding-cost-native-h1");
    expect(subline.textContent).toContain("-");
    expect(subline.textContent).toContain("USD");
  });

  it("renders native P/L subline with signed amount + pct", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "CDNS",
          currency: "USD",
          qty: 1,
          costBasis: 1000,
          currentValue: 1500,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const sub = getByTestId("holding-pl-native-h1");
    expect(sub.textContent).toMatch(/^\+/);
    expect(sub.textContent).toContain("USD");
    expect(sub.textContent).toContain("·");
    expect(sub.textContent).toMatch(/\+50\.0%$/);
    expect(getByTestId("holding-pl-h1").firstElementChild.textContent).not.toContain("%");
    expect((getByTestId("holding-pl-h1").textContent.match(/\+50\.0%/g) || []).length).toBe(1);
  });

  it("suppresses all native sublines under privacy mode", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "CDNS",
          currency: "USD",
          qty: 1,
          costBasis: 1000,
          currentValue: 1500,
        },
      ],
    });
    const { queryByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={true}
      />
    );
    expect(queryByTestId("holding-value-native-h1")).toBeNull();
    expect(queryByTestId("holding-cost-native-h1")).toBeNull();
    expect(queryByTestId("holding-pl-native-h1")).toBeNull();
  });

  it("uses full-precision formatting in subline (not K/M)", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "CDNS",
          currency: "USD",
          qty: 1,
          costBasis: 125678,
          currentValue: 200000,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const costSub = getByTestId("holding-cost-native-h1");
    expect(costSub.textContent.replace(/[.,]/g, "")).toContain("125678");
    expect(costSub.textContent).not.toContain("K");
  });
});

describe("AccountDetail — FX missing for holding currency", () => {
  it("uses the canonical trusted multi-hop graph for base-currency P/L", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "TOPIX",
          currency: "JPY",
          qty: 1,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={{ "JPY/USD": 0.01, "USD/EUR": 0.9 }}
        privacy={false}
      />
    );

    expect(getByTestId("holding-pl-h1").firstElementChild).toHaveTextContent("+€1");
  });

  it("renders P/L base-currency line as em-dash when FX rate is missing", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 1,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={{}}
        privacy={false}
      />
    );
    const baseLine = getByTestId("holding-pl-h1").firstElementChild;
    expect(baseLine.textContent).toBe("—");
    expect(getByTestId("holding-pl-native-h1").textContent).toMatch(/\+100 USD/);
  });

  it("renders holding weight as unavailable rather than zero when valuation FX is missing", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 1,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={{}}
        privacy={false}
      />
    );

    expect(getByTestId("holding-actual-h1")).toHaveTextContent("—");
  });

  it("still renders native-currency tooltips when FX is missing (no conversion needed)", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 1,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={{}}
        privacy={false}
      />
    );
    expect(getByTestId("holding-value-h1").getAttribute("title")).toContain("USD");
    expect(getByTestId("holding-cost-h1").getAttribute("title")).toContain("USD");
  });
});

describe("AccountDetail — Holdings table privacy mode", () => {
  it("strips all native-currency tooltips under privacy", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "QQQ",
          currency: "USD",
          qty: 1,
          costBasis: 100,
          currentValue: 200,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={true}
      />
    );
    expect(getByTestId("holding-value-h1").getAttribute("title")).toBeNull();
    expect(getByTestId("holding-cost-h1").getAttribute("title")).toBeNull();
    expect(getByTestId("holding-pl-h1").getAttribute("title")).toBeNull();
  });

  it("does not leak gain/loss sign in P/L cell text under privacy", () => {
    const gainAccount = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "SPY",
          currency: "EUR",
          qty: 1,
          costBasis: 100,
          currentValue: 150,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={gainAccount}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={true}
      />
    );
    const cell = getByTestId("holding-pl-h1");
    expect(cell.textContent).not.toMatch(/^[+-]/);
  });
});

describe("AccountDetail — Cost Basis edit interaction", () => {
  it("calls updateAccount with the new account costBasis for direct accounts", () => {
    const account = makeDirectAccount({ cash: 0 });
    const updateAccount = vi.fn();
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig({ updateAccount })}
        fxRates={fxRates}
        privacy={false}
      />
    );

    const control = getByTestId("account-cost-basis-control");
    const editTarget = control.querySelector("span[title]");
    fireEvent.doubleClick(editTarget);

    const input = control.querySelector("input");
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: "1200" } });
    fireEvent.blur(input);

    expect(updateAccount).toHaveBeenCalledWith(0, 0, { costBasis: 1200 });
  });

  it("calls updateHolding with the new costBasis when the user types and blurs", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "SPY",
          currency: "EUR",
          qty: 10,
          costBasis: 100,
          currentValue: 150,
        },
      ],
    });
    const updateCalls = [];
    const config = makeConfig({
      updateHolding: (snapIdx, accountIdx, classId, holdingId, patch) => {
        updateCalls.push({ snapIdx, accountIdx, classId, holdingId, patch });
      },
    });
    const { container } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={config}
        fxRates={fxRates}
        privacy={false}
      />
    );

    const costCell = container.querySelector("[data-testid='holding-cost-h1']");
    const span = costCell.querySelector("span");
    fireEvent.doubleClick(span);

    const input = costCell.querySelector("input");
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: "250" } });
    fireEvent.blur(input);

    const costBasisCalls = updateCalls.filter((c) => "costBasis" in (c.patch || {}));
    expect(costBasisCalls.length).toBe(1);
    expect(costBasisCalls[0].patch.costBasis).toBe(250);
    expect(costBasisCalls[0].patch.costBasisKnown).toBe(true);
    expect(costBasisCalls[0].holdingId).toBe("h1");
  });

  it("marks a typed zero holding costBasis as known", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "SPY",
          currency: "EUR",
          qty: 10,
          costBasis: 100,
          currentValue: 150,
        },
      ],
    });
    const updateCalls = [];
    const config = makeConfig({
      updateHolding: (snapIdx, accountIdx, classId, holdingId, patch) => {
        updateCalls.push({ snapIdx, accountIdx, classId, holdingId, patch });
      },
    });
    const { container } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={config}
        fxRates={fxRates}
        privacy={false}
      />
    );

    const costCell = container.querySelector("[data-testid='holding-cost-h1']");
    fireEvent.doubleClick(costCell.querySelector("span"));
    const input = costCell.querySelector("input");
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.blur(input);

    const costBasisCalls = updateCalls.filter((c) => "costBasis" in (c.patch || {}));
    expect(costBasisCalls.length).toBe(1);
    expect(costBasisCalls[0].patch).toMatchObject({ costBasis: 0, costBasisKnown: true });
  });

  it("clears holding costBasis when the user blanks the cell", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "SPY",
          currency: "EUR",
          qty: 10,
          costBasis: 100,
          costBasisKnown: true,
          currentValue: 150,
        },
      ],
    });
    const updateCalls = [];
    const config = makeConfig({
      updateHolding: (snapIdx, accountIdx, classId, holdingId, patch) => {
        updateCalls.push({ snapIdx, accountIdx, classId, holdingId, patch });
      },
    });
    const { container } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={config}
        fxRates={fxRates}
        privacy={false}
      />
    );

    const costCell = container.querySelector("[data-testid='holding-cost-h1']");
    fireEvent.doubleClick(costCell.querySelector("span"));
    const input = costCell.querySelector("input");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);

    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].patch).toEqual({ costBasis: undefined, costBasisKnown: undefined });
  });

  it("rejects malformed holding costBasis input without mutating", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "SPY",
          currency: "EUR",
          qty: 10,
          costBasis: 100,
          costBasisKnown: true,
          currentValue: 150,
        },
      ],
    });
    const updateHolding = vi.fn();
    const { container } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig({ updateHolding })}
        fxRates={fxRates}
        privacy={false}
      />
    );

    const costCell = container.querySelector("[data-testid='holding-cost-h1']");
    fireEvent.doubleClick(costCell.querySelector("span"));
    const input = costCell.querySelector("input");
    fireEvent.change(input, { target: { value: "100abc" } });
    fireEvent.blur(input);

    expect(updateHolding).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby");
    expect(costCell).toHaveTextContent("Invalid number");
  });
});

describe("AccountDetail — Required numeric edit interaction", () => {
  function renderRequiredNumericAccount(overrides = {}) {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "SPY",
          currency: "EUR",
          qty: 10,
          costBasis: 100,
          currentValue: 150,
          target: 25,
          ...overrides.holding,
        },
      ],
    });
    const updateHolding = vi.fn();
    const updateAccountCash = vi.fn();
    const view = render(
      <AccountDetail
        account={{ ...account, ...overrides.account }}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig({ updateHolding, updateAccountCash })}
        fxRates={fxRates}
        privacy={false}
      />
    );
    return { ...view, updateHolding, updateAccountCash };
  }

  it.each([
    ["holding quantity", "holding-qty-h1", "12px", "qty"],
    ["holding value", "holding-value-h1", "1.234,56", "currentValue"],
    ["holding target", "holding-target-h1", "abc", "target"],
  ])("rejects malformed %s input without committing", (_label, testId, draft, field) => {
    const { getByTestId, updateHolding } = renderRequiredNumericAccount();
    const cell = getByTestId(testId);

    fireEvent.doubleClick(cell.querySelector("span"));
    const input = cell.querySelector("input");
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: draft } });
    fireEvent.blur(input);

    expect(updateHolding).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ [field]: expect.anything() })
    );
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(cell).toHaveTextContent("Invalid number");
  });

  it("rejects malformed account cash input without committing", () => {
    const { getByTestId, updateAccountCash } = renderRequiredNumericAccount({
      account: { cash: 100, cashCurrency: "EUR" },
    });
    const control = getByTestId("account-cash-control");

    fireEvent.doubleClick(within(control).getByRole("button", { name: /^Cash: / }));
    const input = within(control).getByRole("textbox", { name: /^Cash: / });
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: "cash100" } });
    fireEvent.blur(input);

    expect(updateAccountCash).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(control).toHaveTextContent("Invalid number");
  });

  it("commits a blank required numeric draft as zero", () => {
    const { getByTestId, updateHolding } = renderRequiredNumericAccount();
    const cell = getByTestId("holding-value-h1");

    fireEvent.doubleClick(cell.querySelector("span"));
    const input = cell.querySelector("input");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.blur(input);

    expect(updateHolding).toHaveBeenCalledWith(0, 0, "cls-1", "h1", { currentValue: 0 });
  });
});

describe("AccountDetail — Holdings name sort 3-state cycle", () => {
  it("cycles original → asc → desc → original", () => {
    const account = makeAccount({
      holdings: [
        { id: "z", ticker: "ZZZ", currency: "EUR", qty: 1, currentValue: 10, costBasis: 5 },
        { id: "a", ticker: "AAA", currency: "EUR", qty: 1, currentValue: 10, costBasis: 5 },
        { id: "m", ticker: "MMM", currency: "EUR", qty: 1, currentValue: 10, costBasis: 5 },
      ],
    });
    const { getByTestId, container } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    const sortHeader = getByTestId("holding-sort-cls-1");
    const getRowOrder = () =>
      Array.from(container.querySelectorAll("[data-testid^='holding-value-']")).map((el) =>
        el.getAttribute("data-testid").replace("holding-value-", "")
      );

    expect(getRowOrder()).toEqual(["z", "a", "m"]);
    expect(sortHeader.textContent).toBe("Name");

    fireEvent.click(sortHeader);
    expect(getRowOrder()).toEqual(["a", "m", "z"]);
    expect(sortHeader.textContent).toContain("↑");

    fireEvent.click(sortHeader);
    expect(getRowOrder()).toEqual(["z", "m", "a"]);
    expect(sortHeader.textContent).toContain("↓");

    fireEvent.click(sortHeader);
    expect(getRowOrder()).toEqual(["z", "a", "m"]);
    expect(sortHeader.textContent).toBe("Name");
  });

  it("sort state is independent per asset class", () => {
    const account = {
      ...makeAccount({ holdings: [] }),
      assetClasses: [
        {
          id: "cls-A",
          name: "A",
          target: 50,
          holdings: [
            { id: "h-A2", ticker: "BBB", currency: "EUR", qty: 1, currentValue: 1, costBasis: 1 },
            { id: "h-A1", ticker: "AAA", currency: "EUR", qty: 1, currentValue: 1, costBasis: 1 },
          ],
        },
        {
          id: "cls-B",
          name: "B",
          target: 50,
          holdings: [
            { id: "h-B2", ticker: "ZZZ", currency: "EUR", qty: 1, currentValue: 1, costBasis: 1 },
            { id: "h-B1", ticker: "YYY", currency: "EUR", qty: 1, currentValue: 1, costBasis: 1 },
          ],
        },
      ],
    };

    const { getByTestId, container } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    fireEvent.click(getByTestId("holding-sort-cls-A"));

    const allOrder = Array.from(container.querySelectorAll("[data-testid^='holding-value-']")).map(
      (el) => el.getAttribute("data-testid").replace("holding-value-", "")
    );

    expect(allOrder.slice(0, 2)).toEqual(["h-A1", "h-A2"]);
    expect(allOrder.slice(2, 4)).toEqual(["h-B2", "h-B1"]);
  });

  it("preserves the underlying cfg.snapshots holdings array (does not mutate)", () => {
    const holdings = [
      { id: "z", ticker: "ZZZ", currency: "EUR", qty: 1, currentValue: 1, costBasis: 1 },
      { id: "a", ticker: "AAA", currency: "EUR", qty: 1, currentValue: 1, costBasis: 1 },
    ];
    const originalOrder = holdings.map((h) => h.id);
    const account = makeAccount({ holdings });

    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );

    fireEvent.click(getByTestId("holding-sort-cls-1"));
    fireEvent.click(getByTestId("holding-sort-cls-1"));

    expect(holdings.map((h) => h.id)).toEqual(originalOrder);
  });
});

describe("AccountDetail — P/L cell shows amount plus percentage subline", () => {
  it("renders +€X on the main line and +N.N% on the subline for a base-currency gain", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "VWCE",
          currency: "EUR",
          qty: 1,
          costBasis: 100,
          currentValue: 150,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const baseLine = getByTestId("holding-pl-h1").firstElementChild;
    expect(baseLine.textContent).toMatch(/^\+€50$/);
    expect(baseLine.textContent).not.toContain("%");
    expect(getByTestId("holding-pl-native-h1").textContent).toBe("+50.0%");
  });

  it("renders -€X on the main line and -N.N% on the subline for a base-currency loss", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "VWCE",
          currency: "EUR",
          qty: 1,
          costBasis: 200,
          currentValue: 150,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={false}
      />
    );
    const baseLine = getByTestId("holding-pl-h1").firstElementChild;
    expect(baseLine.textContent).toMatch(/^-€50$/);
    expect(baseLine.textContent).not.toContain("%");
    expect(getByTestId("holding-pl-native-h1").textContent).toBe("-25.0%");
  });

  it("does NOT show percentage suffix under privacy mode", () => {
    const account = makeAccount({
      holdings: [
        {
          id: "h1",
          ticker: "VWCE",
          currency: "EUR",
          qty: 1,
          costBasis: 100,
          currentValue: 150,
        },
      ],
    });
    const { getByTestId } = render(
      <AccountDetail
        account={account}
        snapIdx={0}
        accountIdx={0}
        config={makeConfig()}
        fxRates={fxRates}
        privacy={true}
      />
    );
    const baseLine = getByTestId("holding-pl-h1").firstElementChild;
    expect(baseLine.textContent).not.toMatch(/%/);
  });
});

describe("AccountDetail — Layout state persists across remounts", () => {
  it("restores holdingSort direction after unmount/remount", () => {
    const account = makeAccount({
      holdings: [
        { id: "z", ticker: "ZZZ", currency: "EUR", qty: 1, currentValue: 1, costBasis: 1 },
        { id: "a", ticker: "AAA", currency: "EUR", qty: 1, currentValue: 1, costBasis: 1 },
      ],
    });
    const props = {
      account,
      snapIdx: 0,
      accountIdx: 0,
      config: makeConfig(),
      fxRates,
      privacy: false,
    };

    const first = render(<AccountDetail {...props} />);
    fireEvent.click(first.getByTestId("holding-sort-cls-1"));
    first.unmount();

    const second = render(<AccountDetail {...props} />);
    const header = second.getByTestId("holding-sort-cls-1");
    expect(header.textContent).toContain("↑");
    const order = Array.from(
      second.container.querySelectorAll("[data-testid^='holding-value-']")
    ).map((el) => el.getAttribute("data-testid").replace("holding-value-", ""));
    expect(order).toEqual(["a", "z"]);
  });
});
