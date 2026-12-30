import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLocalStorage } from "./helpers/installLocalStorage";
import { fetchFxRate } from "../utils/fetchFxRate";
import { fxRefreshChangesState, useNetWorthConfig } from "../features/networth/useNetWorthConfig";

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
  accounts: [],
  cashflows: [],
  categoryAssetClasses: {},
};

function writeNetWorth(snapshotPatch = {}, extras = {}) {
  localStorage.setItem(
    "meridian:networth",
    JSON.stringify({
      baseCurrency: "EUR",
      displayCurrencies: ["EUR", "BRL"],
      availableTags: [],
      groupTagWeights: {},
      availableAssetClasses: [],
      snapshots: [{ ...baseSnapshot, ...snapshotPatch }],
      ...extras,
    })
  );
}

beforeEach(() => {
  installLocalStorage();
  fetchFxRate.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-05-28T00:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("fxRefreshChangesState — pure helper", () => {
  it("returns false when every incoming pair byte-matches existing (rate + date)", () => {
    const existing = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    const incoming = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    expect(
      fxRefreshChangesState({
        existingRates: existing,
        incomingRates: incoming,
        existingPartial: null,
        newPartial: null,
      })
    ).toBe(false);
  });

  it("returns true when a rate value changes", () => {
    const existing = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    const incoming = { "EUR/USD": { rate: 1.09, date: "2026-05-27" } };
    expect(
      fxRefreshChangesState({
        existingRates: existing,
        incomingRates: incoming,
        existingPartial: null,
        newPartial: null,
      })
    ).toBe(true);
  });

  it("returns true when the rate's market date moves (same value, newer date)", () => {
    const existing = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    const incoming = { "EUR/USD": { rate: 1.08, date: "2026-05-28" } };
    expect(
      fxRefreshChangesState({
        existingRates: existing,
        incomingRates: incoming,
        existingPartial: null,
        newPartial: null,
      })
    ).toBe(true);
  });

  it("returns true when a brand-new pair appears in the incoming rates", () => {
    const existing = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    const incoming = {
      "EUR/USD": { rate: 1.08, date: "2026-05-27" },
      "EUR/BRL": { rate: 5.5, date: "2026-05-27" },
    };
    expect(
      fxRefreshChangesState({
        existingRates: existing,
        incomingRates: incoming,
        existingPartial: null,
        newPartial: null,
      })
    ).toBe(true);
  });

  it("returns true on partial-state entry (was complete, now missing a pair)", () => {
    const existing = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    const incoming = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    expect(
      fxRefreshChangesState({
        existingRates: existing,
        incomingRates: incoming,
        existingPartial: null,
        newPartial: { fetchedAt: "2026-05-28T00:00:00Z", missingPairs: ["EUR/BRL"] },
      })
    ).toBe(true);
  });

  it("returns true on partial-state exit (had missing pairs, now all complete)", () => {
    const existing = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    const incoming = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    expect(
      fxRefreshChangesState({
        existingRates: existing,
        incomingRates: incoming,
        existingPartial: { fetchedAt: "2026-05-27T00:00:00Z", missingPairs: ["EUR/BRL"] },
        newPartial: null,
      })
    ).toBe(true);
  });

  it("returns false when partial state is identical (same missing list, same rates)", () => {
    const existing = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    const incoming = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    expect(
      fxRefreshChangesState({
        existingRates: existing,
        incomingRates: incoming,
        existingPartial: { fetchedAt: "2026-05-27T00:00:00Z", missingPairs: ["EUR/BRL"] },
        newPartial: { fetchedAt: "2026-05-28T00:00:00Z", missingPairs: ["EUR/BRL"] },
      })
    ).toBe(false);
  });

  it("returns true when the missing-pair list changes order-independently", () => {
    const existing = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    const incoming = { "EUR/USD": { rate: 1.08, date: "2026-05-27" } };
    expect(
      fxRefreshChangesState({
        existingRates: existing,
        incomingRates: incoming,
        existingPartial: { fetchedAt: "2026-05-27T00:00:00Z", missingPairs: ["EUR/BRL"] },
        newPartial: { fetchedAt: "2026-05-28T00:00:00Z", missingPairs: ["USD/BRL"] },
      })
    ).toBe(true);
  });

  it("handles missing / undefined inputs without throwing", () => {
    expect(
      fxRefreshChangesState({
        existingRates: undefined,
        incomingRates: undefined,
        existingPartial: null,
        newPartial: null,
      })
    ).toBe(false);
    expect(
      fxRefreshChangesState({
        existingRates: {},
        incomingRates: { "EUR/USD": { rate: 1.0, date: "2026-05-27" } },
        existingPartial: null,
        newPartial: null,
      })
    ).toBe(true);
  });
});

describe("refreshFxRates — value-dependent stamping", () => {
  it("does NOT bump fxRatesFetchedAt on a repeat refresh that returns identical rates", async () => {
    writeNetWorth();
    fetchFxRate.mockImplementation(async (base, target) => ({
      rate: { "EUR/BRL": 5.5, "USD/BRL": 5.1, "USD/EUR": 0.92 }[`${base}/${target}`],
      date: "2026-05-27",
    }));
    const { result } = renderHook(() => useNetWorthConfig());

    await act(async () => {
      await result.current.refreshFxRates(0);
    });
    const firstStamp = result.current.cfg.snapshots[0].fxRatesFetchedAt;
    expect(firstStamp).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));

    vi.setSystemTime(new Date("2026-05-28T00:00:01.000Z"));

    await act(async () => {
      await result.current.refreshFxRates(0);
    });
    expect(result.current.cfg.snapshots[0].fxRatesFetchedAt).toBe(firstStamp);
  });

  it("DOES bump fxRatesFetchedAt when a rate value actually changes", async () => {
    writeNetWorth();
    let currentRate = 5.5;
    fetchFxRate.mockImplementation(async (base, target) => ({
      rate: { "EUR/BRL": currentRate, "USD/BRL": 5.1, "USD/EUR": 0.92 }[`${base}/${target}`],
      date: "2026-05-27",
    }));
    const { result } = renderHook(() => useNetWorthConfig());

    await act(async () => {
      await result.current.refreshFxRates(0);
    });
    const firstStamp = result.current.cfg.snapshots[0].fxRatesFetchedAt;

    vi.setSystemTime(new Date("2026-05-28T00:00:01.000Z"));
    currentRate = 5.6;

    await act(async () => {
      await result.current.refreshFxRates(0);
    });
    await waitFor(() => {
      expect(result.current.cfg.snapshots[0].fxRates["EUR/BRL"]).toMatchObject({
        rate: 5.6,
        requestedDate: "2026-05-24",
      });
    });
    expect(result.current.cfg.snapshots[0].fxRatesFetchedAt).not.toBe(firstStamp);
  });

  it("DOES bump fxRatesFetchedAt when only the rate's market date moves", async () => {
    writeNetWorth();
    let currentDate = "2026-05-27";
    fetchFxRate.mockImplementation(async (base, target) => ({
      rate: { "EUR/BRL": 5.5, "USD/BRL": 5.1, "USD/EUR": 0.92 }[`${base}/${target}`],
      date: currentDate,
    }));
    const { result } = renderHook(() => useNetWorthConfig());

    await act(async () => {
      await result.current.refreshFxRates(0);
    });
    const firstStamp = result.current.cfg.snapshots[0].fxRatesFetchedAt;

    vi.setSystemTime(new Date("2026-05-28T00:00:01.000Z"));
    currentDate = "2026-05-28";

    await act(async () => {
      await result.current.refreshFxRates(0);
    });
    expect(result.current.cfg.snapshots[0].fxRatesFetchedAt).not.toBe(firstStamp);
  });
});

