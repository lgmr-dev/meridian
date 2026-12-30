import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultColumnOrder,
  defaultColumnVisibility,
  resolveColumnOrder,
} from "../features/networth/columnLayout";
import NetWorthContent from "../features/networth/NetWorthContent";
import { installLocalStorage } from "./helpers/installLocalStorage";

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

vi.mock("../features/networth/NetWorthChart", () => ({
  default: () => <div data-testid="networth-chart" />,
}));
vi.mock("../features/networth/VariationChart", () => ({
  default: () => <div data-testid="variation-chart" />,
}));
vi.mock("../features/networth/ReturnsChart", () => ({
  default: () => <div data-testid="returns-chart" />,
}));
vi.mock("../features/networth/AssetClassAllocationPanel", async (importOriginal) => ({
  ...(await importOriginal()),
  default: ({ visible }) =>
    visible ? <div data-testid="asset-allocation-panel">GLOBAL ASSET CLASS ALLOCATION</div> : null,
}));

const EMPTY_DIRTY_MAP = { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} };

function snapshot({ id, date, label, eur }) {
  return {
    id,
    date,
    label,
    totals: { EUR: eur },
    persons: {},
    fxRates: {},
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    accounts: [
      {
        id: `acct-${id}`,
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        EUR: eur,
        assetClass: "Stocks",
        assetClasses: [],
      },
    ],
    cashflows: [],
  };
}

function config() {
  const snapshots = [
    snapshot({ id: "jan", date: "2026-01-31", label: "31/01/2026", eur: 100 }),
    snapshot({ id: "feb", date: "2026-02-28", label: "28/02/2026", eur: 120 }),
  ];
  return {
    cfg: {
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      availableTags: [],
      groupTagWeights: {},
      availableAssetClasses: ["Stocks"],
      snapshots,
    },
    isDirty: false,
    dirtyMap: EMPTY_DIRTY_MAP,
    saveDraft: () => {},
    resetDraft: () => {},
    sortedSnapshots: snapshots,
    latestSnapshot: snapshots[1],
    variations: [{ label: "28/02/2026", deltas: { EUR: 20 } }],
    annualSummaries: {},
    ytdChange: null,
    momChange: null,
    allTimeGrowth: null,
    returnsAnalytics: {
      perPeriod: [
        {
          openDate: "2026-01-31",
          closeDate: "2026-02-28",
          openValue: 100,
          closeValue: 120,
          netFlow: 0,
          r: 0.2,
          simpleReturn: 0.2,
        },
      ],
    },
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
    refreshAllFxRates: () => {},
    recomputeTotals: () => {},
    updateAccountCash: () => {},
    applyIbkrImport: () => {},
  };
}

function renderContent() {
  const displayCurrencies = ["EUR"];
  const tableLayout = {
    order: resolveColumnOrder(defaultColumnOrder(displayCurrencies), displayCurrencies),
    visibility: defaultColumnVisibility(),
    setOrder: () => {},
    setVisibility: () => {},
  };
  return render(
    <NetWorthContent
      config={config()}
      viewingSnapshotIdx={null}
      setViewingSnapshotIdx={() => {}}
      fxLoading={false}
      privacy={false}
      aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      tableLayout={tableLayout}
      assetClassAllocationVisible={true}
    />
  );
}

beforeEach(() => {
  installLocalStorage();
  cleanup();
});

describe("Net Worth returns breakdown regression", () => {
  it("keeps RETURNS BREAKDOWN BY PERIOD rendered after allocation chart controls", () => {
    renderContent();

    const allocationTitle = screen.getByText("GLOBAL ASSET CLASS ALLOCATION");
    const returnsChartTitle = screen.getByText("CUMULATIVE TWR vs SIMPLE RETURN");
    const returnsBreakdownTitle = screen.getByText("RETURNS BREAKDOWN BY PERIOD");

    expect(
      allocationTitle.compareDocumentPosition(returnsBreakdownTitle) &
        globalThis.Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      returnsChartTitle.compareDocumentPosition(returnsBreakdownTitle) &
        globalThis.Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getByText("31/01/26 \u2192 28/02/26")).toBeInTheDocument();
    expect(screen.getAllByText("+20.00%")).toHaveLength(2);
  });
});
