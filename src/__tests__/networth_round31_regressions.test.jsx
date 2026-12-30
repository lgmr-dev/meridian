import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyLang } from "../i18n";
import { defaultColumnOrder, defaultColumnVisibility } from "../features/networth/columnLayout";
import NetWorthContent from "../features/networth/NetWorthContent";
import { installLocalStorage } from "./helpers/installLocalStorage";

const dndMock = vi.hoisted(() => ({ contexts: [] }));

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ onDragEnd, children }) => {
    dndMock.contexts.push({ onDragEnd });
    return children;
  },
  Droppable: ({ children }) =>
    children({ innerRef: () => {}, droppableProps: {}, placeholder: null }),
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

vi.mock("../features/networth/NetWorthChart", () => ({ default: () => null }));
vi.mock("../features/networth/VariationChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));
vi.mock("../features/networth/AssetClassAllocationPanel", () => ({ default: () => null }));

const EMPTY_DIRTY_MAP = { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} };

function account(id, name, ticker, value) {
  return {
    id,
    mode: "structured",
    person: "Alex",
    category: "Broker",
    name,
    baseCurrency: "EUR",
    cashCurrency: "EUR",
    cash: 0,
    EUR: value,
    tags: [],
    assetClasses: [
      {
        id: `class-${id}`,
        name: "Equity",
        target: 100,
        holdings: [
          {
            id: `holding-${id}`,
            ticker,
            currency: "EUR",
            qty: 1,
            costBasis: value,
            currentValue: value,
          },
        ],
      },
    ],
  };
}

function ContentHarness() {
  const [accounts, setAccounts] = React.useState([
    account("account-a", "Account A", "AAA", 100),
    account("account-b", "Account B", "BBB", 200),
  ]);
  const snap = {
    id: "snapshot-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 300 },
    persons: {},
    fxRates: {},
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    accounts,
    cashflows: [],
  };
  const noop = () => {};
  const config = {
    cfg: {
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      availableTags: [],
      availableAssetClasses: ["Equity"],
      groupTagWeights: {},
      snapshots: [snap],
    },
    isDirty: false,
    dirtyMap: EMPTY_DIRTY_MAP,
    saveDraft: noop,
    resetDraft: noop,
    sortedSnapshots: [snap],
    latestSnapshot: snap,
    variations: [],
    annualSummaries: {},
    ytdChange: null,
    momChange: null,
    allTimeGrowth: null,
    returnsAnalytics: null,
    duplicateSnapshot: noop,
    updateSnapshot: noop,
    deleteSnapshot: noop,
    addCashflow: noop,
    updateCashflow: noop,
    removeCashflow: noop,
    addAccount: noop,
    updateAccount: noop,
    removeAccount: noop,
    removeGroup: noop,
    removeCategory: noop,
    reorderAccounts: (_snapIdx, fromIdx, toIdx) => {
      setAccounts((current) => {
        const next = [...current];
        const [moved] = next.splice(fromIdx, 1);
        next.splice(toIdx, 0, moved);
        return next;
      });
    },
    moveAccount: noop,
    moveCategory: noop,
    updateAccountTags: noop,
    renameGroup: noop,
    renameCategory: noop,
    updateGroupTags: noop,
    updateCategoryTags: noop,
    setAccounts: noop,
    updateGroupTagWeight: noop,
    addAvailableAssetClass: noop,
    addAssetClass: noop,
    updateAssetClass: noop,
    removeAssetClass: noop,
    addHolding: noop,
    updateHolding: noop,
    removeHolding: noop,
    moveHolding: noop,
    reorderAssetClass: noop,
    updateAccountAssetClass: noop,
    updateCategoryAssetClass: noop,
    refreshFxRates: noop,
    recomputeTotals: noop,
    updateAccountCash: noop,
    applyIbkrImport: noop,
    upd: noop,
  };
  const visibility = defaultColumnVisibility();

  return (
    <NetWorthContent
      config={config}
      viewingSnapshotIdx={0}
      setViewingSnapshotIdx={noop}
      fxLoading={false}
      privacy={false}
      aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      tableLayout={{
        order: defaultColumnOrder(["EUR"]),
        visibility,
        setOrder: noop,
        setVisibility: noop,
      }}
    />
  );
}

beforeEach(() => {
  cleanup();
  installLocalStorage();
  applyLang("en");
  dndMock.contexts.length = 0;
});

describe("Round 31 account render identity", () => {
  it("keeps edit mode and an uncommitted holding draft with the stable account after reorder", () => {
    render(<ContentHarness />);

    fireEvent.click(screen.getByRole("button", { name: "Expand all: Account A" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand all: Account B" }));
    fireEvent.click(screen.getAllByRole("button", { name: "EDIT" })[0]);

    const draft = screen.getByRole("textbox", { name: "Value: AAA" });
    fireEvent.change(draft, { target: { value: "999" } });
    expect(draft).toHaveValue("999");

    act(() => {
      dndMock.contexts[0].onDragEnd({
        source: { index: 2 },
        destination: { index: 3 },
      });
    });

    expect(screen.getByRole("textbox", { name: "Value: AAA" })).toHaveValue("999");
    expect(screen.queryByRole("textbox", { name: "Value: BBB" })).not.toBeInTheDocument();
  }, 15_000);
});
