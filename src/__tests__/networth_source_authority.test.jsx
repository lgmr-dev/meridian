import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyLang } from "../i18n";
import AccountDetail from "../features/networth/AccountDetail";
import { aggregateAccount } from "../features/networth/aggregateHoldings";
import { SnapshotNav } from "../features/networth/NetWorthContent";
import {
  migrateNetWorthConfig,
  projectNetWorthFinancialState,
  requiredFxPairsForSnapshot,
  useNetWorthConfig,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }) => children,
  Droppable: ({ children }) =>
    children({ innerRef: () => {}, droppableProps: {}, placeholder: null }),
  Draggable: ({ children }) =>
    children(
      { innerRef: () => {}, draggableProps: { style: {} }, dragHandleProps: {} },
      { isDragging: false }
    ),
}));

function installLocalStorage() {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

function config(accounts) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: ["Equity"],
    groupTagWeights: {},
    snapshots: [
      {
        id: "snapshot-1",
        date: "2026-01-31",
        label: "31/01/2026",
        accounts,
        cashflows: [],
        groupTags: {},
        groupTagWeights: {},
        categoryTags: {},
        categoryAssetClasses: {},
        fxRates: {},
      },
    ],
  };
}

const structuredClass = {
  id: "class-1",
  name: "Equity",
  target: 100,
  holdings: [
    {
      id: "holding-1",
      ticker: "DEMO",
      currency: "EUR",
      currentValue: 250,
      costBasis: 200,
      costBasisKnown: true,
      target: 100,
    },
  ],
};

beforeEach(() => {
  installLocalStorage();
  applyLang("en");
});
afterEach(() => {
  cleanup();
  applyLang("en");
});

