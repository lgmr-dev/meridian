import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installLocalStorage } from "./helpers/installLocalStorage";
import NetWorthContent from "../features/networth/NetWorthContent";
import { fetchFxRate } from "../utils/fetchFxRate";
import {
  migrateNetWorthConfig,
  useNetWorthConfig,
  validateNetWorthPersistedConfig,
  validateNetWorthWriteConfig,
} from "../features/networth/useNetWorthConfig";

vi.mock("../utils/fetchFxRate", () => ({ fetchFxRate: vi.fn() }));
vi.mock("../features/networth/NetWorthChart", () => ({ default: () => null }));
vi.mock("../features/networth/VariationChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));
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

function account() {
  return {
    id: "account-1",
    person: "Joint",
    category: "Cash",
    name: "Cash",
    mode: "manual",
    baseCurrency: "EUR",
    manualBalances: { EUR: 100 },
    EUR: 100,
    tags: ["Household", "Household"],
  };
}

function snapshot(id, date) {
  return {
    id,
    date,
    label: date.split("-").reverse().join("/"),
    totals: { EUR: 100, BRL: 0 },
    persons: { Alex: { totals: { EUR: 50 } }, Partner: { totals: { EUR: 50 } } },
    accounts: [account()],
    cashflows: [],
    groupTags: { Joint: ["Alex", "Alex", "Partner"] },
    groupTagWeights: { Joint: { Alex: 0.5, Partner: 0.5 } },
    categoryTags: { 'category-v2:["Joint","Cash"]': ["Household", "Household"] },
    categoryAssetClasses: {},
    fxRates: {},
  };
}

function config(snapshots, displayCurrencies = ["EUR"]) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies,
    availableTags: ["Alex", "Alex", "Partner", "Household", "Household"],
    availableAssetClasses: [],
    groupTagWeights: { Joint: { Alex: 0.5, Partner: 0.5 } },
    snapshots,
  };
}

function contentConfig(data) {
  return {
    cfg: data,
    isDirty: false,
    saveConflictCount: 0,
    saveDraft: vi.fn(),
    resetDraft: vi.fn(),
    sortedSnapshots: data.snapshots,
    latestSnapshot: data.snapshots.at(-1),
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
    updateAccountTags: vi.fn(),
    refreshFxRates: vi.fn(),
    refreshAllFxRates: vi.fn(),
    recomputeTotals: vi.fn(),
    dirtyMap: { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} },
  };
}

beforeEach(() => {
  installLocalStorage();
  fetchFxRate.mockReset();
});

describe("Net Worth round 26 FX lifecycle", () => {
  it("owns bulk loading centrally and joins repeated starts", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(config([snapshot("snapshot-1", "2026-01-01")], ["EUR", "BRL"]))
    );
    let resolveRequest;
    fetchFxRate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        })
    );
    const { result } = renderHook(() => useNetWorthConfig());

    let first;
    let joined;
    act(() => {
      first = result.current.refreshAllFxRates();
      joined = result.current.refreshAllFxRates();
    });

    await waitFor(() => expect(fetchFxRate).toHaveBeenCalledTimes(1));
    expect(result.current.fxLoading).toBe(true);
    expect(result.current.fxRefreshProgress).toEqual({ done: 0, total: 1 });

    await act(async () => {
      resolveRequest({ rate: 5, date: "2026-01-01" });
      await Promise.all([first, joined]);
    });
    expect(result.current.fxLoading).toBe(false);
    expect(result.current.fxRefreshProgress).toBeNull();
  });

  it("does not start later snapshot requests after unmount", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        config(
          [
            snapshot("snapshot-1", "2026-01-01"),
            snapshot("snapshot-2", "2026-02-01"),
            snapshot("snapshot-3", "2026-03-01"),
          ],
          ["EUR", "BRL"]
        )
      )
    );
    fetchFxRate.mockImplementation((_base, _target, options) => {
      if (fetchFxRate.mock.calls.length > 1) return Promise.resolve(null);
      return new Promise((resolve) => {
        options.signal.addEventListener("abort", () => resolve(null), { once: true });
      });
    });
    const { result, unmount } = renderHook(() => useNetWorthConfig());

    let refresh;
    act(() => {
      refresh = result.current.refreshAllFxRates();
    });
    await waitFor(() => expect(fetchFxRate).toHaveBeenCalledTimes(1));
    unmount();
    await refresh;

    expect(fetchFxRate).toHaveBeenCalledTimes(1);
  });
});

describe("Net Worth round 26 tag membership", () => {
  it("migrates legacy tag arrays to unique first-occurrence membership", () => {
    const legacy = config([snapshot("snapshot-1", "2026-01-01")]);
    expect(validateNetWorthPersistedConfig(legacy)).toBe(true);

    const migrated = migrateNetWorthConfig(legacy);
    expect(migrated.availableTags).toEqual(["Alex", "Partner", "Household"]);
    expect(migrated.snapshots[0].groupTags.Joint).toEqual(["Alex", "Partner"]);
    expect(migrated.snapshots[0].categoryTags['category-v2:["Joint","Cash"]']).toEqual([
      "Household",
    ]);
    expect(migrated.snapshots[0].accounts[0].tags).toEqual(["Household"]);
    expect(migrateNetWorthConfig(migrated)).toEqual(migrated);
    expect(validateNetWorthWriteConfig(migrated)).toBe(true);
    expect(validateNetWorthWriteConfig(legacy)).toBe(false);
  });

  it("canonicalizes duplicate legacy membership during hydration and replacement import", () => {
    const legacy = config([snapshot("snapshot-1", "2026-01-01")]);
    localStorage.setItem("meridian:networth", JSON.stringify(legacy));
    const { result } = renderHook(() => useNetWorthConfig());

    expect(result.current.cfg.snapshots[0].groupTags.Joint).toEqual(["Alex", "Partner"]);
    act(() => expect(result.current.importJSON(JSON.stringify(legacy))).toBe(true));
    expect(result.current.cfg.availableTags).toEqual(["Alex", "Partner", "Household"]);
    expect(result.current.cfg.snapshots[0].groupTags.Joint).toEqual(["Alex", "Partner"]);
  });

  it("never double-counts duplicate legacy owner membership in BY TAG", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const data = config([snapshot("snapshot-1", "2026-01-01")]);
    render(
      <NetWorthContent
        config={contentConfig(data)}
        viewingSnapshotIdx={null}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy={false}
      />
    );

    expect(screen.getByTestId("tag-owner-Alex-EUR")).toHaveTextContent(/50/);
    expect(screen.getByTestId("tag-owner-Partner-EUR")).toHaveTextContent(/50/);
    expect(screen.getByTestId("tag-owner-total-EUR")).toHaveTextContent(/100/);
  });
});
