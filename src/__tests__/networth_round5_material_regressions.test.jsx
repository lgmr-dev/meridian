import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyLang, T } from "../i18n";
import NetWorthContent from "../features/networth/NetWorthContent";
import { categoryIdentityKey } from "../features/networth/hierarchyIdentity";
import { computeReturnsTimeline } from "../features/networth/returns";
import {
  computeTotalEquity,
  migrateNetWorthConfig,
  useNetWorthConfig,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";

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

function snapshot(patch = {}) {
  return {
    id: "snap-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 100 },
    persons: {},
    fxRates: {},
    accounts: [],
    cashflows: [],
    groupTags: {},
    categoryTags: {},
    categoryAssetClasses: {},
    ...patch,
  };
}

function config(patch = {}) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    snapshots: [],
    availableTags: [],
    groupTagWeights: {},
    availableAssetClasses: [],
    ...patch,
  };
}

function manualAccount(id, person, category, value = 100) {
  return {
    id,
    person,
    category,
    name: id,
    mode: "manual",
    EUR: value,
    tags: [],
    assetClasses: [],
  };
}

function contentConfig(data, patch = {}) {
  return {
    cfg: data,
    isDirty: false,
    dirtyMap: { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} },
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
    ...patch,
  };
}

beforeEach(() => {
  installLocalStorage();
  applyLang("en");
});

function legacyOwnershipConfig() {
  const legacy = config({
    groupSplits: { Joint: { Alex: 0.5, Partner: 0.5 } },
    snapshots: [
      snapshot({
        accounts: [manualAccount("account-1", "Joint", "Broker")],
        groupTags: undefined,
      }),
    ],
  });
  delete legacy.groupTagWeights;
  return legacy;
}

function dispatchStorageValue(value) {
  const event = new window.Event("storage");
  Object.defineProperty(event, "key", { value: "meridian:networth" });
  Object.defineProperty(event, "newValue", { value: JSON.stringify(value) });
  window.dispatchEvent(event);
}

