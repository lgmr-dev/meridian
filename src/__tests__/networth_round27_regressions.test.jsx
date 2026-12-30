import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installLocalStorage } from "./helpers/installLocalStorage";
import AssetClassAllocationPanel from "../features/networth/AssetClassAllocationPanel";
import { AssetClassNameCell } from "../features/networth/AccountDetail";
import { summarizeCashflows } from "../features/networth/CashflowEditor";
import { buildReturnsChartData } from "../features/networth/ReturnsChart";
import { classOptionsFrom } from "../features/networth/ibkr/ImportModal";
import { ibkrPositionFingerprint } from "../features/networth/ibkr/planIdentity";
import { computeReturnsTimeline } from "../features/networth/returns";
import { useNetWorthConfig } from "../features/networth/useNetWorthConfig";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }) => <div>{children}</div>,
  PieChart: ({ children }) => <div>{children}</div>,
  Pie: ({ children }) => <div>{children}</div>,
  Cell: () => <div />,
  Tooltip: () => <div />,
}));

function dateAfter(start, days) {
  const date = new Date(`${start}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function collisionAccount() {
  return {
    id: "account-1",
    person: "Alex",
    category: "Broker",
    name: "IBKR",
    mode: "structured",
    baseCurrency: "EUR",
    cashCurrency: "EUR",
    cash: 0,
    cashKnown: true,
    tags: [],
    assetClasses: [
      { id: "name:Stocks", name: "Bonds", target: 0, holdings: [] },
      { id: "+create", name: "Cash", target: 0, holdings: [] },
    ],
  };
}

beforeEach(() => installLocalStorage());

describe("Net Worth round 27 regressions", () => {
  it("keeps cumulative return chart data finite-or-null after authoritative overflow", () => {
    const start = "2020-01-01";
    const snapshots = Array.from({ length: 171 }, (_, index) => ({
      date: dateAfter(start, index * 100),
      totalEquity: 1,
    }));
    const cashflows = Array.from({ length: 170 }, (_, index) => ({
      date: dateAfter(start, index * 100 + 1),
      amount: -1,
    }));
    const result = computeReturnsTimeline({ snapshots, cashflows });

    expect(result.reason).toBe("numeric_overflow");
    expect(result.twrCum).toBeNull();
    const chart = buildReturnsChartData(result.perPeriod);
    expect(chart.every((row) => row.twr === null || Number.isFinite(row.twr))).toBe(true);
    expect(chart.every((row) => row.simple === null || Number.isFinite(row.simple))).toBe(true);
    const firstUnavailable = chart.findIndex((row) => row.twr === null);
    expect(firstUnavailable).toBeGreaterThan(0);
    expect(chart.slice(firstUnavailable).every((row) => row.twr === null)).toBe(true);
  });

  it("keeps chart TWR unavailable after the capital chain first becomes non-positive", () => {
    const chart = buildReturnsChartData([
      {
        openDate: "2024-01-01",
        closeDate: "2024-02-01",
        r: -2.5,
        simpleReturn: 0,
      },
      {
        openDate: "2024-02-01",
        closeDate: "2024-03-01",
        r: -2.5,
        simpleReturn: 0,
      },
    ]);

    expect(chart.map((row) => row.twr)).toEqual([0, null, null]);
  });

  it("represents overflowing cashflow summaries as unavailable per currency", () => {
    const summary = summarizeCashflows([
      { amount: 1e308, currency: "EUR", owner: "Alex" },
      { amount: 1e308, currency: "EUR", owner: "Alex" },
      { amount: -1e308, currency: "USD", owner: "Alex" },
      { amount: -1e308, currency: "USD", owner: "Alex" },
    ]);

    expect(summary.depositsByCurrency.EUR).toBeNull();
    expect(summary.withdrawalsByCurrency.USD).toBeNull();
    expect(summary.ownerTotals.Alex.EUR).toBeNull();
    expect(summary.ownerTotals.Alex.USD).toBeNull();
  });

  it("describes unassigned signed-zero ownership with net, gross, and liability context", () => {
    const snap = {
      id: "snapshot-1",
      date: "2026-01-01",
      totals: { EUR: 0 },
      fxRates: {},
      groupTags: { Joint: ["Alex"] },
      groupTagWeights: { Joint: { Alex: 0.5 } },
      categoryAssetClasses: {},
      accounts: [
        {
          id: "assets",
          person: "Joint",
          category: "Assets",
          name: "Assets",
          mode: "manual",
          baseCurrency: "EUR",
          EUR: 100,
          assetClass: "Stocks",
          assetClasses: [],
        },
        {
          id: "debt",
          person: "Joint",
          category: "Debt",
          name: "Debt",
          mode: "manual",
          baseCurrency: "EUR",
          EUR: -100,
          assetClass: "Debt",
          assetClasses: [],
        },
      ],
    };

    render(
      <AssetClassAllocationPanel
        snap={snap}
        currencies={["EUR"]}
        categoryAssetClasses={{}}
        baseCurrency="EUR"
        groupTagWeights={{}}
        privacy={false}
        visible
      />
    );

    const note = screen.getByText(/Unassigned ownership/i);
    expect(note).toHaveTextContent(/net.*€0/i);
    expect(note).toHaveTextContent(/gross assets.*€50/i);
    expect(note).toHaveTextContent(/liabilities.*-€50/i);
  });

  it("models IBKR class options as typed choices instead of decoding user IDs", () => {
    expect(classOptionsFrom(collisionAccount(), ["Bonds", "Cash", "Stocks"])).toEqual([
      {
        token: "asset-class-option-0",
        name: "Bonds",
        choice: { kind: "existing", assetClassId: "name:Stocks" },
      },
      {
        token: "asset-class-option-1",
        name: "Cash",
        choice: { kind: "existing", assetClassId: "+create" },
      },
      {
        token: "asset-class-option-2",
        name: "Stocks",
        choice: { kind: "create", name: "Stocks" },
      },
    ]);
  });

  it("applies an IBKR position to the exact arbitrary existing class ID", () => {
    const account = collisionAccount();
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify({
        schemaVersion: 1,
        baseCurrency: "EUR",
        displayCurrencies: ["EUR"],
        availableTags: [],
        availableAssetClasses: ["Bonds", "Cash", "Stocks"],
        groupTagWeights: {},
        snapshots: [
          {
            id: "snapshot-1",
            date: "2026-01-01",
            label: "01/01/2026",
            totals: { EUR: 0 },
            accounts: [account],
            cashflows: [],
            fxRates: {},
          },
        ],
      })
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => {
      result.current.applyIbkrImport({
        matched: [],
        new: [
          {
            ticker: "SYNTH",
            currency: "EUR",
            qty: 1,
            costBasis: 90,
            currentValue: 100,
            classChoice: { kind: "existing", assetClassId: "name:Stocks" },
          },
        ],
        removed: [],
        cash: { amount: 0, currency: "EUR" },
        trust: {
          provider: "ibkr",
          snapshotId: "snapshot-1",
          snapshotDate: "2026-01-01",
          accountId: "account-1",
          positionsFingerprint: ibkrPositionFingerprint(account, "EUR"),
          providerAccountId: "synthetic-account",
          statementId: "d".repeat(64),
          statementDate: "2026-01-01",
          baseCurrency: "EUR",
          expectedNav: 100,
          firstLinkConfirmed: true,
          parseComplete: true,
          reconciliationStatus: "ok",
        },
      });
    });

    const classes = result.current.cfg.snapshots[0].accounts[0].assetClasses;
    expect(classes.find((item) => item.id === "name:Stocks").holdings).toHaveLength(1);
    expect(classes.find((item) => item.id === "+create").holdings).toHaveLength(0);
  });

  it("keeps a literal class label equal to the create-control text selectable", () => {
    const label = "__create_new_asset_class__";
    const onCommit = vi.fn();
    render(
      <AssetClassNameCell
        value=""
        availableClasses={[label]}
        onCommit={onCommit}
        onCreateNew={vi.fn()}
        editing
        cellKey="class-cell"
        editingCell="class-cell"
        setEditingCell={vi.fn()}
      />
    );
    const picker = screen.getByRole("combobox");
    const existingOption = screen.getByRole("option", { name: label });
    fireEvent.change(picker, { target: { value: existingOption.value } });

    expect(onCommit).toHaveBeenCalledWith(label);
  });
});
