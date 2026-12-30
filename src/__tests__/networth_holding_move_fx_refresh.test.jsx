import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installLocalStorage } from "./helpers/installLocalStorage";
import { fetchFxRate } from "../utils/fetchFxRate";
import { useNetWorthConfig } from "../features/networth/useNetWorthConfig";
import { entityChildSegments, entityIdentityPath } from "../features/networth/entityIdentity";

vi.mock("../utils/fetchFxRate", () => ({
  fetchFxRate: vi.fn(),
}));

const baseSnapshot = {
  id: "snap-1",
  date: "2026-05-24",
  label: "24/05/2026",
  totals: { EUR: 0, BRL: 0 },
  persons: {},
  fxRates: {},
  accounts: [
    {
      id: "acct-1",
      person: "Alex",
      category: "Broker",
      name: "IBKR",
      baseCurrency: "EUR",
      cash: 0,
      cashCurrency: "EUR",
      EUR: 0,
      BRL: 0,
      assetClasses: [
        {
          id: "cls-a",
          name: "S&P500",
          target: 70,
          holdings: [
            {
              id: "h-exr",
              ticker: "EXR",
              currency: "EUR",
              qty: 2,
              costBasis: 80,
              currentValue: 100,
              target: 10,
            },
          ],
        },
        {
          id: "cls-b",
          name: "Real Estate",
          target: 30,
          holdings: [
            {
              id: "h-vnq",
              ticker: "VNQ",
              currency: "EUR",
              qty: 3,
              costBasis: 150,
              currentValue: 200,
              target: 20,
            },
          ],
        },
      ],
    },
  ],
  cashflows: [],
  categoryAssetClasses: {},
};

function writeNetWorth(snapshotPatch = {}, configPatch = {}) {
  localStorage.setItem(
    "meridian:networth",
    JSON.stringify({
      baseCurrency: "EUR",
      displayCurrencies: ["EUR", "BRL"],
      availableTags: [],
      groupTagWeights: {},
      availableAssetClasses: ["S&P500", "Real Estate"],
      snapshots: [{ ...baseSnapshot, ...snapshotPatch }],
      ...configPatch,
    })
  );
}

beforeEach(() => {
  installLocalStorage();
  fetchFxRate.mockReset();
});

describe("useNetWorthConfig resetDraft", () => {
  it("restores persisted cash and advances the input reset revision", async () => {
    writeNetWorth();
    const { result } = renderHook(() => useNetWorthConfig());
    const initialResetVersion = result.current.draftResetVersion;

    act(() => {
      result.current.updateAccountCash(0, 0, 1234, "EUR");
    });

    await waitFor(() => {
      expect(result.current.cfg.snapshots[0].accounts[0].cash).toBe(1234);
      expect(result.current.isDirty).toBe(true);
    });

    act(() => {
      result.current.resetDraft();
    });

    await waitFor(() => {
      expect(result.current.cfg.snapshots[0].accounts[0].cash).toBe(0);
      expect(result.current.isDirty).toBe(false);
      expect(result.current.draftResetVersion).toBe(initialResetVersion + 1);
    });
  });
});

