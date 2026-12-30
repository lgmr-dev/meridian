import {
  act,
  renderHook,
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useNetWorthConfig,
  projectNetWorthFinancialState,
  migrateNetWorthConfig,
  rebaseNetWorthDraft,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";
import {
  aggregateAccount,
  trustedFxRatesForSnapshot,
} from "../features/networth/aggregateHoldings";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync";
import usePersistedState from "../hooks/usePersistedState";
import NetWorthContent from "../features/networth/NetWorthContent";
import { computePaddedDomain } from "../features/networth/NetWorthChart";
import ReturnsBreakdownTable from "../features/networth/ReturnsBreakdownTable";
import NetWorthSidebar from "../features/networth/NetWorthSidebar";
import InfoTip from "../components/ui/InfoTip";
import { applyTheme, C } from "../theme";
import { applyLang, T } from "../i18n";

const clone = (value) => JSON.parse(JSON.stringify(value));
const config = () => ({
  schemaVersion: 1,
  baseCurrency: "EUR",
  displayCurrencies: ["EUR", "BRL"],
  availableTags: [],
  availableAssetClasses: [],
  groupTagWeights: {},
  snapshots: [
    {
      id: "synthetic-snapshot",
      date: "2026-01-31",
      label: "31/01/2026",
      cashflows: [],
      categoryAssetClasses: {},
      fxRates: { "EUR/BRL": { rate: 5, date: "2026-01-30", requestedDate: "2026-01-31" } },
      accounts: [
        {
          id: "synthetic-account",
          name: "Synthetic",
          person: "Owner",
          category: "Cash",
          mode: "manual",
          baseCurrency: "EUR",
          manualBalances: { EUR: 100 },
          tags: [],
          assetClasses: [],
        },
      ],
    },
  ],
});
beforeEach(() => {
  vi.spyOn(window.HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 800,
    bottom: 300,
    width: 800,
    height: 300,
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const map = new Map();
  const storage = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
});
afterEach(async () => {
  await act(async () => cleanup());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  applyLang("en");
  applyTheme("rose-pine");
});

it("Reset revokes late single FX completion", async () => {
  localStorage.setItem("meridian:networth", JSON.stringify(config()));
  let resolve;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    )
  );
  const { result } = renderHook(() => useNetWorthConfig());
  act(() => result.current.updateAccount(0, 0, { name: "Unsaved name" }));
  let pending;
  act(() => {
    pending = result.current.refreshFxRates(0);
  });
  act(() => result.current.resetDraft());
  expect(result.current.isDirty).toBe(false);
  await act(async () => {
    resolve({ ok: true, json: async () => ({ valid: true, rate: 6, date: "2026-01-30" }) });
    await pending;
  });
  expect(result.current.cfg.snapshots[0].totals.BRL).toBe(500);
  expect(result.current.isDirty).toBe(false);
});

it("preserves the same manual denomination in headlines and aggregates", () => {
  const cfg = config();
  cfg.baseCurrency = "BRL";
  const account = cfg.snapshots[0].accounts[0];
  delete account.manualBalances;
  account.EUR = 100;
  account.BRL = 500;
  cfg.snapshots[0].fxRates["EUR/BRL"].rate = 6;
  const projected = projectNetWorthFinancialState(migrateNetWorthConfig(cfg));
  expect(validateNetWorthPersistedConfig(projected)).toBe(true);
  const snapshot = projected.snapshots[0];
  const aggregate = aggregateAccount(
    snapshot.accounts[0],
    "BRL",
    trustedFxRatesForSnapshot(snapshot)
  );
  expect(snapshot.totals.BRL).toBe(500);
  expect(aggregate.value).toBe(500);
});

it("rebases disjoint edits with delimiter-bearing imported IDs", () => {
  const cfg = config();
  cfg.snapshots[0].id = "synthetic]snapshot";
  cfg.snapshots[0].accounts.push({ ...clone(cfg.snapshots[0].accounts[0]), id: "second-account" });
  const base = projectNetWorthFinancialState(migrateNetWorthConfig(cfg));
  expect(validateNetWorthPersistedConfig(base)).toBe(true);
  const local = clone(base),
    remote = clone(base);
  local.snapshots[0].accounts[0].manualBalances.EUR = 110;
  remote.snapshots[0].accounts[1].manualBalances.EUR = 120;
  const result = rebaseNetWorthDraft(
    base,
    projectNetWorthFinancialState(local),
    projectNetWorthFinancialState(remote)
  );
  expect(result.conflicts).toEqual([]);
  for (const document of [base, local, remote]) document.snapshots[0].id = "normal-id";
  expect(
    rebaseNetWorthDraft(
      base,
      projectNetWorthFinancialState(local),
      projectNetWorthFinancialState(remote)
    ).conflicts
  ).toEqual([]);
});

