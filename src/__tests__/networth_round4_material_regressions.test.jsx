import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NETWORTH_CFG } from "../constants";
import CashflowEditor from "../features/networth/CashflowEditor";
import NetWorthContent from "../features/networth/NetWorthContent";
import { ibkrPositionFingerprint } from "../features/networth/ibkr/planIdentity";
import {
  computeTotalEquity,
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

describe("Net Worth round-four material regressions", () => {
  it("rejects contradictory present import date identity without changing state", () => {
    const { result } = renderHook(() => useNetWorthConfig());
    const imported = config({
      snapshots: [snapshot({ date: "2026-02-28", label: "31/01/2026" })],
    });
    expect(validateNetWorthPersistedConfig(imported)).toBe(false);

    let accepted;
    act(() => {
      accepted = result.current.importJSON(JSON.stringify(imported));
    });

    expect(accepted).toBe(false);
    expect(result.current.cfg.snapshots).toEqual([]);
  });

  it.each([
    [
      "cashflow currency",
      snapshot({
        cashflows: [{ id: "cashflow-1", date: "2026-01-15", amount: 100, currency: "" }],
      }),
    ],
    [
      "account base currency",
      snapshot({
        accounts: [
          {
            id: "account-1",
            mode: "manual",
            name: "Cash",
            baseCurrency: "",
            manualBalances: { EUR: 100 },
          },
        ],
      }),
    ],
  ])("rejects an explicit empty imported %s", (_label, importedSnapshot) => {
    const { result } = renderHook(() => useNetWorthConfig());
    const imported = config({ snapshots: [importedSnapshot] });
    expect(validateNetWorthPersistedConfig(imported)).toBe(false);

    let accepted;
    act(() => {
      accepted = result.current.importJSON(JSON.stringify(imported));
    });

    expect(accepted).toBe(false);
    expect(result.current.cfg.snapshots).toEqual([]);
  });

  it.each([
    ["label-only", { date: undefined, label: "31/01/2026" }],
    ["date-only", { date: "2026-01-31", label: undefined }],
  ])("materializes a valid %s legacy snapshot identity", (_label, datePatch) => {
    const { result } = renderHook(() => useNetWorthConfig());
    const imported = config({ snapshots: [snapshot(datePatch)] });

    let accepted;
    act(() => {
      accepted = result.current.importJSON(JSON.stringify(imported));
    });

    expect(accepted).toBe(true);
    expect(result.current.cfg.snapshots[0]).toMatchObject({
      date: "2026-01-31",
      label: "31/01/2026",
    });
  });

  it("defaults only absent imported currencies and normalizes valid lowercase codes", () => {
    const { result } = renderHook(() => useNetWorthConfig());
    const imported = config({
      snapshots: [
        snapshot({
          cashflows: [
            { id: "cashflow-1", date: "2026-01-15", amount: 100 },
            { id: "cashflow-2", date: "2026-01-16", amount: 50, currency: "usd" },
          ],
          accounts: [
            { id: "account-1", mode: "manual", name: "Cash", manualBalances: { EUR: 100 } },
            {
              id: "account-2",
              mode: "manual",
              name: "USD cash",
              baseCurrency: "usd",
              manualBalances: { USD: 50 },
            },
          ],
        }),
      ],
    });

    let accepted;
    act(() => {
      accepted = result.current.importJSON(JSON.stringify(imported));
    });

    expect(accepted).toBe(true);
    expect(result.current.cfg.snapshots[0].cashflows.map((row) => row.currency)).toEqual([
      "EUR",
      "USD",
    ]);
    expect(result.current.cfg.snapshots[0].accounts.map((row) => row.baseCurrency)).toEqual([
      "EUR",
      "USD",
    ]);
  });

  it("rejects an IBKR plan after the previewed position identity changes", async () => {
    const account = {
      id: "acct-1",
      person: "Alex",
      category: "Broker",
      name: "IBKR",
      baseCurrency: "EUR",
      cashCurrency: "EUR",
      cash: 0,
      cashKnown: true,
      EUR: 100,
      brokerBinding: { provider: "ibkr", accountId: "U9000017" },
      assetClasses: [
        {
          id: "class-1",
          name: "Stocks",
          holdings: [
            {
              id: "holding-1",
              ticker: "AAPL",
              currency: "EUR",
              qty: 1,
              costBasis: 80,
              costBasisKnown: true,
              currentValue: 100,
            },
          ],
        },
      ],
    };
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(config({ snapshots: [snapshot({ accounts: [account] })] }))
    );
    const previewFingerprint = ibkrPositionFingerprint(account, "EUR");
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.updateHolding(0, 0, "class-1", "holding-1", { ticker: "MSFT" }));
    act(() =>
      result.current.applyIbkrImport({
        matched: [
          {
            holdingId: "holding-1",
            duplicateHoldingIds: [],
            patch: { qty: 10, costBasis: 90, currentValue: 100 },
          },
        ],
        new: [],
        removed: [],
        cash: { amount: 0, currency: "EUR" },
        trust: {
          provider: "ibkr",
          snapshotId: "snap-1",
          snapshotDate: "2026-01-31",
          accountId: "acct-1",
          positionsFingerprint: previewFingerprint,
          providerAccountId: "U9000017",
          statementId: "a".repeat(64),
          statementDate: "2026-01-31",
          baseCurrency: "EUR",
          expectedNav: 100,
          parseComplete: true,
          reconciliationStatus: "ok",
        },
      })
    );

    await waitFor(() => expect(result.current.ibkrApplyOutcome?.status).toBe("rejected"));
    const holding = result.current.cfg.snapshots[0].accounts[0].assetClasses[0].holdings[0];
    expect(holding).toMatchObject({ ticker: "MSFT", qty: 1, costBasis: 80 });
    expect(result.current.cfg.snapshots[0].accounts[0].appliedImportIds).toBeUndefined();
  });

  it("binds an IBKR preview to every statement-relevant position field", () => {
    const account = {
      id: "acct-1",
      baseCurrency: "EUR",
      person: "Alex",
      assetClasses: [
        {
          id: "class-1",
          holdings: [
            {
              id: "holding-1",
              ticker: "AAPL",
              currency: "USD",
              qty: 1,
              costBasis: 80,
              costBasisKnown: true,
              currentValue: 100,
            },
          ],
        },
      ],
    };
    const baseline = ibkrPositionFingerprint(account, "EUR");
    const variants = [
      { ticker: "MSFT" },
      { currency: "EUR" },
      { qty: 2 },
      { costBasis: 81 },
      { costBasisKnown: false },
      { currentValue: 101 },
    ];

    for (const patch of variants) {
      const changed = JSON.parse(JSON.stringify(account));
      Object.assign(changed.assetClasses[0].holdings[0], patch);
      expect(ibkrPositionFingerprint(changed, "EUR")).not.toBe(baseline);
    }
    const moved = JSON.parse(JSON.stringify(account));
    moved.assetClasses[0].id = "class-2";
    expect(ibkrPositionFingerprint(moved, "EUR")).not.toBe(baseline);
    expect(ibkrPositionFingerprint({ ...account, person: "Partner" }, "EUR")).toBe(baseline);
  });

  it("enforces canonical currencies and hierarchy containers before hydration or import", () => {
    const valid = config({
      baseCurrency: "JPY",
      displayCurrencies: ["JPY", "EUR"],
      snapshots: [
        snapshot({
          totals: { JPY: 100, EUR: 1 },
          accounts: [
            {
              id: "account-1",
              baseCurrency: "JPY",
              cashCurrency: "JPY",
              tags: [],
              assetClasses: [
                {
                  id: "class-1",
                  name: "Stocks",
                  holdings: [
                    { id: "holding-1", ticker: "SYNTH", currency: "JPY", currentValue: 100 },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });
    expect(validateNetWorthPersistedConfig(valid)).toBe(true);

    const invalidMutations = [
      (value) => (value.baseCurrency = "JP"),
      (value) => (value.displayCurrencies = ["EUR", "EUR"]),
      (value) => (value.displayCurrencies = ["EUR"]),
      (value) => (value.availableTags = {}),
      (value) => (value.snapshots[0].groupTags = { Joint: 42 }),
      (value) => (value.snapshots[0].categoryTags = { "Joint::Broker": "Tag" }),
      (value) => (value.snapshots[0].categoryAssetClasses = { "Joint::Broker": [] }),
      (value) => (value.groupTagWeights = { Joint: { Alex: "0.5" } }),
      (value) => (value._mergeMeta = { entityFields: { "snapshot:snap-1": [] } }),
      (value) => (value.snapshots[0].accounts[0].cashKnown = null),
      (value) => (value.snapshots[0].accounts[0].assetClasses[0].holdings[0].currency = "JP"),
    ];
    for (const mutate of invalidMutations) {
      const invalid = JSON.parse(JSON.stringify(valid));
      mutate(invalid);
      expect(validateNetWorthPersistedConfig(invalid)).toBe(false);
    }

    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(config({ availableTags: {}, snapshots: [] }))
    );
    const { result } = renderHook(() => useNetWorthConfig());
    expect(result.current.persistenceIssue).toBe("corrupt");
    expect(result.current.cfg.availableTags).toEqual(DEFAULT_NETWORTH_CFG.availableTags);
  });

  it("rejects malformed present import collections instead of replacing them", () => {
    const { result } = renderHook(() => useNetWorthConfig());
    const malformed = config({ snapshots: [snapshot({ accounts: {} })] });

    let accepted;
    act(() => {
      accepted = result.current.importJSON(JSON.stringify(malformed));
    });

    expect(accepted).toBe(false);
    expect(result.current.cfg.snapshots).toEqual([]);
  });

  it("rejects a malformed ordinary holding currency without changing canonical state", () => {
    const data = config({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "account-1",
              baseCurrency: "EUR",
              cash: 0,
              assetClasses: [
                {
                  id: "class-1",
                  holdings: [
                    { id: "holding-1", ticker: "SYNTH", currency: "EUR", currentValue: 100 },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.updateHolding(0, 0, "class-1", "holding-1", { currency: "EU" }));

    expect(result.current.cfg.snapshots[0].accounts[0].assetClasses[0].holdings[0].currency).toBe(
      "EUR"
    );
  });

  it("renders the real fail-closed return reason and recovery action", () => {
    const data = config({
      snapshots: [snapshot(), snapshot({ id: "snap-2", date: "2026-02-28", label: "28/02/2026" })],
    });
    const refreshAllFxRates = vi.fn();
    render(
      <NetWorthContent
        config={contentConfig(data, {
          returnsAnalytics: {
            perPeriod: [],
            twrCum: null,
            twrAnn: null,
            xirr: null,
            simpleAllTimeReturn: null,
            totalDeposits: 0,
            totalWithdrawals: 0,
            netContributions: 0,
            reason: "invalid_cashflows",
            excludedCashflows: [{ id: "cashflow-1", reason: "missing_transaction_date_fx" }],
            excludedCashflowCount: 1,
          },
          refreshAllFxRates,
        })}
        viewingSnapshotIdx={1}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy={false}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/return analytics unavailable/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/1 cashflow/i);
    fireEvent.click(screen.getByRole("button", { name: /refresh all fx/i }));
    expect(refreshAllFxRates).toHaveBeenCalledTimes(1);
  });

  it("does not offer FX refresh as a repair for duplicate snapshot dates", () => {
    const data = config({
      snapshots: [snapshot(), snapshot({ id: "snap-2", date: "2026-01-31" })],
    });
    render(
      <NetWorthContent
        config={contentConfig(data, {
          returnsAnalytics: {
            perPeriod: [],
            twrCum: null,
            twrAnn: null,
            xirr: null,
            simpleAllTimeReturn: null,
            totalDeposits: 0,
            totalWithdrawals: 0,
            netContributions: 0,
            reason: "duplicate_snapshot_date",
            excludedCashflows: [],
            excludedCashflowCount: 0,
          },
        })}
        viewingSnapshotIdx={1}
        setViewingSnapshotIdx={vi.fn()}
        fxLoading={false}
        privacy={false}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/correct the dates/i);
    expect(screen.queryByRole("button", { name: /refresh all fx/i })).not.toBeInTheDocument();
  });

  it("preserves a leading minus until a valid cashflow amount is committed", () => {
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
    const updateCashflow = vi.fn();
    render(
      <CashflowEditor
        snapshot={snapshot({
          cashflows: [{ id: "cashflow-1", date: "2026-01-15", amount: 0, currency: "EUR" }],
        })}
        snapIdx={1}
        baseCurrency="EUR"
        displayCurrencies={["EUR"]}
        persons={[]}
        addCashflow={vi.fn()}
        updateCashflow={updateCashflow}
        removeCashflow={vi.fn()}
      />
    );
    const input = screen.getByRole("textbox", { name: /cashflow amount/i });

    fireEvent.change(input, { target: { value: "-" } });
    expect(updateCashflow).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "-12.5" } });
    expect(updateCashflow).not.toHaveBeenCalled();
    fireEvent.blur(input);

    expect(updateCashflow).toHaveBeenCalledWith(1, 0, { amount: -12.5 });
  });

  it("restores the canonical cashflow amount on Escape without committing", () => {
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
    const updateCashflow = vi.fn();
    render(
      <CashflowEditor
        snapshot={snapshot({
          cashflows: [{ id: "cashflow-1", date: "2026-01-15", amount: -10, currency: "EUR" }],
        })}
        snapIdx={1}
        baseCurrency="EUR"
        displayCurrencies={["EUR"]}
        persons={[]}
        addCashflow={vi.fn()}
        updateCashflow={updateCashflow}
        removeCashflow={vi.fn()}
      />
    );
    const input = screen.getByRole("textbox", { name: /cashflow amount/i });

    fireEvent.change(input, { target: { value: "-" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(input).toHaveValue("-10");
    expect(updateCashflow).not.toHaveBeenCalled();
  });

  it("converges an explicit import baseline before the next edit and Save", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(config({ snapshots: [snapshot({ id: "old" })] }))
    );
    const imported = config({
      snapshots: [
        snapshot({
          id: "imported",
          accounts: [
            {
              id: "account-1",
              person: "Alex",
              category: "Broker",
              name: "Imported",
              mode: "manual",
              EUR: 100,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
      ],
    });
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => expect(result.current.importJSON(JSON.stringify(imported))).toBe(true));
    await waitFor(() => expect(result.current.cfg.snapshots[0].id).toBe("imported"));
    act(() => result.current.updateAccount(0, 0, { name: "Edited after import" }));
    let saved;
    act(() => {
      saved = result.current.saveDraft();
    });

    expect(saved).toBe(true);
    await waitFor(() => expect(result.current.saveConflictCount).toBe(0));
    expect(result.current.cfg.snapshots[0].accounts[0].name).toBe("Edited after import");
  });

  it("uses the shared legacy ownership migration for an unsorted explicit import", async () => {
    const imported = config({
      groupSplits: { Joint: { Alex: 0.5, Partner: 0.5 } },
      snapshots: [
        snapshot({
          id: "latest",
          date: "2026-02-28",
          label: "28/02/2026",
          groupTags: undefined,
          groupTagWeights: undefined,
          accounts: [
            {
              id: "account-1",
              person: "Joint",
              category: "Broker",
              name: "Shared",
              mode: "manual",
              EUR: 100,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
        snapshot({
          id: "earlier",
          date: "2026-01-31",
          label: "31/01/2026",
          groupTags: undefined,
          groupTagWeights: undefined,
          accounts: [],
        }),
      ],
    });
    delete imported.groupTagWeights;
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => expect(result.current.importJSON(JSON.stringify(imported))).toBe(true));
    await waitFor(() => expect(result.current.cfg.groupSplits).toBeUndefined());
    const latest = result.current.cfg.snapshots.find((entry) => entry.id === "latest");
    expect(latest.groupTags.Joint).toEqual(["Alex", "Partner"]);
    expect(result.current.cfg.groupTagWeights.Joint).toEqual({ Alex: 0.5, Partner: 0.5 });
    expect(computeTotalEquity(latest, result.current.cfg.groupTagWeights, ["EUR"])).toEqual({
      Alex: { EUR: 50 },
      Partner: { EUR: 50 },
    });
  });
});
