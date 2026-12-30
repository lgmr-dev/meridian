import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import usePersistedState from "../hooks/usePersistedState";
import { useNetWorthConfig } from "../features/networth/useNetWorthConfig";
import { ibkrPositionFingerprint } from "../features/networth/ibkr/planIdentity";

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

function seedNetWorth(accounts) {
  const cfg = {
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    snapshots: [
      {
        id: "snap-1",
        date: "2026-05-19",
        label: "19/05/2026",
        totals: { EUR: 0 },
        persons: {},
        fxRates: {},
        cashflows: [],
        accounts,
      },
    ],
    availableTags: [],
    groupTagWeights: {},
    availableAssetClasses: [],
  };
  localStorage.setItem("meridian:networth", JSON.stringify(cfg));
}

const STATEMENT_ID = "b".repeat(64);

function trustedPlan({
  cash = 0,
  currency = "EUR",
  expectedNav = cash,
  positionsFingerprint = ibkrPositionFingerprint({ assetClasses: [] }, currency),
  ...plan
} = {}) {
  return {
    matched: [],
    new: [],
    removed: [],
    cash: { amount: cash, currency },
    trust: {
      provider: "ibkr",
      snapshotId: "snap-1",
      snapshotDate: "2026-05-19",
      accountId: "acct-1",
      positionsFingerprint,
      providerAccountId: "U9000017",
      statementId: STATEMENT_ID,
      statementDate: "2026-05-19",
      baseCurrency: currency,
      expectedNav,
      firstLinkConfirmed: true,
      parseComplete: true,
      reconciliationStatus: "ok",
    },
    ...plan,
  };
}

beforeEach(() => installLocalStorage());

