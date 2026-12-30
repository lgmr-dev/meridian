import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { configsSemanticallyEqual } from "../hooks/useConfigSync.jsx";
import { mergeNetWorth, nextNetWorthMergeTimestamp } from "../features/networth/persistedMerge";
import AccountDetail from "../features/networth/AccountDetail";
import NetWorthContent from "../features/networth/NetWorthContent";
import {
  rebaseNetWorthDraft,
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

function cloneValue(value) {
  return JSON.parse(JSON.stringify(value));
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
    groupTagWeights: {},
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

function contentConfig(data, patch = {}) {
  return {
    cfg: data,
    isDirty: false,
    saveConflictCount: 0,
    saveDraft: vi.fn(),
    resetDraft: vi.fn(),
    sortedSnapshots: data.snapshots || [],
    latestSnapshot: data.snapshots?.[data.snapshots.length - 1] || null,
    variations: [],
    annualSummaries: {},
    ytdChange: null,
    momChange: null,
    allTimeGrowth: null,
    returnsAnalytics: null,
    duplicateSnapshot: vi.fn(() => true),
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
    ...patch,
  };
}

beforeEach(() => installLocalStorage());

describe("Net Worth round-two material regressions", () => {
  it("rebases only authored draft fields over disjoint remote changes", () => {
    const base = config({
      snapshots: [
        snapshot({
          accounts: [{ id: "acct-1", name: "Old", cash: 100, assetClasses: [] }],
        }),
      ],
    });
    const local = cloneValue(base);
    local.snapshots[0].accounts[0].name = "Local";
    const remote = cloneValue(base);
    remote.snapshots[0].accounts[0].cash = 200;

    const result = rebaseNetWorthDraft(base, local, remote);

    expect(result.conflicts).toEqual([]);
    expect(result.value.snapshots[0].accounts[0]).toMatchObject({ name: "Local", cash: 200 });
  });

  it("merges disjoint stable-ID insertions without inventing an order conflict", () => {
    const base = config({ snapshots: [snapshot()] });
    const local = cloneValue(base);
    local.snapshots[0].accounts.push({ id: "local", name: "Local", EUR: 10 });
    const remote = cloneValue(base);
    remote.snapshots[0].accounts.push({ id: "remote", name: "Remote", EUR: 20 });

    const result = rebaseNetWorthDraft(base, local, remote);

    expect(result.conflicts).toEqual([]);
    expect(result.value.snapshots[0].accounts.map((account) => account.id)).toEqual([
      "remote",
      "local",
    ]);
  });

  it("preserves a remote disjoint account field when the dirty draft is saved", async () => {
    const base = config({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Old",
              cash: 100,
              cashKnown: true,
              cashCurrency: "EUR",
              assetClasses: [],
            },
          ],
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(base));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.updateAccount(0, 0, { name: "Local" }));
    const remote = cloneValue(base);
    remote.snapshots[0].accounts[0].cash = 200;
    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: { key: "meridian:networth", newValue: JSON.stringify(remote) },
        })
      );
    });
    expect(result.current.cfg.snapshots[0].accounts[0]).toMatchObject({
      name: "Local",
      cash: 100,
    });

    act(() => result.current.saveDraft());

    await waitFor(() =>
      expect(result.current.cfg.snapshots[0].accounts[0]).toMatchObject({
        name: "Local",
        cash: 200,
      })
    );
    expect(result.current.saveConflictCount).toBe(0);
  });

  it("merges disjoint holding edits and recomputes derived account and snapshot totals", async () => {
    const account = {
      id: "acct-1",
      person: "Alex",
      category: "Broker",
      name: "Broker",
      cash: 0,
      assetClasses: [
        {
          id: "class-1",
          name: "Stocks",
          holdings: [
            { id: "holding-a", ticker: "A", currency: "EUR", currentValue: 100 },
            { id: "holding-b", ticker: "B", currency: "EUR", currentValue: 200 },
          ],
        },
      ],
      EUR: 300,
    };
    const base = config({ snapshots: [snapshot({ accounts: [account], totals: { EUR: 300 } })] });
    localStorage.setItem("meridian:networth", JSON.stringify(base));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.updateHolding(0, 0, "class-1", "holding-a", { currentValue: 110 }));
    const remote = cloneValue(base);
    remote.snapshots[0].accounts[0].assetClasses[0].holdings[1].currentValue = 250;
    remote.snapshots[0].accounts[0].EUR = 350;
    remote.snapshots[0].totals.EUR = 350;
    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: { key: "meridian:networth", newValue: JSON.stringify(remote) },
        })
      );
    });
    expect(
      result.current.cfg.snapshots[0].accounts[0].assetClasses[0].holdings.map(
        (holding) => holding.currentValue
      )
    ).toEqual([110, 200]);
    let saved;
    act(() => {
      saved = result.current.saveDraft();
    });
    expect(saved).toBe(true);

    await waitFor(() => expect(result.current.cfg.snapshots[0].totals.EUR).toBe(360));
    expect(
      result.current.cfg.snapshots[0].accounts[0].assetClasses[0].holdings.map(
        (holding) => holding.currentValue
      )
    ).toEqual([110, 250]);
    expect(result.current.cfg.snapshots[0].accounts[0].EUR).toBe(360);
  });

  it("recomputes serialized financial caches from raw accounts during hydration", () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        config({
          snapshots: [
            snapshot({
              totals: { EUR: 999_999 },
              persons: { Alex: { totals: { EUR: 999_999 } } },
              accounts: [
                {
                  id: "acct-1",
                  person: "Alex",
                  category: "Savings",
                  name: "Savings",
                  EUR: 125,
                  assetClasses: [],
                },
              ],
            }),
          ],
        })
      )
    );

    const { result } = renderHook(() => useNetWorthConfig());

    expect(result.current.cfg.snapshots[0].totals.EUR).toBe(125);
    expect(result.current.cfg.snapshots[0].persons.Alex.totals.EUR).toBe(125);
  });

  it("ignores only derived Net Worth caches when reconciling a legacy save queue", () => {
    const pending = config({
      snapshots: [
        snapshot({
          totals: { EUR: 125 },
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              cash: 0,
              EUR: 125,
              assetClasses: [
                {
                  id: "class-1",
                  holdings: [
                    { id: "holding-1", ticker: "SYNTH", currentValue: 125, currency: "EUR" },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });
    const saved = cloneValue(pending);
    saved.snapshots[0].totals.EUR = 999_999;
    saved.snapshots[0].accounts[0].EUR = 999_999;

    expect(configsSemanticallyEqual("meridian:networth", pending, saved)).toBe(true);

    saved.snapshots[0].accounts[0].assetClasses[0].holdings[0].currentValue = 126;
    expect(configsSemanticallyEqual("meridian:networth", pending, saved)).toBe(false);

    const manualSaved = config({
      snapshots: [snapshot({ accounts: [{ id: "manual", mode: "manual", EUR: 10 }] })],
    });
    const changedManual = cloneValue(manualSaved);
    changedManual.snapshots[0].accounts[0].EUR = 20;
    expect(configsSemanticallyEqual("meridian:networth", manualSaved, changedManual)).toBe(false);

    const mappedManual = config({
      snapshots: [
        snapshot({
          accounts: [{ id: "mapped-manual", mode: "manual", manualBalances: { EUR: 10 }, EUR: 10 }],
        }),
      ],
    });
    const changedMappedCache = cloneValue(mappedManual);
    changedMappedCache.snapshots[0].accounts[0].EUR = 999;
    expect(configsSemanticallyEqual("meridian:networth", mappedManual, changedMappedCache)).toBe(
      true
    );
  });

  it("fails closed on a true same-field authored draft conflict", () => {
    const base = config({ snapshots: [snapshot({ label: "31/01/2026" })] });
    const local = cloneValue(base);
    local.snapshots[0].label = "28/02/2026";
    const remote = cloneValue(base);
    remote.snapshots[0].label = "31/03/2026";

    const result = rebaseNetWorthDraft(base, local, remote);

    expect(result.conflicts).toContain("networth.snapshots[id=snap-1].label");
  });

  it("rejects contradictory persisted snapshot label and date identities", () => {
    expect(
      validateNetWorthPersistedConfig(
        config({ snapshots: [snapshot({ label: "31/01/2026", date: "2026-02-28" })] })
      )
    ).toBe(false);
  });

  it("exposes a normal first-snapshot action from the empty default state", () => {
    const duplicateSnapshot = vi.fn(() => true);
    render(
      <NetWorthContent
        config={contentConfig(config(), { duplicateSnapshot })}
        viewingSnapshotIdx={null}
        setViewingSnapshotIdx={vi.fn()}
        privacy={false}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /new|novo/i }));

    expect(duplicateSnapshot).toHaveBeenCalledWith(expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/));
  });

  it("invalidates old-date quotes and totals immediately when a snapshot date changes", () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        config({
          snapshots: [
            snapshot({
              totals: { EUR: 90 },
              fxRates: {
                "USD/EUR": {
                  rate: 0.9,
                  date: "2026-01-30",
                  requestedDate: "2026-01-31",
                },
              },
              accounts: [
                {
                  id: "acct-1",
                  person: "Alex",
                  category: "Broker",
                  name: "Broker",
                  cash: 0,
                  assetClasses: [
                    {
                      id: "class-1",
                      name: "Stocks",
                      holdings: [
                        {
                          id: "holding-1",
                          ticker: "SYNTH",
                          currency: "USD",
                          currentValue: 100,
                          costBasis: 90,
                        },
                      ],
                    },
                  ],
                },
              ],
            }),
          ],
        })
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.updateSnapshot(0, { label: "28/02/2026" }));

    expect(result.current.cfg.snapshots[0]).toMatchObject({
      label: "28/02/2026",
      date: "2026-02-28",
      fxRates: {},
      totals: { EUR: null },
    });
  });

  it("advances local merge timestamps beyond an observed future-skewed revision", () => {
    const observed = {
      _mergeMeta: { topLevel: { baseCurrency: "2099-01-01T00:00:00.000Z" } },
    };

    const next = nextNetWorthMergeTimestamp(observed);

    expect(next).toMatch(/^nwts:[1-9]\d*$/);
    expect(BigInt(next.slice("nwts:".length))).toBeGreaterThan(
      BigInt(Date.parse("2099-01-01T00:00:00.000Z")) * 1_000_000n
    );
  });

  it("merges disjoint snapshot-local map entries by key", () => {
    const current = config({
      snapshots: [
        snapshot({
          categoryAssetClasses: { "Alex::Broker": "Stocks" },
          categoryTags: { "Alex::Broker": ["Legacy"] },
        }),
      ],
      _mergeMeta: {
        snapshotFields: {
          "snap-1": {
            categoryAssetClasses: "2026-08-08T13:00:00.000Z",
            categoryTags: "2026-08-08T10:00:00.000Z",
          },
        },
        snapshotMapFields: {
          "snap-1": {
            categoryAssetClasses: { "Alex::Broker": "2026-08-08T11:00:00.000Z" },
            categoryTags: { "Alex::Broker": "2026-08-08T10:00:00.000Z" },
          },
        },
      },
    });
    const incoming = config({
      snapshots: [
        snapshot({
          categoryAssetClasses: {
            "Alex::Broker": "Stocks",
            "Alex::Savings": "Cash",
          },
          categoryTags: {},
        }),
      ],
      _mergeMeta: {
        snapshotFields: {
          "snap-1": {
            categoryAssetClasses: "2026-08-08T12:00:00.000Z",
            categoryTags: "2026-08-08T12:00:00.000Z",
          },
        },
        snapshotMapFields: {
          "snap-1": {
            categoryAssetClasses: {
              "Alex::Broker": "2026-08-08T10:00:00.000Z",
              "Alex::Savings": "2026-08-08T12:00:00.000Z",
            },
            categoryTags: { "Alex::Broker": "2026-08-08T12:00:00.000Z" },
          },
        },
      },
    });

    const merged = mergeNetWorth(current, incoming);

    expect(merged.snapshots[0].categoryAssetClasses).toEqual({
      "Alex::Broker": "Stocks",
      "Alex::Savings": "Cash",
    });
    expect(merged.snapshots[0].categoryTags).toEqual({});
  });

  it("disables target-mode conversion when a required valuation is unavailable", () => {
    const updateAccount = vi.fn();
    const account = {
      id: "acct-1",
      person: "Alex",
      category: "Broker",
      name: "Broker",
      baseCurrency: "EUR",
      cash: 0,
      cashCurrency: "EUR",
      targetMode: "pct",
      rebalanceMode: "invest",
      assetClasses: [
        {
          id: "class-1",
          name: "Stocks",
          target: 100,
          holdings: [
            {
              id: "holding-1",
              ticker: "SYNTH",
              currency: "USD",
              currentValue: 100,
              costBasis: 90,
              target: 100,
            },
          ],
        },
      ],
    };
    render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={{
              cfg: config(),
              updateAccount,
              updateAccountCash: vi.fn(),
              recomputeTotals: vi.fn(),
            }}
            fxRates={{}}
            privacy={false}
          />
        </tbody>
      </table>
    );

    const cashMode = screen.getByTitle(/refresh missing valuations|atualize as avaliações/i);
    expect(cashMode).toBeDisabled();
    fireEvent.click(cashMode);
    expect(updateAccount).not.toHaveBeenCalled();
  });

  it("does not render a portfolio total for overlapping general tags", () => {
    const data = config({
      availableTags: ["A", "B"],
      snapshots: [
        snapshot({
          groupTags: { Alex: ["A", "B"] },
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Broker",
              EUR: 100,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
      ],
    });
    const { queryByTestId } = render(
      <NetWorthContent
        config={contentConfig(data)}
        viewingSnapshotIdx={null}
        setViewingSnapshotIdx={vi.fn()}
        privacy={false}
      />
    );

    expect(queryByTestId("tag-general-total-EUR")).toBeNull();
  });
});