it("revokes a prior mounted namespace before it can overwrite the new outbox", async () => {
  const namespaceA = `dir:v1:${"a".repeat(64)}`,
    namespaceB = `dir:v1:${"b".repeat(64)}`;
  let currentNamespace = namespaceA;
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: async (_key, _options, callback) => callback() },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options = {}) =>
      options.method === "POST"
        ? {
            ok: false,
            status: 409,
            json: async () => ({ detail: { code: "data_namespace_changed" } }),
          }
        : { ok: true, json: async () => ({ namespaceId: currentNamespace, configs: {} }) }
    )
  );
  const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
  const a = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(a.result.current.syncReady).toBe(true));
  currentNamespace = namespaceB;
  const b = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(b.result.current.syncReady).toBe(true));
  expect(localStorage.getItem("meridian:dataNamespace")).toBe(namespaceB);
  await act(async () =>
    b.result.current.notifyChange("meridian:networth", {
      ...config(),
      availableTags: ["new namespace unsynced intent"],
    })
  );
  expect(JSON.parse(localStorage.getItem("meridian:pendingSync")).namespaceId).toBe(namespaceB);
  act(() =>
    window.dispatchEvent(
      new window.StorageEvent("storage", {
        key: "meridian:dataNamespace",
        oldValue: namespaceA,
        newValue: namespaceB,
      })
    )
  );
  expect(a.result.current.namespaceBlocked).toBe(true);
  await act(async () =>
    a.result.current.notifyChange("meridian:networth", {
      ...config(),
      availableTags: ["old tab intent"],
    })
  );
  const persisted = JSON.parse(localStorage.getItem("meridian:pendingSync"));
  expect(persisted.namespaceId).toBe(namespaceB);
  expect(persisted.configs["meridian:networth"].availableTags).toEqual([
    "new namespace unsynced intent",
  ]);
});

it("preserves the new namespace queue after an old acknowledgement", async () => {
  const namespaceA = `dir:v1:${"a".repeat(64)}`,
    namespaceB = `dir:v1:${"b".repeat(64)}`;
  let currentNamespace = namespaceA,
    acknowledgeOld;
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: async (_key, _options, callback) => callback() },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options = {}) => {
      if (options.method === "POST") {
        const body = JSON.parse(options.body);
        return new Promise((resolve) => {
          acknowledgeOld = () =>
            resolve({
              ok: true,
              json: async () => ({
                namespaceId: namespaceA,
                saved: Object.keys(body.configs),
                configs: body.configs,
              }),
            });
        });
      }
      return { ok: true, json: async () => ({ namespaceId: currentNamespace, configs: {} }) };
    })
  );
  const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
  const a = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(a.result.current.syncReady).toBe(true));
  await act(async () => a.result.current.notifyChange("meridian:networth", config()));
  act(() => window.dispatchEvent(new window.Event("beforeunload")));
  await waitFor(() => expect(acknowledgeOld).toBeTypeOf("function"));
  currentNamespace = namespaceB;
  const b = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(b.result.current.syncReady).toBe(true));
  await act(async () =>
    b.result.current.notifyChange("meridian:networth", {
      ...config(),
      availableTags: ["B pending"],
    })
  );
  expect(JSON.parse(localStorage.getItem("meridian:pendingSync")).namespaceId).toBe(namespaceB);
  await act(async () => acknowledgeOld());
  expect(JSON.parse(localStorage.getItem("meridian:pendingSync")).namespaceId).toBe(namespaceB);
});

it("keeps delimiter-bearing category editors independently editable", () => {
  const cfg = config();
  cfg.displayCurrencies = ["EUR"];
  cfg.snapshots[0].accounts = [
    { ...cfg.snapshots[0].accounts[0], person: "A-B", category: "C" },
    { ...cfg.snapshots[0].accounts[0], id: "second", person: "A", category: "B-C" },
  ];
  localStorage.setItem("meridian:networth", JSON.stringify(cfg));
  function Harness() {
    const cfgHook = useNetWorthConfig();
    return (
      <NetWorthContent
        config={cfgHook}
        viewingSnapshotIdx={0}
        setViewingSnapshotIdx={() => {}}
        privacy={false}
        aggregateCols={{ showCostBasis: true, showValue: true, showPl: true }}
      />
    );
  }
  render(<Harness />);
  fireEvent.doubleClick(
    screen
      .getAllByRole("button", { name: "Category name" })
      .find((element) => element.textContent === "C")
  );
  expect(screen.queryByDisplayValue("C")).not.toBeNull();
  expect(screen.queryByDisplayValue("B-C")).toBeNull();
});