describe("refreshAllFxRates — value-dependent stamping per snapshot", () => {
  function writeTwoSnapshots() {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify({
        baseCurrency: "EUR",
        displayCurrencies: ["EUR", "BRL"],
        availableTags: [],
        groupTagWeights: {},
        availableAssetClasses: [],
        snapshots: [
          { ...baseSnapshot, id: "s-2024", date: "2024-06-14", label: "14/06/2024" },
          { ...baseSnapshot, id: "s-2026", date: "2026-05-24", label: "24/05/2026" },
        ],
      })
    );
  }

  it("does NOT bump any snapshot's fxRatesFetchedAt on a repeat that returns identical rates", async () => {
    writeTwoSnapshots();
    fetchFxRate.mockImplementation(async (base, target, opts) => ({
      rate: 5.0,
      date: opts?.date || "latest",
    }));
    const { result } = renderHook(() => useNetWorthConfig());

    await act(async () => {
      await result.current.refreshAllFxRates();
    });
    const stamps = result.current.cfg.snapshots.map((s) => s.fxRatesFetchedAt);
    expect(stamps[0]).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    expect(stamps[1]).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));

    vi.setSystemTime(new Date("2026-05-28T00:00:01.000Z"));

    await act(async () => {
      await result.current.refreshAllFxRates();
    });
    expect(result.current.cfg.snapshots.map((s) => s.fxRatesFetchedAt)).toEqual(stamps);
  });
});
