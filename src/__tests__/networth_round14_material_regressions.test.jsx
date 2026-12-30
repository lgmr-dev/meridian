import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import usePersistedState from "../hooks/usePersistedState";
import { mergeNetWorth } from "../features/networth/persistedMerge";
import AccountDetail from "../features/networth/AccountDetail";
import {
  collectionIdentityPath,
  entityChildSegments,
  entityIdentityPath,
  legacyEntityIdentityPath,
} from "../features/networth/entityIdentity";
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

function dispatchStorage(key, value) {
  const newValue = JSON.stringify(value);
  localStorage.setItem(key, newValue);
  window.dispatchEvent(new window.StorageEvent("storage", { key, newValue }));
}

function snapshot(accounts = []) {
  return {
    id: "snapshot-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 200 },
    persons: {},
    fxRates: {},
    accounts,
    cashflows: [],
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
  };
}

function config(patch = {}) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: ["Class A", "Class B"],
    groupTagWeights: {},
    snapshots: [],
    ...patch,
  };
}

function holding(id, ticker, currentValue, currency = "EUR") {
  return {
    id,
    ticker,
    currency,
    qty: 1,
    currentValue,
    costBasis: currentValue,
    costBasisKnown: true,
    target: 50,
  };
}

function accountWithHoldings(assetClasses) {
  return {
    id: "account-1",
    person: "Synthetic",
    category: "Broker",
    name: "Synthetic account",
    mode: "structured",
    baseCurrency: "EUR",
    cash: 0,
    cashCurrency: "EUR",
    tags: [],
    rebalanceMode: "full",
    targetMode: "pct",
    assetClasses,
  };
}

function mergeBranch(tag, deliveryMeta) {
  return {
    value: config({
      availableTags: [tag],
      _mergeMeta: { topLevel: { availableTags: "nwts:100" } },
    }),
    deliveryMeta,
  };
}

function nestedMergeBranch(prefix, deliveryMeta, holdingOrder) {
  const snapshotSegments = [["snapshot", "snapshot-1"]];
  const accountSegments = entityChildSegments(snapshotSegments, "account", "account-1");
  const classSegments = entityChildSegments(accountSegments, "assetClass", "class-a");
  const holdingSegments = entityChildSegments(classSegments, "holding", "holding-a");
  const first = holding("holding-a", `${prefix}-A`, prefix === "newer" ? 20 : 10);
  const second = holding("holding-b", `${prefix}-B`, 100);
  const byHoldingId = { "holding-a": first, "holding-b": second };
  return {
    deliveryMeta,
    value: config({
      availableTags: [prefix],
      groupTagWeights: { Household: { Owner: prefix === "newer" ? 0.6 : 0.4 } },
      snapshots: [
        {
          ...snapshot([
            {
              ...accountWithHoldings([
                {
                  id: "class-a",
                  name: `${prefix}-class`,
                  target: 100,
                  holdings: holdingOrder.map((id) => byHoldingId[id]),
                },
              ]),
              name: `${prefix}-account`,
            },
          ]),
          categoryTags: { Synthetic: [prefix] },
        },
      ],
      _mergeMeta: {
        topLevel: { availableTags: "nwts:100" },
        snapshots: { "snapshot-1": "nwts:100" },
        snapshotFields: {
          "snapshot-1": { accounts: "nwts:100", categoryTags: "nwts:100" },
        },
        snapshotMapFields: {
          "snapshot-1": { categoryTags: { Synthetic: "nwts:100" } },
        },
        groupTagWeights: { Household: { Owner: "nwts:100" } },
        entityFields: {
          [entityIdentityPath(accountSegments)]: {
            name: "nwts:100",
            assetClasses: "nwts:100",
          },
          [entityIdentityPath(classSegments)]: {
            name: "nwts:100",
            holdings: "nwts:100",
          },
          [entityIdentityPath(holdingSegments)]: { qty: "nwts:100" },
        },
        collectionOrders: {
          [collectionIdentityPath(classSegments, "holding")]: "nwts:100",
        },
      },
    }),
  };
}