describe("Net Worth canonical financial source authority", () => {
  it("migrates the contributor seed's currency/currentValue shape idempotently", () => {
    const legacy = config([
      {
        id: "legacy-account",
        person: "Demo",
        category: "Cash",
        name: "Demo Cash",
        currency: "EUR",
        currentValue: 35000,
      },
    ]);

    const first = migrateNetWorthConfig(legacy);
    const second = migrateNetWorthConfig(first);

    expect(first.snapshots[0].accounts[0]).toMatchObject({
      mode: "manual",
      baseCurrency: "EUR",
      EUR: 35000,
      manualBalances: { EUR: 35000 },
      currency: "EUR",
      currentValue: 35000,
    });
    expect(second).toEqual(first);
    expect(validateNetWorthPersistedConfig(first)).toBe(true);
    expect(projectNetWorthFinancialState(first).snapshots[0].totals.EUR).toBe(35000);
  });

  it("prefers a known legacy currentValue over injected zero currency caches", () => {
    const legacy = config([
      {
        id: "legacy-account",
        person: "Demo",
        category: "Cash",
        name: "Legacy CHF cash",
        currency: "CHF",
        currentValue: 1200,
        EUR: 0,
        BRL: 0,
      },
    ]);
    legacy.displayCurrencies = ["EUR", "CHF"];
    legacy.snapshots[0].fxRates = {
      "CHF/EUR": {
        pair: "CHF/EUR",
        targetCurrency: "EUR",
        requestedDate: "2026-01-31",
        date: "2026-01-30",
        rate: 1.05,
      },
    };

    const migrated = migrateNetWorthConfig(legacy);
    const projected = projectNetWorthFinancialState(migrated);

    expect(migrated.snapshots[0].accounts[0].manualBalances).toEqual({ CHF: 1200 });
    expect(projected.snapshots[0].totals.CHF).toBe(1200);
    expect(projected.snapshots[0].totals.EUR).toBe(1260);
    expect(migrateNetWorthConfig(migrated)).toEqual(migrated);
  });

  it("keeps a present manual balance map authoritative over legacy currentValue", () => {
    const migrated = migrateNetWorthConfig(
      config([
        {
          id: "mapped-account",
          mode: "manual",
          person: "Demo",
          category: "Cash",
          name: "Mapped cash",
          currency: "CHF",
          currentValue: 1200,
          EUR: 0,
          manualBalances: {},
        },
      ])
    );

    expect(migrated.snapshots[0].accounts[0].manualBalances).toEqual({});
    expect(projectNetWorthFinancialState(migrated).snapshots[0].totals.EUR).toBeNull();
  });

  it("marks an account with no proven financial source unavailable instead of summing zero", () => {
    const projected = projectNetWorthFinancialState(
      config([{ id: "empty", person: "Demo", category: "Other", name: "Unvalued" }])
    );
    const snapshot = projected.snapshots[0];

    expect(snapshot.totals.EUR).toBeNull();
    expect(snapshot.financialAvailability.currencies.EUR).toEqual({
      available: false,
      reasons: ["missing_financial_source"],
    });
    expect(snapshot.financialAvailability.missingAccountIds).toEqual(["empty"]);
  });

  it("never promotes stale denomination caches over a present authoritative manual map", () => {
    const value = config([
      {
        id: "manual-usd",
        mode: "manual",
        person: "Demo",
        category: "Cash",
        name: "USD cash",
        baseCurrency: "EUR",
        EUR: 999,
        manualBalances: { USD: 100 },
      },
    ]);
    value.snapshots[0].fxRates = {
      "USD/EUR": {
        pair: "USD/EUR",
        targetCurrency: "EUR",
        requestedDate: "2026-01-31",
        date: "2026-01-30",
        rate: 0.9,
      },
    };

    expect(validateNetWorthPersistedConfig(value)).toBe(true);
    const projected = projectNetWorthFinancialState(value);
    expect(projected.snapshots[0].accounts[0].EUR).toBe(90);
    expect(projected.snapshots[0].totals.EUR).toBe(90);
    expect(projected.snapshots[0].financialAvailability.currencies.EUR).toEqual({
      available: true,
      reasons: [],
    });
  });

  it("makes a present empty manual map unavailable and removes every stale currency cache", () => {
    const projected = projectNetWorthFinancialState(
      config([
        {
          id: "empty-map",
          mode: "manual",
          person: "Demo",
          category: "Cash",
          name: "Unvalued",
          baseCurrency: "EUR",
          EUR: 999_999,
          USD: 1,
          manualBalances: {},
        },
      ])
    );
    const account = projected.snapshots[0].accounts[0];

    expect(account.EUR).toBeUndefined();
    expect(account.USD).toBeUndefined();
    expect(projected.snapshots[0].totals.EUR).toBeNull();
    expect(projected.snapshots[0].financialAvailability.missingAccountIds).toEqual(["empty-map"]);
  });

  it("preserves an explicitly authored zero manual balance", () => {
    const projected = projectNetWorthFinancialState(
      config([
        {
          id: "zero-map",
          mode: "manual",
          person: "Demo",
          category: "Cash",
          name: "Zero",
          baseCurrency: "EUR",
          EUR: 999,
          manualBalances: { EUR: 0 },
        },
      ])
    );

    expect(projected.snapshots[0].accounts[0].EUR).toBe(0);
    expect(projected.snapshots[0].totals.EUR).toBe(0);
  });

  it("makes a non-base manual source unavailable when its required FX is missing", () => {
    const projected = projectNetWorthFinancialState(
      config([
        {
          id: "missing-fx",
          mode: "manual",
          person: "Demo",
          category: "Cash",
          name: "USD cash",
          baseCurrency: "EUR",
          EUR: 999,
          manualBalances: { USD: 100 },
        },
      ])
    );

    expect(projected.snapshots[0].accounts[0].EUR).toBeUndefined();
    expect(projected.snapshots[0].totals.EUR).toBeNull();
    expect(projected.snapshots[0].financialAvailability.currencies.EUR.available).toBe(false);
  });

  it("uses exactly the selected source when direct and structured values coexist", () => {
    const account = {
      id: "mixed",
      person: "Demo",
      category: "Broker",
      name: "Mixed",
      baseCurrency: "EUR",
      EUR: 100,
      assetClasses: [structuredClass],
    };

    const manual = projectNetWorthFinancialState(config([{ ...account, mode: "manual" }]));
    expect(manual.snapshots[0].totals.EUR).toBe(100);
    expect(manual.snapshots[0].accounts[0].manualBalances).toEqual({ EUR: 100 });

    const structured = projectNetWorthFinancialState({
      ...manual,
      snapshots: [
        {
          ...manual.snapshots[0],
          accounts: [{ ...manual.snapshots[0].accounts[0], mode: "structured" }],
        },
      ],
    });
    expect(structured.snapshots[0].totals.EUR).toBe(250);
    expect(structured.snapshots[0].accounts[0].manualBalances).toEqual({ EUR: 100 });

    const restored = projectNetWorthFinancialState({
      ...structured,
      snapshots: [
        {
          ...structured.snapshots[0],
          accounts: [{ ...structured.snapshots[0].accounts[0], mode: "manual" }],
        },
      ],
    });
    expect(restored.snapshots[0].totals.EUR).toBe(100);
  });

  it("does not request FX for inactive structured bytes on a manual account", () => {
    const cfg = config([
      {
        id: "mixed",
        mode: "manual",
        person: "Demo",
        category: "Broker",
        name: "Mixed",
        baseCurrency: "EUR",
        EUR: 100,
        manualBalances: { EUR: 100 },
        cash: 50,
        cashKnown: true,
        cashCurrency: "BRL",
        assetClasses: [
          {
            ...structuredClass,
            holdings: [{ ...structuredClass.holdings[0], currency: "USD" }],
          },
        ],
      },
    ]);

    expect(requiredFxPairsForSnapshot(cfg, cfg.snapshots[0])).toEqual([]);
  });

  it("makes inactive structured data explicit and switches without deleting direct data", () => {
    const updateAccount = vi.fn();
    const account = {
      id: "mixed",
      mode: "manual",
      person: "Demo",
      category: "Broker",
      name: "Mixed",
      baseCurrency: "EUR",
      EUR: 100,
      assetClasses: [structuredClass],
    };
    const cfg = config([account]);

    render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={{
              cfg,
              updateAccount,
              recomputeTotals: vi.fn(),
              addAvailableAssetClass: vi.fn(),
            }}
            fxRates={{}}
            privacy={false}
          />
        </tbody>
      </table>
    );

    expect(screen.getByRole("status")).toHaveTextContent(/inactive/i);
    expect(screen.queryByText(/drift:/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /use structured holdings/i }));
    expect(updateAccount).toHaveBeenCalledWith(0, 0, { mode: "structured" });
  });

  it("localizes Account Detail disclosure and edit controls in both states", () => {
    applyLang("pt-BR");
    const account = {
      id: "localized",
      mode: "structured",
      person: "Demo",
      category: "Broker",
      name: "Localized",
      baseCurrency: "EUR",
      cash: 0,
      cashKnown: true,
      cashCurrency: "EUR",
      assetClasses: [
        structuredClass,
        {
          ...structuredClass,
          id: "class-2",
          name: "Bonds",
          holdings: [{ ...structuredClass.holdings[0], id: "holding-2", ticker: "BOND" }],
        },
      ],
    };

    render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={{
              cfg: { ...config([account]), availableAssetClasses: ["Equity", "Bonds"] },
              updateAccount: vi.fn(),
              recomputeTotals: vi.fn(),
              addAvailableAssetClass: vi.fn(),
            }}
            fxRates={{}}
            privacy={false}
          />
        </tbody>
      </table>
    );

    const collapse = screen.getByRole("button", { name: /recolher tudo/i });
    fireEvent.click(collapse);
    expect(screen.getByRole("button", { name: /expandir tudo/i })).toBeVisible();
    const edit = screen.getByRole("button", { name: "EDITAR" });
    fireEvent.click(edit);
    expect(screen.getByRole("button", { name: "CONCLUIR" })).toBeVisible();
  });
});

