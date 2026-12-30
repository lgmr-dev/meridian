import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CashflowEditor from "../features/networth/CashflowEditor";
import NetWorthContent, { SnapshotNav } from "../features/networth/NetWorthContent";
import { categoryIdentityKey } from "../features/networth/hierarchyIdentity";
import {
  recomputeSnapshotTotalsInPlace,
  todayDDMMYYYY,
  useNetWorthConfig,
} from "../features/networth/useNetWorthConfig";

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
    date: "2026-05-31",
    label: "31/05/2026",
    totals: { EUR: 100, BRL: 600 },
    persons: {},
    fxRates: {},
    cashflows: [],
    accounts: [],
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    ...patch,
  };
}

function config(patch = {}) {
  return {
    baseCurrency: "EUR",
    displayCurrencies: ["EUR", "BRL"],
    snapshots: [],
    availableTags: [],
    groupTagWeights: {},
    availableAssetClasses: [],
    ...patch,
  };
}

beforeEach(() => installLocalStorage());

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Net Worth round-one material regressions", () => {
  it("refuses an identity-bound account move after account order changes", () => {
    const data = config({
      displayCurrencies: ["EUR"],
      snapshots: [
        snapshot({
          accounts: [
            { id: "account-a", mode: "manual", person: "A", category: "One", EUR: 10 },
            { id: "account-b", mode: "manual", person: "B", category: "Two", EUR: 20 },
          ],
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.reorderAccounts(0, 0, 1));
    act(() =>
      result.current.moveAccount(
        "snap-1",
        "account-a",
        "Changed",
        "Changed",
        ["account-a", "account-b"],
        0
      )
    );

    expect(result.current.cfg.snapshots[0].accounts.map((account) => account.id)).toEqual([
      "account-b",
      "account-a",
    ]);
    expect(result.current.cfg.snapshots[0].accounts[1]).toMatchObject({
      person: "A",
      category: "One",
    });
  });

  it("propagates an unavailable holding conversion through every portfolio currency and owner", () => {
    const data = config({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Brokerage",
              baseCurrency: "EUR",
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
                      qty: 1,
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
    });

    recomputeSnapshotTotalsInPlace(data, data.snapshots[0]);

    expect(data.snapshots[0].totals).toEqual({ EUR: null, BRL: null });
    expect(data.snapshots[0].persons.Alex.totals).toEqual({ EUR: null, BRL: null });
    expect(data.snapshots[0].accounts[0].EUR).toBeUndefined();
    expect(data.snapshots[0].accounts[0].BRL).toBeUndefined();
  });

  it("does not turn a specified holding with a missing current value into zero wealth", () => {
    const data = config({
      displayCurrencies: ["EUR"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Alex",
              category: "Broker",
              name: "Brokerage",
              baseCurrency: "EUR",
              cash: 0,
              assetClasses: [
                {
                  id: "class-1",
                  name: "Stocks",
                  holdings: [
                    {
                      id: "holding-1",
                      ticker: "SYNTH",
                      currency: "EUR",
                      qty: 1,
                      currentValue: null,
                      costBasis: 90,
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

    expect(data.snapshots[0].totals.EUR).toBeNull();
    expect(data.snapshots[0].persons.Alex.totals.EUR).toBeNull();
    expect(data.snapshots[0].fxWarnings).toEqual([
      expect.objectContaining({ reason: "invalid_amount", scope: "portfolio" }),
    ]);
  });

  it("rejects an imported document with duplicate snapshot days without replacing local data", () => {
    const original = config({ snapshots: [snapshot()] });
    localStorage.setItem("meridian:networth", JSON.stringify(original));
    const { result } = renderHook(() => useNetWorthConfig());
    let accepted;

    act(() => {
      accepted = result.current.importJSON(
        JSON.stringify(
          config({
            snapshots: [
              snapshot({ id: "first" }),
              snapshot({ id: "second", label: "31/05/2026", date: "2026-05-31" }),
            ],
          })
        )
      );
    });

    expect(accepted).toBe(false);
    expect(result.current.cfg.snapshots).toHaveLength(1);
    expect(result.current.cfg.snapshots[0].id).toBe("snap-1");
  });

  it("surfaces a parseable invalid local document without overwriting its bytes", () => {
    const invalid = JSON.stringify({
      schemaVersion: 1,
      snapshots: [{ id: "snap-1", accounts: {}, cashflows: [] }],
    });
    localStorage.setItem("meridian:networth", invalid);

    const { result } = renderHook(() => useNetWorthConfig());

    expect(result.current.persistenceIssue).toBe("corrupt");
    expect(result.current.cfg.snapshots).toEqual([]);
    expect(localStorage.getItem("meridian:networth")).toBe(invalid);
  });

  it("keeps the explicit repair boundary visible when corrupt data falls back to no snapshots", () => {
    render(
      <NetWorthContent
        config={{
          cfg: config(),
          persistenceIssue: "corrupt",
          sortedSnapshots: [],
          dirtyMap: {},
          isDirty: false,
        }}
        viewingSnapshotIdx={null}
        setViewingSnapshotIdx={vi.fn()}
        privacy={false}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/corrupt|damaged|invalid/i);
    expect(screen.getByRole("button", { name: /repair|replace|reset/i })).toBeInTheDocument();
  });

  it("rekeys an explicitly imported snapshot that collides with a strict tombstone", () => {
    const original = config({
      snapshots: [snapshot({ id: "live" })],
      snapshotTombstones: { "deleted-id": "2026-05-01T00:00:00.000Z" },
    });
    localStorage.setItem("meridian:networth", JSON.stringify(original));
    const { result } = renderHook(() => useNetWorthConfig());
    let accepted;

    act(() => {
      accepted = result.current.importJSON(
        JSON.stringify(
          config({
            snapshots: [snapshot({ id: "deleted-id" })],
          })
        )
      );
    });

    expect(accepted).toBe(true);
    expect(result.current.cfg.snapshots).toHaveLength(1);
    expect(result.current.cfg.snapshots[0].id).not.toBe("deleted-id");
  });

  it("shows an inline error when a new snapshot would duplicate an existing day", () => {
    const snapshots = [snapshot()];
    render(
      <SnapshotNav
        snapshots={snapshots}
        viewingIdx={null}
        setViewingIdx={vi.fn()}
        config={{
          cfg: { snapshots },
          duplicateSnapshot: vi.fn(() => false),
          updateSnapshot: vi.fn(),
          deleteSnapshot: vi.fn(),
        }}
        dirtyMap={{}}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /\+ new/i }));

    expect(screen.getByRole("alert")).toHaveTextContent(/not already used/i);
  });

  it("refuses hierarchy operations that would overwrite destination metadata", () => {
    const data = config({
      groupTagWeights: { Old: { Owner: 1 }, " target ": { Other: 1 } },
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-1",
              person: "Old",
              category: "Broker",
              name: "Brokerage",
              EUR: 100,
              BRL: 600,
              tags: [],
            },
            {
              id: "acct-2",
              person: "Target",
              category: "broker",
              name: "Destination",
              EUR: 0,
              BRL: 0,
              tags: [],
            },
            {
              id: "acct-3",
              person: "Old",
              category: "savings",
              name: "Savings",
              EUR: 0,
              BRL: 0,
              tags: [],
            },
          ],
          groupTags: { Old: ["Owner"], " target ": ["Other"] },
          categoryTags: {
            "Old::Broker": ["source"],
            "Target::broker": ["destination"],
            "Old::savings": [],
          },
          categoryAssetClasses: {
            "Old::Broker": "Stocks",
            "Target::broker": "Bonds",
            "Old::savings": "Cash",
          },
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.renameGroup(0, "Old", "Target"));
    act(() => result.current.moveCategory(0, "Old", "Broker", "Target"));
    act(() => result.current.renameCategory(0, "Old", "Broker", "Savings"));

    const saved = result.current.cfg.snapshots[0];
    expect(saved.accounts[0]).toMatchObject({ person: "Old", category: "Broker" });
    expect(saved.groupTags).toEqual({ Old: ["Owner"], " target ": ["Other"] });
    expect(saved.categoryTags[categoryIdentityKey("Old", "Broker")]).toEqual(["source"]);
    expect(saved.categoryTags[categoryIdentityKey("Target", "broker")]).toEqual(["destination"]);
    expect(saved.categoryAssetClasses[categoryIdentityKey("Old", "Broker")]).toBe("Stocks");
    expect(saved.categoryAssetClasses[categoryIdentityKey("Target", "broker")]).toBe("Bonds");
  });

  it("names a newly added blank category and moves its metadata", () => {
    const blankCategoryKey = categoryIdentityKey("Joint", "");
    const data = config({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "acct-new-category",
              person: "Joint",
              category: "",
              name: "",
              mode: "manual",
              EUR: 0,
              BRL: 0,
              tags: [],
              _isNew: true,
            },
          ],
          categoryTags: { [blankCategoryKey]: ["Growth"] },
          categoryAssetClasses: { [blankCategoryKey]: "Stocks" },
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.renameCategory(0, "Joint", "", "Broker"));

    const saved = result.current.cfg.snapshots[0];
    const namedCategoryKey = categoryIdentityKey("Joint", "Broker");
    expect(saved.accounts[0].category).toBe("Broker");
    expect(saved.categoryTags).not.toHaveProperty(blankCategoryKey);
    expect(saved.categoryTags[namedCategoryKey]).toEqual(["Growth"]);
    expect(saved.categoryAssetClasses).not.toHaveProperty(blankCategoryKey);
    expect(saved.categoryAssetClasses[namedCategoryKey]).toBe("Stocks");
  });

  it("computes calendar YTD from the last pre-year snapshot", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-08T12:00:00.000Z"));
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        config({
          displayCurrencies: ["EUR"],
          snapshots: [
            snapshot({
              id: "year-end",
              date: "2025-12-31",
              label: "31/12/2025",
              totals: { EUR: 100 },
              accounts: [{ id: "account-year-end", mode: "manual", EUR: 100 }],
            }),
            snapshot({
              id: "january",
              date: "2026-01-31",
              label: "31/01/2026",
              totals: { EUR: 110 },
              accounts: [{ id: "account-january", mode: "manual", EUR: 110 }],
            }),
            snapshot({
              id: "current",
              date: "2026-08-01",
              label: "01/08/2026",
              totals: { EUR: 120 },
              accounts: [{ id: "account-current", mode: "manual", EUR: 120 }],
            }),
          ],
        })
      )
    );
    const view = renderHook(() => useNetWorthConfig());

    expect(view.result.current.ytdChange.EUR.delta).toBe(20);
    expect(view.result.current.ytdChange.EUR.pct).toBeCloseTo(0.2);
    view.unmount();
    vi.useRealTimers();
  });

  it.each([
    {
      name: "positive-offset local year ahead of UTC",
      instant: "2025-12-31T23:30:00.000Z",
      localDay: 1,
      localMonth: 0,
      localYear: 2026,
      priorDate: "2025-12-31",
      priorLabel: "31/12/2025",
      currentDate: "2026-01-01",
      currentLabel: "01/01/2026",
    },
    {
      name: "negative-offset local year behind UTC",
      instant: "2031-01-01T00:30:00.000Z",
      localDay: 31,
      localMonth: 11,
      localYear: 2030,
      priorDate: "2029-12-31",
      priorLabel: "31/12/2029",
      currentDate: "2030-12-31",
      currentLabel: "31/12/2030",
    },
  ])("uses one civil year for snapshot creation and YTD: $name", (boundary) => {
    const RealDate = globalThis.Date;
    class SplitCalendarDate extends RealDate {
      constructor(...args) {
        super(...(args.length > 0 ? args : [boundary.instant]));
        this.isSyntheticNow = args.length === 0;
      }

      getDate() {
        return this.isSyntheticNow ? boundary.localDay : super.getDate();
      }

      getMonth() {
        return this.isSyntheticNow ? boundary.localMonth : super.getMonth();
      }

      getFullYear() {
        return this.isSyntheticNow ? boundary.localYear : super.getFullYear();
      }
    }
    vi.stubGlobal("Date", SplitCalendarDate);
    expect(todayDDMMYYYY()).toBe(boundary.currentLabel);
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        config({
          displayCurrencies: ["EUR"],
          snapshots: [
            snapshot({
              id: "year-end",
              date: boundary.priorDate,
              label: boundary.priorLabel,
              totals: { EUR: 100 },
              accounts: [{ id: "account-year-end", mode: "manual", EUR: 100 }],
            }),
            snapshot({
              id: "new-year",
              date: boundary.currentDate,
              label: boundary.currentLabel,
              totals: { EUR: 110 },
              accounts: [{ id: "account-new-year", mode: "manual", EUR: 110 }],
            }),
          ],
        })
      )
    );

    const view = renderHook(() => useNetWorthConfig());

    expect(view.result.current.ytdChange.EUR.delta).toBe(10);
    expect(view.result.current.ytdChange.EUR.pct).toBeCloseTo(0.1);
    view.unmount();
  });

  it("does not render exact cashflow fields or mutation controls in privacy mode", () => {
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
    render(
      <CashflowEditor
        snapshot={snapshot({
          cashflows: [
            {
              id: "cashflow-1",
              date: "2026-05-17",
              amount: 123456.78,
              currency: "JPY",
              owner: "Private Owner",
              note: "Private transfer note",
            },
          ],
        })}
        snapIdx={0}
        baseCurrency="EUR"
        displayCurrencies={["EUR", "JPY"]}
        persons={["Private Owner"]}
        addCashflow={vi.fn()}
        updateCashflow={vi.fn()}
        removeCashflow={vi.fn()}
        privacy
      />
    );

    expect(document.body).not.toHaveTextContent("2026-05-17");
    expect(document.body).not.toHaveTextContent("123456.78");
    expect(document.body).not.toHaveTextContent("JPY");
    expect(document.body).not.toHaveTextContent("Private Owner");
    expect(document.body).not.toHaveTextContent("Private transfer note");
    expect(screen.getAllByLabelText("Hidden in privacy mode")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /Add cashflow/i })).toBeNull();
  });
});