it("excludes unavailable valuations from the chart domain", () => {
  expect(computePaddedDomain([null, 100, 101])).toEqual(computePaddedDomain([100, 101]));
  expect(computePaddedDomain([100, 101])[0]).toBeGreaterThan(90);
});

it("repaints returns table cells after a live theme switch", () => {
  const period = {
    openDate: "2026-01-01",
    closeDate: "2026-02-01",
    openValue: 100,
    closeValue: 110,
    netFlow: 0,
    r: 0.1,
    simpleReturn: 0.1,
  };
  const view = render(
    <ReturnsBreakdownTable perPeriod={[period]} baseCurrency="EUR" privacy={false} />
  );
  const before = view.container.querySelector("td").style.color;
  act(() => applyTheme("dawn"));
  view.rerender(<ReturnsBreakdownTable perPeriod={[period]} baseCurrency="EUR" privacy={false} />);
  expect(view.container.querySelector("td").style.color).not.toBe(before);
  expect(C.text).toBe("#575279");
});

it("relocalizes sidebar columns with unchanged handlers", () => {
  const props = { config: { cfg: config() }, aggregateColHandlers: {}, aggregateCols: {} };
  const before = T.netWorth.showColumns.pctOfTotal;
  const view = render(<NetWorthSidebar {...props} />);
  expect(screen.getByText(before)).toBeTruthy();
  act(() => applyLang("pt-BR"));
  view.rerender(<NetWorthSidebar {...props} />);
  expect(T.netWorth.showColumns.pctOfTotal).not.toBe(before);
  expect(screen.queryByText(before)).toBeNull();
  expect(screen.getByText(T.netWorth.showColumns.pctOfTotal)).toBeTruthy();
});

it.each(["reset", "import", "remote"])(
  "revokes bulk FX across %s replacement",
  async (replacement) => {
    const saved = config();
    localStorage.setItem("meridian:networth", JSON.stringify(saved));
    let resolve;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((done) => {
            resolve = done;
          })
      )
    );
    const { result } = renderHook(() => useNetWorthConfig());
    let pending;
    act(() => {
      pending = result.current.refreshAllFxRates();
    });
    act(() => {
      if (replacement === "reset") result.current.resetDraft();
      else if (replacement === "import") result.current.importJSON(JSON.stringify(saved));
      else {
        saved.availableTags = ["remote replacement"];
        window.dispatchEvent(
          new window.CustomEvent("meridian:persisted-replace", {
            detail: { key: "meridian:networth", newValue: JSON.stringify(saved), force: true },
          })
        );
      }
    });
    await act(async () => {
      resolve({ ok: true, json: async () => ({ valid: true, rate: 6, date: "2026-01-30" }) });
      await pending;
    });
    expect(result.current.cfg.snapshots[0].totals.BRL).toBe(500);
    expect(result.current.isDirty).toBe(false);
    expect(result.current.fxRefreshProgress).toBeNull();
  }
);

it.each([
  [{ EUR: 100, BRL: 0 }, "EUR", "BRL", 0],
  [{ EUR: 100 }, "EUR", "BRL", 500],
  [{ BRL: 500, EUR: 120 }, "CHF", "CHF", null],
  [{}, "EUR", "BRL", null],
])(
  "preserves manual authority and unavailable values (%j)",
  (balances, accountBase, base, expected) => {
    const cfg = config();
    cfg.baseCurrency = base;
    cfg.displayCurrencies = [...new Set(["EUR", "BRL", base])];
    Object.assign(cfg.snapshots[0].accounts[0], {
      baseCurrency: accountBase,
      manualBalances: balances,
      EUR: 9999,
      BRL: 9999,
    });
    const snap = projectNetWorthFinancialState(migrateNetWorthConfig(cfg)).snapshots[0];
    expect(aggregateAccount(snap.accounts[0], base, trustedFxRatesForSnapshot(snap)).value).toBe(
      expected
    );
    expect(snap.totals[base]).toBe(expected);
  }
);

it("uses one proven manual source regardless of map and display ordering", () => {
  const cfg = config();
  cfg.baseCurrency = "CHF";
  cfg.displayCurrencies = ["EUR", "CHF", "BRL"];
  const account = cfg.snapshots[0].accounts[0];
  account.baseCurrency = "CHF";
  account.manualBalances = { EUR: 100, BRL: 550 };
  cfg.snapshots[0].fxRates["BRL/CHF"] = {
    rate: 0.2,
    date: "2026-01-30",
    requestedDate: "2026-01-31",
  };
  const before = projectNetWorthFinancialState(migrateNetWorthConfig(cfg)).snapshots[0];
  account.manualBalances = { BRL: 550, EUR: 100 };
  cfg.displayCurrencies.reverse();
  const after = projectNetWorthFinancialState(migrateNetWorthConfig(cfg)).snapshots[0];
  expect(after.totals.CHF).toBe(110);
  expect(after.totals.CHF).toBe(before.totals.CHF);
  expect(aggregateAccount(after.accounts[0], "CHF", trustedFxRatesForSnapshot(after)).value).toBe(
    after.totals.CHF
  );
});