describe("useNetWorthConfig moveHolding", () => {
  it("moves a holding between asset classes, appends to target, preserves fields, and recomputes totals", async () => {
    writeNetWorth();
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.moveHolding(0, 0, "cls-a", "cls-b", "h-exr");
    });

    await waitFor(() => {
      const account = result.current.cfg.snapshots[0].accounts[0];
      expect(account.assetClasses[0].holdings).toEqual([]);
      expect(account.assetClasses[1].holdings.map((holding) => holding.id)).toEqual([
        "h-vnq",
        "h-exr",
      ]);
      expect(account.assetClasses[1].holdings[1]).toMatchObject({
        id: "h-exr",
        ticker: "EXR",
        currency: "EUR",
        qty: 2,
        costBasis: 80,
        currentValue: 100,
        target: 10,
      });
      expect(account.EUR).toBe(300);
      expect(result.current.cfg.snapshots[0].totals.EUR).toBe(300);
    });
  });

  it("does nothing for same-class drops or unknown ids", () => {
    writeNetWorth();
    const { result } = renderHook(() => useNetWorthConfig());
    const before = JSON.stringify(result.current.cfg);

    act(() => {
      result.current.moveHolding(0, 0, "cls-a", "cls-a", "h-exr");
      result.current.moveHolding(0, 0, "missing", "cls-b", "h-exr");
      result.current.moveHolding(0, 0, "cls-a", "missing", "h-exr");
      result.current.moveHolding(0, 0, "cls-a", "cls-b", "missing");
    });

    expect(JSON.stringify(result.current.cfg)).toBe(before);
  });

  it("persists one account-scoped holding destination when a move is saved", async () => {
    writeNetWorth();
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.moveHolding(0, 0, "cls-a", "cls-b", "h-exr");
    });
    await waitFor(() => expect(result.current.isDirty).toBe(true));
    act(() => {
      result.current.saveDraft();
    });

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("meridian:networth"));
      expect(stored._mergeMeta.holdingLocations["snap-1"]["acct-1"]["h-exr"]).toMatchObject({
        assetClassId: "cls-b",
      });
      expect(stored._mergeMeta.holdingLocations["snap-1"]["acct-1"]["h-exr"].timestamp).toMatch(
        /^nwts:\d+$/
      );
    });
    await waitFor(() => expect(result.current.isDirty).toBe(false));

    const firstTimestamp = JSON.parse(localStorage.getItem("meridian:networth"))._mergeMeta
      .holdingLocations["snap-1"]["acct-1"]["h-exr"].timestamp;
    act(() => {
      result.current.moveHolding(0, 0, "cls-b", "cls-a", "h-exr");
    });
    await waitFor(() => expect(result.current.isDirty).toBe(true));
    act(() => {
      result.current.saveDraft();
    });

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("meridian:networth"));
      const location = stored._mergeMeta.holdingLocations["snap-1"]["acct-1"]["h-exr"];
      expect(location.assetClassId).toBe("cls-a");
      expect(BigInt(location.timestamp.slice("nwts:".length))).toBeGreaterThan(
        BigInt(firstTimestamp.slice("nwts:".length))
      );
    });
  });

  it("carries unchanged holding-field causality to the saved destination", async () => {
    const snapshotSegments = [["snapshot", "snap-1"]];
    const accountSegments = entityChildSegments(snapshotSegments, "account", "acct-1");
    const sourcePath = entityIdentityPath(
      entityChildSegments(
        entityChildSegments(accountSegments, "assetClass", "cls-a"),
        "holding",
        "h-exr"
      )
    );
    const destinationPath = entityIdentityPath(
      entityChildSegments(
        entityChildSegments(accountSegments, "assetClass", "cls-b"),
        "holding",
        "h-exr"
      )
    );
    writeNetWorth(
      {},
      {
        _mergeMeta: {
          entityFields: { [sourcePath]: { qty: "nwts:10" } },
        },
      }
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.moveHolding(0, 0, "cls-a", "cls-b", "h-exr");
    });
    await waitFor(() => expect(result.current.isDirty).toBe(true));
    act(() => {
      result.current.saveDraft();
    });

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("meridian:networth"));
      expect(stored._mergeMeta.entityFields[destinationPath].qty).toBe("nwts:10");
      expect(stored._mergeMeta.holdingLocations["snap-1"]["acct-1"]["h-exr"]).toMatchObject({
        assetClassId: "cls-b",
      });
    });
  });
});

