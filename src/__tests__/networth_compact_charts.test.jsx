import { cleanup, render, screen, within } from "@testing-library/react";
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
  default: ({ compact }) => (
    <div data-testid="networth-chart" data-compact={compact ? "true" : "false"} />
  ),
}));
vi.mock("../features/networth/VariationChart", () => ({
  default: ({ compact }) => (
    <div data-testid="variation-chart" data-compact={compact ? "true" : "false"} />
  ),
}));
vi.mock("../features/networth/ReturnsChart", () => ({
  default: ({ compact }) => (
    <div data-testid="returns-chart" data-compact={compact ? "true" : "false"} />
  ),
}));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));

const EMPTY_DIRTY_MAP = { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} };

function snapshot({ id, date, label, eur }) {
  return {
    id,
    date,
    label,
    totals: { EUR: eur, BRL: eur * 5 },
    persons: {},
    fxRates: { "EUR/BRL": 5 },
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    accounts: [],
    cashflows: [],
  };
}

function makeConfig({ snapshots, variations, returnsAnalytics }) {
  return {
    cfg: {
      baseCurrency: "EUR",
      displayCurrencies: ["EUR", "BRL"],
      availableTags: [],
      groupTagWeights: {},
      availableAssetClasses: [],
      snapshots,
    },
    isDirty: false,
    dirtyMap: EMPTY_DIRTY_MAP,
    saveDraft: () => {},
    resetDraft: () => {},
    sortedSnapshots: snapshots,
    latestSnapshot: snapshots[snapshots.length - 1],
    variations,
    annualSummaries: {},
    ytdChange: null,
    momChange: null,
    allTimeGrowth: null,
    returnsAnalytics,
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

function renderContent(snapshots, variations = [], returnsAnalytics = null) {
  const displayCurrencies = ["EUR", "BRL"];
  const visibility = defaultColumnVisibility();
  const tableLayout = {
    order: resolveColumnOrder(defaultColumnOrder(displayCurrencies), displayCurrencies),
    visibility,
    setOrder: () => {},
    setVisibility: () => {},
  };

  return render(
    <NetWorthContent
      config={makeConfig({ snapshots, variations, returnsAnalytics })}
      viewingSnapshotIdx={null}
      setViewingSnapshotIdx={() => {}}
      fxLoading={false}
      privacy={false}
      aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      tableLayout={tableLayout}
    />
  );
}

beforeEach(() => {
  installLocalStorage();
  cleanup();
});

describe("Net Worth compact chart band", () => {
  it("renders compact net-worth and variation charts after the stat cards when history has two points", () => {
    const snapshots = [
      snapshot({ id: "jan", date: "2026-01-31", label: "31/01/2026", eur: 100 }),
      snapshot({ id: "feb", date: "2026-02-28", label: "28/02/2026", eur: 110 }),
    ];
    const variations = [{ label: "28/02/2026", deltas: { EUR: 10, BRL: 50 } }];
    const returnsAnalytics = {
      perPeriod: [
        {
          openDate: "2026-01-31",
          closeDate: "2026-02-28",
          r: 0.1,
          simpleReturn: 0.1,
        },
      ],
    };

    renderContent(snapshots, variations, returnsAnalytics);

    const band = screen.getByTestId("networth-compact-chart-band");
    expect(
      screen.getByText("Net Worth (EUR)").compareDocumentPosition(band) &
        globalThis.Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(within(band).getByTestId("networth-chart")).toHaveAttribute("data-compact", "true");
    expect(within(band).getByTestId("variation-chart")).toHaveAttribute("data-compact", "true");
    expect(within(band).queryByTestId("returns-chart")).toBeNull();
  });

  it("does not render the compact chart band until both charts have at least two points", () => {
    const snapshots = [snapshot({ id: "jan", date: "2026-01-31", label: "31/01/2026", eur: 100 })];

    renderContent(snapshots);

    expect(screen.queryByTestId("networth-compact-chart-band")).toBeNull();
  });

  it("renders an overflowed finite snapshot delta as neutral unavailable", () => {
    const first = {
      ...snapshot({ id: "jan", date: "2026-01-31", label: "31/01/2026", eur: 0 }),
      totals: { EUR: -1e308, BRL: 0 },
    };
    const second = {
      ...snapshot({ id: "feb", date: "2026-02-28", label: "28/02/2026", eur: 0 }),
      totals: { EUR: 1e308, BRL: 0 },
    };

    renderContent([first, second]);

    const table = screen.getByText("ALL SNAPSHOTS").nextElementSibling.querySelector("table");
    const rows = within(table).getAllByRole("row");
    const firstVariation = within(rows[1]).getAllByRole("cell")[3];
    const overflowedVariation = within(rows[2]).getAllByRole("cell")[3];
    expect(overflowedVariation).toHaveTextContent("—");
    expect(overflowedVariation).not.toHaveTextContent("+");
    expect(overflowedVariation.style.color).toBe(firstVariation.style.color);
  });
});
