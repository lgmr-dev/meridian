import { describe, expect, it } from "vitest";
import {
  assetClassEntries,
  buildAssetClassAllocation,
  buildAssetClassBreakdownData,
} from "../features/networth/assetClassAllocation";

function classByName(classData, name, kind) {
  return assetClassEntries(classData)
    .map(([, data]) => data)
    .find((data) => data.name === name && (!kind || data.kind === kind));
}

function snapshot() {
  return {
    id: "snap-1",
    date: "2026-01-31",
    totals: { EUR: 245 },
    fxRates: { "USD/EUR": { rate: 0.9, date: "2026-01-30", requestedDate: "2026-01-31" } },
    groupTags: { Joint: ["Alex", "Partner"] },
    groupTagWeights: { Joint: { Alex: 0.6, Partner: 0.3 } },
    categoryAssetClasses: { "Partner::Savings": "Bonds" },
    accounts: [
      {
        id: "acct-stocks",
        person: "Alex",
        category: "Broker",
        name: "Broker",
        baseCurrency: "EUR",
        assetClasses: [
          {
            id: "cls-stocks",
            name: "Stocks",
            holdings: [
              { id: "h-stock", ticker: "VWCE", currency: "EUR", currentValue: 100, costBasis: 80 },
            ],
          },
        ],
      },
      {
        id: "acct-joint",
        person: "Joint",
        category: "Crypto",
        name: "Joint IBKR",
        baseCurrency: "EUR",
        cash: 10,
        cashCurrency: "EUR",
        assetClasses: [
          {
            id: "cls-crypto",
            name: "Crypto",
            holdings: [
              { id: "h-btc", ticker: "BTC", currency: "USD", currentValue: 100, costBasis: 50 },
            ],
          },
        ],
      },
      {
        id: "acct-bonds",
        person: "Partner",
        category: "Savings",
        name: "Savings",
        baseCurrency: "EUR",
        EUR: 40,
        assetClasses: [],
      },
      {
        id: "acct-uncat",
        person: "Other",
        category: "Misc",
        name: "Misc",
        baseCurrency: "EUR",
        EUR: 25,
        assetClasses: [],
      },
      {
        id: "acct-debt",
        person: "Alex",
        category: "Debt",
        name: "Margin",
        baseCurrency: "EUR",
        EUR: -20,
        assetClass: "Debt",
        assetClasses: [],
      },
      {
        id: "acct-fx-missing",
        person: "Alex",
        category: "Private",
        name: "Private",
        baseCurrency: "EUR",
        assetClasses: [
          {
            id: "cls-private",
            name: "Private",
            holdings: [
              {
                id: "h-private",
                ticker: "GBP",
                currency: "GBP",
                currentValue: 100,
                costBasis: 80,
              },
            ],
          },
        ],
      },
    ],
  };
}

function build() {
  const snap = snapshot();
  const classData = buildAssetClassBreakdownData({
    snap,
    currencies: ["EUR"],
    categoryAssetClasses: snap.categoryAssetClasses,
    baseCurrency: "EUR",
    labels: { uncategorized: "Uncategorized", cash: "Cash" },
  });
  const entries = assetClassEntries(classData, "Uncategorized");
  const allocation = buildAssetClassAllocation({
    classData,
    entries,
    snap,
    currency: "EUR",
    groupTagWeights: {},
  });
  return { snap, classData, entries, allocation };
}

