import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installLocalStorage } from "./helpers/installLocalStorage";
import AssetClassAllocationPanel from "../features/networth/AssetClassAllocationPanel";
import { convertAmount, trustedFxRatesForSnapshot } from "../features/networth/aggregateHoldings";
import ImportModal from "../features/networth/ibkr/ImportModal";
import { ibkrPositionFingerprint } from "../features/networth/ibkr/planIdentity";
import { reconcileNav } from "../features/networth/ibkr/reconcile";
import {
  projectNetWorthFinancialState,
  useNetWorthConfig,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";

const chartState = vi.hoisted(() => ({ pies: [], cells: [] }));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }) => <div>{children}</div>,
  PieChart: ({ children }) => <div>{children}</div>,
  Pie: (props) => {
    chartState.pies.push(props);
    return <div>{props.children}</div>;
  },
  Cell: (props) => {
    chartState.cells.push(props);
    return <div />;
  },
  Tooltip: () => <div />,
}));

const STATEMENT_ID = "a".repeat(64);
const PROVIDER_ACCOUNT_ID = "synthetic-provider-account";

function account(id, patch = {}) {
  return {
    id,
    person: "Alex",
    category: "Broker",
    name: id,
    mode: "structured",
    baseCurrency: "EUR",
    cashCurrency: "EUR",
    cash: 0,
    cashKnown: true,
    tags: [],
    assetClasses: [],
    ...patch,
  };
}

function snapshot(id, date, accounts) {
  const [year, month, day] = date.split("-");
  return {
    id,
    date,
    label: `${day}/${month}/${year}`,
    totals: { EUR: 0 },
    fxRates: {},
    cashflows: [],
    accounts,
  };
}

function config(snapshots) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: [],
    groupTagWeights: {},
    snapshots,
  };
}

function bindingPatch() {
  return {
    brokerBinding: { provider: "ibkr", accountId: PROVIDER_ACCOUNT_ID },
    appliedImportIds: [STATEMENT_ID],
  };
}

function trustedPlan(targetAccount) {
  return {
    matched: [],
    new: [],
    removed: [],
    cash: { amount: 100, currency: "EUR" },
    trust: {
      provider: "ibkr",
      snapshotId: "snapshot-1",
      snapshotDate: "2026-05-19",
      accountId: targetAccount.id,
      positionsFingerprint: ibkrPositionFingerprint(targetAccount, "EUR"),
      providerAccountId: PROVIDER_ACCOUNT_ID,
      statementId: STATEMENT_ID,
      statementDate: "2026-05-19",
      baseCurrency: "EUR",
      expectedNav: 100,
      firstLinkConfirmed: true,
      parseComplete: true,
      reconciliationStatus: "ok",
    },
  };
}

function quote(rate) {
  return { rate, date: "2026-05-18", requestedDate: "2026-05-19" };
}

function conflictingFx(order = "gbp-first") {
  const entries =
    order === "gbp-first"
      ? [
          ["USD/GBP", quote(0.8)],
          ["GBP/EUR", quote(1.2)],
          ["USD/CHF", quote(0.9)],
          ["CHF/EUR", quote(1.1)],
        ]
      : [
          ["USD/CHF", quote(0.9)],
          ["CHF/EUR", quote(1.1)],
          ["USD/GBP", quote(0.8)],
          ["GBP/EUR", quote(1.2)],
        ];
  return Object.fromEntries(entries);
}

beforeEach(() => {
  installLocalStorage();
  chartState.pies = [];
  chartState.cells = [];
});

