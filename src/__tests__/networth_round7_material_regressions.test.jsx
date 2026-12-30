import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildCurrencyCommitPatch } from "../features/networth/NetWorthContent";
import { buildReturnsChartData } from "../features/networth/ReturnsChart";
import {
  netWorthPercentChange,
  projectNetWorthFinancialState,
  useNetWorthConfig,
} from "../features/networth/useNetWorthConfig";
import { installLocalStorage } from "./helpers/installLocalStorage";

function snapshot({ id, date, eur }) {
  const [year, month, day] = date.split("-");
  return {
    id,
    date,
    label: `${day}/${month}/${year}`,
    totals: { EUR: eur },
    persons: {},
    fxRates: {},
    cashflows: [],
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    accounts: [
      {
        id: `account-${id}`,
        mode: "manual",
        person: "Synthetic",
        category: "Liability",
        name: "Synthetic debt",
        baseCurrency: "EUR",
        EUR: eur,
        tags: [],
        assetClasses: [],
      },
    ],
  };
}

function config(patch = {}) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: [],
    groupTagWeights: {},
    snapshots: [],
    ...patch,
  };
}

beforeEach(() => {
  installLocalStorage();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-09T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Net Worth round-seven material regressions", () => {
  it("keeps percentage direction honest for negative net-worth baselines", () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        config({
          snapshots: [
            snapshot({ id: "2024", date: "2024-12-31", eur: -200 }),
            snapshot({ id: "2025", date: "2025-12-31", eur: -100 }),
            snapshot({ id: "july", date: "2026-07-31", eur: -80 }),
            snapshot({ id: "august", date: "2026-08-09", eur: -50 }),
          ],
        })
      )
    );

    const view = renderHook(() => useNetWorthConfig());

    expect(view.result.current.variations.map((entry) => entry.pctChanges.EUR)).toEqual([
      0.5, 0.2, 0.375,
    ]);
    expect(view.result.current.annualSummaries["2025"].pctChange.EUR).toBe(0.5);
    expect(view.result.current.annualSummaries["2026"].pctChange.EUR).toBe(0.5);
    expect(view.result.current.ytdChange.EUR.pct).toBe(0.5);
    expect(view.result.current.momChange.EUR.pct).toBe(0.375);
    expect(view.result.current.allTimeGrowth.EUR.pct).toBe(0.75);
    expect(netWorthPercentChange(-150, -100)).toBe(-0.5);
    expect(netWorthPercentChange(10, 0)).toBeNull();

    view.unmount();
  });

  it("repairs legacy seeded zeros from the real non-zero direct balance", () => {
    const value = config({
      displayCurrencies: ["EUR", "CHF"],
      snapshots: [
        {
          ...snapshot({ id: "seeded", date: "2026-08-09", eur: 0 }),
          fxRates: {
            "EUR/CHF": {
              rate: 0.95,
              pair: "EUR/CHF",
              targetCurrency: "CHF",
              requestedDate: "2026-08-09",
              date: "2026-08-09",
            },
          },
          accounts: [
            {
              id: "account-seeded",
              mode: "manual",
              person: "Synthetic",
              category: "Cash",
              name: "Synthetic CHF balance",
              EUR: 0,
              BRL: 0,
              CHF: 10_000,
              tags: [],
              assetClasses: [],
            },
          ],
        },
      ],
    });

    const projected = projectNetWorthFinancialState(value);

    expect(projected.snapshots[0].accounts[0].EUR).toBe(10_526.32);
    expect(projected.snapshots[0].totals).toEqual({ EUR: 10_526.32, CHF: 10_000 });
    expect(projected.snapshots[0].financialAvailability.currencies.EUR.available).toBe(true);
    expect(projected.snapshots[0].fxWarnings).toEqual([]);
  });

  it("preserves an explicit legacy zero and records the authored balance currency", () => {
    const zero = projectNetWorthFinancialState(
      config({
        displayCurrencies: ["EUR", "BRL"],
        snapshots: [
          {
            ...snapshot({ id: "zero", date: "2026-08-09", eur: 0 }),
            accounts: [
              {
                id: "account-zero",
                mode: "manual",
                person: "Synthetic",
                category: "Cash",
                name: "Zero balance",
                EUR: 0,
                BRL: 0,
                tags: [],
                assetClasses: [],
              },
            ],
          },
        ],
      })
    );
    expect(zero.snapshots[0].totals).toEqual({ EUR: 0, BRL: 0 });
    expect(zero.snapshots[0].fxWarnings).toEqual([]);

    const commit = buildCurrencyCommitPatch({
      editedCur: "CHF",
      rawVal: "10000",
      currencies: ["CHF"],
      fxRates: {},
    });
    expect(commit).toEqual({
      ok: true,
      patch: {
        CHF: 10_000,
        baseCurrency: "CHF",
        manualBalances: { CHF: 10_000 },
        mode: "manual",
        _isNew: undefined,
      },
    });
  });

  it("makes opposite realized-return paths observationally neutral in privacy mode", () => {
    const perPeriod = [
      {
        openDate: "2026-01-31",
        closeDate: "2026-02-28",
        r: 0.25,
        simpleReturn: 0.2,
      },
      {
        openDate: "2026-02-28",
        closeDate: "2026-03-31",
        r: -0.4,
        simpleReturn: -0.3,
      },
    ];

    const visible = buildReturnsChartData(perPeriod, false);
    const hidden = buildReturnsChartData(perPeriod, true);

    expect(visible.map(({ twr, simple }) => [twr, simple])).toEqual([
      [0, 0],
      [0.25, 0.19999999999999996],
      [-0.25, -0.16000000000000003],
    ]);
    expect(hidden.map(({ twr, simple }) => [twr, simple])).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });
});