describe("Net Worth destructive confirmation identity", () => {
  it("deletes the immutable snapshot identity captured by the confirmation", () => {
    const deleteSnapshot = vi.fn();
    const snapshots = [
      { id: "snapshot-a", date: "2026-01-31", label: "31/01/2026" },
      { id: "snapshot-b", date: "2026-02-28", label: "28/02/2026" },
    ];
    const view = render(
      <SnapshotNav
        snapshots={snapshots}
        viewingIdx={0}
        setViewingIdx={vi.fn()}
        config={{
          cfg: { snapshots },
          duplicateSnapshot: vi.fn(),
          updateSnapshot: vi.fn(),
          deleteSnapshot,
        }}
        dirtyMap={{}}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    view.rerender(
      <SnapshotNav
        snapshots={[snapshots[1], snapshots[0]]}
        viewingIdx={1}
        setViewingIdx={vi.fn()}
        config={{
          cfg: { snapshots: [snapshots[1], snapshots[0]] },
          duplicateSnapshot: vi.fn(),
          updateSnapshot: vi.fn(),
          deleteSnapshot,
        }}
        dirtyMap={{}}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));

    expect(deleteSnapshot).toHaveBeenCalledWith("snapshot-a", ['["snapshot","snapshot-a"]'], 0);
  });

  it("rejects a group delete when its captured account identity set changed", () => {
    const original = config([
      { id: "account-a", person: "Demo", category: "Cash", name: "A", EUR: 10 },
      { id: "account-b", person: "Demo", category: "Cash", name: "B", EUR: 20 },
    ]);
    localStorage.setItem("meridian:networth", JSON.stringify(original));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() =>
      result.current.removeGroup(
        "snapshot-1",
        "Demo",
        ["account-a"],
        result.current.replacementRevision
      )
    );
    expect(result.current.cfg.snapshots[0].accounts.map((account) => account.id)).toEqual([
      "account-a",
      "account-b",
    ]);

    act(() =>
      result.current.removeGroup(
        "snapshot-1",
        "Demo",
        ["account-a", "account-b"],
        result.current.replacementRevision
      )
    );
    expect(result.current.cfg.snapshots[0].accounts).toEqual([]);
  });
});