it("still reports authored conflicts with bracket-bearing account IDs", () => {
  const cfg = config();
  cfg.snapshots[0].accounts[0].id = "account]with[brackets";
  const base = projectNetWorthFinancialState(migrateNetWorthConfig(cfg));
  const local = clone(base),
    remote = clone(base);
  local.snapshots[0].accounts[0].manualBalances.EUR = 110;
  remote.snapshots[0].accounts[0].manualBalances.EUR = 120;
  const result = rebaseNetWorthDraft(
    base,
    projectNetWorthFinancialState(local),
    projectNetWorthFinancialState(remote)
  );
  expect(result.conflicts).toHaveLength(1);
  expect(result.conflicts[0]).toMatch(/manualBalances\.EUR$/);
});

it("keeps unavailable-only chart domains undefined and authored zero numeric", () => {
  expect(computePaddedDomain([null, undefined, "", NaN, Infinity])).toBeUndefined();
  expect(computePaddedDomain([0])).toEqual([-1, 1]);
  expect(computePaddedDomain([-Number.MAX_VALUE, Number.MAX_VALUE])).toBeUndefined();
});

it("keeps information open across pointer travel and tooltip scrolling", () => {
  vi.useFakeTimers();
  try {
    render(<InfoTip text="Synthetic long explanation" />);
    const opener = screen.getByRole("button");
    fireEvent.mouseEnter(opener);
    const tooltip = screen.getByRole("tooltip");
    fireEvent.mouseLeave(opener);
    act(() => vi.advanceTimersByTime(100));
    fireEvent.mouseEnter(tooltip);
    act(() => vi.advanceTimersByTime(200));
    fireEvent.scroll(tooltip);
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.mouseLeave(tooltip);
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByRole("tooltip")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("closes the previous tooltip immediately when another metric opens", () => {
  render(
    <>
      <InfoTip text="First explanation" label="First metric" />
      <InfoTip text="Second explanation" label="Second metric" />
    </>
  );
  const [first, second] = screen.getAllByRole("button");
  fireEvent.mouseEnter(first);
  fireEvent.mouseLeave(first);
  fireEvent.mouseEnter(second);
  expect(screen.getAllByRole("tooltip")).toHaveLength(1);
  expect(screen.getByRole("tooltip").textContent).toBe("Second explanation");
});

it("blocks stale persisted-state writes before the namespace storage event arrives", async () => {
  const namespaceA = `dir:v1:${"a".repeat(64)}`,
    namespaceB = `dir:v1:${"b".repeat(64)}`;
  localStorage.setItem("meridian:dataNamespace", namespaceA);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ namespaceId: namespaceA, configs: {} }) }))
  );
  const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
  const hook = renderHook(
    () => ({ sync: useConfigSync(), state: usePersistedState("meridian:networth", config()) }),
    { wrapper }
  );
  await waitFor(() => expect(hook.result.current.sync.syncReady).toBe(true));
  localStorage.setItem("meridian:dataNamespace", namespaceB);
  const newBytes = JSON.stringify({ ...config(), availableTags: ["B untouched"] });
  localStorage.setItem("meridian:networth", newBytes);
  await act(async () =>
    hook.result.current.state[1]({ ...config(), availableTags: ["A late edit"] })
  );
  expect(localStorage.getItem("meridian:networth")).toBe(newBytes);
  expect(hook.result.current.sync.namespaceBlocked).toBe(true);
});

it.each(["meridian:networth", "meridian:stockselection"])(
  "blocks explicit persistence retry from a stale namespace for %s",
  async (key) => {
    const namespaceA = `dir:v1:${"a".repeat(64)}`;
    const namespaceB = `dir:v1:${"b".repeat(64)}`;
    localStorage.setItem("meridian:dataNamespace", namespaceA);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ namespaceId: namespaceA, configs: {} }),
      }))
    );
    const defaults = config();
    const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
    const hook = renderHook(
      () => ({ sync: useConfigSync(), state: usePersistedState(key, defaults) }),
      { wrapper }
    );
    await waitFor(() => expect(hook.result.current.sync.syncReady).toBe(true));
    localStorage.setItem("meridian:dataNamespace", namespaceB);
    const newBytes = JSON.stringify({ ...config(), availableTags: ["B untouched"] });
    localStorage.setItem(key, newBytes);

    await act(async () => hook.result.current.state[2].retryPersistence());

    expect(localStorage.getItem(key)).toBe(newBytes);
    expect(hook.result.current.sync.namespaceBlocked).toBe(true);
  }
);