describe("applyIbkrImport — cash from NAV", () => {
  it.each([
    "wrong account",
    "unconfirmed account",
    "parser warnings",
    "missing cash",
    "unreconciled NAV",
  ])("a different statement date does not bypass %s", (failure) => {
    const account = {
      id: "acct-1",
      name: "Demo broker",
      cash: 100,
      cashKnown: true,
      cashCurrency: "EUR",
      baseCurrency: "EUR",
      assetClasses: [],
      tags: [],
    };
    if (failure !== "unconfirmed account")
      account.brokerBinding = { provider: "ibkr", accountId: "U9000017" };
    seedNetWorth([account]);
    const { result } = renderHook(() => useNetWorthConfig());
    const before = result.current.cfg;
    const plan = trustedPlan({ cash: 500 });
    plan.trust.statementDate = "2026-05-18";
    if (failure === "wrong account") plan.trust.providerAccountId = "U9000099";
    if (failure === "unconfirmed account") plan.trust.firstLinkConfirmed = false;
    if (failure === "parser warnings") plan.trust.parseComplete = false;
    if (failure === "missing cash") delete plan.cash;
    if (failure === "unreconciled NAV") plan.trust.expectedNav = 600;
    act(() => result.current.applyIbkrImport(plan));
    expect(result.current.ibkrApplyOutcome).toMatchObject({ status: "rejected" });
    expect(result.current.cfg).toEqual(before);
  });

  it("imports a different statement day 2026-05-20 without redating the snapshot or its FX", () => {
    const statementDate = "2026-05-20";
    seedNetWorth([
      {
        id: "acct-1",
        name: "Demo broker",
        cash: 100,
        cashKnown: true,
        cashCurrency: "EUR",
        baseCurrency: "EUR",
        assetClasses: [],
        tags: [],
      },
    ]);
    const { result } = renderHook(() => useNetWorthConfig());
    const before = result.current.cfg.snapshots[0];
    const plan = trustedPlan({ cash: 500 });
    plan.trust.statementDate = statementDate;
    act(() => result.current.applyIbkrImport(plan));
    expect(result.current.ibkrApplyOutcome).toMatchObject({ status: "applied" });
    const after = result.current.cfg.snapshots[0];
    expect(after.accounts[0].cash).toBe(500);
    expect(after.date).toBe(before.date);
    expect(after.label).toBe(before.label);
    expect(after.fxRates).toEqual(before.fxRates);
    expect(plan.trust.statementDate).toBe(statementDate);
  });

  it.each([undefined, "2026-02-30", "2026-05-19T00:00:00Z"])(
    "still rejects an invalid or missing statement day %s",
    (statementDate) => {
      seedNetWorth([
        {
          id: "acct-1",
          name: "Demo broker",
          cash: 100,
          cashKnown: true,
          cashCurrency: "EUR",
          baseCurrency: "EUR",
          assetClasses: [],
          tags: [],
        },
      ]);
      const { result } = renderHook(() => useNetWorthConfig());
      const before = result.current.cfg;
      const plan = trustedPlan({ cash: 500 });
      plan.trust.statementDate = statementDate;
      act(() => result.current.applyIbkrImport(plan));
      expect(result.current.ibkrApplyOutcome).toMatchObject({ status: "rejected" });
      expect(result.current.cfg).toEqual(before);
    }
  );

  it("overwrites the account's cash + cashCurrency when plan.cash is provided", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        cashCurrency: "EUR",
        cash: 100,
        EUR: 100,
        tags: [],
        assetClasses: [{ id: "cls-1", name: "Stocks", target: 0, holdings: [] }],
      },
    ]);

    const { result } = renderHook(() => {
      const [, setPersisted] = usePersistedState("meridian:networth", null);
      void setPersisted;
      return useNetWorthConfig();
    });

    act(() => {
      result.current.applyIbkrImport(trustedPlan({ cash: 250.5 }));
    });

    const acct = result.current.cfg.snapshots[0].accounts[0];
    expect(acct.cash).toBeCloseTo(250.5);
    expect(acct.cashCurrency).toBe("EUR");
    expect(acct.cashKnown).toBe(true);
    expect(acct.brokerBinding).toEqual({ provider: "ibkr", accountId: "U9000017" });
    expect(acct.appliedImportIds).toEqual([STATEMENT_ID]);
    expect(result.current.ibkrApplyOutcome).toMatchObject({ status: "applied", reason: null });
  });

  it("treats imported zero cash as authoritative and clears stale direct totals", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        cashCurrency: "EUR",
        cash: 100,
        EUR: 100,
        tags: [],
        assetClasses: [{ id: "cls-1", name: "Stocks", target: 0, holdings: [] }],
      },
    ]);

    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.applyIbkrImport(trustedPlan({ cash: 0 }));
    });

    const snap = result.current.cfg.snapshots[0];
    expect(snap.accounts[0].cash).toBe(0);
    expect(snap.accounts[0].cashKnown).toBe(true);
    expect(snap.accounts[0].EUR).toBe(0);
    expect(snap.totals.EUR).toBe(0);
  });

  it("ignores plan.cash when amount is non-finite", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        cashCurrency: "EUR",
        cash: 100,
        EUR: 100,
        tags: [],
        assetClasses: [{ id: "cls-1", name: "Stocks", target: 0, holdings: [] }],
      },
    ]);

    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.applyIbkrImport(trustedPlan({ cash: NaN, expectedNav: 100 }));
    });

    const acct = result.current.cfg.snapshots[0].accounts[0];
    expect(acct.cash).toBe(100);
  });

  it("marks a user-entered zero cash balance as known", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        cashCurrency: "EUR",
        cash: 100,
        EUR: 100,
        tags: [],
        assetClasses: [],
      },
    ]);

    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.updateAccountCash(0, 0, 0, "EUR");
    });

    const snap = result.current.cfg.snapshots[0];
    expect(snap.accounts[0].cash).toBe(0);
    expect(snap.accounts[0].cashKnown).toBe(true);
    expect(snap.accounts[0].EUR).toBe(0);
    expect(snap.totals.EUR).toBe(0);
  });

  it("rejects statement cash when its currency binding is missing", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "USD",
        cashCurrency: "USD",
        cash: 100,
        EUR: 0,
        tags: [],
        assetClasses: [{ id: "cls-1", name: "Stocks", target: 0, holdings: [] }],
      },
    ]);

    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      const plan = trustedPlan({ cash: 500, currency: "USD" });
      delete plan.cash.currency;
      result.current.applyIbkrImport(plan);
    });

    const acct = result.current.cfg.snapshots[0].accounts[0];
    expect(acct.cash).toBe(100);
    expect(acct.cashCurrency).toBe("USD");
  });

  it("rejects a duplicate statement delivery without changing the account", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        cashCurrency: "EUR",
        cash: 100,
        cashKnown: true,
        EUR: 100,
        tags: [],
        brokerBinding: { provider: "ibkr", accountId: "U9000017" },
        appliedImportIds: [STATEMENT_ID],
        assetClasses: [],
      },
    ]);
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.applyIbkrImport(trustedPlan({ cash: 500 })));

    expect(result.current.cfg.snapshots[0].accounts[0].cash).toBe(100);
    expect(result.current.cfg.snapshots[0].accounts[0].appliedImportIds).toEqual([STATEMENT_ID]);
    expect(result.current.ibkrApplyOutcome).toMatchObject({
      status: "rejected",
      reason: "stale_preview",
    });
  });

  it("rejects a late plan after the target snapshot date changes", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        cashCurrency: "EUR",
        cash: 100,
        cashKnown: true,
        EUR: 100,
        tags: [],
        assetClasses: [],
      },
    ]);
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.updateSnapshot(0, { date: "2026-05-20" }));
    act(() => result.current.applyIbkrImport(trustedPlan({ cash: 500 })));

    expect(result.current.cfg.snapshots[0].accounts[0].cash).toBe(100);
    expect(result.current.ibkrApplyOutcome).toMatchObject({
      status: "rejected",
      reason: "stale_preview",
    });
  });

  it("rejects a new position whose asset-class target does not exist", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        cashCurrency: "EUR",
        cash: 0,
        EUR: 0,
        tags: [],
        assetClasses: [{ id: "cls-1", name: "Stocks", target: 100, holdings: [] }],
      },
    ]);
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.applyIbkrImport(
        trustedPlan({
          expectedNav: 100,
          new: [
            {
              ticker: "SYNTH",
              currency: "EUR",
              qty: 1,
              costBasis: 90,
              currentValue: 100,
              classChoice: { kind: "existing", assetClassId: "missing-class" },
            },
          ],
        })
      );
    });

    const acct = result.current.cfg.snapshots[0].accounts[0];
    expect(acct.assetClasses[0].holdings).toEqual([]);
    expect(acct.appliedImportIds).toBeUndefined();
  });

  it("rejects the whole plan when post-apply NAV does not reconcile", () => {
    seedNetWorth([
      {
        id: "acct-1",
        person: "Alex",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        cashCurrency: "EUR",
        cash: 0,
        EUR: 0,
        tags: [],
        assetClasses: [{ id: "cls-1", name: "Stocks", target: 100, holdings: [] }],
      },
    ]);
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.applyIbkrImport(
        trustedPlan({
          expectedNav: 200,
          new: [
            {
              ticker: "SYNTH",
              currency: "EUR",
              qty: 1,
              costBasis: 90,
              currentValue: 100,
              classChoice: { kind: "existing", assetClassId: "cls-1" },
            },
          ],
        })
      );
    });

    const acct = result.current.cfg.snapshots[0].accounts[0];
    expect(acct.assetClasses[0].holdings).toEqual([]);
    expect(acct.appliedImportIds).toBeUndefined();
  });

  it("collapses duplicate lots only when the consolidated statement position reconciles", () => {
    const account = {
      id: "acct-1",
      person: "Alex",
      category: "Broker",
      name: "IBKR",
      baseCurrency: "EUR",
      cashCurrency: "EUR",
      cash: 0,
      EUR: 180,
      tags: [],
      assetClasses: [
        {
          id: "cls-1",
          name: "Stocks",
          target: 100,
          holdings: [
            {
              id: "holding-1",
              ticker: "SYNTH",
              currency: "EUR",
              qty: 1,
              costBasis: 50,
              currentValue: 60,
            },
            {
              id: "holding-2",
              ticker: "SYNTH",
              currency: "EUR",
              qty: 2,
              costBasis: 100,
              currentValue: 120,
            },
          ],
        },
      ],
    };
    seedNetWorth([account]);
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.applyIbkrImport(
        trustedPlan({
          expectedNav: 180,
          positionsFingerprint: ibkrPositionFingerprint(account, "EUR"),
          matched: [
            {
              holdingId: "holding-1",
              duplicateHoldingIds: ["holding-2"],
              patch: { qty: 3, costBasis: 150, currentValue: 180 },
            },
          ],
        })
      );
    });

    const acct = result.current.cfg.snapshots[0].accounts[0];
    expect(acct.assetClasses[0].holdings).toEqual([
      expect.objectContaining({
        id: "holding-1",
        qty: 3,
        costBasis: 150,
        currentValue: 180,
      }),
    ]);
    expect(acct.appliedImportIds).toEqual([STATEMENT_ID]);
  });
});
