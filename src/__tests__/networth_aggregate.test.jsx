import { cleanup, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  aggregateAccount,
  aggregateHoldings,
  combineAggregates,
  holdingMetrics,
  scaleAggregate,
} from "../features/networth/aggregateHoldings";
import NetWorthContent from "../features/networth/NetWorthContent";
import { installLocalStorage } from "./helpers/installLocalStorage";

vi.mock("../features/networth/NetWorthChart", () => ({ default: () => null }));
vi.mock("../features/networth/VariationChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsChart", () => ({ default: () => null }));
vi.mock("../features/networth/ReturnsBreakdownTable", () => ({ default: () => null }));

const EMPTY_DIRTY_MAP = { snapshots: {}, accounts: {}, holdings: {}, categories: {}, persons: {} };

function snapshot() {
  return {
    id: "snap-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 100 },
    persons: {},
    fxRates: {},
    groupTags: { Joint: ["Alex", "Partner"] },
    groupTagWeights: { Joint: { Alex: 0.5, Partner: 0.5 } },
    categoryTags: { "Joint::Broker": ["Growth"] },
    categoryAssetClasses: {},
    accounts: [
      {
        id: "acct-1",
        person: "Joint",
        category: "Broker",
        name: "IBKR",
        baseCurrency: "EUR",
        EUR: 100,
        tags: ["Growth"],
        assetClasses: [
          {
            id: "cls-1",
            name: "Stocks",
            target: 100,
            holdings: [
              {
                id: "h-1",
                ticker: "VWCE",
                currency: "EUR",
                qty: 1,
                costBasis: 80,
                currentValue: 100,
              },
            ],
          },
        ],
      },
    ],
    cashflows: [],
  };
}

function cfg(aggregateCols) {
  const snap = snapshot();
  return {
    cfg: {
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      availableTags: ["Alex", "Partner", "Growth"],
      groupTagWeights: { Joint: { Alex: 0.5, Partner: 0.5 } },
      availableAssetClasses: ["Stocks"],
      snapshots: [snap],
    },
    isDirty: false,
    dirtyMap: EMPTY_DIRTY_MAP,
    saveDraft: () => {},
    resetDraft: () => {},
    sortedSnapshots: [snap],
    latestSnapshot: snap,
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
    applyIbkrImport: () => {},
    updateAccountCash: () => {},
    refreshFxRates: () => {},
    recomputeTotals: () => {},
    exportJSON: () => {},
    importJSON: () => {},
    aggregateCols,
  };
}

function renderContent(aggregateCols = { showCostBasis: true, showValue: true, showPl: true }) {
  return render(
    <NetWorthContent
      config={cfg(aggregateCols)}
      viewingSnapshotIdx={0}
      setViewingSnapshotIdx={() => {}}
      fxLoading={false}
      privacy={false}
      aggregateCols={aggregateCols}
    />
  );
}

beforeEach(() => {
  installLocalStorage();
  cleanup();
});

