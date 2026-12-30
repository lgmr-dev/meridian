import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ibkrCapture = vi.hoisted(() => ({ props: null, parseImpl: null }));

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

vi.mock("../features/networth/ibkr/ImportModal", () => ({
  default: (props) => {
    ibkrCapture.props = props;
    return null;
  },
}));

vi.mock("../features/networth/ibkr/parseStatement", () => ({
  default: (text) => ibkrCapture.parseImpl(text),
}));

import usePersistedState from "../hooks/usePersistedState";
import { mergeNetWorth } from "../features/networth/persistedMerge";
import AccountDetail from "../features/networth/AccountDetail";
import { entityIdentityPath } from "../features/networth/entityIdentity";
import {
  useNetWorthConfig,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";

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

function config(patch = {}) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: ["Stocks"],
    groupTagWeights: {},
    snapshots: [],
    ...patch,
  };
}

function snapshot({ accounts = [], patch = {} } = {}) {
  return {
    id: "snap-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 100 },
    persons: {},
    fxRates: {},
    cashflows: [],
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    accounts,
    ...patch,
  };
}

function account({ holdings = [], patch = {} } = {}) {
  return {
    id: "acct-1",
    person: "Synthetic",
    category: "Broker",
    name: "Synthetic account",
    baseCurrency: "EUR",
    cashCurrency: "EUR",
    cash: 0,
    EUR: 100,
    tags: [],
    targetMode: "pct",
    rebalanceMode: "invest",
    assetClasses: [
      {
        id: "cls-1",
        name: "Stocks",
        target: 100,
        holdings,
      },
    ],
    ...patch,
  };
}

function accountDetailConfig(cfg, overrides = {}) {
  return {
    cfg,
    upd: vi.fn(),
    addAssetClass: vi.fn(),
    updateAssetClass: vi.fn(),
    removeAssetClass: vi.fn(),
    addHolding: vi.fn(),
    updateHolding: vi.fn(),
    removeHolding: vi.fn(),
    moveHolding: vi.fn(),
    reorderAssetClass: vi.fn(),
    updateAccountCash: vi.fn(),
    recomputeTotals: vi.fn(),
    updateAccount: vi.fn(),
    addAvailableAssetClass: vi.fn(),
    applyIbkrImport: vi.fn(),
    ...overrides,
  };
}

function renderAccountDetail(props) {
  return rtlRender(
    <table>
      <tbody>
        <AccountDetail {...props} />
      </tbody>
    </table>
  );
}