describe("Net Worth round 28 regressions", () => {
  it("rejects duplicate broker binding and statement ownership within one snapshot only", () => {
    const duplicatedBinding = config([
      snapshot("snapshot-1", "2026-05-19", [
        account("account-a", bindingPatch()),
        account("account-b", {
          brokerBinding: { provider: "ibkr", accountId: PROVIDER_ACCOUNT_ID },
          appliedImportIds: ["b".repeat(64)],
        }),
      ]),
    ]);
    expect(validateNetWorthPersistedConfig(duplicatedBinding)).toBe(false);

    const duplicatedDelivery = config([
      snapshot("snapshot-1", "2026-05-19", [
        account("account-a", bindingPatch()),
        account("account-b", {
          brokerBinding: { provider: "ibkr", accountId: "different-provider-account" },
          appliedImportIds: [STATEMENT_ID],
        }),
      ]),
    ]);
    expect(validateNetWorthPersistedConfig(duplicatedDelivery)).toBe(false);

    const historical = config([
      snapshot("snapshot-1", "2026-05-19", [account("account-a", bindingPatch())]),
      snapshot("snapshot-2", "2026-05-20", [account("account-b", bindingPatch())]),
    ]);
    expect(validateNetWorthPersistedConfig(historical)).toBe(true);

    const independent = config([
      snapshot("snapshot-1", "2026-05-19", [
        account("account-a", bindingPatch()),
        account("account-b", {
          brokerBinding: { provider: "ibkr", accountId: "different-provider-account" },
          appliedImportIds: ["b".repeat(64)],
        }),
      ]),
    ]);
    expect(validateNetWorthPersistedConfig(independent)).toBe(true);

    const malformed = config([
      snapshot("snapshot-1", "2026-05-19", [
        account("account-a", { appliedImportIds: { invalid: true } }),
      ]),
    ]);
    expect(() => validateNetWorthPersistedConfig(malformed)).not.toThrow();
    expect(validateNetWorthPersistedConfig(malformed)).toBe(false);
  });

  it("rejects an authoritative IBKR apply when a sibling account owns the binding or delivery", () => {
    const accounts = [account("account-a", { ...bindingPatch(), cash: 100 }), account("account-b")];
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(config([snapshot("snapshot-1", "2026-05-19", accounts)]))
    );
    const { result } = renderHook(() => useNetWorthConfig());
    const before = result.current.cfg;

    act(() => result.current.applyIbkrImport(trustedPlan(before.snapshots[0].accounts[1])));

    expect(result.current.cfg).toBe(before);
    expect(result.current.cfg.snapshots[0].totals.EUR).toBe(100);
    expect(result.current.ibkrApplyOutcome).toMatchObject({
      status: "rejected",
      reason: "stale_preview",
    });
  });

  it("blocks IBKR preview when a sibling account already owns the provider identity", () => {
    const accounts = [account("account-a", bindingPatch()), account("account-b")];
    render(
      <ImportModal
        open
        onClose={vi.fn()}
        account={accounts[1]}
        snapshotAccounts={accounts}
        parsed={{
          accountId: PROVIDER_ACCOUNT_ID,
          statementId: STATEMENT_ID,
          statementDate: "2026-05-19",
          baseCurrency: "EUR",
          cashBase: 100,
          nav: { expected: 100 },
          positions: [],
          warnings: [],
        }}
        target={{
          snapshotId: "snapshot-1",
          snapshotDate: "2026-05-19",
          accountId: "account-b",
          positionsFingerprint: ibkrPositionFingerprint(accounts[1], "EUR"),
        }}
        allHoldings={[]}
        availableAssetClasses={[]}
        diff={{ matched: [], new: [], removed: [] }}
        fxRates={{}}
        onApply={vi.fn()}
        applyOutcome={null}
        privacy={false}
      />
    );

    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: /Apply 1 imports/i })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/already linked/i);
  });

  it("fails conflicting shortest multi-hop FX routes closed independent of member order", () => {
    for (const order of ["gbp-first", "chf-first"]) {
      const rates = trustedFxRatesForSnapshot({
        date: "2026-05-19",
        fxRates: conflictingFx(order),
      });
      expect(convertAmount(100, "USD", "EUR", rates)).toEqual({
        ok: false,
        value: null,
        reason: "ambiguous_fx",
      });
    }
  });

  it("keeps direct, inverse, and one-path multi-hop FX behavior intact", () => {
    expect(convertAmount(100, "USD", "EUR", { "USD/EUR": quote(0.9) })).toEqual({
      ok: true,
      value: 90,
    });
    expect(convertAmount(100, "USD", "EUR", { "EUR/USD": quote(2) })).toEqual({
      ok: true,
      value: 50,
    });
    expect(
      convertAmount(100, "USD", "EUR", {
        "USD/GBP": quote(0.8),
        "GBP/EUR": quote(1.2),
      })
    ).toEqual({ ok: true, value: 96 });
  });

  it("accepts agreeing shortest multi-hop FX routes independent of member order", () => {
    const entries = [
      ["USD/GBP", quote(0.8)],
      ["GBP/EUR", quote(1.2)],
      ["USD/CHF", quote(0.6)],
      ["CHF/EUR", quote(1.6)],
    ];
    for (const rates of [Object.fromEntries(entries), Object.fromEntries([...entries].reverse())]) {
      expect(convertAmount(100, "USD", "EUR", rates)).toEqual({ ok: true, value: 96 });
    }
  });

  it("makes IBKR NAV reconciliation unavailable for ambiguous FX separately from missing FX", () => {
    expect(
      reconcileNav({
        nav: { expected: 96 },
        positions: [{ currentValue: 100, currency: "USD" }],
        cashBase: 0,
        baseCurrency: "EUR",
        fxRates: conflictingFx("gbp-first"),
      })
    ).toMatchObject({
      status: "indeterminate",
      ourSubtotal: null,
      missingFxCurrencies: [],
      ambiguousFxCurrencies: ["USD"],
    });
  });

  it("propagates ambiguous FX through projected totals as unavailable", () => {
    const candidate = config([
      {
        ...snapshot("snapshot-1", "2026-05-19", [
          {
            ...account("account-a", { mode: "manual", baseCurrency: "USD" }),
            manualBalances: { USD: 100 },
          },
        ]),
        fxRates: conflictingFx("gbp-first"),
      },
    ]);

    const projected = projectNetWorthFinancialState(candidate);
    const projectedSnapshot = projected.snapshots[0];
    expect(projectedSnapshot.totals.EUR).toBeNull();
    expect(projectedSnapshot.fxWarnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: "ambiguous_fx" })])
    );
    expect(projectedSnapshot.financialAvailability.currencies.EUR).toMatchObject({
      available: false,
      reasons: expect.arrayContaining(["missing_or_unproven_fx"]),
    });
  });

  it("keeps same-name user and system allocation slices distinct in labels and hover state", () => {
    const allocationSnapshot = {
      ...snapshot("snapshot-1", "2026-05-19", [
        {
          ...account("manual", { mode: "manual", assetClass: "Cash" }),
          manualBalances: { EUR: 100 },
          EUR: 100,
        },
        account("structured", { cash: 50 }),
        {
          ...account("manual-uncategorized-user", {
            mode: "manual",
            assetClass: "Uncategorized",
          }),
          manualBalances: { EUR: 80 },
          EUR: 80,
        },
        {
          ...account("manual-uncategorized-system", { mode: "manual", assetClass: "" }),
          manualBalances: { EUR: 20 },
          EUR: 20,
        },
      ]),
      totals: { EUR: 250 },
    };
    render(
      <AssetClassAllocationPanel
        snap={allocationSnapshot}
        currencies={["EUR"]}
        categoryAssetClasses={{}}
        baseCurrency="EUR"
        groupTagWeights={{}}
        privacy={false}
        visible
      />
    );

    expect(screen.getAllByText("Cash — user class").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cash — cash balance").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Uncategorized — user class").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Uncategorized — uncategorized fallback").length).toBeGreaterThan(0);
    expect(chartState.pies).toHaveLength(2);
    for (const pie of chartState.pies) {
      expect(new Set(pie.data.map((slice) => slice.identity)).size).toBe(4);
      expect(new Set(pie.data.map((slice) => slice.displayName)).size).toBe(4);
    }
    const globalPie = chartState.pies[0];
    const cellsBeforeHover = chartState.cells.length;
    act(() => globalPie.onMouseEnter({}, 0));
    const rerenderedGlobalCells = chartState.cells.slice(cellsBeforeHover, cellsBeforeHover + 4);
    expect(rerenderedGlobalCells.map((cell) => cell.opacity)).toEqual([1, 0.35, 0.35, 0.35]);
  });
});
