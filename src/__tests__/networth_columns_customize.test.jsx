import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import usePersistedState from "../hooks/usePersistedState";
import {
  defaultColumnOrder,
  defaultColumnVisibility,
  isColumnVisible,
  resolveColumnOrder,
  visibleColumnsInOrder,
} from "../features/networth/columnLayout";
import NetWorthContent, {
  categoryMoveDestinationOccupied,
} from "../features/networth/NetWorthContent";
import { categoryIdentityKey } from "../features/networth/hierarchyIdentity";
import NetWorthTab from "../features/networth/NetWorthTab";
import { installLocalStorage } from "./helpers/installLocalStorage";

const dndMock = vi.hoisted(() => ({ contexts: [] }));
const configMock = vi.hoisted(() => ({ current: null }));

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ onDragEnd, children }) => {
    dndMock.contexts.push({ onDragEnd });
    return children;
  },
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

vi.mock("../components/ui/ResizableSidebar", () => ({
  default: ({ children }) => children,
}));

vi.mock("../features/networth/NetWorthChart", () => ({ default: () => null }));
vi.mock("../features/networth/VariationChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));
vi.mock("../features/networth/AssetClassAllocationPanel", async (importOriginal) => ({
  ...(await importOriginal()),
  default: ({ visible }) => (visible ? <div data-testid="asset-allocation-panel" /> : null),
}));

vi.mock("../features/networth/useNetWorthConfig", async (importOriginal) => ({
  ...(await importOriginal()),
  useNetWorthConfig: () => configMock.current,
}));

const KEYS = {
  columnOrder: "meridian:networth:layout:columnOrder",
  columnVisibility: "meridian:networth:layout:columnVisibility",
  showAggregateCostBasis: "meridian:networth:layout:showAggregateCostBasis",
  allocationVisible: "meridian:networth:layout:assetClassAllocationVisible",
};

const EMPTY_DIRTY_MAP = { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} };

function snapshot(patch = {}) {
  return {
    id: "snap-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 100, BRL: 500 },
    persons: {},
    fxRates: { "EUR/BRL": 5 },
    groupTags: { Alex: ["Owner"] },
    groupTagWeights: { Alex: { Owner: 0.5 } },
    categoryTags: { "Alex::Broker": ["Growth"] },
    categoryAssetClasses: { "Alex::Broker": "Stocks" },
    accounts: [
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        EUR: 100,
        BRL: 500,
        tags: ["Growth"],
        assetClasses: [
          {
            id: "cls-1",
            name: "Stocks",
            target: 100,
            holdings: [
              {
                id: "holding-1",
                ticker: "VWCE",
                currency: "EUR",
                qty: 1,
                costBasis: 80,
                currentValue: 100,
              },
            ],
          },
        ],
      },
    ],
    cashflows: [],
    ...patch,
  };
}

function makeConfig({ snap: suppliedSnap, cfg: cfgPatch = {}, ...overrides } = {}) {
  const snap = suppliedSnap || snapshot();
  return {
    cfg: {
      baseCurrency: "EUR",
      displayCurrencies: ["EUR", "BRL"],
      availableTags: ["Owner", "Growth"],
      groupTagWeights: { Alex: { Owner: 0.5 } },
      availableAssetClasses: ["Stocks"],
      snapshots: [snap],
      ...cfgPatch,
    },
    isDirty: false,
    dirtyMap: EMPTY_DIRTY_MAP,
    saveDraft: () => {},
    resetDraft: () => {},
    sortedSnapshots: [snap],
    latestSnapshot: snap,
    variations: [],
    annualSummaries: {},
    ytdChange: null,
    momChange: null,
    allTimeGrowth: null,
    returnsAnalytics: null,
    duplicateSnapshot: () => {},
    updateSnapshot: () => {},
    deleteSnapshot: () => {},
    addCashflow: () => {},
    updateCashflow: () => {},
    removeCashflow: () => {},
    addAccount: () => {},
    updateAccount: () => {},
    removeAccount: () => {},
    removeGroup: () => {},
    removeCategory: () => {},
    reorderAccounts: () => {},
    moveAccount: () => {},
    moveCategory: () => {},
    updateAccountTags: () => {},
    renameGroup: () => {},
    renameCategory: () => {},
    updateGroupTags: () => {},
    updateCategoryTags: () => {},
    setAccounts: () => {},
    updateGroupTagWeight: () => {},
    addAvailableAssetClass: () => {},
    updateAccountAssetClass: () => {},
    updateCategoryAssetClass: () => {},
    refreshFxRates: () => {},
    recomputeTotals: () => {},
    updateAccountCash: () => {},
    applyIbkrImport: () => {},
    exportJSON: () => {},
    importJSON: () => true,
    upd: () => {},
    removeAvailableTag: () => {},
    renameAvailableAssetClass: () => {},
    removeAvailableAssetClass: () => {},
    mergeAvailableAssetClasses: () => {},
    ...overrides,
  };
}