function deletedHoldingConfig({ tombstoneStyle = "canonical", locationOnly = false } = {}) {
  const snapshotSegments = [["snapshot", "snapshot-1"]];
  const accountSegments = entityChildSegments(snapshotSegments, "account", "account-1");
  const classSegments = entityChildSegments(accountSegments, "assetClass", "class-a");
  const holdingSegments = entityChildSegments(classSegments, "holding", "holding-1");
  const entityTombstones = {};
  if (!locationOnly) {
    const path =
      tombstoneStyle === "legacy"
        ? legacyEntityIdentityPath(holdingSegments)
        : entityIdentityPath(holdingSegments);
    entityTombstones[path] = "nwts:100";
  }
  return config({
    snapshots: [
      snapshot([
        accountWithHoldings([
          { id: "class-a", name: "Class A", target: 50, holdings: [] },
          { id: "class-b", name: "Class B", target: 50, holdings: [] },
        ]),
      ]),
    ],
    _mergeMeta: {
      entityTombstones,
      holdingLocations: {
        "snapshot-1": {
          "account-1": {
            "holding-1": { assetClassId: null, timestamp: "nwts:100" },
          },
        },
      },
    },
  });
}

function importedHoldingConfig(holdingId = "holding-1", classId = "class-b") {
  return config({
    snapshots: [
      snapshot([
        accountWithHoldings([
          {
            id: "class-a",
            name: "Class A",
            target: 50,
            holdings: classId === "class-a" ? [holding(holdingId, "SYN", 100)] : [],
          },
          {
            id: "class-b",
            name: "Class B",
            target: 50,
            holdings: classId === "class-b" ? [holding(holdingId, "SYN", 100)] : [],
          },
        ]),
      ]),
    ],
  });
}

function accountDetailConfig(cfg) {
  return {
    cfg,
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
    upd: vi.fn(),
    addAvailableAssetClass: vi.fn(),
    applyIbkrImport: vi.fn(),
  };
}

beforeEach(() => installLocalStorage());