describe("Net Worth aggregateHoldings pure helpers", () => {
  it("converts holding metrics through direct FX", () => {
    expect(
      holdingMetrics({ currency: "EUR", costBasis: 100, currentValue: 150 }, "BRL", {
        "EUR/BRL": 5,
      })
    ).toMatchObject({ value: 750, costBasis: 500, pl: 250, fxMissing: false });
  });

  it("converts holding metrics through inverse FX", () => {
    expect(
      holdingMetrics({ currency: "BRL", costBasis: 500, currentValue: 750 }, "EUR", {
        "EUR/BRL": 5,
      })
    ).toMatchObject({ value: 150, costBasis: 100, pl: 50, fxMissing: false });
  });

  it("marks P/L unknown when FX is missing", () => {
    expect(
      holdingMetrics({ currency: "USD", costBasis: 100, currentValue: 150 }, "EUR", {})
    ).toMatchObject({ value: null, costBasis: null, pl: null, fxMissing: true });
  });

  it("marks P/L unknown when cost basis is missing", () => {
    expect(holdingMetrics({ currency: "EUR", currentValue: 150 }, "EUR", {})).toMatchObject({
      value: 150,
      costBasis: null,
      pl: null,
      fxMissing: false,
      missingCostBasis: true,
    });
  });

  it("flags unknown basis for a specified holding at exact zero value", () => {
    expect(
      aggregateHoldings([{ ticker: "LOSS", qty: 1, currency: "EUR", currentValue: 0 }], "EUR", {})
    ).toMatchObject({
      value: 0,
      costBasis: null,
      pl: null,
      missingCostBasisCount: 1,
    });
  });

  it("keeps an all-zero blank holding placeholder out of basis warnings", () => {
    expect(
      aggregateHoldings([{ ticker: "", qty: 0, currency: "EUR", currentValue: 0 }], "EUR", {})
    ).toMatchObject({ missingCostBasisCount: 0 });
  });

  it("does not infer cost basis from a user-authored Cash class label", () => {
    expect(
      aggregateHoldings(
        [{ currency: "EUR", costBasis: 0, currentValue: 5000 }],
        "EUR",
        {},
        { assetClassName: "  Cash  " }
      )
    ).toMatchObject({
      value: 5000,
      costBasis: null,
      pl: null,
      costBasisDerived: false,
      missingCostBasisCount: 1,
    });
  });

  it("does not fabricate non-cash cost basis and flags the missing P/L input", () => {
    expect(
      aggregateHoldings(
        [{ currency: "EUR", currentValue: 5000 }],
        "EUR",
        {},
        { assetClassName: "S&P 500" }
      )
    ).toMatchObject({
      value: 5000,
      costBasis: null,
      pl: null,
      costBasisDerived: false,
      missingCostBasisCount: 1,
    });
  });

  it("propagates missing cost basis to the aggregate P/L", () => {
    expect(
      aggregateHoldings(
        [
          { currency: "EUR", costBasis: 100, currentValue: 150 },
          { currency: "EUR", costBasis: 0, currentValue: 50 },
        ],
        "EUR",
        {}
      )
    ).toMatchObject({ value: 200, costBasis: null, pl: null });
  });

  it("treats an explicit zero holding cost basis as known for totals", () => {
    expect(
      aggregateHoldings(
        [
          { currency: "EUR", costBasis: 100, currentValue: 150 },
          { currency: "EUR", costBasis: 0, costBasisKnown: true, currentValue: 50 },
        ],
        "EUR",
        {}
      )
    ).toMatchObject({
      value: 200,
      costBasis: 100,
      pl: 100,
      missingCostBasisCount: 0,
    });
  });

  it("returns zero value and unknown cost/P-L for empty input", () => {
    expect(aggregateHoldings([], "EUR", {})).toMatchObject({
      value: 0,
      costBasis: null,
      pl: null,
      hasValue: false,
    });
  });

  it("reads a holding without a currency in the account base currency", () => {
    expect(
      aggregateAccount(
        {
          baseCurrency: "USD",
          assetClasses: [{ holdings: [{ ticker: "SYN", costBasis: 800, currentValue: 1000 }] }],
        },
        "EUR",
        { "USD/EUR": 0.5 }
      )
    ).toMatchObject({ value: 500, costBasis: 400, pl: 100 });
  });

  it("treats account cash as cost equals value with zero P/L", () => {
    expect(
      aggregateAccount(
        {
          baseCurrency: "EUR",
          cash: 50,
          cashCurrency: "EUR",
          assetClasses: [
            {
              holdings: [{ ticker: "VWCE", currency: "EUR", costBasis: 100, currentValue: 150 }],
            },
          ],
        },
        "EUR",
        {}
      )
    ).toMatchObject({ value: 200, costBasis: 150, pl: 50 });
  });

  it("keeps dedicated account cash at cost equals value with zero P/L", () => {
    expect(
      aggregateAccount(
        {
          baseCurrency: "EUR",
          cash: 5000,
          cashCurrency: "EUR",
          assetClasses: [],
        },
        "EUR",
        {}
      )
    ).toMatchObject({
      value: 5000,
      costBasis: 5000,
      pl: 0,
      costBasisDerived: false,
      missingCostBasisCount: 0,
    });
  });

  it("treats explicit zero account cash as a real cash source", () => {
    expect(
      aggregateAccount(
        {
          baseCurrency: "EUR",
          cash: 0,
          cashKnown: true,
          cashCurrency: "EUR",
          EUR: 100,
          assetClasses: [],
        },
        "EUR",
        {}
      )
    ).toMatchObject({
      value: 0,
      costBasis: 0,
      pl: 0,
      costBasisDerived: false,
      missingCostBasisCount: 0,
    });
  });

  it("keeps known but invalid account cash unavailable", () => {
    expect(
      aggregateAccount(
        {
          baseCurrency: "EUR",
          cash: "",
          cashKnown: true,
          cashCurrency: "EUR",
          EUR: 100,
          assetClasses: [],
        },
        "EUR",
        {}
      )
    ).toMatchObject({ value: null, costBasis: null, pl: null, valueUnavailable: true });
  });

  it("ignores account-level costBasis when specified holdings exist (no double-count)", () => {
    const account = {
      baseCurrency: "EUR",
      costBasis: 1000,
      assetClasses: [
        {
          name: "Stocks",
          holdings: [{ ticker: "VWCE", currency: "EUR", costBasis: 80, currentValue: 100 }],
        },
      ],
    };

    expect(aggregateAccount(account, "EUR", {})).toMatchObject({
      value: 100,
      costBasis: 80,
      pl: 20,
      missingCostBasisCount: 0,
    });
  });

  it("scales cash held at par by an ownership weight", () => {
    const aggregate = aggregateAccount(
      {
        baseCurrency: "EUR",
        cash: 5000,
        cashCurrency: "EUR",
        costBasis: 4200,
        assetClasses: [],
      },
      "EUR",
      {}
    );
    expect(aggregate).toMatchObject({ value: 5000, costBasis: 5000, pl: 0 });

    expect(scaleAggregate(aggregate, 0.5)).toMatchObject({
      value: 2500,
      costBasis: 2500,
      pl: 0,
    });
  });

  it("propagates a missing-basis sibling to null group costBasis and P/L", () => {
    const withBasis = aggregateAccount(
      { baseCurrency: "EUR", EUR: 100, costBasis: 80, assetClasses: [] },
      "EUR",
      {}
    );
    const missingBasis = aggregateAccount(
      { baseCurrency: "EUR", EUR: 200, assetClasses: [] },
      "EUR",
      {}
    );
    expect(missingBasis).toMatchObject({ value: 200, costBasis: null, missingCostBasisCount: 1 });

    expect(combineAggregates([withBasis, missingBasis])).toMatchObject({
      value: 300,
      costBasis: null,
      pl: null,
      missingCostBasisCount: 1,
    });
  });

  it("flags unknown basis for a manual account at exact zero value", () => {
    expect(
      aggregateAccount(
        {
          mode: "manual",
          baseCurrency: "EUR",
          manualBalances: { EUR: 0 },
          EUR: 0,
          assetClasses: [],
        },
        "EUR",
        {}
      )
    ).toMatchObject({
      value: 0,
      costBasis: null,
      pl: null,
      missingCostBasisCount: 1,
    });
  });

  it("combines a mixed grand total across holdings, par cash, and direct basis in 2 currencies", () => {
    const fx = { "USD/EUR": 0.9, "BRL/EUR": 0.2 };
    const holdings = aggregateAccount(
      {
        baseCurrency: "EUR",
        assetClasses: [
          {
            name: "Stocks",
            holdings: [{ ticker: "VWCE", currency: "EUR", costBasis: 80, currentValue: 100 }],
          },
        ],
      },
      "EUR",
      fx
    );
    const parCash = aggregateAccount(
      { baseCurrency: "USD", cash: 1000, cashCurrency: "USD", assetClasses: [] },
      "EUR",
      fx
    );
    const directBasis = aggregateAccount(
      { baseCurrency: "BRL", BRL: 500, costBasis: 400, assetClasses: [] },
      "EUR",
      fx
    );
    expect(parCash).toMatchObject({ value: 900, costBasis: 900, pl: 0 });
    expect(directBasis).toMatchObject({ value: 100, costBasis: 80, pl: 20 });

    expect(combineAggregates([holdings, parCash, directBasis])).toMatchObject({
      value: 1100,
      costBasis: 1060,
      pl: 40,
      fxMissing: false,
      missingCostBasisCount: 0,
    });
  });

  it("uses a manual direct balance when no specified holdings or cash exist", () => {
    expect(
      aggregateAccount(
        {
          baseCurrency: "EUR",
          EUR: 100,
          cash: 0,
          costBasis: 80,
          assetClasses: [
            {
              holdings: [{ ticker: "", qty: 0, costBasis: 0, currentValue: 0, currency: "EUR" }],
            },
          ],
        },
        "EUR",
        {}
      )
    ).toMatchObject({ value: 100, costBasis: 80, pl: 20, missingCostBasisCount: 0 });
  });

  it("flags manual direct balances with missing account cost basis", () => {
    expect(
      aggregateAccount(
        {
          baseCurrency: "EUR",
          EUR: 100,
          cash: 0,
          assetClasses: [
            {
              holdings: [{ ticker: "", qty: 0, costBasis: 0, currentValue: 0, currency: "EUR" }],
            },
          ],
        },
        "EUR",
        {}
      )
    ).toMatchObject({ value: 100, costBasis: null, pl: null, missingCostBasisCount: 1 });
  });

  it("converts manual direct-balance account cost basis through snapshot FX", () => {
    expect(
      aggregateAccount(
        {
          baseCurrency: "USD",
          USD: 150,
          costBasis: 100,
          assetClasses: [],
        },
        "EUR",
        { "USD/EUR": 0.9 }
      )
    ).toMatchObject({ value: 135, costBasis: 90, pl: 45, fxMissing: false });
  });

  it(
    "AccountTree renders aggregate columns when enabled and hides them when disabled",
    { timeout: 15000 },
    () => {
      const { getByTestId, getAllByText, unmount } = renderContent();

      expect(getAllByText("Cost basis").length).toBeGreaterThan(0);
      expect(getByTestId("account-tree-account-acct-1-costBasis").textContent).toContain(
        "\u20AC80"
      );
      expect(getByTestId("account-tree-account-acct-1-value").textContent).toContain("\u20AC100");
      expect(getByTestId("account-tree-account-acct-1-pl").textContent).toContain("+\u20AC20");
      unmount();

      const hidden = renderContent({ showCostBasis: false, showValue: false, showPl: false });
      expect(hidden.queryByText("Cost basis")).toBeNull();
      expect(hidden.queryByTestId("account-tree-account-acct-1-value")).toBeNull();
    }
  );

  it("shows P/L percentage beneath group, category, account, and TOTAL values", () => {
    const { getByTestId, unmount } = renderContent();

    expect(getByTestId("account-tree-account-acct-1-pl").getAttribute("title")).toBe("P/L +25.0%");
    expect(getByTestId("account-tree-person-Joint-pl-percent")).toHaveTextContent("+25.0%");
    expect(getByTestId("account-tree-category-Joint-Broker-pl-percent")).toHaveTextContent(
      "+25.0%"
    );
    expect(getByTestId("account-tree-account-acct-1-pl-percent")).toHaveTextContent("+25.0%");
    expect(getByTestId("account-tree-grand-pl-percent")).toHaveTextContent("+25.0%");
    expect(getByTestId("tag-owner-Alex-pl").getAttribute("title")).toBe("P/L +25.0%");
    unmount();

    const priv = render(
      <NetWorthContent
        config={cfg({ showCostBasis: true, showValue: true, showPl: true })}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        fxLoading={false}
        privacy={true}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      />
    );
    expect(priv.getByTestId("account-tree-account-acct-1-pl").getAttribute("title")).toBeNull();
    expect(priv.queryByTestId("account-tree-account-acct-1-pl-percent")).toBeNull();
    expect(priv.getByTestId("account-tree-grand-pl").getAttribute("title")).toBeNull();
    expect(priv.queryByTestId("account-tree-grand-pl-percent")).toBeNull();
  });

  it("uses absolute cost basis for aggregate P/L percentage on profitable shorts", () => {
    const config = cfg({ showCostBasis: true, showValue: true, showPl: true });
    const snap = config.cfg.snapshots[0];
    const holding = snap.accounts[0].assetClasses[0].holdings[0];
    holding.costBasis = -3500;
    holding.currentValue = -3000;
    snap.accounts[0].EUR = -3000;
    snap.totals.EUR = -3000;

    const { getByTestId } = render(
      <NetWorthContent
        config={config}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        fxLoading={false}
        privacy={false}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      />
    );

    expect(getByTestId("account-tree-account-acct-1-pl").getAttribute("title")).toBe("P/L +14.3%");
    expect(getByTestId("account-tree-account-acct-1-pl-percent")).toHaveTextContent("+14.3%");
    expect(getByTestId("account-tree-grand-pl-percent")).toHaveTextContent("+14.3%");
  });

  it.each([0, undefined])("omits aggregate P/L percentage when cost basis is %s", (costBasis) => {
    const config = cfg({ showCostBasis: true, showValue: true, showPl: true });
    const holding = config.cfg.snapshots[0].accounts[0].assetClasses[0].holdings[0];
    holding.costBasis = costBasis;
    holding.costBasisKnown = true;

    const { getByTestId, queryByTestId } = render(
      <NetWorthContent
        config={config}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        fxLoading={false}
        privacy={false}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      />
    );

    expect(getByTestId("account-tree-account-acct-1-pl").getAttribute("title")).toBeNull();
    expect(queryByTestId("account-tree-account-acct-1-pl-percent")).toBeNull();
    expect(getByTestId("account-tree-grand-pl").getAttribute("title")).toBeNull();
    expect(queryByTestId("account-tree-grand-pl-percent")).toBeNull();
  });

  it.each([[280, "-5.0%"]])(
    "calculates TOTAL P/L percentage from summed basis with a second value of %s",
    (value, expected) => {
      const config = cfg({ showCostBasis: true, showValue: true, showPl: true });
      const snap = config.cfg.snapshots[0];
      snap.accounts.push({
        id: "acct-2",
        person: "Alex",
        category: "Broker",
        name: "Other investment",
        mode: "manual",
        baseCurrency: "EUR",
        manualBalances: { EUR: value },
        costBasis: 320,
      });
      snap.totals.EUR = 100 + value;

      const { getByTestId } = render(
        <NetWorthContent
          config={config}
          viewingSnapshotIdx={0}
          setViewingSnapshotIdx={() => {}}
          fxLoading={false}
          privacy={false}
          aggregateCols={config.aggregateCols}
        />
      );

      expect(getByTestId("account-tree-grand-pl-percent")).toHaveTextContent(expected);
    }
  );

  it("AssetClassBreakdown renders aggregate columns behind the same toggles", () => {
    const { getByTestId, unmount } = renderContent();

    expect(getByTestId("asset-account-acct-1-value").textContent).toContain("\u20AC100");
    unmount();

    const hidden = renderContent({ showCostBasis: false, showValue: false, showPl: false });
    expect(hidden.queryByTestId("asset-account-acct-1-value")).toBeNull();
  });

  it("characterizes BY ASSET CLASS table output after helper extraction", () => {
    const { getByTestId } = renderContent();

    expect(getByTestId("asset-class-Stocks-EUR").textContent).toContain("\u20AC100");
    expect(getByTestId("asset-class-Stocks-pct").textContent).toBe("100.0%");
    expect(getByTestId("asset-total-EUR").textContent).toContain("\u20AC100");
    expect(getByTestId("asset-total-pct").textContent).toBe("100.0%");
  });

  it("TagBreakdown applies groupTagWeights to aggregate columns", () => {
    const { getByTestId } = renderContent();

    expect(getByTestId("tag-owner-Alex-value").textContent).toContain("\u20AC50");
    expect(getByTestId("tag-owner-Alex-costBasis").textContent).toContain("\u20AC40");
    expect(getByTestId("tag-owner-Alex-pl").textContent).toContain("+\u20AC10");
  });
});