function aggregateColsFromVisibility(visibility) {
  return {
    showCostBasis: visibility["agg:costBasis"] !== false,
    showValue: visibility["agg:value"] !== false,
    showPl: visibility["agg:pl"] !== false,
  };
}

function renderContent({
  initialOrder,
  initialVisibility,
  persisted = false,
  config: suppliedConfig,
} = {}) {
  const config = suppliedConfig || makeConfig();
  const displayCurrencies = config.cfg.displayCurrencies || ["EUR", "BRL"];
  const defaultOrder = initialOrder || defaultColumnOrder(displayCurrencies);
  const defaultVisibility = initialVisibility || defaultColumnVisibility();

  function ContentView({ order, setOrder, visibility, setVisibility }) {
    const tableLayout = {
      order: resolveColumnOrder(order, config.cfg.displayCurrencies),
      visibility,
      setOrder,
      setVisibility,
    };
    return (
      <NetWorthContent
        config={config}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        fxLoading={false}
        privacy={false}
        aggregateCols={aggregateColsFromVisibility(visibility)}
        tableLayout={tableLayout}
      />
    );
  }

  function LocalContentHarness() {
    const [order, setOrder] = React.useState(defaultOrder);
    const [visibility, setVisibility] = React.useState(defaultVisibility);
    return (
      <ContentView
        order={order}
        setOrder={setOrder}
        visibility={visibility}
        setVisibility={setVisibility}
      />
    );
  }

  function PersistedContentHarness() {
    const [order, setOrder] = usePersistedState(KEYS.columnOrder, defaultOrder);
    const [visibility, setVisibility] = usePersistedState(KEYS.columnVisibility, defaultVisibility);
    return (
      <ContentView
        order={order}
        setOrder={setOrder}
        visibility={visibility}
        setVisibility={setVisibility}
      />
    );
  }

  return render(persisted ? <PersistedContentHarness /> : <LocalContentHarness />);
}

function accountHeaderLabels() {
  return [...document.querySelectorAll('[data-testid^="column-header-account-tree-columns-"]')].map(
    (node) => node.querySelector("span > span:first-child").textContent
  );
}

function headerColumnIds(droppableId) {
  const prefix = `column-header-${droppableId}-`;
  return [...document.querySelectorAll(`[data-testid^="${prefix}"]`)].map((node) =>
    node.getAttribute("data-testid").slice(prefix.length)
  );
}

function flexNameCell(label) {
  return screen
    .getAllByText(label)
    .map((node) => node.closest("td"))
    .find((td) => td?.firstElementChild?.style.display === "flex");
}

function accountTreeBugSnapshot() {
  return snapshot({
    totals: { EUR: 350.5, BRL: 1752.5 },
    fxRates: { "EUR/BRL": 5 },
    accounts: [
      {
        id: "acct-cash",
        person: "Alex",
        category: "Broker",
        name: "Synthetic Broker Active [EUR]",
        baseCurrency: "EUR",
        cashCurrency: "eur",
        cash: 250.5,
        EUR: 250.5,
        BRL: 1252.5,
        tags: [],
        assetClasses: [],
      },
      {
        id: "acct-holdings",
        person: "Alex",
        category: "Broker",
        name: "Holdings",
        baseCurrency: "EUR",
        EUR: 100,
        BRL: 500,
        tags: [],
        assetClasses: [
          {
            id: "cls-1",
            name: "Stocks",
            target: 100,
            holdings: [
              {
                id: "holding-1",
                ticker: "VWCE",
                currency: "EUR",
                qty: 1,
                costBasis: 80,
                currentValue: 100,
              },
            ],
          },
        ],
      },
    ],
  });
}

beforeEach(() => {
  installLocalStorage();
  cleanup();
  dndMock.contexts.length = 0;
  configMock.current = makeConfig();
});