describe("Net Worth round-fourteen material regressions", () => {
  it("keeps coupled base/display currency identity valid across disjoint concurrent edits", async () => {
    const current = config({
      baseCurrency: "USD",
      displayCurrencies: ["USD"],
      _mergeMeta: {
        topLevel: { baseCurrency: "nwts:100", displayCurrencies: "nwts:100" },
      },
      _meta: { deviceId: "device-a", version: 1, writtenAt: "2026-08-30T10:00:00.000Z" },
    });
    const incoming = config({
      baseCurrency: "EUR",
      displayCurrencies: ["EUR"],
      _mergeMeta: {
        topLevel: { baseCurrency: "nwts:50", displayCurrencies: "nwts:200" },
      },
      _meta: { deviceId: "device-b", version: 2, writtenAt: "2026-08-30T10:01:00.000Z" },
    });
    expect(validateNetWorthPersistedConfig(current)).toBe(true);
    expect(validateNetWorthPersistedConfig(incoming)).toBe(true);
    const currentValue = { ...current };
    const incomingValue = { ...incoming };
    delete currentValue._meta;
    delete incomingValue._meta;
    for (const merged of [
      mergeNetWorth(currentValue, incomingValue),
      mergeNetWorth(incomingValue, currentValue),
    ]) {
      expect(merged.baseCurrency).toBe("USD");
      expect(merged.displayCurrencies).toEqual(["EUR", "USD"]);
      expect(validateNetWorthPersistedConfig(merged)).toBe(true);
    }

    localStorage.setItem("meridian:networth", JSON.stringify(current));
    const { result } = renderHook(() => useNetWorthConfig());
    act(() => dispatchStorage("meridian:networth", incoming));

    await waitFor(() => expect(result.current.cfg.baseCurrency).toBe("USD"));
    expect(result.current.cfg.displayCurrencies).toEqual(["EUR", "USD"]);
    expect(validateNetWorthPersistedConfig(result.current.cfg)).toBe(true);
    const persisted = JSON.parse(localStorage.getItem("meridian:networth"));
    expect(persisted.baseCurrency).toBe("USD");
    expect(persisted.displayCurrencies).toEqual(["EUR", "USD"]);
  });

  it("labels cash-target drift unavailable for a zero-net signed book", () => {
    const account = {
      ...accountWithHoldings([
        {
          id: "class-a",
          name: "Asset",
          target: 75,
          holdings: [holding("holding-a", "ASSET", 100)],
        },
        {
          id: "class-b",
          name: "Liability",
          target: 25,
          holdings: [holding("holding-b", "LIABILITY", -100)],
        },
      ]),
      targetMode: "cash",
    };
    const cfg = config({ snapshots: [snapshot([account])] });

    render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={accountDetailConfig(cfg)}
            fxRates={{}}
            privacy={false}
            dirtyMap={{}}
            aggregateCols={{ showCostBasis: false, showValue: false, showPl: false }}
          />
        </tbody>
      </table>
    );

    expect(screen.getByText(/cash-target drift unavailable/i)).toHaveAttribute("role", "status");
  });

  it("keeps exact full-mode holding actions when the parent class is balanced", () => {
    const account = accountWithHoldings([
      {
        id: "class-a",
        name: "Class A",
        target: 100,
        holdings: [holding("holding-a", "OVER", 150), holding("holding-b", "UNDER", 50)],
      },
    ]);
    const cfg = config({ snapshots: [snapshot([account])] });
    const { getByText } = render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={accountDetailConfig(cfg)}
            fxRates={{}}
            privacy={false}
            dirtyMap={{}}
            aggregateCols={{ showCostBasis: false, showValue: false, showPl: false }}
          />
        </tbody>
      </table>
    );

    const overweightCells = within(getByText("OVER").closest("tr")).getAllByRole("cell");
    const underweightCells = within(getByText("UNDER").closest("tr")).getAllByRole("cell");
    expect(overweightCells.at(-1)).toHaveTextContent(/-.*50/);
    expect(underweightCells.at(-1)).toHaveTextContent(/\+.*50/);
  });

  it("withholds holding actions when required FX is unavailable", () => {
    const account = accountWithHoldings([
      {
        id: "class-a",
        name: "Class A",
        target: 100,
        holdings: [
          holding("holding-a", "EUR-HOLDING", 100),
          holding("holding-b", "USD-HOLDING", 100, "USD"),
        ],
      },
    ]);
    const cfg = config({ snapshots: [snapshot([account])] });
    const { getByText } = render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={accountDetailConfig(cfg)}
            fxRates={{}}
            privacy={false}
            dirtyMap={{}}
            aggregateCols={{ showCostBasis: false, showValue: false, showPl: false }}
          />
        </tbody>
      </table>
    );
    for (const ticker of ["EUR-HOLDING", "USD-HOLDING"]) {
      const cells = within(getByText(ticker).closest("tr")).getAllByRole("cell");
      expect(cells.at(-1)).toHaveTextContent("—");
    }
  });

  it("uses server delivery order for equal Net Worth field timestamps", () => {
    const older = mergeBranch("older", {
      deviceId: "same-device",
      version: 7,
      writtenAt: "2026-08-09T10:00:00.000Z",
    });
    const newer = mergeBranch("newer", {
      deviceId: "same-device",
      version: 7,
      writtenAt: "2026-08-09T10:00:00.001Z",
    });

    expect(
      mergeNetWorth(newer.value, older.value, newer.deliveryMeta, older.deliveryMeta).availableTags
    ).toEqual(["newer"]);
    expect(
      mergeNetWorth(older.value, newer.value, older.deliveryMeta, newer.deliveryMeta).availableTags
    ).toEqual(["newer"]);
  });

  it("applies the delivery tie-break through nested fields, maps, weights, and order", () => {
    const older = nestedMergeBranch(
      "older",
      {
        deviceId: "same-device",
        version: 7,
        writtenAt: "2026-08-09T10:00:00.000Z",
      },
      ["holding-a", "holding-b"]
    );
    const newer = nestedMergeBranch(
      "newer",
      {
        deviceId: "same-device",
        version: 7,
        writtenAt: "2026-08-09T10:00:00.001Z",
      },
      ["holding-b", "holding-a"]
    );

    for (const merged of [
      mergeNetWorth(older.value, newer.value, older.deliveryMeta, newer.deliveryMeta),
      mergeNetWorth(newer.value, older.value, newer.deliveryMeta, older.deliveryMeta),
    ]) {
      const account = merged.snapshots[0].accounts[0];
      const assetClass = account.assetClasses[0];
      expect(merged.availableTags).toEqual(["newer"]);
      expect(merged.groupTagWeights).toEqual({ Household: { Owner: 0.6 } });
      expect(merged.snapshots[0].categoryTags).toEqual({ Synthetic: ["newer"] });
      expect(account.name).toBe("newer-account");
      expect(assetClass.name).toBe("newer-class");
      expect(assetClass.holdings.map((row) => row.id)).toEqual(["holding-b", "holding-a"]);
      expect(assetClass.holdings.find((row) => row.id === "holding-a").qty).toBe(1);
      expect(assetClass.holdings.find((row) => row.id === "holding-a").currentValue).toBe(20);
    }
  });

  it("repairs localStorage when an older equal-stamped acknowledgement arrives late", async () => {
    const key = "meridian:networth";
    const older = mergeBranch("older", {
      deviceId: "same-device",
      version: 7,
      writtenAt: "2026-08-09T10:00:00.000Z",
    });
    const newer = mergeBranch("newer", {
      deviceId: "same-device",
      version: 7,
      writtenAt: "2026-08-09T10:00:00.001Z",
    });
    localStorage.setItem(key, JSON.stringify({ ...newer.value, _meta: newer.deliveryMeta }));
    const { result } = renderHook(() => usePersistedState(key, config()));

    act(() => dispatchStorage(key, { ...older.value, _meta: older.deliveryMeta }));

    await waitFor(() => expect(result.current[0].availableTags).toEqual(["newer"]));
    const stored = JSON.parse(localStorage.getItem(key));
    expect(stored.availableTags).toEqual(["newer"]);
    expect(stored._meta).toEqual(newer.deliveryMeta);
  });

  it.each([
    ["canonical tombstone in a sibling class", "canonical", false, "class-b"],
    ["legacy tombstone in a sibling class", "legacy", false, "class-b"],
    ["location-only deletion in a sibling class", "canonical", true, "class-b"],
  ])(
    "rekeys an imported account-wide deleted holding identity: %s",
    async (_label, style, locationOnly, classId) => {
      localStorage.setItem(
        "meridian:networth",
        JSON.stringify(deletedHoldingConfig({ tombstoneStyle: style, locationOnly }))
      );
      const { result } = renderHook(() => useNetWorthConfig());

      act(() =>
        expect(
          result.current.importJSON(JSON.stringify(importedHoldingConfig("holding-1", classId)))
        ).toBe(true)
      );

      await waitFor(() => {
        const imported = result.current.cfg.snapshots[0].accounts[0].assetClasses
          .flatMap((assetClass) => assetClass.holdings)
          .at(0);
        expect(imported.id).not.toBe("holding-1");
        expect(imported.currentValue).toBe(100);
      });
    }
  );

  it("preserves a noncolliding imported holding identity", async () => {
    localStorage.setItem("meridian:networth", JSON.stringify(deletedHoldingConfig()));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() =>
      expect(result.current.importJSON(JSON.stringify(importedHoldingConfig("holding-new")))).toBe(
        true
      )
    );

    await waitFor(() => {
      const imported = result.current.cfg.snapshots[0].accounts[0].assetClasses[1].holdings[0];
      expect(imported.id).toBe("holding-new");
    });
  });

  it("keeps imported old-ID metadata deleted and isolates the new identity from stale fields", async () => {
    localStorage.setItem("meridian:networth", JSON.stringify(deletedHoldingConfig()));
    const imported = importedHoldingConfig();
    imported._mergeMeta = {
      holdingLocations: {
        "snapshot-1": {
          "account-1": {
            "holding-1": { assetClassId: "class-b", timestamp: "nwts:200" },
          },
        },
      },
    };
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => expect(result.current.importJSON(JSON.stringify(imported))).toBe(true));

    let restored;
    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem("meridian:networth"));
      restored = stored.snapshots[0].accounts[0].assetClasses[1].holdings[0];
      expect(restored.id).not.toBe("holding-1");
      expect(
        stored._mergeMeta.holdingLocations["snapshot-1"]["account-1"]["holding-1"].assetClassId
      ).toBeNull();
    });

    const saved = JSON.parse(localStorage.getItem("meridian:networth"));
    const stale = importedHoldingConfig("holding-1", "class-a");
    const staleHoldingPath = entityIdentityPath(
      entityChildSegments(
        entityChildSegments(
          entityChildSegments([["snapshot", "snapshot-1"]], "account", "account-1"),
          "assetClass",
          "class-a"
        ),
        "holding",
        "holding-1"
      )
    );
    stale._mergeMeta = {
      entityFields: { [staleHoldingPath]: { qty: "nwts:300", currentValue: "nwts:300" } },
    };
    stale.snapshots[0].accounts[0].assetClasses[0].holdings[0].qty = 999;
    stale.snapshots[0].accounts[0].assetClasses[0].holdings[0].currentValue = 999;

    for (const merged of [mergeNetWorth(saved, stale), mergeNetWorth(stale, saved)]) {
      const live = merged.snapshots[0].accounts[0].assetClasses.flatMap(
        (assetClass) => assetClass.holdings
      );
      expect(live).toHaveLength(1);
      expect(live[0]).toMatchObject({ id: restored.id, qty: 1, currentValue: 100 });
    }
  });
});