describe("useNetWorthConfig reorderAssetClass", () => {
  it("reorders the account's asset-class blocks (move first below second)", () => {
    writeNetWorth();
    const { result } = renderHook(() => useNetWorthConfig());
    const totalsBefore = result.current.cfg.snapshots[0].totals.EUR;
    const holdingsBefore = result.current.cfg.snapshots[0].accounts[0].assetClasses
      .map((c) => (c.holdings || []).map((h) => h.id).join(","))
      .join("|");

    act(() => {
      result.current.reorderAssetClass(0, 0, 0, 1);
    });

    const classes = result.current.cfg.snapshots[0].accounts[0].assetClasses;
    expect(classes.map((c) => c.id)).toEqual(["cls-b", "cls-a"]);
    expect(result.current.cfg.snapshots[0].totals.EUR).toBe(totalsBefore);
    const holdingsAfter = classes
      .map((c) => (c.holdings || []).map((h) => h.id).join(","))
      .join("|");
    expect(holdingsAfter).toBe(holdingsBefore.split("|").reverse().join("|"));
  });

  it("does nothing for identical or out-of-range indices", () => {
    writeNetWorth();
    const { result } = renderHook(() => useNetWorthConfig());
    const before = JSON.stringify(result.current.cfg);

    act(() => {
      result.current.reorderAssetClass(0, 0, 1, 1);
      result.current.reorderAssetClass(0, 0, 0, 5);
      result.current.reorderAssetClass(0, 0, -1, 0);
    });

    expect(JSON.stringify(result.current.cfg)).toBe(before);
  });
});

describe("useNetWorthConfig refreshFxRates", () => {
  it("stamps the snapshot with an ISO fxRatesFetchedAt value when rates refresh", async () => {
    writeNetWorth();
    fetchFxRate.mockImplementation(async (base, target) => ({
      rate: { "EUR/BRL": 5.5 }[`${base}/${target}`],
      date: "2026-05-24",
    }));
    const { result } = renderHook(() => useNetWorthConfig());

    await act(async () => {
      await result.current.refreshFxRates(0);
    });

    await waitFor(() => {
      const snap = result.current.cfg.snapshots[0];
      expect(snap.fxRates["EUR/BRL"]).toEqual({
        rate: 5.5,
        date: "2026-05-24",
        requestedDate: "2026-05-24",
      });
      expect(snap.fxRatesFetchedAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
      expect(Number.isNaN(Date.parse(snap.fxRatesFetchedAt))).toBe(false);
    });
  });

  it("does not bump fxRatesFetchedAt when only part of the pair set refreshes", async () => {
    writeNetWorth(
      { fxRatesFetchedAt: "2026-05-01T00:00:00.000Z" },
      { displayCurrencies: ["EUR", "BRL", "USD"] }
    );
    fetchFxRate.mockImplementation(async (base, target) => {
      if (`${base}/${target}` === "EUR/USD") return null;
      return {
        rate: { "EUR/BRL": 5.5 }[`${base}/${target}`],
        date: "2026-05-24",
      };
    });
    const { result } = renderHook(() => useNetWorthConfig());

    await act(async () => {
      await result.current.refreshFxRates(0);
    });

    await waitFor(() => {
      const snap = result.current.cfg.snapshots[0];
      expect(snap.fxRates["EUR/BRL"]).toEqual({
        rate: 5.5,
        date: "2026-05-24",
        requestedDate: "2026-05-24",
      });
      expect(snap.fxRatesFetchedAt).toBe("2026-05-01T00:00:00.000Z");
      expect(snap.fxRatesPartial.missingPairs).toEqual(["EUR/USD"]);
    });
  });

  it("binds the fetch to the snapshot's own date (historical snapshot, not today's)", async () => {
    writeNetWorth({ date: "2003-06-17", label: "17/06/2003" });
    fetchFxRate.mockImplementation(async (base, target, opts) => ({
      rate: 5.0,
      date: opts?.date || "latest",
    }));
    const { result } = renderHook(() => useNetWorthConfig());

    await act(async () => {
      await result.current.refreshFxRates(0);
    });

    expect(fetchFxRate).toHaveBeenCalled();
    for (const call of fetchFxRate.mock.calls) {
      expect(call[2]).toEqual(expect.objectContaining({ date: "2003-06-17" }));
      expect(call[2].signal?.aborted).toBe(false);
    }
  });

  it("discards a late refresh after the base denomination and pair set change", async () => {
    writeNetWorth();
    let resolveRate;
    fetchFxRate.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRate = resolve;
        })
    );
    const { result } = renderHook(() => useNetWorthConfig());
    let refresh;

    act(() => {
      refresh = result.current.refreshFxRates(0);
    });
    await waitFor(() => expect(fetchFxRate).toHaveBeenCalled());
    act(() => result.current.upd("baseCurrency", "USD"));
    await act(async () => {
      resolveRate({ rate: 5.5, date: "2026-05-24" });
      await refresh;
    });

    const snap = result.current.cfg.snapshots[0];
    expect(result.current.cfg.baseCurrency).toBe("USD");
    expect(snap.fxRates["EUR/BRL"]).toBeUndefined();
    expect(snap.fxRatesFetchedAt).toBeUndefined();
  });

  it("discards a late refresh after a cashflow date dependency changes", async () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify({
        baseCurrency: "EUR",
        displayCurrencies: ["EUR"],
        availableTags: [],
        groupTagWeights: {},
        availableAssetClasses: [],
        snapshots: [
          { ...baseSnapshot, id: "open", date: "2026-04-30", label: "30/04/2026" },
          {
            ...baseSnapshot,
            id: "close",
            cashflows: [
              {
                id: "cf-1",
                date: "2026-05-10",
                amount: 100,
                currency: "USD",
              },
            ],
          },
        ],
      })
    );
    const pending = [];
    fetchFxRate.mockImplementation(
      (base, target, options) => new Promise((resolve) => pending.push({ resolve, options }))
    );
    const { result } = renderHook(() => useNetWorthConfig());
    let refresh;

    act(() => {
      refresh = result.current.refreshFxRates(1);
    });
    await waitFor(() => expect(pending.length).toBe(2));
    act(() => result.current.updateCashflow(1, 0, { date: "2026-05-11" }));
    await act(async () => {
      for (const request of pending) {
        request.resolve({ rate: 0.9, date: request.options.date });
      }
      await refresh;
    });

    const snap = result.current.cfg.snapshots[1];
    expect(snap.cashflows[0].date).toBe("2026-05-11");
    expect(snap.cashflows[0].fxRate).toBeUndefined();
    expect(snap.fxRatesFetchedAt).toBeUndefined();
  });
});

