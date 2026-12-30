import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ibkrCapture = vi.hoisted(() => ({ props: null, parseImpl: null }));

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

vi.mock("../features/networth/ibkr/ImportModal", () => ({
  default: (props) => {
    ibkrCapture.props = props;
    return null;
  },
}));

vi.mock("../features/networth/ibkr/parseStatement", () => ({
  default: (text) => ibkrCapture.parseImpl(text),
}));

import AccountDetail from "../features/networth/AccountDetail";
import {
  projectNetWorthFinancialState,
  rebaseNetWorthDraft,
} from "../features/networth/useNetWorthConfig";

function account(patch = {}) {
  return {
    id: "account-1",
    person: "Synthetic",
    category: "Broker",
    name: "Synthetic account",
    mode: "manual",
    baseCurrency: "EUR",
    manualBalances: { EUR: 100 },
    EUR: 100,
    cashCurrency: "EUR",
    cash: 0,
    cashKnown: false,
    tags: [],
    targetMode: "pct",
    rebalanceMode: "invest",
    assetClasses: [
      {
        id: "class-1",
        name: "Stocks",
        target: 100,
        holdings: [
          {
            id: "holding-1",
            ticker: "SYN",
            currency: "EUR",
            qty: 1,
            costBasis: 90,
            costBasisKnown: true,
            currentValue: 100,
            target: 100,
          },
        ],
      },
    ],
    ...patch,
  };
}

function config(accountValue) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR", "USD"],
    availableTags: [],
    availableAssetClasses: ["Stocks"],
    groupTagWeights: {},
    snapshots: [
      {
        id: "snapshot-1",
        date: "2026-01-31",
        label: "31/01/2026",
        totals: { EUR: 100, USD: 110 },
        persons: {},
        fxRates: {},
        cashflows: [],
        groupTags: {},
        groupTagWeights: {},
        categoryTags: {},
        categoryAssetClasses: {},
        accounts: [accountValue],
      },
    ],
  };
}

function accountDetailConfig(cfg) {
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
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function quote(rate) {
  return {
    rate,
    pair: "EUR/USD",
    targetCurrency: "USD",
    requestedDate: "2026-01-31",
    date: "2026-01-30",
  };
}

beforeEach(() => {
  ibkrCapture.props = null;
  ibkrCapture.parseImpl = null;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Net Worth round 33 regressions", () => {
  it("previews dormant structured positions when IBKR import is offered from manual mode", async () => {
    const accountValue = account();
    const cfg = config(accountValue);
    ibkrCapture.parseImpl = () => ({
      accountId: "U1000001",
      baseCurrency: "EUR",
      statementDate: "2026-01-31",
      positions: [{ ticker: "SYN", currency: "EUR", qty: 1, costBasis: 90, currentValue: 100 }],
      cashBase: 0,
      nav: { expected: 100 },
      warnings: [],
    });

    const rendered = render(
      <table>
        <tbody>
          <AccountDetail
            account={accountValue}
            snapIdx={0}
            accountIdx={0}
            config={accountDetailConfig(cfg)}
            fxRates={{}}
            privacy={false}
            dirtyMap={{ holdings: {} }}
          />
        </tbody>
      </table>
    );

    const input = rendered.container.querySelector('input[type="file"]');
    await act(async () => {
      fireEvent.change(input, {
        target: { files: [{ size: 9, text: () => Promise.resolve("synthetic") }] },
      });
    });

    await waitFor(() => expect(ibkrCapture.props.open).toBe(true));
    expect(ibkrCapture.props.allHoldings.map((holding) => holding.id)).toEqual(["holding-1"]);
    expect(ibkrCapture.props.diff.matched.map((item) => item.holding.id)).toEqual(["holding-1"]);
    expect(ibkrCapture.props.diff.new).toEqual([]);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("rebases a manual-balance edit over a remote FX cache refresh without conflict", () => {
    const base = config(account({ assetClasses: [], USD: 110 }));
    base.snapshots[0].fxRates = { "EUR/USD": quote(1.1) };
    const local = clone(base);
    local.snapshots[0].accounts[0].manualBalances.EUR = 200;
    local.snapshots[0].accounts[0].EUR = 200;
    local.snapshots[0].accounts[0].USD = 220;
    const incoming = clone(base);
    incoming.snapshots[0].fxRates["EUR/USD"] = quote(1.2);
    incoming.snapshots[0].accounts[0].USD = 120;

    const rebased = rebaseNetWorthDraft(base, local, incoming);
    const projected = projectNetWorthFinancialState(rebased.value);

    expect(rebased.conflicts).toEqual([]);
    expect(projected.snapshots[0].accounts[0].manualBalances).toEqual({ EUR: 200 });
    expect(projected.snapshots[0].accounts[0]).toMatchObject({ EUR: 200, USD: 240 });
    expect(projected.snapshots[0].fxRates["EUR/USD"].rate).toBe(1.2);
  });

  it("still blocks concurrent edits to the same authoritative manual-balance entry", () => {
    const base = config(account({ assetClasses: [], USD: 110 }));
    const local = clone(base);
    local.snapshots[0].accounts[0].manualBalances.EUR = 200;
    const incoming = clone(base);
    incoming.snapshots[0].accounts[0].manualBalances.EUR = 120;

    const rebased = rebaseNetWorthDraft(base, local, incoming);

    expect(rebased.conflicts).toContain(
      "networth.snapshots[id=snapshot-1].accounts[id=account-1].manualBalances.EUR"
    );
  });

  it("still treats absent-map legacy denomination fields as authored", () => {
    const base = config(account({ assetClasses: [], manualBalances: undefined }));
    const local = clone(base);
    local.snapshots[0].accounts[0].EUR = 200;
    const incoming = clone(base);
    incoming.snapshots[0].accounts[0].EUR = 120;

    const rebased = rebaseNetWorthDraft(base, local, incoming);

    expect(rebased.conflicts).toContain(
      "networth.snapshots[id=snapshot-1].accounts[id=account-1].EUR"
    );
  });
});
