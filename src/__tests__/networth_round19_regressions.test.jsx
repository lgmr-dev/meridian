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

vi.mock("../features/networth/NetWorthChart", () => ({ default: () => null }));
vi.mock("../features/networth/VariationChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));
vi.mock("../features/networth/ibkr/ImportModal", () => ({ default: () => null }));

import { applyLang } from "../i18n";
import AccountDetail from "../features/networth/AccountDetail";
import CashflowEditor from "../features/networth/CashflowEditor";
import NetWorthContent from "../features/networth/NetWorthContent";
import NetWorthSidebar from "../features/networth/NetWorthSidebar";

const EMPTY_DIRTY_MAP = { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} };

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

function snapshot(account, patch = {}) {
  return {
    id: "snap-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: null, USD: null },
    persons: {},
    fxRates: {},
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    accounts: account ? [account] : [],
    cashflows: [],
    ...patch,
  };
}

function contentConfig(account, overrides = {}) {
  const snap = snapshot(account);
  return {
    cfg: {
      schemaVersion: 1,
      baseCurrency: "EUR",
      displayCurrencies: ["EUR", "USD"],
      availableTags: [],
      availableAssetClasses: ["Equity"],
      groupTagWeights: {},
      snapshots: [snap],
    },
    isDirty: false,
    dirtyMap: EMPTY_DIRTY_MAP,
    saveDraft: vi.fn(),
    resetDraft: vi.fn(),
    sortedSnapshots: [snap],
    latestSnapshot: snap,
    variations: [],
    annualSummaries: {},
    ytdChange: null,
    momChange: null,
    allTimeGrowth: null,
    returnsAnalytics: null,
    duplicateSnapshot: vi.fn(),
    updateSnapshot: vi.fn(),
    deleteSnapshot: vi.fn(),
    addCashflow: vi.fn(),
    updateCashflow: vi.fn(),
    removeCashflow: vi.fn(),
    addAccount: vi.fn(),
    updateAccount: vi.fn(),
    removeAccount: vi.fn(),
    removeGroup: vi.fn(),
    removeCategory: vi.fn(),
    reorderAccounts: vi.fn(),
    moveAccount: vi.fn(),
    moveCategory: vi.fn(),
    updateAccountTags: vi.fn(),
    renameGroup: vi.fn(),
    renameCategory: vi.fn(),
    updateGroupTags: vi.fn(),
    updateCategoryTags: vi.fn(),
    setAccounts: vi.fn(),
    updateGroupTagWeight: vi.fn(),
    addAvailableAssetClass: vi.fn(),
    updateAccountAssetClass: vi.fn(),
    updateCategoryAssetClass: vi.fn(),
    addAssetClass: vi.fn(),
    updateAssetClass: vi.fn(),
    removeAssetClass: vi.fn(),
    addHolding: vi.fn(),
    updateHolding: vi.fn(),
    removeHolding: vi.fn(),
    moveHolding: vi.fn(),
    applyIbkrImport: vi.fn(),
    updateAccountCash: vi.fn(),
    refreshFxRates: vi.fn(),
    recomputeTotals: vi.fn(),
    exportJSON: vi.fn(),
    importJSON: vi.fn(),
    ...overrides,
  };
}

function renderContent(config) {
  return render(
    <NetWorthContent
      config={config}
      viewingSnapshotIdx={0}
      setViewingSnapshotIdx={vi.fn()}
      fxLoading={false}
      privacy={false}
    />
  );
}

beforeEach(() => {
  installLocalStorage();
  applyLang("en");
});

afterEach(() => {
  cleanup();
  applyLang("en");
  vi.restoreAllMocks();
});