describe("useNetWorthConfig refreshAllFxRates", () => {
  function writeTwoSnapshots() {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify({
        baseCurrency: "EUR",
        displayCurrencies: ["EUR", "BRL"],
        availableTags: [],
        groupTagWeights: {},
        availableAssetClasses: ["S&P500", "Real Estate"],
        snapshots: [
          { ...baseSnapshot, id: "s-2024", date: "2024-06-14", label: "14/06/2024" },
          { ...baseSnapshot, id: "s-2026", date: "2026-05-24", label: "24/05/2026" },
        ],
      })
    );
  }

  it("refreshes every snapshot, each bound to its own date, reporting progress", async () => {
    writeTwoSnapshots();
    fetchFxRate.mockImplementation(async (base, target, opts) => ({
      rate: 5.0,
      date: opts?.date || "latest",
    }));
    const { result } = renderHook(() => useNetWorthConfig());

    const progress = [];
    await act(async () => {
      await result.current.refreshAllFxRates((done, total) => progress.push([done, total]));
    });

    const dates = fetchFxRate.mock.calls.map((c) => c[2]?.date);
    expect(dates).toContain("2024-06-14");
    expect(dates).toContain("2026-05-24");

    await waitFor(() => {
      const [s0, s1] = result.current.cfg.snapshots;
      expect(s0.fxRates["EUR/BRL"]).toEqual({
        rate: 5.0,
        date: "2024-06-14",
        requestedDate: "2024-06-14",
      });
      expect(s1.fxRates["EUR/BRL"]).toEqual({
        rate: 5.0,
        date: "2026-05-24",
        requestedDate: "2026-05-24",
      });
      expect(s0.fxRatesFetchedAt).toBeTruthy();
      expect(s1.fxRatesFetchedAt).toBeTruthy();
    });
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });
});