describe("Net Worth draft authority", () => {
  it("keeps an edit that arrives before the mounted hook runs its effects", () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        config([{ id: "account-a", person: "Demo", category: "Cash", name: "A", EUR: 10 }])
      )
    );
    let latest;
    let edited = false;
    function Editor() {
      latest = useNetWorthConfig();
      useLayoutEffect(() => {
        if (edited) return;
        edited = true;
        latest.upd("displayCurrencies", ["EUR", "USD"]);
      });
      return null;
    }
    render(<Editor />);
    expect(edited).toBe(true);
    expect(latest.cfg.displayCurrencies).toEqual(["EUR", "USD"]);
    expect(latest.isDirty).toBe(true);
  });
});

describe("Net Worth new holding", () => {
  it("starts with a known zero cost basis so the account cost basis stays available", () => {
    localStorage.setItem(
      "meridian:networth",
      JSON.stringify(
        config([
          {
            id: "account-1",
            person: "Demo",
            category: "Broker",
            name: "Broker",
            mode: "structured",
            baseCurrency: "EUR",
            assetClasses: [structuredClass],
          },
        ])
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.addHolding(0, 0, "class-1"));
    const added = result.current.cfg.snapshots[0].accounts[0].assetClasses[0].holdings[1];
    act(() => result.current.updateHolding(0, 0, "class-1", added.id, { ticker: "IEMM" }));

    const account = result.current.cfg.snapshots[0].accounts[0];
    expect(aggregateAccount(account, "EUR", {}).costBasis).toBe(200);
  });
});