describe("Net Worth customizable columns", () => {
  it("registers and clears Net Worth draft dirtiness at the app boundary", () => {
    configMock.current = makeConfig({ isDirty: true });
    const onDirtyChange = vi.fn();

    const view = render(<NetWorthTab privacy={false} onDirtyChange={onDirtyChange} />);

    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    view.unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("resolves saved order by appending missing currencies and keeping removed currencies hidden", () => {
    expect(
      resolveColumnOrder(["agg:value", "cur:USD", "unknown", "pct", "cur:EUR"], ["EUR", "BRL"])
    ).toEqual([
      "agg:value",
      "cur:USD",
      "pct",
      "cur:EUR",
      "cur:BRL",
      "agg:costBasis",
      "agg:pl",
      "assetClass",
      "tags",
    ]);
  });

  it("checks visibility for active currencies, removed currencies, and atomic columns", () => {
    expect(isColumnVisible("cur:EUR", {}, ["EUR"])).toBe(true);
    expect(isColumnVisible("cur:EUR", {}, ["BRL"])).toBe(false);
    expect(isColumnVisible("pct", { pct: false }, [])).toBe(false);
  });

  it("filters meta columns out for breakdown tables while keeping them for AccountTree", () => {
    const order = resolveColumnOrder(
      ["tags", "cur:EUR", "assetClass", "agg:value", "pct", "agg:costBasis", "agg:pl"],
      ["EUR", "BRL"]
    );
    const visibility = defaultColumnVisibility();

    expect(visibleColumnsInOrder(order, visibility, ["EUR", "BRL"])).toEqual([
      "tags",
      "cur:EUR",
      "assetClass",
      "agg:value",
      "pct",
      "agg:costBasis",
      "agg:pl",
      "cur:BRL",
    ]);
    expect(
      visibleColumnsInOrder(order, visibility, ["EUR", "BRL"], { includeMeta: false })
    ).toEqual(["cur:EUR", "agg:value", "pct", "agg:costBasis", "agg:pl", "cur:BRL"]);
  });

  it("renders the AccountTree header in persisted order and stores DnD reorder updates", async () => {
    renderContent({
      initialOrder: [
        "tags",
        "pct",
        "cur:EUR",
        "agg:value",
        "assetClass",
        "agg:costBasis",
        "agg:pl",
      ],
      persisted: true,
    });

    expect(accountHeaderLabels().slice(0, 4)).toEqual(["Tags", "% of Total", "EUR", "Value"]);

    act(() => {
      dndMock.contexts[0].onDragEnd({
        type: "COLUMN",
        source: { droppableId: "account-tree-columns", index: 1 },
        destination: { droppableId: "account-tree-columns", index: 0 },
      });
    });

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem(KEYS.columnOrder)).slice(0, 2)).toEqual([
        "pct",
        "tags",
      ]);
    });
  });

  it("renders meta columns only in AccountTree headers, not breakdown headers", () => {
    renderContent();

    expect(headerColumnIds("account-tree-columns")).toEqual(
      expect.arrayContaining(["assetClass", "tags"])
    );
    expect(headerColumnIds("asset-class-columns")).not.toEqual(
      expect.arrayContaining(["assetClass", "tags"])
    );
    expect(headerColumnIds("tag-owner-columns")).not.toEqual(
      expect.arrayContaining(["assetClass", "tags"])
    );
    expect(headerColumnIds("tag-general-columns")).not.toEqual(
      expect.arrayContaining(["assetClass", "tags"])
    );
  });

  it("does not enter AccountTree name edit from drag handles or chevrons", () => {
    renderContent();

    for (const label of ["Alex", "Broker", "IBKR"]) {
      const cell = flexNameCell(label);
      const controls = [...cell.querySelectorAll("[data-name-edit-exclude]")];
      expect(controls.length).toBeGreaterThanOrEqual(2);

      for (const control of controls) {
        fireEvent.doubleClick(control);
        expect(cell.querySelector("input")).toBeNull();
      }
    }
  });

  it("still enters AccountTree name edit from the name text", () => {
    renderContent();

    for (const label of ["Alex", "Broker", "IBKR"]) {
      const cell = flexNameCell(label);
      fireEvent.doubleClick(cell.querySelector('[title="Double-click to edit"]'));

      const input = cell.querySelector("input");
      expect(input).not.toBeNull();
      fireEvent.keyDown(input, { key: "Escape" });
      expect(cell.querySelector("input")).toBeNull();
    }
  });

  it("lets a cash-only account edit the source cash-currency cell", () => {
    const updateAccountCash = vi.fn();
    const recomputeTotals = vi.fn();
    renderContent({
      config: makeConfig({
        snap: accountTreeBugSnapshot(),
        updateAccountCash,
        recomputeTotals,
      }),
    });

    const eurCell = screen.getByTestId("account-tree-account-acct-cash-EUR");
    const editable = eurCell.querySelector('[title="Double-click to edit"]');
    expect(editable).not.toBeNull();

    fireEvent.doubleClick(editable);
    const input = eurCell.querySelector("input");
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: "500" } });
    fireEvent.blur(input);

    expect(updateAccountCash).toHaveBeenCalledWith(0, 0, 500, "EUR");
    expect(recomputeTotals).toHaveBeenCalledWith(0);
  });

  it("keeps a cash-only account cost basis read-only and equal to cash", () => {
    renderContent({
      config: makeConfig({
        snap: accountTreeBugSnapshot(),
      }),
    });

    const costCell = screen.getByTestId("account-tree-account-acct-cash-costBasis");
    expect(costCell).toHaveTextContent("€251");
    expect(costCell.querySelector('[title="Double-click to edit"]')).toBeNull();
  });

  it("displays editable account cost basis in the account base currency", () => {
    const updateAccount = vi.fn();
    renderContent({
      config: makeConfig({
        snap: snapshot({
          totals: { EUR: 180, BRL: 900 },
          fxRates: { "USD/EUR": 0.9, "EUR/BRL": 5 },
          accounts: [
            {
              id: "acct-usd",
              person: "Alex",
              category: "Broker",
              name: "USD Broker",
              baseCurrency: "USD",
              USD: 200,
              EUR: 180,
              BRL: 900,
              costBasis: 100,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
        updateAccount,
      }),
    });

    const costCell = screen.getByTestId("account-tree-account-acct-usd-costBasis");
    expect(costCell.textContent).toContain("$100");
    expect(costCell.textContent).not.toContain("\u20AC90");

    fireEvent.doubleClick(costCell.querySelector('[title="Double-click to edit"]'));
    const input = costCell.querySelector("input");
    expect(input).toHaveValue("100");
    fireEvent.change(input, { target: { value: "125" } });
    fireEvent.blur(input);

    expect(updateAccount).toHaveBeenCalledWith(0, 0, { costBasis: 125 });
  });

  it("lets a direct account with zero placeholder cash edit missing cost basis from the AccountTree", () => {
    const updateAccount = vi.fn();
    renderContent({
      config: makeConfig({
        snap: snapshot({
          totals: { EUR: 100, BRL: 500 },
          accounts: [
            {
              id: "acct-direct",
              person: "Alex",
              category: "Broker",
              name: "Manual Broker",
              baseCurrency: "EUR",
              EUR: 100,
              BRL: 500,
              cash: 0,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
        updateAccount,
      }),
    });

    const costCell = screen.getByTestId("account-tree-account-acct-direct-costBasis");
    expect(screen.getByTestId("account-tree-account-acct-direct-costBasis-missing")).not.toBeNull();
    const editable = costCell.querySelector('[title="Double-click to edit"]');
    expect(editable).not.toBeNull();

    fireEvent.doubleClick(editable);
    const input = costCell.querySelector("input");
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: "80" } });
    fireEvent.blur(input);

    expect(updateAccount).toHaveBeenCalledWith(0, 0, { costBasis: 80 });
  });

  it("clears an account cost-basis override from the AccountTree", () => {
    const updateAccount = vi.fn();
    renderContent({
      config: makeConfig({
        snap: snapshot({
          totals: { EUR: 100, BRL: 500 },
          accounts: [
            {
              id: "acct-direct",
              person: "Alex",
              category: "Broker",
              name: "Manual Broker",
              baseCurrency: "EUR",
              EUR: 100,
              BRL: 500,
              costBasis: 80,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
        updateAccount,
      }),
    });

    const costCell = screen.getByTestId("account-tree-account-acct-direct-costBasis");
    const editable = costCell.querySelector('[title="Double-click to edit"]');
    fireEvent.doubleClick(editable);
    const input = costCell.querySelector("input");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);

    expect(updateAccount).toHaveBeenCalledWith(0, 0, { costBasis: undefined });
  });

  it("shows a visible AccountTree validation error for malformed account cost basis", () => {
    const updateAccount = vi.fn();
    renderContent({
      config: makeConfig({
        snap: snapshot({
          totals: { EUR: 100, BRL: 500 },
          accounts: [
            {
              id: "acct-direct",
              person: "Alex",
              category: "Broker",
              name: "Manual Broker",
              baseCurrency: "EUR",
              EUR: 100,
              BRL: 500,
              costBasis: 80,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
        updateAccount,
      }),
    });

    const costCell = screen.getByTestId("account-tree-account-acct-direct-costBasis");
    fireEvent.doubleClick(costCell.querySelector('[title="Double-click to edit"]'));
    const input = costCell.querySelector("input");
    fireEvent.change(input, { target: { value: "80abc" } });
    fireEvent.blur(input);

    expect(updateAccount).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby");
    expect(costCell).toHaveTextContent("Invalid number");
  });

  it("keeps holdings-derived account cost basis read-only in the AccountTree", () => {
    renderContent({ config: makeConfig({ snap: accountTreeBugSnapshot() }) });

    const costCell = screen.getByTestId("account-tree-account-acct-holdings-costBasis");
    expect(costCell.querySelector('[title="Double-click to edit"]')).toBeNull();
  });

  it("keeps cash-only converted currency cells read-only with a cash tooltip", () => {
    renderContent({ config: makeConfig({ snap: accountTreeBugSnapshot() }) });

    const brlCell = screen.getByTestId("account-tree-account-acct-cash-BRL");
    expect(brlCell.querySelector('[title="Auto-computed from cash"]')).not.toBeNull();
    expect(brlCell.querySelector('[title="Double-click to edit"]')).toBeNull();
  });

  it("keeps holdings-derived account currency cells read-only with a holdings tooltip", () => {
    renderContent({ config: makeConfig({ snap: accountTreeBugSnapshot() }) });

    const eurCell = screen.getByTestId("account-tree-account-acct-holdings-EUR");
    const brlCell = screen.getByTestId("account-tree-account-acct-holdings-BRL");
    expect(eurCell.querySelector('[title="Auto-computed from holdings"]')).not.toBeNull();
    expect(brlCell.querySelector('[title="Auto-computed from holdings"]')).not.toBeNull();
    expect(eurCell.querySelector('[title="Double-click to edit"]')).toBeNull();
    expect(brlCell.querySelector('[title="Double-click to edit"]')).toBeNull();
  });

  it("hides a disabled column header and data cells across the rendered sub-tables", () => {
    renderContent({ initialVisibility: { ...defaultColumnVisibility(), "agg:value": false } });

    expect(screen.queryByTestId("column-header-account-tree-columns-agg:value")).toBeNull();
    expect(screen.queryByTestId("account-tree-account-acct-1-value")).toBeNull();
    expect(screen.queryByTestId("asset-account-acct-1-value")).toBeNull();
    expect(screen.queryByTestId("tag-account-acct-1-value")).toBeNull();
  });

  it("preserves meta column slots when dragging visible financial columns in a breakdown", async () => {
    renderContent({
      initialOrder: [
        "cur:EUR",
        "assetClass",
        "cur:BRL",
        "tags",
        "agg:costBasis",
        "agg:value",
        "agg:pl",
        "pct",
      ],
      persisted: true,
    });

    const breakdownDragContext = dndMock.contexts[dndMock.contexts.length - 1];
    act(() => {
      breakdownDragContext.onDragEnd({
        type: "COLUMN",
        source: { droppableId: "asset-class-columns", index: 2 },
        destination: { droppableId: "asset-class-columns", index: 0 },
      });
    });

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem(KEYS.columnOrder))).toEqual([
        "agg:costBasis",
        "assetClass",
        "cur:EUR",
        "tags",
        "cur:BRL",
        "agg:value",
        "agg:pl",
        "pct",
      ]);
    });
  });

  it("requires confirmation before a category drag changes ownership", () => {
    const moveCategory = vi.fn();
    const snap = snapshot({
      groupTags: { Alex: ["Alex owner"], Blair: ["Blair owner"] },
      groupTagWeights: { Alex: { "Alex owner": 0.5 }, Blair: { "Blair owner": 0.5 } },
      accounts: [
        { id: "acct-a", mode: "manual", person: "Alex", category: "Broker", name: "A", EUR: 10 },
        { id: "acct-b", mode: "manual", person: "Blair", category: "Cash", name: "B", EUR: 20 },
      ],
    });
    renderContent({ config: makeConfig({ snap, moveCategory }) });

    act(() => {
      dndMock.contexts[0].onDragEnd({
        source: { index: 1 },
        destination: { index: 3 },
      });
    });

    expect(moveCategory).not.toHaveBeenCalled();
    expect(screen.getByTestId("ownership-move-confirm")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Move anyway" }));
    expect(moveCategory).toHaveBeenCalledWith("snap-1", "Alex", "Broker", "Blair", ["acct-a"]);
  });

  it("explains a rejected category collision without mutating", () => {
    const moveCategory = vi.fn();
    const snap = snapshot({
      accounts: [
        { id: "acct-a", mode: "manual", person: "Alex", category: "Broker", name: "A", EUR: 10 },
        { id: "acct-b", mode: "manual", person: "Blair", category: "broker", name: "B", EUR: 20 },
      ],
    });
    renderContent({ config: makeConfig({ snap, moveCategory }) });

    act(() => {
      dndMock.contexts[0].onDragEnd({
        source: { index: 1 },
        destination: { index: 3 },
      });
    });

    expect(moveCategory).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/already has this category/i);
    expect(
      categoryMoveDestinationOccupied(
        { accounts: [], categoryTags: { [categoryIdentityKey("Blair", "Broker")]: [] } },
        "Blair",
        "broker"
      )
    ).toBe(true);
  });

  it("migrates legacy aggregate visibility into the new columnVisibility key on mount", async () => {
    localStorage.setItem(KEYS.showAggregateCostBasis, JSON.stringify(false));

    render(<NetWorthTab privacy={false} />);

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem(KEYS.columnVisibility))["agg:costBasis"]).toBe(false);
    });
  });

  it("preserves reordered and hidden columns across unmount and remount", async () => {
    const first = render(<NetWorthTab privacy={false} />);

    fireEvent.click(screen.getByLabelText("% of Total"));
    act(() => {
      dndMock.contexts[0].onDragEnd({
        type: "COLUMN",
        source: { droppableId: "account-tree-columns", index: 1 },
        destination: { droppableId: "account-tree-columns", index: 0 },
      });
    });

    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem(KEYS.columnVisibility)).pct).toBe(false);
      expect(JSON.parse(localStorage.getItem(KEYS.columnOrder)).slice(0, 2)).toEqual([
        "cur:BRL",
        "cur:EUR",
      ]);
    });
    first.unmount();
    cleanup();
    dndMock.contexts.length = 0;

    render(<NetWorthTab privacy={false} />);

    expect(accountHeaderLabels().slice(0, 2)).toEqual(["BRL", "EUR"]);
    expect(screen.queryByTestId("column-header-account-tree-columns-pct")).toBeNull();
  });

  it("toggles the asset-class allocation panel from the sidebar via lifted state", async () => {
    render(<NetWorthTab privacy={false} />);

    const toggle = screen.getByTestId("asset-allocation-visible-toggle");
    expect(toggle.checked).toBe(false);
    expect(screen.queryByTestId("asset-allocation-panel")).toBeNull();

    fireEvent.click(toggle);
    expect(await screen.findByTestId("asset-allocation-panel")).toBeInTheDocument();
    expect(screen.getByTestId("asset-allocation-visible-toggle").checked).toBe(true);
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem(KEYS.allocationVisible))).toBe(true);
    });

    fireEvent.click(screen.getByTestId("asset-allocation-visible-toggle"));
    await waitFor(() => {
      expect(screen.queryByTestId("asset-allocation-panel")).toBeNull();
    });
    expect(JSON.parse(localStorage.getItem(KEYS.allocationVisible))).toBe(false);
  });

  it("honors the legacy allocation-visible default and keeps the new key device-local", () => {
    localStorage.setItem(
      "meridian:networth:layout:assetClassAllocationChartsVisible",
      JSON.stringify(true)
    );

    render(<NetWorthTab privacy={false} />);

    expect(screen.getByTestId("asset-allocation-visible-toggle").checked).toBe(true);
    expect(screen.getByTestId("asset-allocation-panel")).toBeInTheDocument();
  });
});