describe("Net Worth round-five material regressions", () => {
  it("migrates raw legacy ownership before defaults can erase absence", async () => {
    const legacy = legacyOwnershipConfig();
    localStorage.setItem("meridian:networth", JSON.stringify(legacy));

    const { result } = renderHook(() => useNetWorthConfig());

    await waitFor(() => expect(result.current.cfg.groupSplits).toBeUndefined());
    expect(result.current.cfg.groupTagWeights.Joint).toEqual({ Alex: 0.5, Partner: 0.5 });
    expect(result.current.cfg.snapshots[0].groupTags.Joint).toEqual(["Alex", "Partner"]);
    expect(
      computeTotalEquity(result.current.cfg.snapshots[0], result.current.cfg.groupTagWeights, [
        "EUR",
      ])
    ).toEqual({ Alex: { EUR: 50 }, Partner: { EUR: 50 } });
  });

  it("migrates legacy ownership on post-mount backend replacement", async () => {
    localStorage.setItem("meridian:networth", JSON.stringify(config()));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: {
            key: "meridian:networth",
            newValue: JSON.stringify(legacyOwnershipConfig()),
          },
        })
      );
    });

    await waitFor(() =>
      expect(result.current.cfg.groupTagWeights.Joint).toEqual({ Alex: 0.5, Partner: 0.5 })
    );
    expect(result.current.cfg.groupSplits).toBeUndefined();
    expect(result.current.cfg.snapshots[0].groupTags.Joint).toEqual(["Alex", "Partner"]);
  });

  it("migrates legacy ownership before merging a cross-tab storage delivery", async () => {
    localStorage.setItem("meridian:networth", JSON.stringify(config()));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => dispatchStorageValue(legacyOwnershipConfig()));

    await waitFor(() =>
      expect(result.current.cfg.groupTagWeights.Joint).toEqual({ Alex: 0.5, Partner: 0.5 })
    );
    expect(result.current.cfg.groupSplits).toBeUndefined();
    expect(result.current.cfg.snapshots[0].groupTags.Joint).toEqual(["Alex", "Partner"]);
  });

  it("canonicalizes label-only and date-only snapshots during hydration", () => {
    const legacy = config({
      snapshots: [
        snapshot({ id: "label-only", date: undefined }),
        snapshot({ id: "date-only", date: "2026-02-28", label: undefined }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(legacy));

    const { result } = renderHook(() => useNetWorthConfig());

    expect(result.current.cfg.snapshots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "label-only", date: "2026-01-31", label: "31/01/2026" }),
        expect.objectContaining({ id: "date-only", date: "2026-02-28", label: "28/02/2026" }),
      ])
    );
  });

  it("rejects impossible cashflow days and never filters them into a trusted return", () => {
    const invalid = config({
      snapshots: [snapshot({ cashflows: [{ id: "flow-1", date: "2026-01-00", amount: 50 }] })],
    });
    expect(validateNetWorthPersistedConfig(invalid)).toBe(false);

    const returns = computeReturnsTimeline({
      snapshots: [
        { date: new Date("2026-01-31T00:00:00Z"), totalEquity: 100 },
        { date: new Date("2026-03-31T00:00:00Z"), totalEquity: 200 },
      ],
      cashflows: [{ date: new Date("invalid"), amount: 100 }],
    });
    expect(returns).toMatchObject({
      twrCum: null,
      xirr: null,
      netContributions: 0,
      reason: "invalid_cashflows",
    });
  });

  it("isolates snapshot-scoped group deletion from historical fallback ownership", () => {
    const data = config({
      groupTagWeights: { Joint: { Alex: 0.8, Partner: 0.2 } },
      snapshots: [
        snapshot({
          id: "old",
          accounts: [manualAccount("old-account", "Joint", "Broker", 1000)],
          groupTags: { Joint: ["Alex", "Partner"] },
        }),
        snapshot({
          id: "new",
          date: "2026-02-28",
          label: "28/02/2026",
          accounts: [manualAccount("new-account", "Joint", "Broker", 1000)],
          groupTags: { Joint: ["Alex", "Partner"] },
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() =>
      result.current.removeGroup(1, "Joint", ["new-account"], result.current.replacementRevision)
    );

    expect(result.current.cfg.groupTagWeights.Joint).toEqual({ Alex: 0.8, Partner: 0.2 });
    expect(
      computeTotalEquity(result.current.cfg.snapshots[0], result.current.cfg.groupTagWeights, [
        "EUR",
      ])
    ).toEqual({ Alex: { EUR: 800 }, Partner: { EUR: 200 } });
    expect(result.current.cfg.snapshots[1].groupTagWeights.Joint).toBeUndefined();
  });

  it("keeps delimiter-bearing category tuples independent", () => {
    const data = config({
      snapshots: [
        snapshot({
          accounts: [
            manualAccount("account-a", "A", "B::C"),
            manualAccount("account-b", "A::B", "C"),
          ],
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.updateCategoryTags(0, "A", "B::C", ["first"]));
    act(() => result.current.updateCategoryTags(0, "A::B", "C", ["second"]));

    expect(result.current.cfg.snapshots[0].categoryTags).toEqual({
      [categoryIdentityKey("A", "B::C")]: ["first"],
      [categoryIdentityKey("A::B", "C")]: ["second"],
    });
  });

  it("migrates category merge timestamps into the injective identity namespace", () => {
    const legacy = config({
      snapshots: [
        snapshot({
          accounts: [manualAccount("account-1", "Joint", "Broker")],
          categoryTags: { "Joint::Broker": ["Growth"] },
        }),
      ],
      _mergeMeta: {
        snapshotMapFields: {
          "snap-1": {
            categoryTags: { "Joint::Broker": "2026-08-09T00:00:00.000Z" },
          },
        },
      },
    });

    const migrated = migrateNetWorthConfig(legacy);
    const key = categoryIdentityKey("Joint", "Broker");

    expect(migrated.snapshots[0].categoryTags).toEqual({ [key]: ["Growth"] });
    expect(migrated._mergeMeta.snapshotMapFields["snap-1"].categoryTags).toEqual({
      [key]: "2026-08-09T00:00:00.000Z",
    });
  });

  it("counts reserved owner-tag names in the prospective ownership bound", () => {
    const data = config({
      availableTags: ["Normal", "__proto__"],
      snapshots: [
        snapshot({
          accounts: [manualAccount("account-1", "Joint", "Broker", 1000)],
          groupTags: { Joint: ["Normal", "__proto__"] },
          groupTagWeights: { Joint: { Normal: 0.7 } },
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.updateGroupTagWeight(0, "Joint", "__proto__", 0.7));

    expect(
      Object.prototype.hasOwnProperty.call(
        result.current.cfg.snapshots[0].groupTagWeights.Joint,
        "__proto__"
      )
    ).toBe(false);
    expect(computeTotalEquity(result.current.cfg.snapshots[0], {}, ["EUR"])).toEqual({
      Normal: { EUR: 700 },
    });
  });

  it("deletes snapshot-local ownership weights with the tag vocabulary", () => {
    const data = config({
      availableTags: ["Alex"],
      groupTagWeights: { Joint: { Alex: 0.8 } },
      snapshots: [
        snapshot({
          accounts: [manualAccount("account-1", "Joint", "Broker", 1000)],
          groupTags: { Joint: ["Alex"] },
          groupTagWeights: { Joint: { Alex: 0.4 } },
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.removeAvailableTag("Alex"));

    expect(result.current.cfg.groupTagWeights.Joint).toBeUndefined();
    expect(result.current.cfg.snapshots[0].groupTagWeights.Joint).toBeUndefined();
  });

  it("masks headline and annual performance values and sign colors in privacy mode", () => {
    const data = config({ snapshots: [snapshot()] });
    render(
      <NetWorthContent
        config={contentConfig(data, {
          ytdChange: { EUR: { pct: 0.1, delta: 10 } },
          allTimeGrowth: { EUR: { pct: 0.2, delta: 20 } },
          returnsAnalytics: { twrAnn: 0.12, twrCum: 0.12, xirr: { rate: -0.11 } },
          annualSummaries: {
            2026: { variation: { EUR: 10 }, pctChange: { EUR: 0.1 } },
          },
        })}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy
      />
    );

    expect(screen.queryByText("+10.0%")).not.toBeInTheDocument();
    expect(screen.queryByText("+12.0%")).not.toBeInTheDocument();
    expect(screen.queryByText("-11.0%")).not.toBeInTheDocument();
    expect(
      screen.getByText(T.netWorth.stats.ytdChange).parentElement.children[1]
    ).toHaveTextContent("•••");
  });

  it("renders an explicit XIRR unavailable card when TWR remains available", () => {
    const data = config({ snapshots: [snapshot()] });
    render(
      <NetWorthContent
        config={contentConfig(data, {
          returnsAnalytics: {
            twrAnn: 0.12,
            twrCum: 0.12,
            xirr: { rate: null, converged: false, reason: "no_root" },
          },
        })}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy={false}
      />
    );

    const card = screen.getByText(T.netWorth.stats.xirr).parentElement;
    expect(card).toHaveTextContent("—");
    expect(card).toHaveTextContent(T.netWorth.stats.xirrUnavailableNoRoot);
  });

  it.each([
    ["ambiguous_xirr", "xirrUnavailableAmbiguous"],
    ["unsupported_magnitude", "xirrUnavailableInputs"],
  ])("explains a %s XIRR while TWR remains available", (reason, messageKey) => {
    const data = config({ snapshots: [snapshot()] });
    render(
      <NetWorthContent
        config={contentConfig(data, {
          returnsAnalytics: {
            twrAnn: 0.12,
            twrCum: 0.12,
            xirr: { rate: null, converged: false, reason },
          },
        })}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy={false}
      />
    );

    const card = screen.getByText(T.netWorth.stats.xirr).parentElement;
    expect(card).toHaveTextContent("—");
    expect(card).toHaveTextContent(T.netWorth.stats[messageKey]);
  });

  it("requires a focused identity-bound inline confirmation before removing an account", async () => {
    const data = config({
      snapshots: [snapshot({ accounts: [manualAccount("account-1", "Alex", "Broker")] })],
    });
    const removeAccount = vi.fn();
    render(
      <NetWorthContent
        config={contentConfig(data, { removeAccount })}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy={false}
      />
    );

    const deleteButton = screen.getByRole("button", { name: /delete account account-1/i });
    fireEvent.click(deleteButton);
    expect(removeAccount).not.toHaveBeenCalled();
    let dialog = screen.getByRole("alertdialog", { name: /delete account account-1/i });
    expect(within(dialog).getByRole("button", { name: T.common.cancel })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(deleteButton).toHaveFocus());

    fireEvent.click(deleteButton);
    dialog = screen.getByRole("alertdialog", { name: /delete account account-1/i });
    fireEvent.click(within(dialog).getByRole("button", { name: T.netWorth.snapshotNav.delete }));
    expect(removeAccount).toHaveBeenCalledWith("snap-1", "account-1");
  });

  it("refreshes memoized derived class labels on a live language switch", () => {
    const data = config({
      snapshots: [snapshot({ accounts: [manualAccount("account-1", "Alex", "")] })],
    });
    const props = {
      config: contentConfig(data),
      viewingSnapshotIdx: 0,
      setViewingSnapshotIdx: vi.fn(),
      fxLoading: false,
      privacy: false,
    };
    const view = render(<NetWorthContent {...props} />);
    expect(screen.getAllByText("Uncategorized").length).toBeGreaterThan(0);

    applyLang("pt-BR");
    view.rerender(<NetWorthContent {...props} />);
    expect(screen.getAllByText("Sem classificação").length).toBeGreaterThan(0);
    expect(screen.queryByText("Uncategorized")).not.toBeInTheDocument();
  });
});