function deferred() {
  let resolve;
  const promise = new Promise((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

beforeEach(() => {
  installLocalStorage();
  ibkrCapture.props = null;
  ibkrCapture.parseImpl = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Net Worth round-eight material regressions", () => {
  it("invalidates copied date-bound FX before a duplicated snapshot can be saved", async () => {
    const original = snapshot({
      accounts: [account({ patch: { assetClasses: [] } })],
      patch: {
        fxRates: {
          "EUR/USD": {
            rate: 1.1,
            pair: "EUR/USD",
            targetCurrency: "USD",
            requestedDate: "2026-01-31",
            date: "2026-01-30",
          },
        },
        fxRatesFetchedAt: "2026-01-31T12:00:00.000Z",
        fxRatesPartial: { missingPairs: [], missingCashflowIds: [] },
      },
    });
    const initial = config({ displayCurrencies: ["EUR", "USD"], snapshots: [original] });
    localStorage.setItem("meridian:networth", JSON.stringify(initial));
    const view = renderHook(() => useNetWorthConfig());

    let duplicateId;
    act(() => {
      duplicateId = view.result.current.duplicateSnapshot("28/02/2026");
    });
    expect(duplicateId).toEqual(expect.any(String));

    const duplicate = view.result.current.cfg.snapshots.find(
      (candidate) => candidate.date === "2026-02-28"
    );
    expect(duplicate.id).toBe(duplicateId);
    expect(duplicate.fxRates).toEqual({});
    expect(duplicate).not.toHaveProperty("fxRatesFetchedAt");
    expect(duplicate).not.toHaveProperty("fxRatesPartial");
    expect(validateNetWorthPersistedConfig(view.result.current.cfg)).toBe(true);

    let saved;
    act(() => {
      saved = view.result.current.saveDraft();
    });
    expect(saved).toBe(true);
    await waitFor(() =>
      expect(
        validateNetWorthPersistedConfig(JSON.parse(localStorage.getItem("meridian:networth")))
      ).toBe(true)
    );
    view.unmount();
  });

  it("rejects an invalid rebased draft before it reaches local persistence", () => {
    const initial = config({ snapshots: [snapshot()] });
    localStorage.setItem("meridian:networth", JSON.stringify(initial));
    const view = renderHook(() => useNetWorthConfig());

    act(() => {
      view.result.current.setCfg((current) => ({
        ...current,
        snapshots: current.snapshots.map((item) => ({
          ...item,
          fxRates: {
            "EUR/USD": {
              rate: 1.1,
              pair: "EUR/USD",
              targetCurrency: "USD",
              requestedDate: "2025-12-31",
              date: "2025-12-31",
            },
          },
        })),
      }));
    });

    act(() => expect(view.result.current.saveDraft()).toBe(false));
    expect(view.result.current.saveValidationError).toBe(true);
    expect(JSON.parse(localStorage.getItem("meridian:networth"))).toEqual(initial);
    view.unmount();
  });

  it("keeps protected holding drafts out of the DOM while privacy is enabled", () => {
    const holding = {
      id: "holding-1",
      ticker: "SYN",
      currency: "EUR",
      qty: 123.456,
      costBasis: 789.12,
      costBasisKnown: true,
      currentValue: 987.65,
      target: 100,
    };
    const acct = account({ holdings: [holding] });
    const cfg = config({ snapshots: [snapshot({ accounts: [acct] })] });

    renderAccountDetail({
      account: acct,
      snapIdx: 0,
      accountIdx: 0,
      config: accountDetailConfig(cfg),
      fxRates: {},
      privacy: true,
      dirtyMap: { holdings: {} },
    });

    const edit = screen.getByRole("button", { name: "EDIT" });
    expect(edit).toBeDisabled();
    fireEvent.click(edit);
    expect(document.body).not.toHaveTextContent("123.456");
    expect(screen.queryByDisplayValue("123.456")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("789.12")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("987.65")).not.toBeInTheDocument();
  });

  it("lets only the latest IBKR file selection establish a preview or apply handler", async () => {
    const acct = account({
      patch: {
        brokerBinding: { provider: "ibkr", accountId: "U1000001" },
        assetClasses: [],
      },
    });
    const cfg = config({ snapshots: [snapshot({ accounts: [acct] })] });
    const applyIbkrImport = vi.fn();
    const older = deferred();
    const newer = deferred();
    ibkrCapture.parseImpl = (text) => {
      const cash = text === "newer" ? 200 : 100;
      return {
        accountId: "U1000001",
        baseCurrency: "EUR",
        statementDate: "2026-01-31",
        positions: [],
        cashBase: cash,
        nav: { expected: cash },
        warnings: [],
      };
    };

    const rendered = renderAccountDetail({
      account: acct,
      snapIdx: 0,
      accountIdx: 0,
      config: accountDetailConfig(cfg, { applyIbkrImport }),
      fxRates: {},
      privacy: false,
      dirtyMap: { holdings: {} },
    });
    const input = rendered.container.querySelector('input[type="file"]');
    fireEvent.change(input, { target: { files: [{ text: () => older.promise }] } });
    fireEvent.change(input, { target: { files: [{ text: () => newer.promise }] } });

    await act(async () => {
      newer.resolve("newer");
      await newer.promise;
    });
    await waitFor(() => expect(ibkrCapture.props.parsed?.cashBase).toBe(200));
    const latestApply = ibkrCapture.props.onApply;

    await act(async () => {
      older.resolve("older");
      await older.promise;
      await Promise.resolve();
    });

    expect(ibkrCapture.props.parsed?.cashBase).toBe(200);
    latestApply({ trust: {} });
    expect(applyIbkrImport).toHaveBeenCalledOnce();
  });

  it("invalidates an established IBKR apply handler as soon as a newer selection starts", async () => {
    const acct = account({
      patch: {
        brokerBinding: { provider: "ibkr", accountId: "U1000001" },
        assetClasses: [],
      },
    });
    const cfg = config({ snapshots: [snapshot({ accounts: [acct] })] });
    const applyIbkrImport = vi.fn();
    const replacement = deferred();
    ibkrCapture.parseImpl = (text) => ({
      accountId: "U1000001",
      baseCurrency: "EUR",
      statementDate: "2026-01-31",
      positions: [],
      cashBase: text === "first" ? 100 : 200,
      nav: { expected: text === "first" ? 100 : 200 },
      warnings: [],
    });

    const rendered = renderAccountDetail({
      account: acct,
      snapIdx: 0,
      accountIdx: 0,
      config: accountDetailConfig(cfg, { applyIbkrImport }),
      fxRates: {},
      privacy: false,
      dirtyMap: { holdings: {} },
    });
    const input = rendered.container.querySelector('input[type="file"]');
    fireEvent.change(input, { target: { files: [{ text: () => Promise.resolve("first") }] } });
    await waitFor(() => expect(ibkrCapture.props.parsed?.cashBase).toBe(100));
    const supersededApply = ibkrCapture.props.onApply;

    fireEvent.change(input, { target: { files: [{ text: () => replacement.promise }] } });
    expect(ibkrCapture.props.open).toBe(false);
    expect(supersededApply({ trust: {} })).toBeNull();
    expect(applyIbkrImport).not.toHaveBeenCalled();

    await act(async () => {
      replacement.resolve("replacement");
      await replacement.promise;
    });
    await waitFor(() => expect(ibkrCapture.props.parsed?.cashBase).toBe(200));
  });

  it("preserves imported deletion-only entity tombstones through stamping and stale merge", async () => {
    const tombstonePath = entityIdentityPath([
      ["snapshot", "snap-1"],
      ["account", "acct-1"],
      ["assetClass", "cls-1"],
      ["holding", "holding-deleted"],
    ]);
    const liveAccount = account({ holdings: [] });
    const tombstones = {
      [entityIdentityPath([
        ["snapshot", "snap-1"],
        ["account", "account-deleted"],
      ])]: "nwts:197",
      [entityIdentityPath([
        ["snapshot", "snap-1"],
        ["account", "acct-1"],
        ["assetClass", "class-deleted"],
      ])]: "nwts:198",
      [entityIdentityPath([
        ["snapshot", "snap-1"],
        ["cashflow", "cashflow-deleted"],
      ])]: "nwts:199",
      [tombstonePath]: "nwts:200",
    };
    const imported = config({
      snapshots: [snapshot({ accounts: [liveAccount] })],
      _mergeMeta: {
        entityTombstones: tombstones,
      },
    });
    const view = renderHook(() => {
      const [, setPersisted] = usePersistedState("meridian:networth", null);
      void setPersisted;
      return useNetWorthConfig();
    });

    act(() => expect(view.result.current.importJSON(JSON.stringify(imported))).toBe(true));
    let persisted;
    await waitFor(() => {
      persisted = JSON.parse(localStorage.getItem("meridian:networth"));
      expect(persisted._mergeMeta.entityTombstones).toMatchObject(tombstones);
    });

    const staleHolding = {
      id: "holding-deleted",
      ticker: "STALE",
      currency: "EUR",
      qty: 1,
      costBasis: 50,
      costBasisKnown: true,
      currentValue: 100,
      target: 100,
    };
    const stale = config({
      snapshots: [snapshot({ accounts: [account({ holdings: [staleHolding] })] })],
      _mergeMeta: {
        entityFields: {
          [tombstonePath]: { currentValue: "nwts:100" },
        },
      },
    });

    const merged = mergeNetWorth(persisted, stale);
    expect(merged.snapshots[0].accounts[0].assetClasses[0].holdings).toEqual([]);
    expect(merged._mergeMeta.entityTombstones[tombstonePath]).toBe("nwts:200");
    view.unmount();
  });
});
