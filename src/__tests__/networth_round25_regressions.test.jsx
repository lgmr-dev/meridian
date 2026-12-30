import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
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

import usePersistedState from "../hooks/usePersistedState";
import { SnapshotNav } from "../features/networth/NetWorthContent";
import { aggregateAccount, convertAmount } from "../features/networth/aggregateHoldings";
import { buildAssetClassAllocation } from "../features/networth/assetClassAllocation";
import { reconcileNav } from "../features/networth/ibkr/reconcile";
import { chainLinkTwr, computeReturnsTimeline } from "../features/networth/returns";
import {
  projectNetWorthFinancialState,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";
import { validatePercentageExecution } from "../features/networth/rebalance";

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

function config(accounts, fxRates = {}) {
  return {
    schemaVersion: 1,
    baseCurrency: "USD",
    displayCurrencies: ["USD"],
    availableTags: [],
    availableAssetClasses: [],
    groupTagWeights: {},
    snapshots: [
      {
        id: "snapshot-1",
        date: "2026-01-31",
        label: "31/01/2026",
        accounts,
        cashflows: [],
        groupTags: {},
        groupTagWeights: {},
        categoryTags: {},
        categoryAssetClasses: {},
        fxRates,
      },
    ],
  };
}

function manualAccount(id, amount, currency = "USD") {
  return {
    id,
    person: "Demo",
    category: "Cash",
    name: id,
    mode: "manual",
    baseCurrency: currency,
    manualBalances: { [currency]: amount },
  };
}

beforeEach(() => installLocalStorage());
afterEach(() => cleanup());

describe("Net Worth round 25 arithmetic boundaries", () => {
  it("refuses a finite FX conversion whose multiplication overflows", () => {
    expect(convertAmount(2, "USD", "EUR", { "USD/EUR": { rate: 1e308 } })).toEqual({
      ok: false,
      value: null,
      reason: "numeric_overflow",
    });

    expect(
      aggregateAccount(manualAccount("account-1", 2), "EUR", {
        "USD/EUR": { rate: 1e308 },
      })
    ).toMatchObject({ value: null, valueUnavailable: true, hasValue: false, fxMissing: false });
  });

  it("preserves a finite large authored balance without overflowing cent rounding", () => {
    const raw = config([manualAccount("account-1", 1e307)]);
    expect(validateNetWorthPersistedConfig(raw)).toBe(true);

    const projected = projectNetWorthFinancialState(raw);
    expect(projected.snapshots[0].accounts[0].USD).toBe(1e307);
    expect(projected.snapshots[0].totals.USD).toBe(1e307);
    expect(projected.snapshots[0].financialAvailability.currencies.USD).toEqual({
      available: true,
      reasons: [],
    });
  });

  it("marks an overflowing account sum unavailable instead of publishing zero", () => {
    const projected = projectNetWorthFinancialState(
      config([manualAccount("account-1", 1e308), manualAccount("account-2", 1e308)])
    );
    const snapshot = projected.snapshots[0];

    expect(snapshot.totals.USD).toBeNull();
    expect(snapshot.financialAvailability.currencies.USD).toEqual({
      available: false,
      reasons: ["numeric_overflow"],
    });
    expect(snapshot.fxWarnings).toContainEqual(
      expect.objectContaining({ currency: "USD", reason: "numeric_overflow" })
    );
    expect(snapshot.accounts.every((account) => Number.isFinite(account.USD))).toBe(true);
    expect(validateNetWorthPersistedConfig(projected)).toBe(true);
  });

  it("returns typed unavailability when TWR or return totals overflow", () => {
    expect(
      chainLinkTwr([
        { r: 1e200, days: 31 },
        { r: 1e200, days: 31 },
      ])
    ).toEqual({ twrCum: null, twrAnn: null, reason: "numeric_overflow" });

    const timeline = computeReturnsTimeline({
      snapshots: [
        { date: "2026-01-01", totalEquity: 1e308 },
        { date: "2026-02-01", totalEquity: 1e308 },
      ],
      cashflows: [
        { date: "2026-01-15", amount: 1e308 },
        { date: "2026-01-16", amount: 1e308 },
      ],
    });
    expect(timeline.twrCum).toBeNull();
    expect(timeline.twrAnn).toBeNull();
    expect(timeline.reason).toBe("numeric_overflow");
  });

  it("rejects an overflowing rebalance denominator", () => {
    expect(
      validatePercentageExecution([
        { target: 50, value: 1e308 },
        { target: 50, value: 1e308 },
      ])
    ).toEqual({ valid: false, reason: "non_finite_total", total: null, gross: null });
  });

  it("keeps allocation and IBKR reconciliation non-numeric when their sums overflow", () => {
    const classData = {
      first: {
        name: "First",
        total: { USD: 1e308 },
        aggregate: {},
        groups: [],
      },
      second: {
        name: "Second",
        total: { USD: 1e308 },
        aggregate: {},
        groups: [],
      },
    };
    const allocation = buildAssetClassAllocation({
      classData,
      snap: { totals: { USD: null } },
      currency: "USD",
    });
    expect(allocation.global.chartedTotal).toBeNull();
    expect(allocation.global.slices.every((slice) => slice.pct === null)).toBe(true);

    expect(
      reconcileNav({
        nav: { expected: 1e308 },
        positions: [
          { currentValue: 1e308, currency: "USD" },
          { currentValue: 1e308, currency: "USD" },
        ],
        cashBase: 0,
        baseCurrency: "USD",
        fxRates: {},
      })
    ).toMatchObject({ status: "indeterminate", ourSubtotal: null, delta: null });
  });

  it("refuses non-finite serialization without rejecting unrelated live state", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const view = renderHook(() => usePersistedState("serialization-boundary", { source: 1 }));

    act(() => view.result.current[1]({ source: Number.POSITIVE_INFINITY }));

    expect(view.result.current[0]).toEqual({ source: Number.POSITIVE_INFINITY });
    await waitFor(() => expect(view.result.current[2].persistenceIssue).toBe("storage"));
    expect(localStorage.getItem("serialization-boundary")).toBeNull();
  });
});

describe("Net Worth round 25 snapshot identity", () => {
  it("selects a newly inserted snapshot by its stable ID", () => {
    const snapshots = [
      { id: "past", date: "2026-01-01", label: "01/01/2026" },
      { id: "future", date: "2099-01-01", label: "01/01/2099" },
    ];
    const setViewingIdx = vi.fn();
    render(
      <SnapshotNav
        snapshots={snapshots}
        viewingIdx={1}
        setViewingIdx={setViewingIdx}
        config={{
          cfg: { snapshots },
          duplicateSnapshot: vi.fn(() => "created-today"),
          updateSnapshot: vi.fn(),
          deleteSnapshot: vi.fn(),
        }}
        dirtyMap={{ snapshots: {} }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /new|novo/i }));
    expect(setViewingIdx).toHaveBeenCalledWith("created-today");
  });
});
