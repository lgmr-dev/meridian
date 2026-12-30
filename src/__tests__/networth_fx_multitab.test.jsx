import { act, render, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import usePersistedState from "../hooks/usePersistedState";
import NetWorthContent from "../features/networth/NetWorthContent";
import {
  accountMoveChangesOwnership,
  buildCurrencyCommitPatch,
} from "../features/networth/NetWorthContent";
import { categoryIdentityKey } from "../features/networth/hierarchyIdentity";
import {
  buildNetWorthDirtyMap,
  computeTotalEquity,
  recomputeSnapshotTotalsInPlace,
  useNetWorthConfig,
} from "../features/networth/useNetWorthConfig";

vi.mock("../features/networth/NetWorthChart", () => ({ default: () => null }));
vi.mock("../features/networth/VariationChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));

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

const snapshot = (patch = {}) => ({
  id: "snap-1",
  date: "2026-01-31",
  label: "31/01/2026",
  totals: { EUR: 0, BRL: 0 },
  persons: {},
  fxRates: {},
  accounts: [],
  cashflows: [],
  categoryAssetClasses: {},
  ...patch,
});

const cfg = (patch = {}) => ({
  baseCurrency: "EUR",
  displayCurrencies: ["EUR", "BRL"],
  snapshots: [],
  availableTags: [],
  groupTagWeights: {},
  availableAssetClasses: [],
  ...patch,
});

const clone = (value) => JSON.parse(JSON.stringify(value));

function dirtyCounts(dirtyMap) {
  return Object.fromEntries(
    Object.entries(dirtyMap).map(([section, values]) => [section, Object.keys(values).length])
  );
}

function contentConfig(data) {
  return {
    cfg: data,
    isDirty: false,
    saveDraft: () => {},
    resetDraft: () => {},
    sortedSnapshots: data.snapshots || [],
    latestSnapshot: data.snapshots?.[data.snapshots.length - 1] || null,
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
    addAssetClass: () => {},
    updateAssetClass: () => {},
    removeAssetClass: () => {},
    addHolding: () => {},
    updateHolding: () => {},
    removeHolding: () => {},
    moveHolding: () => {},
    dirtyMap: { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} },
    applyIbkrImport: () => {},
    updateAccountCash: () => {},
    refreshFxRates: () => {},
    recomputeTotals: () => {},
    exportJSON: () => {},
    importJSON: () => {},
  };
}

function dispatchStorage(key, value) {
  const event = new window.Event("storage");
  Object.defineProperty(event, "key", { value: key });
  Object.defineProperty(event, "newValue", { value: JSON.stringify(value) });
  window.dispatchEvent(event);
}

beforeEach(() => {
  installLocalStorage();
});

describe("Net Worth Phase 3 recompute integrity", () => {
  it("preserves direct manual balances during recompute", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [{ id: "acct-1", person: "Alex", category: "Cash", name: "Manual", EUR: 1000 }],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBe(1000);
    expect(data.snapshots[0].totals.EUR).toBe(1000);
    expect(data.snapshots[0].persons.Alex.totals.EUR).toBe(1000);
  });

  it("strips legacy geography and account region fields on mount", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          snapshots: [
            snapshot({
              geography: { brazil: { EUR: 999 }, foreign: { EUR: 0 }, unclassified: { EUR: 0 } },
              accounts: [
                {
                  id: "acct-1",
                  person: "Alex",
                  category: "Cash",
                  name: "Legacy",
                  EUR: 300,
                  region: "foreign",
                },
              ],
            }),
          ],
        })
      )
    );

    const { result } = renderHook(() => useNetWorthConfig());

    await waitFor(() => {
      expect(result.current.cfg.snapshots[0]).not.toHaveProperty("geography");
      expect(result.current.cfg.snapshots[0].accounts[0]).not.toHaveProperty("region");
    });
  });

  it("excludes missing-FX holding values from totals and records a warning", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "IBKR",
              baseCurrency: "EUR",
              assetClasses: [
                {
                  id: "cls-1",
                  name: "Stocks",
                  holdings: [{ id: "h-1", ticker: "AAPL", currency: "USD", currentValue: 100 }],
                },
              ],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBeUndefined();
    expect(data.snapshots[0].accounts[0].BRL).toBeUndefined();
    expect(data.snapshots[0].totals.EUR).toBeNull();
    expect(data.snapshots[0].totals.BRL).toBeNull();
    expect(data.snapshots[0].fxWarnings).toEqual([
      expect.objectContaining({ account: "IBKR", currency: "EUR", pair: "USD/EUR" }),
    ]);
  });

  it("derives a newly added display currency for direct accounts from snapshot FX", () => {
    const data = cfg({
      displayCurrencies: ["EUR", "BRL", "USD"],
      snapshots: [
        snapshot({
          fxRates: {
            "USD/EUR": { rate: 0.8, date: "2026-01-31", requestedDate: "2026-01-31" },
          },
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Cash",
              name: "Manual",
              baseCurrency: "EUR",
              EUR: 800,
              BRL: 4000,
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].USD).toBe(1000);
    expect(data.snapshots[0].totals.USD).toBe(1000);
  });

  it("preserves direct balances when an empty asset-class shell is added", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Manual broker",
              EUR: 1000,
              BRL: 5500,
              cash: 0,
              assetClasses: [{ id: "cls-empty", name: "New Class", holdings: [] }],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);
    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBe(1000);
    expect(data.snapshots[0].accounts[0].BRL).toBe(5500);
    expect(data.snapshots[0].accounts[0].manualBalances).toEqual({ EUR: 1000, BRL: 5500 });
    expect(data.snapshots[0].totals.EUR).toBe(1000);
  });

  it("uses specified holding value instead of adding to a prior direct balance", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          fxRates: {
            "EUR/BRL": { rate: 5, date: "2026-01-31", requestedDate: "2026-01-31" },
          },
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Manual broker",
              baseCurrency: "EUR",
              EUR: 100,
              BRL: 500,
              assetClasses: [
                {
                  id: "cls-1",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "h-1",
                      ticker: "",
                      qty: 0,
                      costBasis: 0,
                      currentValue: 250,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBe(250);
    expect(data.snapshots[0].accounts[0].BRL).toBe(1250);
  });

  it("preserves account costBasis when holdings become specified without double-counting it", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Manual broker",
              baseCurrency: "EUR",
              EUR: 100,
              costBasis: 4200,
              assetClasses: [
                {
                  id: "cls-1",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "h-1",
                      ticker: "",
                      qty: 0,
                      costBasis: 0,
                      currentValue: 250,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].costBasis).toBe(4200);
    expect(data.snapshots[0].accounts[0].EUR).toBe(250);
    expect(data.snapshots[0].totals.EUR).toBe(250);
  });

  it("retains account costBasis on a no-holdings account during recompute", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Manual broker",
              baseCurrency: "EUR",
              EUR: 100,
              costBasis: 80,
              assetClasses: [
                {
                  id: "cls-1",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "h-1",
                      ticker: "",
                      qty: 0,
                      costBasis: 0,
                      currentValue: 0,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].costBasis).toBe(80);
    expect(data.snapshots[0].accounts[0].EUR).toBe(100);
  });

  it("treats a ticker-only zero-value holding as specified", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Manual broker",
              baseCurrency: "EUR",
              EUR: 100,
              assetClasses: [
                {
                  id: "cls-1",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "h-1",
                      ticker: "AAPL",
                      qty: 0,
                      costBasis: 0,
                      currentValue: 0,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBe(0);
    expect(data.snapshots[0].totals.EUR).toBe(0);
  });

  it("recomputes totals for a cash-only account with no asset classes (IBKR cash-only import)", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          fxRates: {
            "EUR/BRL": { rate: 5, date: "2026-01-31", requestedDate: "2026-01-31" },
          },
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "IBKR cash",
              baseCurrency: "EUR",
              cash: 250.5,
              cashCurrency: "EUR",
              assetClasses: [],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBe(250.5);
    expect(data.snapshots[0].accounts[0].BRL).toBeCloseTo(1252.5, 2);
    expect(data.snapshots[0].totals.EUR).toBe(250.5);
  });

  it("recomputes explicit zero cash to zero instead of preserving stale direct balances", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "IBKR cash",
              baseCurrency: "EUR",
              cash: 0,
              cashKnown: true,
              cashCurrency: "EUR",
              EUR: 100,
              assetClasses: [],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBe(0);
    expect(data.snapshots[0].totals.EUR).toBe(0);
  });

  it("uses account cash and ignores placeholder holdings during recompute", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Manual broker",
              baseCurrency: "EUR",
              cash: 200,
              cashCurrency: "EUR",
              EUR: 100,
              assetClasses: [
                {
                  id: "cls-1",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "h-1",
                      ticker: "",
                      qty: 0,
                      costBasis: 0,
                      currentValue: 0,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBe(200);
    expect(data.snapshots[0].totals.EUR).toBe(200);
  });

  it("converts account cash through cashCurrency during recompute", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          fxRates: {
            "USD/EUR": { rate: 0.9, date: "2026-01-31", requestedDate: "2026-01-31" },
            "EUR/BRL": { rate: 5, date: "2026-01-31", requestedDate: "2026-01-31" },
          },
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "IBKR",
              baseCurrency: "EUR",
              cash: 1000,
              cashCurrency: "USD",
              assetClasses: [{ id: "cls-1", name: "Stocks", holdings: [] }],
            },
          ],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].accounts[0].EUR).toBe(900);
    expect(data.snapshots[0].accounts[0].BRL).toBe(4500);
    expect(data.snapshots[0].totals.EUR).toBe(900);
  });

  it("uses snapshot-local ownership weights without rewriting history", () => {
    const data = cfg({
      groupTagWeights: { Joint: { Alex: 0.8, Partner: 0.2 } },
      snapshots: [
        snapshot({
          groupTags: { Joint: ["Alex", "Partner"] },
          groupTagWeights: { Joint: { Alex: 0.5, Partner: 0.5 } },
          accounts: [{ id: "acct-1", person: "Joint", category: "Broker", name: "Old", EUR: 1000 }],
        }),
        snapshot({
          id: "snap-2",
          groupTags: { Joint: ["Alex", "Partner"] },
          accounts: [{ id: "acct-2", person: "Joint", category: "Broker", name: "New", EUR: 1000 }],
        }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);
    recomputeSnapshotTotalsInPlace(data, data.snapshots[1]);

    expect(data.snapshots[0].persons.Alex.totals.EUR).toBe(500);
    expect(data.snapshots[0].persons.Partner.totals.EUR).toBe(500);
    expect(data.snapshots[1].persons.Alex.totals.EUR).toBe(800);
    expect(data.snapshots[1].persons.Partner.totals.EUR).toBe(200);
  });

  it("resets cached totals when the last account is removed", () => {
    const data = cfg({
      snapshots: [
        snapshot({ totals: { EUR: 500, BRL: 2500 }, persons: { Alex: {} }, accounts: [] }),
      ],
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].totals).toEqual({ EUR: 0, BRL: 0 });
    expect(data.snapshots[0].persons).toEqual({});
  });

  it("rolls holding edits up to account and snapshot totals", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          snapshots: [
            snapshot({
              accounts: [
                {
                  id: "acct-1",
                  person: "Alex",
                  category: "Broker",
                  name: "IBKR",
                  baseCurrency: "EUR",
                  cash: 0,
                  EUR: 100,
                  BRL: 100,
                  assetClasses: [
                    {
                      id: "cls-1",
                      name: "Stocks",
                      holdings: [{ id: "h-1", currency: "EUR", currentValue: 100 }],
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

    act(() => {
      result.current.updateHolding(0, 0, "cls-1", "h-1", { currentValue: 250 });
    });

    await waitFor(() => {
      expect(result.current.cfg.snapshots[0].accounts[0].EUR).toBe(250);
      expect(result.current.cfg.snapshots[0].totals.EUR).toBe(250);
    });
  });

  it("keeps the account value cell editable when holdings are only placeholders", () => {
    const data = cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Manual broker",
              baseCurrency: "EUR",
              EUR: 100,
              BRL: 550,
              tags: [],
              assetClasses: [
                {
                  id: "cls-1",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "h-1",
                      ticker: "",
                      qty: 0,
                      costBasis: 0,
                      currentValue: 0,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    const { container } = render(
      <NetWorthContent
        config={contentConfig(data)}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        fxLoading={false}
        privacy={false}
      />
    );

    expect(container.querySelector('[title="Auto-computed from holdings"]')).toBeNull();
    expect(container.querySelector('[title="Double-click to edit"]')).not.toBeNull();
  });

  it("BY ASSET CLASS includes a direct manual balance even with an empty class shell", () => {
    const data = cfg({
      availableAssetClasses: ["Cash", "Stocks"],
      snapshots: [
        snapshot({
          totals: { EUR: 100, BRL: 0 },
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Manual broker",
              baseCurrency: "EUR",
              EUR: 100,
              assetClass: "Cash",
              tags: [],
              assetClasses: [{ id: "cls-empty", name: "Stocks", holdings: [] }],
            },
          ],
        }),
      ],
    });

    const { getByTestId } = render(
      <NetWorthContent
        config={contentConfig(data)}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        fxLoading={false}
        privacy={false}
      />
    );

    expect(getByTestId("asset-total-EUR").textContent).toContain("\u20AC100");
  });

  it("BY TAG uses snapshot-local group ownership weights", () => {
    const oldSnap = snapshot({
      id: "old",
      groupTags: { Joint: ["Alex", "Partner"] },
      groupTagWeights: { Joint: { Alex: 0.5, Partner: 0.5 } },
      totals: { EUR: 1000 },
      accounts: [
        {
          id: "acct-old",
          person: "Joint",
          category: "Broker",
          name: "Old Joint",
          EUR: 1000,
          tags: [],
        },
      ],
    });
    const newSnap = snapshot({
      id: "new",
      date: "2026-02-28",
      label: "28/02/2026",
      groupTags: { Joint: ["Alex", "Partner"] },
      totals: { EUR: 1000 },
      accounts: [
        {
          id: "acct-new",
          person: "Joint",
          category: "Broker",
          name: "New Joint",
          EUR: 1000,
          tags: [],
        },
      ],
    });
    const data = cfg({
      availableTags: ["Alex", "Partner"],
      groupTagWeights: { Joint: { Alex: 0.8, Partner: 0.2 } },
      displayCurrencies: ["EUR"],
      snapshots: [oldSnap, newSnap],
    });

    const { getByTestId } = render(
      <NetWorthContent
        config={contentConfig(data)}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        fxLoading={false}
        privacy={false}
      />
    );

    expect(getByTestId("tag-owner-Alex-EUR").textContent).toContain("\u20AC500");
    expect(getByTestId("tag-owner-Partner-EUR").textContent).toContain("\u20AC500");
  });

  it("duplicates the chronological latest snapshot, not the raw array tail", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          snapshots: [
            snapshot({
              id: "newer",
              date: "2026-02-28",
              label: "28/02/2026",
              accounts: [
                { id: "acct-new", person: "Alex", category: "Cash", name: "New", EUR: 200 },
              ],
            }),
            snapshot({
              id: "older",
              date: "2026-01-31",
              label: "31/01/2026",
              accounts: [
                { id: "acct-old", person: "Alex", category: "Cash", name: "Old", EUR: 100 },
              ],
            }),
          ],
        })
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.duplicateSnapshot("31/03/2026");
    });

    await waitFor(() => {
      const clone = result.current.cfg.snapshots.find((snap) => snap.label === "31/03/2026");
      expect(clone.accounts[0].name).toBe("New");
    });
  });
});

describe("Net Worth dirty row map", () => {
  const baseData = () =>
    cfg({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "IBKR",
              baseCurrency: "EUR",
              EUR: 100,
              tags: [],
              assetClasses: [
                {
                  id: "cls-1",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "h-1",
                      ticker: "VWCE",
                      qty: 1,
                      costBasis: 80,
                      currentValue: 100,
                      currency: "EUR",
                    },
                  ],
                },
              ],
            },
            {
              id: "acct-2",
              person: "Alex",
              category: "Broker",
              name: "Cash",
              baseCurrency: "EUR",
              EUR: 50,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
      ],
    });

  it("marks an edited holding and bubbles to account, category, person, and snapshot", () => {
    const persisted = baseData();
    const draft = clone(persisted);
    draft.snapshots[0].accounts[0].assetClasses[0].holdings[0].currentValue = 250;

    const dirty = buildNetWorthDirtyMap(draft, persisted);

    expect(dirty.holdings["h-1"]).toBe(true);
    expect(dirty.accounts["acct-1"]).toBe(true);
    expect(dirty.categories[categoryIdentityKey("Alex", "Broker")]).toBe(true);
    expect(dirty.persons.Alex).toBe(true);
    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("distinguishes explicit unknown financial values from authored zero in dirty lineage", () => {
    const persisted = baseData();
    const account = persisted.snapshots[0].accounts[0];
    const holding = account.assetClasses[0].holdings[0];
    account.cashKnown = true;
    account.cash = null;
    holding.costBasisKnown = true;
    holding.costBasis = null;
    const draft = clone(persisted);
    draft.snapshots[0].accounts[0].cash = 0;
    draft.snapshots[0].accounts[0].assetClasses[0].holdings[0].costBasis = 0;

    const dirty = buildNetWorthDirtyMap(draft, persisted);

    expect(dirty.accounts["acct-1"]).toBe(true);
    expect(dirty.holdings["h-1"]).toBe(true);
    expect(dirty.categories[categoryIdentityKey("Alex", "Broker")]).toBe(true);
    expect(dirty.persons.Alex).toBe(true);
    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("treats omitted, null, and empty numeric source values as the same unavailable state", () => {
    const persisted = baseData();
    persisted.snapshots[0].accounts[0].cashKnown = true;
    delete persisted.snapshots[0].accounts[0].cash;
    const draft = clone(persisted);
    draft.snapshots[0].accounts[0].cash = "";

    expect(dirtyCounts(buildNetWorthDirtyMap(draft, persisted))).toEqual({
      snapshots: 0,
      accounts: 0,
      holdings: 0,
      categories: 0,
      persons: 0,
    });
  });

  it("marks an account edit without dirtying sibling accounts", () => {
    const persisted = baseData();
    const draft = clone(persisted);
    draft.snapshots[0].accounts[0].name = "Interactive Brokers";

    const dirty = buildNetWorthDirtyMap(draft, persisted);

    expect(dirty.accounts["acct-1"]).toBe(true);
    expect(dirty.accounts["acct-2"]).toBeUndefined();
    expect(dirty.categories[categoryIdentityKey("Alex", "Broker")]).toBe(true);
    expect(dirty.persons.Alex).toBe(true);
    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("marks an account cost-basis edit without dirtying sibling accounts", () => {
    const persisted = baseData();
    const draft = clone(persisted);
    draft.snapshots[0].accounts[1].costBasis = 40;

    const dirty = buildNetWorthDirtyMap(draft, persisted);

    expect(dirty.accounts["acct-2"]).toBe(true);
    expect(dirty.accounts["acct-1"]).toBeUndefined();
    expect(dirty.categories[categoryIdentityKey("Alex", "Broker")]).toBe(true);
    expect(dirty.persons.Alex).toBe(true);
    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("marks an added holding and its parent lineage", () => {
    const persisted = baseData();
    const draft = clone(persisted);
    draft.snapshots[0].accounts[0].assetClasses[0].holdings.push({
      id: "h-new",
      ticker: "SPY",
      qty: 1,
      costBasis: 90,
      currentValue: 100,
      currency: "USD",
    });

    const dirty = buildNetWorthDirtyMap(draft, persisted);

    expect(dirty.holdings["h-new"]).toBe(true);
    expect(dirty.accounts["acct-1"]).toBe(true);
    expect(dirty.categories[categoryIdentityKey("Alex", "Broker")]).toBe(true);
    expect(dirty.persons.Alex).toBe(true);
    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("marks a removed holding and its parent lineage", () => {
    const persisted = baseData();
    const draft = clone(persisted);
    draft.snapshots[0].accounts[0].assetClasses[0].holdings = [];

    const dirty = buildNetWorthDirtyMap(draft, persisted);

    expect(dirty.holdings["h-1"]).toBe(true);
    expect(dirty.accounts["acct-1"]).toBe(true);
    expect(dirty.categories[categoryIdentityKey("Alex", "Broker")]).toBe(true);
    expect(dirty.persons.Alex).toBe(true);
    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("ignores merge metadata and snapshot stamp fields", () => {
    const draft = baseData();
    const persisted = clone(draft);
    persisted._mergeMeta = { snapshots: { "snap-1": "2026-05-08T00:00:00.000Z" } };
    persisted.snapshots[0].last_modified_at = "2026-05-08T00:00:00.000Z";

    expect(dirtyCounts(buildNetWorthDirtyMap(draft, persisted))).toEqual({
      snapshots: 0,
      accounts: 0,
      holdings: 0,
      categories: 0,
      persons: 0,
    });
  });

  it("marks a snapshot dirty when cashflows change", () => {
    const persisted = baseData();
    const draft = clone(persisted);
    draft.snapshots[0].cashflows.push({
      id: "cf-1",
      date: "2026-01-15",
      amount: 100,
      currency: "EUR",
    });

    const dirty = buildNetWorthDirtyMap(draft, persisted);

    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("marks a snapshot dirty when FX rates or FX timestamps change", () => {
    const persisted = baseData();
    const draft = clone(persisted);
    draft.snapshots[0].fxRates = { "EUR/BRL": { rate: 5, date: "2026-01-31" } };
    draft.snapshots[0].fxRatesFetchedAt = "2026-01-31T12:00:00.000Z";

    const dirty = buildNetWorthDirtyMap(draft, persisted);

    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("saveDraft clears row-level dirty flags", async () => {
    localStorage.setItem("meridian:networth", JSON.stringify(baseData()));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.updateHolding(0, 0, "cls-1", "h-1", { currentValue: 250 });
    });

    await waitFor(() => {
      expect(result.current.dirtyMap.holdings["h-1"]).toBe(true);
    });

    act(() => {
      result.current.saveDraft();
    });

    await waitFor(() => {
      expect(dirtyCounts(result.current.dirtyMap)).toEqual({
        snapshots: 0,
        accounts: 0,
        holdings: 0,
        categories: 0,
        persons: 0,
      });
    });
  });
});

describe("Net Worth ownership conservation", () => {
  it("rejects new scoped ownership weights that would exceed 100%", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          availableTags: ["Alex", "Partner"],
          snapshots: [
            snapshot({
              groupTags: { Joint: ["Alex", "Partner"] },
              accounts: [
                {
                  id: "acct-1",
                  person: "Joint",
                  category: "Broker",
                  name: "Joint",
                  EUR: 1000,
                },
              ],
            }),
          ],
        })
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.updateGroupTagWeight(0, "Joint", "Alex", 0.8);
    });

    await waitFor(() => {
      expect(result.current.cfg.snapshots[0].groupTagWeights.Joint.Alex).toBe(0.8);
    });

    act(() => {
      result.current.updateGroupTagWeight(0, "Joint", "Partner", 0.8);
    });

    await waitFor(() => {
      expect(result.current.cfg.snapshots[0].groupTagWeights.Joint.Alex).toBe(0.8);
      expect(result.current.cfg.snapshots[0].groupTagWeights.Joint.Partner).toBeUndefined();
    });
  });

  it("does not alias an over-allocation residual onto a user owner", () => {
    const snapData = snapshot({
      groupTags: { Joint: ["Alex", "Partner"] },
      groupTagWeights: { Joint: { Alex: 0.6, Partner: 0.6 } },
      accounts: [{ id: "acct-1", person: "Joint", category: "Broker", name: "Joint", EUR: 1000 }],
    });

    const equity = computeTotalEquity(snapData, {}, ["EUR"]);

    expect(equity.Alex.EUR).toBe(600);
    expect(equity.Partner.EUR).toBe(600);
    expect(equity).not.toHaveProperty("Unassigned");
  });

  it("does not alias an under-allocation residual onto a user owner", () => {
    const snapData = snapshot({
      groupTags: { Joint: ["Alex", "Partner"] },
      groupTagWeights: { Joint: { Alex: 0.4, Partner: 0.4 } },
      accounts: [{ id: "acct-1", person: "Joint", category: "Broker", name: "Joint", EUR: 1000 }],
    });

    const equity = computeTotalEquity(snapData, {}, ["EUR"]);

    expect(equity.Alex.EUR).toBe(400);
    expect(equity.Partner.EUR).toBe(400);
    expect(equity).not.toHaveProperty("Unassigned");
  });
});

describe("Net Worth UI guard helpers", () => {
  it("blocks cross-currency edits when a sibling display currency lacks FX", () => {
    const built = buildCurrencyCommitPatch({
      editedCur: "EUR",
      rawVal: "100",
      currencies: ["EUR", "BRL", "USD"],
      fxRates: { "EUR/BRL": { rate: 5, date: "2026-01-31" } },
    });

    expect(built.ok).toBe(false);
    expect(built.reason).toBe("missing_fx");
    expect(built.missingPairs).toEqual(["EUR/USD"]);
  });

  it("allows cross-currency edits only when all sibling currency values can be derived", () => {
    const built = buildCurrencyCommitPatch({
      editedCur: "EUR",
      rawVal: "100",
      currencies: ["EUR", "BRL", "USD"],
      fxRates: {
        "EUR/BRL": { rate: 5, date: "2026-01-31" },
        "USD/EUR": { rate: 0.8, date: "2026-01-31" },
      },
    });

    expect(built.ok).toBe(true);
    expect(built.patch).toMatchObject({ EUR: 100, BRL: 500, USD: 125 });
  });

  it("flags account moves between groups with different ownership attribution", () => {
    const snapData = snapshot({
      groupTags: {
        Joint: ["Alex", "Partner"],
        Alex: [],
        Shared: ["Alex", "Partner"],
      },
      groupTagWeights: {
        Joint: { Alex: 0.5, Partner: 0.5 },
        Shared: { Alex: 0.5, Partner: 0.5 },
      },
    });

    expect(accountMoveChangesOwnership(snapData, "Joint", "Alex", {})).toBe(true);
    expect(accountMoveChangesOwnership(snapData, "Joint", "Shared", {})).toBe(false);
  });
});

describe("Net Worth returns FX warnings", () => {
  it("returnsAnalytics reports unconvertible cashflows instead of silently dropping them", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          displayCurrencies: ["EUR"],
          snapshots: [
            snapshot({
              id: "s1",
              date: "2026-01-01",
              label: "01/01/2026",
              totals: { EUR: 1000 },
              accounts: [],
            }),
            snapshot({
              id: "s2",
              date: "2026-02-01",
              label: "01/02/2026",
              totals: { EUR: 1100 },
              accounts: [],
              cashflows: [{ id: "cf-1", date: "2026-01-15", amount: 100, currency: "USD" }],
            }),
          ],
        })
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());

    await waitFor(() => {
      expect(result.current.returnsAnalytics.excludedCashflowCount).toBe(1);
      expect(result.current.returnsAnalytics.excludedCashflows[0]).toMatchObject({
        id: "cf-1",
        pair: "USD/EUR",
      });
    });
  });

  it("badges return stat cards when a cashflow was excluded", () => {
    const data = cfg({
      displayCurrencies: ["EUR"],
      snapshots: [snapshot({ totals: { EUR: 1000 } })],
    });
    const config = {
      ...contentConfig(data),
      returnsAnalytics: {
        twrAnn: 0.05,
        xirr: { rate: 0.04 },
        excludedCashflowCount: 1,
      },
    };

    const { getAllByText } = render(
      <NetWorthContent
        config={config}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        fxLoading={false}
        privacy={false}
      />
    );

    expect(getAllByText(/1 cashflow\(s\) excluded: missing FX/).length).toBeGreaterThan(0);
  });
});

describe("Net Worth Phase 3 storage merge integrity", () => {
  it("does not replace a dirty local draft on remote storage events", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          snapshots: [
            snapshot({
              accounts: [
                { id: "acct-1", person: "Alex", category: "Cash", name: "Local", EUR: 100 },
              ],
            }),
          ],
        })
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.updateAccount(0, 0, { name: "Unsaved local" });
    });
    act(() => {
      dispatchStorage(
        "meridian:networth",
        cfg({
          snapshots: [
            snapshot({
              accounts: [
                { id: "acct-1", person: "Alex", category: "Cash", name: "Remote", EUR: 100 },
              ],
            }),
          ],
        })
      );
    });

    await waitFor(() => {
      expect(result.current.cfg.snapshots[0].accounts[0].name).toBe("Unsaved local");
      expect(result.current.isDirty).toBe(true);
    });
  });

  it("honors snapshot tombstones from another tab", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({ snapshots: [snapshot({ id: "delete-me" }), snapshot({ id: "keep-me" })] })
      )
    );
    const { result } = renderHook(() => usePersistedState("meridian:networth", cfg()));

    act(() => {
      dispatchStorage(
        "meridian:networth",
        cfg({
          snapshots: [snapshot({ id: "keep-me" })],
          snapshotTombstones: { "delete-me": "2026-05-08T00:00:00.000Z" },
        })
      );
    });

    await waitFor(() => {
      expect(result.current[0].snapshots.map((snap) => snap.id)).toEqual(["keep-me"]);
    });
  });

  it("propagates remote tombstones into a dirty Net Worth draft", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          snapshots: [
            snapshot({ id: "delete-me" }),
            snapshot({ id: "keep-me", label: "28/02/2026", date: "2026-02-28" }),
          ],
        })
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.upd("baseCurrency", "USD");
    });
    await waitFor(() => expect(result.current.isDirty).toBe(true));

    act(() => {
      dispatchStorage(
        "meridian:networth",
        cfg({
          baseCurrency: "EUR",
          snapshots: [snapshot({ id: "keep-me", label: "28/02/2026", date: "2026-02-28" })],
          snapshotTombstones: { "delete-me": "2026-05-09T00:00:00.000Z" },
        })
      );
    });

    await waitFor(() => {
      expect(result.current.cfg.snapshots.map((snap) => snap.id)).toEqual(["keep-me"]);
      expect(result.current.cfg.snapshotTombstones["delete-me"]).toBe("2026-05-09T00:00:00.000Z");
      expect(result.current.isDirty).toBe(true);
    });
  });

  it("merges top-level metadata, ownership weights, and snapshot fields independently", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          baseCurrency: "USD",
          availableTags: ["Local"],
          groupTagWeights: { Joint: { Alex: 0.6 } },
          snapshots: [
            snapshot({
              id: "snap-1",
              accounts: [
                { id: "acct-local", person: "Joint", category: "Cash", name: "Local", EUR: 100 },
              ],
            }),
          ],
          _mergeMeta: {
            topLevel: { baseCurrency: "2026-05-08T10:00:00.000Z" },
            groupTagWeights: { Joint: { Alex: "2026-05-08T10:00:00.000Z" } },
            snapshots: { "snap-1": "2026-05-08T10:00:00.000Z" },
            snapshotFields: { "snap-1": { accounts: "2026-05-08T10:00:00.000Z" } },
          },
        })
      )
    );
    const { result } = renderHook(() => usePersistedState("meridian:networth", cfg()));

    act(() => {
      dispatchStorage(
        "meridian:networth",
        cfg({
          baseCurrency: "EUR",
          availableTags: ["Remote"],
          groupTagWeights: { Joint: { Sam: 0.4 } },
          snapshots: [
            snapshot({
              id: "snap-1",
              accounts: [
                { id: "acct-stale", person: "Joint", category: "Cash", name: "Stale", EUR: 50 },
              ],
            }),
          ],
          _mergeMeta: {
            topLevel: {
              baseCurrency: "2026-05-08T09:00:00.000Z",
              availableTags: "2026-05-08T11:00:00.000Z",
            },
            groupTagWeights: { Joint: { Sam: "2026-05-08T11:00:00.000Z" } },
            snapshots: { "snap-1": "2026-05-08T09:00:00.000Z" },
            snapshotFields: { "snap-1": { accounts: "2026-05-08T09:00:00.000Z" } },
          },
        })
      );
    });

    await waitFor(() => {
      expect(result.current[0].baseCurrency).toBe("USD");
      expect(result.current[0].availableTags).toEqual(["Remote"]);
      expect(result.current[0].groupTagWeights).toEqual({ Joint: { Alex: 0.6, Sam: 0.4 } });
      expect(result.current[0].snapshots[0].accounts[0].name).toBe("Local");
    });
  });

  it("merges concurrent cashflow additions by id instead of whole-array LWW", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          snapshots: [
            snapshot({
              cashflows: [{ id: "local-cf", date: "2026-01-15", amount: 5000, currency: "EUR" }],
            }),
          ],
          _mergeMeta: {
            snapshots: { "snap-1": "2026-05-08T10:00:00.000Z" },
            snapshotFields: { "snap-1": { cashflows: "2026-05-08T10:00:00.000Z" } },
          },
        })
      )
    );
    const { result } = renderHook(() => usePersistedState("meridian:networth", cfg()));

    act(() => {
      dispatchStorage(
        "meridian:networth",
        cfg({
          snapshots: [
            snapshot({
              cashflows: [{ id: "remote-cf", date: "2026-01-20", amount: -1500, currency: "EUR" }],
            }),
          ],
          _mergeMeta: {
            snapshots: { "snap-1": "2026-05-08T11:00:00.000Z" },
            snapshotFields: { "snap-1": { cashflows: "2026-05-08T11:00:00.000Z" } },
          },
        })
      );
    });

    await waitFor(() => {
      expect(result.current[0].snapshots[0].cashflows.map((cf) => cf.id)).toEqual([
        "remote-cf",
        "local-cf",
      ]);
    });
  });

  it("propagates a tag-weight delete from another tab when the delete is newer", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          groupTagWeights: { Joint: { Alex: 0.6 } },
          _mergeMeta: {
            groupTagWeights: { Joint: { Alex: "2026-05-08T10:00:00.000Z" } },
          },
        })
      )
    );
    const { result } = renderHook(() => usePersistedState("meridian:networth", cfg()));

    act(() => {
      dispatchStorage(
        "meridian:networth",
        cfg({
          groupTagWeights: { Joint: {} },
          _mergeMeta: {
            groupTagWeights: { Joint: { Alex: "2026-05-08T11:00:00.000Z" } },
          },
        })
      );
    });

    await waitFor(() => {
      expect(result.current[0].groupTagWeights?.Joint?.Alex).toBeUndefined();
    });
  });

  it("clears isDirty after saveDraft (Opus audit 2026-05-08 [HIGH] _mergeMeta strip)", async () => {
    const { useNetWorthConfig } = await import("../features/networth/useNetWorthConfig");
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.upd("baseCurrency", "USD");
    });
    await waitFor(() => expect(result.current.isDirty).toBe(true));

    act(() => {
      result.current.saveDraft();
    });
    await waitFor(() => expect(result.current.isDirty).toBe(false));
  });

  it("preserves a tag-weight when its timestamp is newer than another tab's delete", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        cfg({
          groupTagWeights: { Joint: { Alex: 0.7 } },
          _mergeMeta: {
            groupTagWeights: { Joint: { Alex: "2026-05-08T11:00:00.000Z" } },
          },
        })
      )
    );
    const { result } = renderHook(() => usePersistedState("meridian:networth", cfg()));

    act(() => {
      dispatchStorage(
        "meridian:networth",
        cfg({
          groupTagWeights: { Joint: {} },
          _mergeMeta: {
            groupTagWeights: { Joint: { Alex: "2026-05-08T10:00:00.000Z" } },
          },
        })
      );
    });

    await waitFor(() => {
      expect(result.current[0].groupTagWeights?.Joint?.Alex).toBe(0.7);
    });
  });
});