describe("Round 19 source-integrity regression", () => {
  it.each([
    ["null", null],
    ["empty", ""],
  ])("keeps %s structured cash unavailable and inert in the Account Tree", (_shape, cash) => {
    const account = {
      id: "acct-unknown",
      person: "Synthetic",
      category: "Broker",
      name: "Unknown cash account",
      mode: "structured",
      baseCurrency: "EUR",
      cashCurrency: "EUR",
      cashKnown: true,
      cash,
      EUR: null,
      USD: null,
      assetClasses: [],
    };
    const config = contentConfig(account);
    renderContent(config);

    const cell = screen.getByTestId("account-tree-account-acct-unknown-EUR");
    expect(cell).toHaveTextContent("—");
    const trigger = within(cell).getByRole("button", { name: /cash/i });
    fireEvent.doubleClick(trigger);
    const input = within(cell).getByRole("textbox", { name: /cash/i });
    expect(input).toHaveValue("");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(config.updateAccountCash).not.toHaveBeenCalled();
  });

  it("keeps an explicit structured cash zero visible and editable as zero", () => {
    const account = {
      id: "acct-zero",
      person: "Synthetic",
      category: "Broker",
      name: "Zero cash account",
      mode: "structured",
      baseCurrency: "EUR",
      cashCurrency: "EUR",
      cashKnown: true,
      cash: 0,
      EUR: 0,
      USD: 0,
      assetClasses: [],
    };
    renderContent(contentConfig(account));

    const cell = screen.getByTestId("account-tree-account-acct-zero-EUR");
    fireEvent.doubleClick(within(cell).getByRole("button", { name: /cash/i }));
    expect(within(cell).getByRole("textbox", { name: /cash/i })).toHaveValue("0");
  });
});

describe("Round 19 programmatic names and states", () => {
  it("exposes the selected Net Worth view and variation currency", () => {
    renderContent(contentConfig(null));

    const viewGroup = screen.getByRole("group", { name: /net worth view/i });
    expect(within(viewGroup).getByRole("button", { name: "Data" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(within(viewGroup).getByRole("button", { name: "Instructions" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    const currencyGroup = screen.getByRole("group", { name: /period variation currency/i });
    expect(within(currencyGroup).getByRole("button", { name: "EUR" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("exposes non-private account mode choices and names editable financial fields", () => {
    const account = {
      id: "acct-1",
      person: "Synthetic",
      category: "Broker",
      name: "Synthetic account",
      mode: "structured",
      baseCurrency: "EUR",
      cashCurrency: "EUR",
      cashKnown: true,
      cash: 10,
      targetMode: "pct",
      rebalanceMode: "invest",
      assetClasses: [
        {
          id: "class-1",
          name: "Equity",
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
    };
    const cfg = contentConfig(account);
    render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={cfg}
            fxRates={{}}
            privacy={false}
            dirtyMap={{ holdings: {} }}
          />
        </tbody>
      </table>
    );

    const rebalance = screen.getByRole("group", { name: /rebalance mode/i });
    expect(within(rebalance).getByRole("button", { name: /invest only/i })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const target = screen.getByRole("group", { name: /target mode/i });
    expect(within(target).getByRole("button", { name: "%" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    fireEvent.click(screen.getByRole("button", { name: "EDIT" }));
    expect(screen.getByRole("textbox", { name: /quantity.*SYN/i })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /cash/i })).toBeInTheDocument();
  });

  it("names cashflow and tag inputs explicitly", () => {
    const snap = snapshot(null, {
      cashflows: [
        { id: "flow-1", date: "2026-01-15", amount: 10, currency: "EUR", note: "Salary" },
      ],
    });
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
    const view = render(
      <>
        <CashflowEditor
          snapshot={snap}
          snapIdx={1}
          periodStartDate="2025-12-31"
          baseCurrency="EUR"
          displayCurrencies={["EUR"]}
          persons={[]}
          addCashflow={vi.fn()}
          updateCashflow={vi.fn()}
          removeCashflow={vi.fn()}
        />
        <NetWorthSidebar
          config={{
            cfg: {
              baseCurrency: "EUR",
              displayCurrencies: ["EUR"],
              availableTags: [],
              availableAssetClasses: [],
              snapshots: [snap],
            },
            isDirty: false,
            upd: vi.fn(),
            exportJSON: vi.fn(),
            importJSON: vi.fn(),
            resetDraft: vi.fn(),
            removeAvailableTag: vi.fn(),
            addAvailableAssetClass: vi.fn(),
            renameAvailableAssetClass: vi.fn(),
            removeAvailableAssetClass: vi.fn(),
            mergeAvailableAssetClasses: vi.fn(),
          }}
        />
      </>
    );

    expect(view.container.querySelector('input[type="date"]')).toHaveAccessibleName("Date");
    expect(screen.getByRole("combobox", { name: "Owner" })).toBeInTheDocument();
    expect(view.container.querySelector('input[placeholder="Tag name…"]')).toHaveAccessibleName(
      "Tag name…"
    );
  });
});