describe("Net Worth asset-class allocation helper", () => {
  it("preserves the BY ASSET CLASS grouping values for holdings, cash, direct balances, and fallbacks", () => {
    const { classData } = build();

    expect(classByName(classData, "Stocks").total.EUR).toBe(100);
    expect(classByName(classData, "Crypto").total.EUR).toBe(90);
    expect(classByName(classData, "Cash", "cash").total.EUR).toBe(10);
    expect(classByName(classData, "Bonds").total.EUR).toBe(40);
    expect(classByName(classData, "Uncategorized", "uncategorized").total.EUR).toBe(25);
    expect(classByName(classData, "Debt").total.EUR).toBe(-20);
    expect(classByName(classData, "Private").total.EUR).toBeNull();
    expect(classByName(classData, "Private").aggregate.fxMissing).toBe(true);
    expect(classByName(classData, "Uncategorized", "uncategorized").uncatAccounts).toEqual([
      "Other › Misc › Misc",
    ]);
  });

  it("classifies a cash-only account with no holdings as Cash, not empty Uncategorized", () => {
    const snap = {
      id: "snap-cash",
      totals: { EUR: 250.5 },
      fxRates: {},
      accounts: [
        {
          id: "acct-cash",
          person: "Alex",
          category: "Broker",
          name: "IBKR cash",
          baseCurrency: "EUR",
          cash: 250.5,
          cashCurrency: "EUR",
          assetClasses: [],
        },
      ],
    };

    const classData = buildAssetClassBreakdownData({
      snap,
      currencies: ["EUR"],
      categoryAssetClasses: {},
      baseCurrency: "EUR",
      labels: { uncategorized: "Uncategorized", cash: "Cash" },
    });
    const entries = assetClassEntries(classData, "Uncategorized");
    const allocation = buildAssetClassAllocation({
      classData,
      entries,
      snap,
      currency: "EUR",
      groupTagWeights: {},
    });

    expect(assetClassEntries(classData).map(([, data]) => data.name)).toEqual(["Cash"]);
    expect(classByName(classData, "Cash", "cash").total.EUR).toBeCloseTo(250.5);
    expect(classByName(classData, "Cash", "cash").uncatAccounts).toEqual([]);
    expect(allocation.global.slices.map((slice) => slice.name)).toEqual(["Cash"]);
    expect(allocation.global.chartedTotal).toBeCloseTo(250.5);
  });

  it("classifies explicit zero cash as Cash instead of using a stale direct balance", () => {
    const snap = {
      id: "snap-zero-cash",
      totals: { EUR: 0 },
      fxRates: {},
      accounts: [
        {
          id: "acct-cash",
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
    };

    const classData = buildAssetClassBreakdownData({
      snap,
      currencies: ["EUR"],
      categoryAssetClasses: {},
      baseCurrency: "EUR",
      labels: { uncategorized: "Uncategorized", cash: "Cash" },
    });
    const entries = assetClassEntries(classData, "Uncategorized");
    const allocation = buildAssetClassAllocation({
      classData,
      entries,
      snap,
      currency: "EUR",
      groupTagWeights: {},
    });

    expect(assetClassEntries(classData).map(([, data]) => data.name)).toEqual(["Cash"]);
    expect(classByName(classData, "Cash", "cash").total.EUR).toBe(0);
    expect(classByName(classData, "Cash", "cash").uncatAccounts).toEqual([]);
    expect(allocation.global.slices).toEqual([]);
    expect(allocation.global.chartedTotal).toBe(0);
  });

  it("derives gross-positive global slices while surfacing liabilities and missing FX", () => {
    const { allocation } = build();

    expect(allocation.global.chartedTotal).toBe(265);
    expect(allocation.global.netTotal).toBe(245);
    expect(allocation.global.slices.map((slice) => slice.name)).toEqual([
      "Stocks",
      "Crypto",
      "Bonds",
      "Uncategorized",
      "Cash",
    ]);
    expect(allocation.global.negativeTotal).toBe(-20);
    expect(allocation.global.negativeRows.map((row) => row.name)).toEqual(["Debt"]);
    expect(allocation.global.fxMissingRows.map((row) => row.name)).toContain("Private");
  });

  it("splits per-user slices with BY OWNER weights and keeps residual as Unassigned", () => {
    const { allocation } = build();
    const byOwner = Object.fromEntries(allocation.owners.map((owner) => [owner.owner, owner]));

    expect(byOwner.Alex.chartedTotal).toBe(160);
    expect(byOwner.Alex.slices.find((slice) => slice.name === "Crypto").value).toBeCloseTo(54);
    expect(byOwner.Alex.slices.find((slice) => slice.name === "Cash").value).toBeCloseTo(6);
    expect(byOwner.Partner.chartedTotal).toBe(70);
    expect(byOwner.Partner.slices.find((slice) => slice.name === "Bonds").value).toBe(40);
    expect(byOwner.Other.chartedTotal).toBe(25);
    expect(allocation.unassigned.chartedTotal).toBeCloseTo(10);
    expect(allocation.unassigned.slices.find((slice) => slice.name === "Crypto").value).toBeCloseTo(
      9
    );
  });

  it("reads a holding without a currency in the account base currency", () => {
    const data = buildAssetClassBreakdownData({
      snap: {
        id: "snap-usd",
        date: "2026-01-31",
        fxRates: { "USD/EUR": { rate: 0.5, date: "2026-01-31", requestedDate: "2026-01-31" } },
        accounts: [
          {
            id: "acct-usd",
            person: "Alex",
            category: "Broker",
            name: "Synthetic broker",
            baseCurrency: "USD",
            assetClasses: [
              {
                id: "cls-stocks",
                name: "Stocks",
                holdings: [{ id: "h-1", ticker: "SYN", currentValue: 1000, costBasis: 800 }],
              },
            ],
          },
        ],
      },
      currencies: ["EUR"],
      baseCurrency: "EUR",
    });
    const stocks = classByName(data, "Stocks");

    expect(stocks.total.EUR).toBe(500);
    expect(stocks.groups[0].categories[0].accounts[0].aggregate).toMatchObject({
      value: 500,
      costBasis: 400,
      pl: 100,
    });
  });

  it("reconciles owner-weighted class totals plus Unassigned back to each global class total", () => {
    const { allocation } = build();
    for (const row of allocation.globalRawRows) {
      const ownerSum = Object.values(allocation.ownerRawByClass).reduce(
        (sum, ownerRows) => sum + (ownerRows[row.identity]?.value || 0),
        0
      );
      const residual = [
        ...allocation.unassigned.slices,
        ...allocation.unassigned.negativeRows,
        ...allocation.unassigned.invalidRows,
      ].find((candidate) => candidate.identity === row.identity)?.value;
      expect(ownerSum + (residual || 0)).toBeCloseTo(row.value, 8);
    }
  });

  it("emits a dense, distinct colorIndex per class that is stable across global and owner donuts", () => {
    const { allocation } = build();
    expect(Number.isInteger(allocation.colorCount)).toBe(true);
    expect(allocation.colorCount).toBeGreaterThan(0);

    const indexByName = new Map();
    for (const slice of allocation.global.slices) {
      expect(Number.isInteger(slice.colorIndex)).toBe(true);
      expect(slice.colorIndex).toBeGreaterThanOrEqual(0);
      expect(slice.colorIndex).toBeLessThan(allocation.colorCount);
      expect(slice.colorToken).toBeUndefined();
      indexByName.set(slice.name, slice.colorIndex);
    }
    expect(new Set(indexByName.values()).size).toBe(indexByName.size);

    for (const owner of allocation.owners) {
      for (const slice of owner.slices) {
        if (indexByName.has(slice.name)) {
          expect(slice.colorIndex).toBe(indexByName.get(slice.name));
        }
      }
    }
  });
});
