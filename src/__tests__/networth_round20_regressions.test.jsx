import { useState } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import AccountDetail, { AssetClassNameCell } from "../features/networth/AccountDetail";
import { InlineEditCell, SnapshotNav } from "../features/networth/NetWorthContent";
import { ThresholdInput } from "../features/networth/NetWorthSidebar";
import { useNetWorthConfig } from "../features/networth/useNetWorthConfig";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function account(targetMode = "pct", holdingTarget = 100) {
  return {
    id: "account-1",
    person: "Synthetic owner",
    category: "Broker",
    name: "Synthetic account",
    mode: "structured",
    baseCurrency: "EUR",
    cashCurrency: "EUR",
    cashKnown: true,
    cash: 10,
    targetMode,
    rebalanceMode: "invest",
    assetClasses: [
      {
        id: "class-1",
        name: "Stocks",
        target: targetMode === "cash" ? 100 : 100,
        holdings: [
          {
            id: "holding-1",
            ticker: "SYN",
            currency: "EUR",
            qty: 1,
            costBasis: 80,
            costBasisKnown: true,
            currentValue: 100,
            target: holdingTarget,
          },
        ],
      },
    ],
  };
}

function detailConfig(overrides = {}) {
  return {
    cfg: {
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      availableAssetClasses: ["Stocks", "Bonds"],
      rebalanceThreshold: 5,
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
    ...overrides,
  };
}

function renderDetail({ targetMode = "pct", holdingTarget = 100, config, accountValue } = {}) {
  const resolvedConfig = config || detailConfig();
  const view = render(
    <table>
      <tbody>
        <AccountDetail
          account={accountValue || account(targetMode, holdingTarget)}
          snapIdx={0}
          accountIdx={0}
          config={resolvedConfig}
          fxRates={{}}
          privacy={false}
        />
      </tbody>
    </table>
  );
  return { ...view, config: resolvedConfig };
}

function signedAccount() {
  return {
    ...account(),
    cash: 0,
    assetClasses: [
      {
        id: "class-long",
        name: "Long",
        target: 50,
        holdings: [
          {
            id: "holding-long",
            ticker: "LONG",
            currency: "EUR",
            qty: 1,
            costBasis: 120,
            costBasisKnown: true,
            currentValue: 120,
            target: 100,
          },
        ],
      },
      {
        id: "class-short",
        name: "Short",
        target: 50,
        holdings: [
          {
            id: "holding-short",
            ticker: "SHORT",
            currency: "EUR",
            qty: -1,
            costBasis: -20,
            costBasisKnown: true,
            currentValue: -20,
            target: 100,
          },
        ],
      },
    ],
  };
}

function InlineHarness() {
  const [editing, setEditing] = useState(null);
  return (
    <InlineEditCell
      value="Synthetic"
      ariaLabel="Account name"
      cellKey="name"
      editingCell={editing}
      setEditingCell={setEditing}
      onCommit={vi.fn()}
    />
  );
}

function AssetClassHarness() {
  const [editing, setEditing] = useState(null);
  return (
    <AssetClassNameCell
      value="Stocks"
      availableClasses={["Stocks", "Bonds"]}
      onCommit={vi.fn()}
      cellKey="class"
      editingCell={editing}
      setEditingCell={setEditing}
    />
  );
}

describe("Round 20 custom button activation", () => {
  it("opens an Account Tree inline editor on ordinary click and Space", () => {
    const first = render(<InlineHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Account name" }));
    expect(screen.getByRole("textbox", { name: "Account name" })).toBeInTheDocument();
    first.unmount();

    render(<InlineHarness />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Account name" }), { key: " " });
    expect(screen.getByRole("textbox", { name: "Account name" })).toBeInTheDocument();
  });

  it("opens Account Detail value and asset-class editors on ordinary click", () => {
    const first = renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "Cost Basis: SYN" }));
    expect(screen.getByRole("textbox", { name: "Cost Basis: SYN" })).toBeInTheDocument();
    first.unmount();

    render(<AssetClassHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Stocks" }));
    expect(screen.getByRole("combobox", { name: "Asset class" })).toBeInTheDocument();
  });

  it("opens snapshot-date and threshold editors with standard button activation", () => {
    const snapshots = [{ id: "snap-1", date: "2026-01-31", label: "31/01/2026" }];
    const snapshotView = render(
      <SnapshotNav
        snapshots={snapshots}
        viewingIdx={0}
        setViewingIdx={vi.fn()}
        config={{
          cfg: { snapshots },
          duplicateSnapshot: vi.fn(),
          updateSnapshot: vi.fn(),
          deleteSnapshot: vi.fn(),
        }}
        dirtyMap={{ snapshots: {} }}
      />
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Snapshot date" }), { key: " " });
    expect(screen.getByRole("textbox", { name: "Snapshot date" })).toBeInTheDocument();
    snapshotView.unmount();

    render(<ThresholdInput value={5} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Threshold" }));
    expect(screen.getByRole("textbox", { name: "Threshold" })).toBeInTheDocument();
  });
});

describe("Round 20 target producer validation", () => {
  it.each(["-1", "101"])("rejects percentage class target %s at the editor", (draft) => {
    const config = detailConfig();
    renderDetail({ config });
    fireEvent.keyDown(screen.getByRole("button", { name: "Target: Stocks" }), { key: "Enter" });
    const input = screen.getByRole("textbox", { name: "Target: Stocks" });
    fireEvent.change(input, { target: { value: draft } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(config.updateAssetClass).not.toHaveBeenCalled();
  });

  it("rejects a negative cash target at the editor", () => {
    const config = detailConfig();
    renderDetail({ targetMode: "cash", config });
    fireEvent.keyDown(screen.getByRole("button", { name: "Target: Stocks" }), { key: "Enter" });
    const input = screen.getByRole("textbox", { name: "Target: Stocks" });
    fireEvent.change(input, { target: { value: "-1" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(config.updateAssetClass).not.toHaveBeenCalled();
  });

  it("accepts exact percentage boundaries", () => {
    const config = detailConfig();
    renderDetail({ holdingTarget: 50, config });
    fireEvent.keyDown(screen.getByRole("button", { name: "Target: SYN" }), { key: "Enter" });
    const input = screen.getByRole("textbox", { name: "Target: SYN" });
    fireEvent.change(input, { target: { value: "100" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(config.updateHolding).toHaveBeenCalledWith(0, 0, "class-1", "holding-1", {
      target: 100,
    });
  });

  it("accepts an exact zero percentage target", () => {
    const config = detailConfig();
    renderDetail({ holdingTarget: 50, config });
    fireEvent.keyDown(screen.getByRole("button", { name: "Target: SYN" }), { key: "Enter" });
    const input = screen.getByRole("textbox", { name: "Target: SYN" });
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(config.updateHolding).toHaveBeenCalledWith(0, 0, "class-1", "holding-1", {
      target: 0,
    });
  });

  it("rejects out-of-range targets again at the canonical hook mutation boundary", () => {
    const storedAccount = account("pct", 50);
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify({
        schemaVersion: 1,
        baseCurrency: "EUR",
        displayCurrencies: ["EUR"],
        availableTags: [],
        availableAssetClasses: ["Stocks"],
        groupTagWeights: {},
        snapshots: [
          {
            id: "snapshot-1",
            date: "2026-01-31",
            label: "31/01/2026",
            totals: { EUR: 110 },
            persons: {},
            fxRates: {},
            accounts: [storedAccount],
            cashflows: [],
            groupTags: {},
            groupTagWeights: {},
            categoryTags: {},
            categoryAssetClasses: {},
          },
        ],
      })
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.updateAssetClass(0, 0, "class-1", { target: -1 });
      result.current.updateHolding(0, 0, "class-1", "holding-1", { target: 101 });
    });

    const current = result.current.cfg.snapshots[0].accounts[0];
    expect(current.assetClasses[0].target).toBe(100);
    expect(current.assetClasses[0].holdings[0].target).toBe(50);
  });
});

describe("Round 37 signed allocation presentation", () => {
  it("keeps every signed drift segment inside one shared visible scale", () => {
    const view = renderDetail({ accountValue: signedAccount() });
    const driftTracks = [...view.container.querySelectorAll("div")].filter(
      (node) => node.style.height === "2px" && node.style.overflow === "hidden"
    );
    expect(driftTracks).toHaveLength(2);

    const segments = driftTracks.map((track) => track.firstElementChild);
    for (const segment of segments) {
      const left = Number.parseFloat(segment.style.left);
      const width = Number.parseFloat(segment.style.width);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + width).toBeLessThanOrEqual(100);
    }
    expect(segments[0].style.width).toBe(segments[1].style.width);
  });
});
