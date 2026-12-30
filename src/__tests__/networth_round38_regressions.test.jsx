import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

import { applyLang, T } from "../i18n";
import AccountDetail from "../features/networth/AccountDetail";

function duplicateStatement() {
  return [
    "Statement,Data,Period,2026-01-31",
    "Account Information,Data,Account,U1000001",
    "Account Information,Data,Base Currency,EUR",
    "Open Positions,Header,Asset Category,Currency,Symbol,Quantity,Multiplier,Cost Price,Cost Basis,Close Price,Value,Unrealized P/L",
    "Open Positions,Data,Stocks,EUR,DUP,1,1,50,50,50,50,0",
    "Open Positions,Data,Stocks,eur,dup,1,1,50,50,50,50,0",
    "Net Asset Value,Header,Asset Class,Prior Total,Current Long,Current Short,Current Total,Change",
    "Net Asset Value,Data,Cash,0,0,0,0,0",
    "Net Asset Value,Data,Stock,100,100,0,100,0",
    "Net Asset Value,Data,Total,100,100,0,100,0",
  ].join("\n");
}

function conflictingStatement() {
  return `${duplicateStatement().replace(
    "Open Positions,Data,Stocks,eur,dup,1,1,50,50,50,50,0\n",
    ""
  )}\nAccount Information,Data,Account,U1000002`;
}

function unterminatedStatement() {
  return `${duplicateStatement().replace(
    "Open Positions,Data,Stocks,eur,dup,1,1,50,50,50,50,0\n",
    ""
  )}\nOther,Data,"unterminated`;
}

function invalidQuoteStatement() {
  return `${duplicateStatement().replace(
    "Open Positions,Data,Stocks,eur,dup,1,1,50,50,50,50,0\n",
    ""
  )}\nOther,Data,invalid"quote`;
}

function accountWithTargets(targets) {
  return {
    id: "account-1",
    person: "Synthetic",
    category: "Broker",
    name: "Synthetic account",
    mode: "structured",
    baseCurrency: "EUR",
    cashCurrency: "EUR",
    cashKnown: true,
    cash: 0,
    targetMode: "pct",
    rebalanceMode: "full",
    assetClasses: targets.map((target, index) => ({
      id: `class-${index}`,
      name: `Class ${index + 1}`,
      target,
      holdings: [
        {
          id: `holding-${index}`,
          ticker: `SYN${index + 1}`,
          currency: "EUR",
          qty: 1,
          costBasis: 100,
          costBasisKnown: true,
          currentValue: 100,
          target: 100,
        },
      ],
    })),
  };
}

function detailConfig(account) {
  return {
    cfg: {
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      availableAssetClasses: account.assetClasses.map((assetClass) => assetClass.name),
      rebalanceThreshold: 5,
      snapshots: [
        {
          id: "snapshot-1",
          date: "2026-01-31",
          accounts: [account],
          cashflows: [],
          fxRates: {},
        },
      ],
    },
    upd: vi.fn(),
    addAssetClass: vi.fn(),
    updateAssetClass: vi.fn(),
    removeAssetClass: vi.fn(),
    reorderAssetClass: vi.fn(),
    addHolding: vi.fn(),
    updateHolding: vi.fn(),
    removeHolding: vi.fn(),
    moveHolding: vi.fn(),
    updateAccountCash: vi.fn(),
    recomputeTotals: vi.fn(),
    updateAccount: vi.fn(),
    addAvailableAssetClass: vi.fn(),
    applyIbkrImport: vi.fn(),
  };
}

function renderDetail(targets) {
  const account = accountWithTargets(targets);
  return render(
    <table>
      <tbody>
        <AccountDetail
          account={account}
          snapIdx={0}
          accountIdx={0}
          config={detailConfig(account)}
          fxRates={{}}
          privacy={false}
          dirtyMap={{}}
        />
      </tbody>
    </table>
  );
}

beforeEach(() => applyLang("en"));

afterEach(() => {
  cleanup();
  localStorage.clear();
  applyLang("en");
});

describe("Round 38 decision-honest import and target status", () => {
  it("rejects duplicate statement identities before preview", async () => {
    const account = accountWithTargets([100]);
    const view = render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={detailConfig(account)}
            fxRates={{}}
            privacy={false}
            dirtyMap={{}}
          />
        </tbody>
      </table>
    );
    const input = view.container.querySelector('input[type="file"]');

    await act(async () => {
      fireEvent.change(input, {
        target: {
          files: [
            {
              size: duplicateStatement().length,
              text: () => Promise.resolve(duplicateStatement()),
            },
          ],
        },
      });
    });

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The IBKR statement repeats position DUP in EUR and cannot be previewed."
      )
    );
    expect(
      screen.queryByRole("dialog", { name: T.netWorth.ibkr.modalTitle })
    ).not.toBeInTheDocument();
  });

  it.each([
    [
      "en",
      conflictingStatement,
      "The IBKR statement contains conflicting account, base-currency, or period declarations and cannot be previewed.",
    ],
    [
      "en",
      unterminatedStatement,
      "The IBKR statement contains an unterminated quoted field and cannot be previewed.",
    ],
    [
      "en",
      invalidQuoteStatement,
      "The IBKR statement contains invalid CSV quote placement and cannot be previewed.",
    ],
  ])("localizes strict statement-boundary failures in %s", async (locale, source, message) => {
    applyLang(locale);
    const account = accountWithTargets([100]);
    const view = render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={detailConfig(account)}
            fxRates={{}}
            privacy={false}
            dirtyMap={{}}
          />
        </tbody>
      </table>
    );
    const csv = source();

    await act(async () => {
      fireEvent.change(view.container.querySelector('input[type="file"]'), {
        target: { files: [{ size: csv.length, text: () => Promise.resolve(csv) }] },
      });
    });

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(message));
    expect(
      screen.queryByRole("dialog", { name: T.netWorth.ibkr.modalTitle })
    ).not.toBeInTheDocument();
  });

  it("labels a within-tolerance percentage plan valid and a plan outside tolerance invalid", () => {
    const valid = renderDetail([33.333333, 33.333333, 33.333333]);
    expect(screen.getByText("Targets: 99.999999% ✓")).toBeInTheDocument();
    valid.unmount();

    renderDetail([33.3333, 33.3333, 33.3333]);
    expect(screen.getByText("Targets: 99.9999% (should be 100%)")).toBeInTheDocument();
  });
});
