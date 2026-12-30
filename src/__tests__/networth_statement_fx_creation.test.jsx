import React from "react";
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
import parseIBKRStatement from "../features/networth/ibkr/parseStatement";
import { reconcileNav } from "../features/networth/ibkr/reconcile";
import ImportModal from "../features/networth/ibkr/ImportModal";
import { ibkrPositionFingerprint } from "../features/networth/ibkr/planIdentity";
import {
  useNetWorthConfig,
  snapshotDestructiveIdentitySet,
} from "../features/networth/useNetWorthConfig";

const csv = [
  "Statement,Data,Period,2026-04-30",
  "Account Information,Data,Account,U9000017",
  "Account Information,Data,Base Currency,EUR",
  "Open Positions,Header,Asset Category,Currency,Symbol,Quantity,Cost Basis,Value",
  "Open Positions,Data,Stocks,USD,DEMO,10,800,1000",
  "Net Asset Value,Header,Asset Class,Current Total",
  "Net Asset Value,Data,Cash,50",
  "Net Asset Value,Data,Stock,900",
  "Net Asset Value,Data,Dividend Accruals,7",
  "Net Asset Value,Data,Total,957",
  "Base Currency Exchange Rate,Header,Currency,Rate",
  "Base Currency Exchange Rate,Data,USD,0.9",
].join("\n");
const account = {
  id: "account",
  name: "Demo broker",
  person: "Demo",
  category: "Investments",
  mode: "structured",
  baseCurrency: "EUR",
  cashCurrency: "EUR",
  cash: 0,
  tags: [],
  brokerBinding: { provider: "ibkr", accountId: "U9000017" },
  assetClasses: [
    {
      id: "stocks",
      name: "Stocks",
      target: 100,
      holdings: [
        {
          id: "holding",
          ticker: "DEMO",
          currency: "USD",
          qty: 5,
          costBasis: 400,
          currentValue: 500,
        },
      ],
    },
  ],
};
const snapshotFx = { "USD/EUR": { rate: 0.88, date: "2026-04-30", requestedDate: "2026-04-30" } };
function seed() {
  localStorage.setItem(
    "meridian:networth",
    JSON.stringify({
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      availableTags: [],
      availableAssetClasses: [],
      groupTagWeights: {},
      snapshots: [
        {
          id: "snapshot",
          date: "2026-04-30",
          label: "30/04/2026",
          accounts: [account],
          cashflows: [],
          totals: {},
          persons: {},
          fxRates: snapshotFx,
        },
      ],
    })
  );
}
beforeEach(() => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("IBKR statement-owned FX", () => {
  it.each(["0", "-1", "Infinity", "", "0.8\nBase Currency Exchange Rate,Data,USD,0.9"])(
    "rejects invalid or conflicting broker FX %s",
    (rate) => {
      expect(() => parseIBKRStatement(csv.replace("Data,USD,0.9", `Data,USD,${rate}`))).toThrow(
        /exchange rate/
      );
    }
  );
  it("rejects a non-unit base quote and accepts identical repeated quotes", () => {
    expect(() => parseIBKRStatement(`${csv}\nBase Currency Exchange Rate,Data,EUR,2`)).toThrow(
      /equal one/
    );
    expect(
      parseIBKRStatement(`${csv}\nBase Currency Exchange Rate,Data,USD,0.9`).statementFxRates
    ).toEqual({ "USD/EUR": 0.9 });
  });
  it("does not require exchange rates for a base-only legacy statement", () => {
    const parsed = parseIBKRStatement(
      csv
        .replace("Stocks,USD", "Stocks,EUR")
        .replace("Data,Stock,900", "Data,Stock,1000")
        .replace("Data,Total,957", "Data,Total,1057")
        .split("Base Currency Exchange Rate")[0]
    );
    expect(reconcileNav({ ...parsed, fxRates: parsed.statementFxRates }).status).toBe("ok");
  });
  it("parses broker FX and reconciles independently of portfolio valuation FX", () => {
    const parsed = parseIBKRStatement(csv);
    expect(parsed.statementFxRates).toEqual({ "USD/EUR": 0.9 });
    expect(reconcileNav({ ...parsed, fxRates: parsed.statementFxRates }).status).toBe("ok");
    expect(reconcileNav({ ...parsed, fxRates: snapshotFx }).status).toBe("warn");
  });
  it("carries statement FX from the actual preview through acknowledged Apply without replacing snapshot FX", async () => {
    seed();
    const hook = renderHook(() => useNetWorthConfig());
    const currentAccount = hook.result.current.cfg.snapshots[0].accounts[0];
    const parsed = { ...parseIBKRStatement(csv), statementId: "d".repeat(64) };
    render(
      <ImportModal
        open
        parsed={parsed}
        account={currentAccount}
        allHoldings={currentAccount.assetClasses[0].holdings}
        availableAssetClasses={[]}
        fxRates={snapshotFx}
        onClose={() => {}}
        onApply={hook.result.current.applyIbkrImport}
        target={{
          snapshotId: "snapshot",
          accountId: "account",
          snapshotDate: parsed.statementDate,
          positionsFingerprint: ibkrPositionFingerprint(currentAccount, "EUR"),
        }}
      />
    );
    const apply = screen.getByRole("button", { name: /Apply .* imports/i });
    expect(apply).not.toBeDisabled();
    fireEvent.click(apply);
    await waitFor(() => expect(hook.result.current.ibkrApplyOutcome?.status).toBe("applied"));
    const snapshot = hook.result.current.cfg.snapshots[0];
    expect(snapshot.fxRates).toEqual(snapshotFx);
    expect(snapshot.accounts[0].cash).toBe(50);
    expect(snapshot.accounts[0].assetClasses[0].holdings[0].currentValue).toBe(1000);
    expect(snapshot.totals.EUR).toBe(930);
  });
  it.each([
    ["missing statement FX", {}, 1000],
    ["string rate", { "USD/EUR": "0.9" }, 1000],
    ["wrong target", { "USD/GBP": 0.9 }, 1000],
    ["missing position value", { "USD/EUR": 0.9 }, 900],
  ])(
    "authoritative Apply rejects %s even when the preview claims success",
    (_label, statementFxRates, currentValue) => {
      seed();
      const { result } = renderHook(() => useNetWorthConfig());
      const before = result.current.cfg;
      const currentAccount = before.snapshots[0].accounts[0];
      act(() =>
        result.current.applyIbkrImport({
          matched: [
            {
              holdingId: "holding",
              duplicateHoldingIds: [],
              patch: { qty: 10, costBasis: 800, currentValue },
            },
          ],
          new: [],
          removed: [],
          cash: { amount: 50, currency: "EUR" },
          trust: {
            provider: "ibkr",
            snapshotId: "snapshot",
            accountId: "account",
            providerAccountId: "U9000017",
            statementId: "d".repeat(64),
            snapshotDate: "2026-04-30",
            statementDate: "2026-04-30",
            baseCurrency: "EUR",
            expectedNav: 950,
            statementFxRates,
            parseComplete: true,
            reconciliationStatus: "ok",
            positionsFingerprint: ibkrPositionFingerprint(currentAccount, "EUR"),
          },
        })
      );
      expect(result.current.ibkrApplyOutcome?.status).toBe("rejected");
      expect(result.current.cfg).toEqual(before);
    }
  );
});

describe("new snapshot FX acquisition", () => {
  it("retains an unavailable draft after failure, without an automatic retry loop", async () => {
    seed();
    const fetch = vi.fn(async () => ({ ok: false }));
    vi.stubGlobal("fetch", fetch);
    const { result, rerender } = renderHook(() => useNetWorthConfig());
    expect(fetch).not.toHaveBeenCalled();
    act(() => result.current.duplicateSnapshot("31/05/2026"));
    await waitFor(() => expect(result.current.fxLoading).toBe(false));
    expect(result.current.cfg.snapshots[1].totals.EUR).toBeNull();
    expect(result.current.cfg.snapshots[1].fxRatesPartial.missingPairs).toEqual(["EUR/USD"]);
    rerender();
    expect(fetch).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ valid: true, rate: 2, date: "2026-05-29" }),
    });
    await act(async () => result.current.refreshFxRates(1));
    expect(result.current.cfg.snapshots[1].totals.EUR).toBe(250);
  });
  it.each(["reset", "date change", "delete"])(
    "ignores a late creation quote after %s",
    async (action) => {
      seed();
      let resolve;
      const fetch = vi.fn(
        () =>
          new Promise((done) => {
            resolve = done;
          })
      );
      vi.stubGlobal("fetch", fetch);
      const { result } = renderHook(() => useNetWorthConfig());
      act(() => result.current.duplicateSnapshot("31/05/2026"));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      act(() => {
        if (action === "reset") result.current.resetDraft();
        else if (action === "delete") {
          const snapshot = result.current.cfg.snapshots[1];
          result.current.deleteSnapshot(
            snapshot.id,
            snapshotDestructiveIdentitySet(snapshot),
            result.current.replacementRevision
          );
        } else result.current.updateSnapshot(1, { date: "2026-06-30" });
      });
      await act(async () =>
        resolve({ ok: true, json: async () => ({ valid: true, rate: 2, date: "2026-05-29" }) })
      );
      expect(result.current.fxLoading).toBe(false);
      if (action === "date change") expect(result.current.cfg.snapshots[1].fxRates).toEqual({});
      else expect(result.current.cfg.snapshots).toHaveLength(1);
    }
  );
  it("bounds a stalled acquisition and permits manual recovery", async () => {
    seed();
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () =>
              reject(new globalThis.DOMException("Aborted", "AbortError"))
            );
          })
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());
    act(() => result.current.duplicateSnapshot("31/05/2026"));
    expect(result.current.fxLoading).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(result.current.fxLoading).toBe(false);
    expect(result.current.cfg.snapshots[1].totals.EUR).toBeNull();
  });
  it("automatically fetches the new date, preserves balances, and stays draft-only", async () => {
    seed();
    let resolve;
    const fetch = vi.fn(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() => useNetWorthConfig(), {
      wrapper: ({ children }) => <React.StrictMode>{children}</React.StrictMode>,
    });
    const saved = localStorage.getItem("meridian:networth");
    act(() => result.current.duplicateSnapshot("31/05/2026"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(new URL(fetch.mock.calls[0][0], "http://localhost").searchParams.get("date")).toBe(
      "2026-05-31"
    );
    expect(result.current.fxLoading).toBe(true);
    expect(result.current.cfg.snapshots[1].totals.EUR).toBeNull();
    await act(async () =>
      resolve({ ok: true, json: async () => ({ valid: true, rate: 0.95, date: "2026-05-29" }) })
    );
    await waitFor(() => expect(result.current.fxLoading).toBe(false));
    expect(result.current.cfg.snapshots[1].totals.EUR).toBe(526.32);
    expect(
      result.current.cfg.snapshots[1].accounts[0].assetClasses[0].holdings[0].currentValue
    ).toBe(500);
    expect(result.current.cfg.snapshots[1].fxRates["EUR/USD"]).toEqual({
      rate: 0.95,
      date: "2026-05-29",
      requestedDate: "2026-05-31",
    });
    expect(localStorage.getItem("meridian:networth")).toBe(saved);
  });
});
