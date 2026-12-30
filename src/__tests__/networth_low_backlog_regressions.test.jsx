import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DisplayCurrencies } from "../components/ui/CurrencyInput";
import { applyLang } from "../i18n";
import CashflowEditor, { summarizeCashflows } from "../features/networth/CashflowEditor";
import { fxRateDateRange } from "../features/networth/NetWorthContent";
import { buildReturnsChartData } from "../features/networth/ReturnsChart";
import { buildAssetClassAllocation } from "../features/networth/assetClassAllocation";
import { categoryIdentityKey } from "../features/networth/hierarchyIdentity";
import { importChangeFlags } from "../features/networth/ibkr/diff";
import {
  NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT,
  NETWORTH_MAX_CASHFLOWS_PER_SNAPSHOT,
  NETWORTH_MAX_HOLDINGS_PER_ACCOUNT,
  netWorthConfigWithinLimits,
} from "../features/networth/limits";
import {
  buildNetWorthDirtyMap,
  useNetWorthConfig,
  validateNetWorthWriteConfig,
} from "../features/networth/useNetWorthConfig";

function installLocalStorage() {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

function snapshot(patch = {}) {
  return {
    id: "snap-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 100 },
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

function config(patch = {}) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: [],
    groupTagWeights: {},
    snapshots: [snapshot()],
    ...patch,
  };
}

beforeEach(() => {
  installLocalStorage();
  applyLang("en");
});

afterEach(() => {
  applyLang("en");
});

describe("Net Worth Low backlog regressions", () => {
  it("groups cashflow summaries by currency instead of adding unlike units", () => {
    const result = summarizeCashflows([
      { amount: 100, currency: "EUR", owner: "Alex" },
      { amount: 200, currency: "USD", owner: "Alex" },
      { amount: -25, currency: "EUR", owner: "" },
    ]);

    expect(result.depositsByCurrency).toEqual({ EUR: 100, USD: 200 });
    expect(result.withdrawalsByCurrency).toEqual({ EUR: -25 });
    expect(result.ownerTotals).toEqual({ Alex: { EUR: 100, USD: 200 }, "": { EUR: -25 } });
  });

  it("disables first-snapshot cashflow creation and explains the missing period", () => {
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
    render(
      <CashflowEditor
        snapshot={snapshot()}
        snapIdx={0}
        baseCurrency="EUR"
        displayCurrencies={["EUR"]}
        persons={[]}
        addCashflow={vi.fn()}
        updateCashflow={vi.fn()}
        removeCashflow={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: /add cashflow/i })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(/previous snapshot/i);
  });

  it("retains and explains an out-of-period date draft without committing it", () => {
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
    const updateCashflow = vi.fn();
    const view = render(
      <CashflowEditor
        snapshot={snapshot({
          cashflows: [{ id: "flow-1", date: "2026-01-15", amount: 10, currency: "EUR" }],
        })}
        snapIdx={1}
        periodStartDate="2025-12-31"
        baseCurrency="EUR"
        displayCurrencies={["EUR"]}
        persons={[]}
        addCashflow={vi.fn()}
        updateCashflow={updateCashflow}
        removeCashflow={vi.fn()}
      />
    );
    const dateInput = view.container.querySelector('input[type="date"]');
    fireEvent.change(dateInput, { target: { value: "2025-12-31" } });

    expect(dateInput).toHaveValue("2025-12-31");
    expect(screen.getByRole("alert")).toHaveTextContent(/after 2025-12-31/i);
    expect(updateCashflow).not.toHaveBeenCalled();
  });

  it("marks an existing cashflow invalid when its close boundary moves earlier", () => {
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
    const props = {
      snapIdx: 1,
      periodStartDate: "2025-12-31",
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      persons: [],
      addCashflow: vi.fn(),
      updateCashflow: vi.fn(),
      removeCashflow: vi.fn(),
    };
    const makeSnapshot = (date) =>
      snapshot({
        date,
        cashflows: [{ id: "flow-1", date: "2026-01-15", amount: 10, currency: "EUR" }],
      });
    const view = render(<CashflowEditor {...props} snapshot={makeSnapshot("2026-01-31")} />);
    const dateInput = view.container.querySelector('input[type="date"]');

    expect(dateInput).not.toHaveAttribute("aria-invalid");
    view.rerender(<CashflowEditor {...props} snapshot={makeSnapshot("2026-01-10")} />);

    expect(dateInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(/on or before 2026-01-10/i);
  });

  it("marks an existing cashflow invalid when its open boundary moves later", () => {
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
    const snapshotWithFlow = snapshot({
      cashflows: [{ id: "flow-1", date: "2026-01-15", amount: 10, currency: "EUR" }],
    });
    const props = {
      snapshot: snapshotWithFlow,
      snapIdx: 1,
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      persons: [],
      addCashflow: vi.fn(),
      updateCashflow: vi.fn(),
      removeCashflow: vi.fn(),
    };
    const view = render(<CashflowEditor {...props} periodStartDate="2025-12-31" />);
    const dateInput = view.container.querySelector('input[type="date"]');

    expect(dateInput).not.toHaveAttribute("aria-invalid");
    view.rerender(<CashflowEditor {...props} periodStartDate="2026-01-20" />);

    expect(dateInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(/after 2026-01-20/i);
  });

  it("formats compact cashflow summaries with the selected application locale", () => {
    applyLang("pt-BR");
    render(
      <CashflowEditor
        snapshot={snapshot({
          cashflows: [{ id: "flow-1", date: "2026-01-15", amount: 1500, currency: "EUR" }],
        })}
        snapIdx={1}
        periodStartDate="2025-12-31"
        baseCurrency="EUR"
        displayCurrencies={["EUR"]}
        persons={[]}
        addCashflow={vi.fn()}
        updateCashflow={vi.fn()}
        removeCashflow={vi.fn()}
      />
    );

    expect(screen.getByText("+1,5K EUR")).toBeInTheDocument();
  });

  it("propagates unavailable allocation and cumulative simple-return values", () => {
    const allocation = buildAssetClassAllocation({
      classData: {
        unknown: {
          name: "Unknown",
          total: { EUR: null },
          aggregate: { fxMissing: true },
          groups: [],
        },
      },
      snap: { totals: { EUR: null } },
      currency: "EUR",
    });
    expect(allocation.global.netTotal).toBeNull();
    expect(allocation.global.invalidRows).toEqual([
      expect.objectContaining({ name: "Unknown", value: null }),
    ]);

    const chart = buildReturnsChartData([
      { openDate: "2026-01-01", closeDate: "2026-01-31", r: 0.1, simpleReturn: 0.1 },
      { openDate: "2026-01-31", closeDate: "2026-02-28", r: 0.1, simpleReturn: null },
      { openDate: "2026-02-28", closeDate: "2026-03-31", r: 0.1, simpleReturn: 0.1 },
    ]);
    expect(chart.map((row) => row.simple)).toEqual([0, expect.closeTo(0.1), null, null]);
  });

  it("marks dynamic balances, class ordering/targets, and holding targets as dirty lineage", () => {
    const persisted = config({
      displayCurrencies: ["EUR", "CHF"],
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "account-1",
              name: "Broker",
              person: "Alex",
              category: "Investments",
              CHF: 100,
              assetClasses: [
                {
                  id: "class-1",
                  name: "Stocks",
                  target: 100,
                  holdings: [
                    {
                      id: "holding-1",
                      ticker: "SYN",
                      currency: "CHF",
                      qty: 1,
                      costBasis: 80,
                      costBasisKnown: true,
                      currentValue: 100,
                      target: 100,
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });
    const draft = globalThis.structuredClone(persisted);
    draft.snapshots[0].accounts[0].CHF = 120;
    draft.snapshots[0].accounts[0].assetClasses[0].target = 90;
    draft.snapshots[0].accounts[0].assetClasses[0].holdings[0].target = 90;

    const dirty = buildNetWorthDirtyMap(draft, persisted);
    expect(dirty.accounts["account-1"]).toBe(true);
    expect(dirty.holdings["holding-1"]).toBe(true);
    expect(dirty.snapshots["snap-1"]).toBe(true);
  });

  it("marks an unchanged holding moved between asset classes as dirty lineage", () => {
    const holding = {
      id: "holding-1",
      ticker: "SYN",
      currency: "EUR",
      qty: 1,
      costBasis: 80,
      costBasisKnown: true,
      currentValue: 100,
      target: 100,
    };
    const persisted = config({
      snapshots: [
        snapshot({
          accounts: [
            {
              id: "account-1",
              name: "Broker",
              person: "Alex",
              category: "Investments",
              assetClasses: [
                { id: "class-1", name: "Stocks", holdings: [holding] },
                { id: "class-2", name: "Bonds", holdings: [] },
              ],
            },
          ],
        }),
      ],
    });
    const draft = globalThis.structuredClone(persisted);
    const [moved] = draft.snapshots[0].accounts[0].assetClasses[0].holdings.splice(0, 1);
    draft.snapshots[0].accounts[0].assetClasses[1].holdings.push(moved);

    const dirty = buildNetWorthDirtyMap(draft, persisted);
    expect(dirty.holdings["holding-1"]).toBe(true);
    expect(dirty.accounts["account-1"]).toBe(true);
    expect(dirty.categories[categoryIdentityKey("Alex", "Investments")]).toBe(true);
    expect(dirty.persons.Alex).toBe(true);
    expect(dirty.snapshots["snap-1"]).toBe(true);
    expect(buildNetWorthDirtyMap(persisted, persisted)).toEqual({
      accounts: {},
      categories: {},
      holdings: {},
      persons: {},
      snapshots: {},
    });
  });

  it("accepts documented cardinality boundaries and rejects limit plus one", () => {
    expect(
      netWorthConfigWithinLimits(
        config({
          snapshots: [snapshot({ accounts: Array(NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT).fill({}) })],
        })
      )
    ).toBe(true);
    expect(
      netWorthConfigWithinLimits(
        config({
          snapshots: [
            snapshot({ accounts: Array(NETWORTH_MAX_ACCOUNTS_PER_SNAPSHOT + 1).fill({}) }),
          ],
        })
      )
    ).toBe(false);
    expect(
      netWorthConfigWithinLimits(
        config({
          snapshots: [
            snapshot({ cashflows: Array(NETWORTH_MAX_CASHFLOWS_PER_SNAPSHOT + 1).fill({}) }),
          ],
        })
      )
    ).toBe(false);
    const atHoldingLimit = config({
      snapshots: [
        snapshot({
          accounts: [
            {
              assetClasses: [{ holdings: Array(NETWORTH_MAX_HOLDINGS_PER_ACCOUNT).fill({}) }],
            },
          ],
        }),
      ],
    });
    expect(netWorthConfigWithinLimits(atHoldingLimit)).toBe(true);
    atHoldingLimit.snapshots[0].accounts[0].assetClasses[0].holdings.push({});
    expect(netWorthConfigWithinLimits(atHoldingLimit)).toBe(false);
    expect(validateNetWorthWriteConfig(atHoldingLimit)).toBe(false);
  });

  it("uses authoritative IBKR quantity and cost-basis-knownness predicates", () => {
    expect(importChangeFlags({ qty: 1, costBasis: 0 }, { qty: 1.00001, costBasis: 0 })).toEqual({
      quantity: true,
      costBasis: true,
      currentValue: false,
    });
  });

  it("rejects non-finite cashflow amounts at Add just as Update does", () => {
    const data = config({
      snapshots: [
        snapshot({ id: "open", date: "2025-12-31", label: "31/12/2025" }),
        snapshot({ id: "close" }),
      ],
    });
    localStorage.setItem("meridian:networth", JSON.stringify(data));
    const view = renderHook(() => useNetWorthConfig());

    let accepted;
    act(() => {
      accepted = view.result.current.addCashflow(1, {
        amount: Number.NaN,
        date: "2026-01-15",
        currency: "EUR",
      });
    });
    expect(accepted).toBe(false);
    expect(view.result.current.cfg.snapshots[1].cashflows).toEqual([]);
  });

  it("reports mixed FX observation dates as a range", () => {
    const range = fxRateDateRange({
      "USD/EUR": { rate: 0.9, date: "2026-01-30" },
      "CHF/EUR": { rate: 1.1, date: "2026-01-31" },
    });
    expect(range.mixed).toBe(true);
    expect([
      range.oldest.getFullYear(),
      range.oldest.getMonth() + 1,
      range.oldest.getDate(),
    ]).toEqual([2026, 1, 30]);
    expect([
      range.latest.getFullYear(),
      range.latest.getMonth() + 1,
      range.latest.getDate(),
    ]).toEqual([2026, 1, 31]);
  });

  it("prevents the required base display currency from advertising removal", () => {
    const onChange = vi.fn();
    render(
      <DisplayCurrencies
        currencies={["EUR", "USD"]}
        protectedCurrencies={["EUR"]}
        onChange={onChange}
      />
    );
    expect(screen.getByRole("button", { name: /base currency is required/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /remove usd/i }));
    expect(onChange).toHaveBeenCalledWith(["EUR"]);
  });
});
