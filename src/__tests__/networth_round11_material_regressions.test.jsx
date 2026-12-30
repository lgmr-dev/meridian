import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { installLocalStorage } from "./helpers/installLocalStorage";
import {
  useNetWorthConfig,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";

function snapshot(id, date, patch = {}) {
  const [year, month, day] = date.split("-");
  return {
    id,
    date,
    label: `${day}/${month}/${year}`,
    accounts: [],
    cashflows: [],
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    fxRates: {},
    ...patch,
  };
}

function writeNetWorth() {
  localStorage.setItem(
    "meridian:networth",
    JSON.stringify({
      schemaVersion: 1,
      baseCurrency: "EUR",
      displayCurrencies: ["EUR", "GBP"],
      availableTags: [],
      availableAssetClasses: [],
      groupTagWeights: {},
      snapshots: [
        snapshot("open", "2026-04-30"),
        snapshot("close", "2026-05-31", {
          fxRates: {
            "USD/EUR": {
              rate: 0.88,
              date: "2026-05-30",
              requestedDate: "2026-05-31",
            },
          },
          fxRatesFetchedAt: "2026-06-01T10:00:00.000Z",
          fxRatesPartial: {
            fetchedAt: "2026-06-01T10:00:00.000Z",
            missingPairs: ["CHF/EUR"],
            missingCashflowIds: [],
          },
          cashflows: [
            {
              id: "deposit",
              date: "2026-05-15",
              amount: 100,
              currency: "USD",
              fxRate: {
                pair: "USD/EUR",
                rate: 0.9,
                date: "2026-05-15",
                requestedDate: "2026-05-15",
                targetCurrency: "EUR",
              },
            },
          ],
        }),
      ],
    })
  );
}

beforeEach(() => {
  installLocalStorage();
  writeNetWorth();
});

describe("Net Worth round-eleven material regressions", () => {
  it("invalidates base-dependent snapshot and cashflow FX before an offline base change is saved", async () => {
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.upd("baseCurrency", "GBP");
    });

    const changed = result.current.cfg;
    const closing = changed.snapshots.find((entry) => entry.id === "close");
    expect(changed.baseCurrency).toBe("GBP");
    expect(closing.fxRates).toEqual({});
    expect(closing.fxRatesFetchedAt).toBeUndefined();
    expect(closing.fxRatesPartial).toBeUndefined();
    expect(closing.cashflows[0].fxRate).toBeUndefined();
    expect(validateNetWorthPersistedConfig(changed)).toBe(true);

    let saved;
    act(() => {
      saved = result.current.saveDraft();
    });
    expect(saved).toBe(true);
    await waitFor(() => expect(result.current.isDirty).toBe(false));

    const persisted = JSON.parse(localStorage.getItem("meridian:networth"));
    expect(persisted.baseCurrency).toBe("GBP");
    expect(persisted.snapshots.find((entry) => entry.id === "close").cashflows[0].fxRate).toBe(
      undefined
    );
  });

  it("preserves current-base provenance when the normalized base does not change", () => {
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.upd("baseCurrency", "eur");
    });

    const closing = result.current.cfg.snapshots.find((entry) => entry.id === "close");
    expect(closing.fxRates["USD/EUR"]).toMatchObject({ rate: 0.88 });
    expect(closing.fxRatesFetchedAt).toBe("2026-06-01T10:00:00.000Z");
    expect(closing.cashflows[0].fxRate).toMatchObject({ pair: "USD/EUR", rate: 0.9 });
  });

  it("invalidates only cashflow-bound FX when its transaction date changes", async () => {
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.updateCashflow(1, 0, { date: "2026-05-16" });
    });

    const closing = result.current.cfg.snapshots.find((entry) => entry.id === "close");
    expect(closing.cashflows[0]).toMatchObject({ date: "2026-05-16", currency: "USD" });
    expect(closing.cashflows[0].fxRate).toBeUndefined();
    expect(closing.fxRates["USD/EUR"]).toMatchObject({ rate: 0.88 });
    expect(closing.fxRatesFetchedAt).toBeUndefined();
    expect(closing.fxRatesPartial).toBeUndefined();
    expect(validateNetWorthPersistedConfig(result.current.cfg)).toBe(true);
    expect(result.current.returnsAnalytics.excludedCashflows[0]).toMatchObject({
      id: "deposit",
      reason: "missing_transaction_date_fx",
    });

    let saved;
    act(() => {
      saved = result.current.saveDraft();
    });
    expect(saved).toBe(true);
    await waitFor(() => expect(result.current.isDirty).toBe(false));
    expect(
      JSON.parse(localStorage.getItem("meridian:networth")).snapshots[1].cashflows[0].fxRate
    ).toBeUndefined();
  });

  it("invalidates stored cashflow provenance on foreign and base currency changes", () => {
    const foreign = renderHook(() => useNetWorthConfig());
    act(() => foreign.result.current.updateCashflow(1, 0, { currency: "GBP" }));
    let closing = foreign.result.current.cfg.snapshots.find((entry) => entry.id === "close");
    expect(closing.cashflows[0].currency).toBe("GBP");
    expect(closing.cashflows[0].fxRate).toBeUndefined();
    expect(validateNetWorthPersistedConfig(foreign.result.current.cfg)).toBe(true);
    foreign.unmount();

    writeNetWorth();
    const base = renderHook(() => useNetWorthConfig());
    act(() => base.result.current.updateCashflow(1, 0, { currency: "eur" }));
    closing = base.result.current.cfg.snapshots.find((entry) => entry.id === "close");
    expect(closing.cashflows[0].currency).toBe("EUR");
    expect(closing.cashflows[0].fxRate).toBeUndefined();
    expect(validateNetWorthPersistedConfig(base.result.current.cfg)).toBe(true);
  });

  it("preserves cashflow provenance for normalized no-ops and unrelated edits", () => {
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.updateCashflow(1, 0, { currency: "usd", note: "salary" });
    });

    const closing = result.current.cfg.snapshots.find((entry) => entry.id === "close");
    expect(closing.cashflows[0]).toMatchObject({
      currency: "USD",
      note: "salary",
      fxRate: { pair: "USD/EUR", requestedDate: "2026-05-15", rate: 0.9 },
    });
    expect(closing.fxRatesFetchedAt).toBe("2026-06-01T10:00:00.000Z");
    expect(closing.fxRatesPartial).toBeDefined();
    expect(validateNetWorthPersistedConfig(result.current.cfg)).toBe(true);
  });
});
