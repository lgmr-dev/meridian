import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { C } from "../theme";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync.jsx";
import { mergeNetWorth, nextNetWorthMergeTimestamp } from "../features/networth/persistedMerge";
import AccountDetail from "../features/networth/AccountDetail";
import { T } from "../i18n";
import NetWorthSidebar from "../features/networth/NetWorthSidebar";
import { IBKR_MAX_STATEMENT_BYTES, NETWORTH_MAX_JSON_BYTES } from "../features/networth/limits";
import ReturnsBreakdownTable from "../features/networth/ReturnsBreakdownTable";
import VariationChart from "../features/networth/VariationChart";
import {
  copySafeRecord,
  createSafeRecord,
  deleteRecordValue,
  getRecordValue,
  hasRecordValue,
  setRecordValue,
} from "../features/networth/safeRecord";
import {
  migrateNetWorthConfig,
  validateNetWorthPersistedConfig,
} from "../features/networth/useNetWorthConfig";

const TEST_NAMESPACE = `dir:v1:${"a".repeat(64)}`;

async function reloadSavedConfigs(options) {
  const response = await fetch("/api/config/user-configs", options);
  const payload = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status || "error"}`);
  return payload.configs;
}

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

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }) => <div>{children}</div>,
  BarChart: ({ data, children }) => (
    <div data-testid="variation-data" data-values={JSON.stringify(data.map((row) => row.value))}>
      {children}
    </div>
  ),
  Bar: ({ children }) => <div>{children}</div>,
  Cell: ({ fill }) => <span data-testid="variation-cell" data-fill={fill} />,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
  ReferenceLine: () => null,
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
    snapshots: [],
    ...patch,
  };
}

beforeEach(() => {
  installLocalStorage();
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "device-round-six") });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Net Worth round-six canonical boundaries", () => {
  it("rejects unsupported rebalance and target modes at raw hydration", () => {
    const account = { id: "acct-1", assetClasses: [] };
    expect(
      validateNetWorthPersistedConfig(
        config({ snapshots: [snapshot({ accounts: [{ ...account, rebalanceMode: "other" }] })] })
      )
    ).toBe(false);
    expect(
      validateNetWorthPersistedConfig(
        config({ snapshots: [snapshot({ accounts: [{ ...account, targetMode: "other" }] })] })
      )
    ).toBe(false);
    expect(
      validateNetWorthPersistedConfig(
        config({
          snapshots: [
            snapshot({ accounts: [{ ...account, rebalanceMode: "invest", targetMode: "pct" }] }),
          ],
        })
      )
    ).toBe(true);
  });

  it("announces an oversized IBKR statement", () => {
    const account = {
      id: "acct-1",
      name: "Synthetic",
      person: "Alex",
      category: "Broker",
      mode: "holdings",
      baseCurrency: "EUR",
      assetClasses: [],
    };
    const cfg = config({ snapshots: [snapshot({ accounts: [account] })] });
    const view = render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={{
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
            }}
            fxRates={{}}
            privacy={false}
            dirtyMap={{ holdings: {} }}
          />
        </tbody>
      </table>
    );
    const file = new window.File(["small"], "oversized.csv", { type: "text/csv" });
    Object.defineProperty(file, "size", { value: IBKR_MAX_STATEMENT_BYTES + 1 });
    const readText = vi.fn();
    Object.defineProperty(file, "text", { value: readText });
    fireEvent.change(view.container.querySelector('input[accept=".csv,text/csv"]'), {
      target: { files: [file] },
    });

    expect(readText).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(T.netWorth.ibkr.statementTooLarge);
  });

  it("rejects contradictory or future-dated FX provenance", () => {
    const makeQuote = (patch) => ({
      rate: 1.2,
      pair: "EUR/USD",
      targetCurrency: "USD",
      requestedDate: "2026-01-31",
      date: "2026-01-30",
      ...patch,
    });
    expect(
      validateNetWorthPersistedConfig(
        config({
          snapshots: [snapshot({ fxRates: { "EUR/USD": makeQuote({ pair: "EUR/GBP" }) } })],
        })
      )
    ).toBe(false);
    expect(
      validateNetWorthPersistedConfig(
        config({
          snapshots: [snapshot({ fxRates: { "EUR/USD": makeQuote({ date: "2026-02-01" }) } })],
        })
      )
    ).toBe(false);
    expect(
      validateNetWorthPersistedConfig(
        config({ snapshots: [snapshot({ fxRates: { "EUR/USD": makeQuote({}) } })] })
      )
    ).toBe(true);
  });

  it("advances beyond the maximum legacy ISO year without poisoning later writes", () => {
    const legacyMaximum = "9999-12-31T23:59:59.999Z";
    const first = nextNetWorthMergeTimestamp({
      _mergeMeta: { topLevel: { baseCurrency: legacyMaximum } },
    });
    const second = nextNetWorthMergeTimestamp({
      _mergeMeta: { topLevel: { baseCurrency: first } },
    });

    expect(first).toMatch(/^nwts:[1-9]\d*$/);
    expect(BigInt(first.slice(5))).toBeGreaterThan(BigInt(Date.parse(legacyMaximum)) * 1_000_000n);
    expect(BigInt(second.slice(5))).toBeGreaterThan(BigInt(first.slice(5)));
    expect(
      validateNetWorthPersistedConfig(
        config({ _mergeMeta: { topLevel: { baseCurrency: second } } })
      )
    ).toBe(true);
  });

  it("assigns deterministic IDs to every supported legacy collection before merge", () => {
    const legacy = config({
      snapshots: [
        {
          date: "2026-01-31",
          label: "31/01/2026",
          totals: { EUR: 10 },
          cashflows: [{ date: "2026-01-15", amount: 10, currency: "EUR" }],
          accounts: [
            {
              assetClasses: [{ holdings: [{ ticker: "SYN", currency: "EUR" }] }],
            },
          ],
        },
      ],
    });

    const first = migrateNetWorthConfig(legacy);
    const second = migrateNetWorthConfig(legacy);
    const migratedSnapshot = first.snapshots[0];
    const migratedAccount = migratedSnapshot.accounts[0];
    const migratedClass = migratedAccount.assetClasses[0];

    expect(migratedSnapshot.id).toBe("legacy-snapshot:2026-01-31");
    expect(migratedSnapshot.cashflows[0].id).toBe("legacy-cashflow:legacy-snapshot:2026-01-31:0");
    expect(migratedAccount.id).toBe("legacy-account:legacy-snapshot:2026-01-31:0");
    expect(migratedClass.id).toBe(
      "legacy-asset-class:legacy-account:legacy-snapshot:2026-01-31:0:0"
    );
    expect(migratedClass.holdings[0].id).toBe(
      "legacy-holding:legacy-asset-class:legacy-account:legacy-snapshot:2026-01-31:0:0:0"
    );
    expect(second).toEqual(first);
    expect(mergeNetWorth(first, second).snapshots).toHaveLength(1);
  });

  it("fails closed when deterministic legacy identity collides with tombstone history", () => {
    expect(() =>
      migrateNetWorthConfig(
        config({
          snapshots: [
            {
              date: "2026-01-31",
              label: "31/01/2026",
              accounts: [],
              cashflows: [],
            },
          ],
          snapshotTombstones: {
            "legacy-snapshot:2026-01-31": "2026-02-01T00:00:00.000Z",
          },
        })
      )
    ).toThrow("legacy snapshot identity collides");
  });

  it("treats reserved identifiers as ordinary own keys in records and tombstones", () => {
    const record = copySafeRecord(JSON.parse('{"__proto__":1,"constructor":2}'));
    setRecordValue(record, "prototype", 3);
    expect(getRecordValue(record, "__proto__")).toBe(1);
    expect(getRecordValue(record, "constructor")).toBe(2);
    expect(hasRecordValue(record, "prototype")).toBe(true);
    expect(deleteRecordValue(record, "__proto__")).toBe(true);
    expect(hasRecordValue(record, "__proto__")).toBe(false);

    const tombstones = createSafeRecord();
    setRecordValue(tombstones, "__proto__", "nwts:20");
    const merged = mergeNetWorth(
      config({ snapshots: [snapshot({ id: "__proto__" })] }),
      config({ snapshots: [], snapshotTombstones: tombstones })
    );
    expect(merged.snapshots).toEqual([]);
  });
});

function RepairRaceHarness() {
  const { notifyChange, repairConfig, syncReady, syncStatus } = useConfigSync();
  const repaired = config({ marker: "repair-start" });
  const newer = config({ marker: "newer-edit" });
  return (
    <>
      <output data-testid="sync-ready">{String(syncReady)}</output>
      <output data-testid="sync-status">{syncStatus}</output>
      <button type="button" onClick={() => void repairConfig("meridian:networth", repaired)}>
        Repair
      </button>
      <button
        type="button"
        onClick={() => {
          localStorage.setItem("meridian:networth", JSON.stringify(newer));
          notifyChange("meridian:networth", newer);
        }}
      >
        Newer edit
      </button>
    </>
  );
}

describe("Net Worth round-six overlapping operations", () => {
  it("persists and acknowledges a newer queued edit after repair succeeds", async () => {
    let resolveRepair;
    const ordinaryPosts = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) => {
        if (options.method !== "POST") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              namespaceId: TEST_NAMESPACE,
              configs: {},
              issues: {
                "meridian:networth": { code: "config_corrupt", key: "meridian:networth" },
              },
            }),
          };
        }
        const body = JSON.parse(options.body);
        if (!body.repairKeys?.length) {
          ordinaryPosts.push(body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              namespaceId: TEST_NAMESPACE,
              saved: ["meridian:networth"],
              configs: {
                "meridian:networth": {
                  ...body.configs["meridian:networth"],
                  _meta: { deviceId: "device-round-six", version: 3 },
                },
              },
            }),
          };
        }
        return new Promise((resolve) => {
          resolveRepair = resolve;
        });
      })
    );

    render(
      <ConfigSyncProvider>
        <RepairRaceHarness />
      </ConfigSyncProvider>
    );
    await waitFor(() => expect(screen.getByTestId("sync-ready")).toHaveTextContent("true"));

    fireEvent.click(screen.getByRole("button", { name: "Repair" }));
    await waitFor(() => expect(resolveRepair).toBeTypeOf("function"));
    fireEvent.click(screen.getByRole("button", { name: "Newer edit" }));
    await act(async () => {
      resolveRepair({
        ok: true,
        status: 200,
        json: async () => ({
          namespaceId: TEST_NAMESPACE,
          saved: ["meridian:networth"],
          configs: {
            "meridian:networth": {
              ...config({ marker: "repair-start" }),
              _meta: { deviceId: "device-round-six", version: 1 },
            },
          },
        }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(JSON.parse(localStorage.getItem("meridian:networth")).marker).toBe("newer-edit");
    await waitFor(() => expect(ordinaryPosts).toHaveLength(1));
    expect(ordinaryPosts[0].configs["meridian:networth"].marker).toBe("newer-edit");
    await waitFor(() => {
      const rawOutbox = localStorage.getItem("meridian:pendingSync");
      expect(
        rawOutbox == null ||
          !Object.prototype.hasOwnProperty.call(JSON.parse(rawOutbox).configs, "meridian:networth")
      ).toBe(true);
    });
    expect(screen.getByTestId("sync-status")).not.toHaveTextContent("error");
  });

  it("commits only the latest selected replacement file", () => {
    const readers = [];
    class MockFileReader {
      constructor() {
        this.abort = vi.fn();
        readers.push(this);
      }

      readAsText() {}
    }
    vi.stubGlobal("FileReader", MockFileReader);
    const importJSON = vi.fn(() => true);
    const view = render(
      <NetWorthSidebar
        config={{
          cfg: config(),
          reloadSavedConfigs,
          exportJSON: vi.fn(),
          importJSON,
          upd: vi.fn(),
          removeAvailableTag: vi.fn(),
          addAvailableAssetClass: vi.fn(),
          renameAvailableAssetClass: vi.fn(),
          removeAvailableAssetClass: vi.fn(),
          mergeAvailableAssetClasses: vi.fn(),
        }}
      />
    );
    const input = view.container.querySelector('input[type="file"]');
    fireEvent.change(input, { target: { files: [new window.File(["one"], "one.json")] } });
    fireEvent.change(input, { target: { files: [new window.File(["two"], "two.json")] } });

    expect(readers[0].abort).toHaveBeenCalledOnce();
    act(() => readers[1].onload({ target: { result: "two" } }));
    act(() => readers[0].onload({ target: { result: "one" } }));
    expect(importJSON).toHaveBeenCalledOnce();
    expect(importJSON).toHaveBeenCalledWith("two");
  });

  it("rejects an oversized replacement before creating a file reader", () => {
    const readers = [];
    class MockFileReader {
      constructor() {
        readers.push(this);
      }
    }
    vi.stubGlobal("FileReader", MockFileReader);
    const importJSON = vi.fn();
    const view = render(
      <NetWorthSidebar
        config={{
          cfg: config(),
          reloadSavedConfigs,
          exportJSON: vi.fn(),
          importJSON,
          upd: vi.fn(),
          removeAvailableTag: vi.fn(),
          addAvailableAssetClass: vi.fn(),
          renameAvailableAssetClass: vi.fn(),
          removeAvailableAssetClass: vi.fn(),
          mergeAvailableAssetClasses: vi.fn(),
        }}
      />
    );
    const file = new window.File(["small"], "oversized.json");
    Object.defineProperty(file, "size", { value: NETWORTH_MAX_JSON_BYTES + 1 });
    fireEvent.change(view.container.querySelector('input[type="file"]'), {
      target: { files: [file] },
    });

    expect(readers).toHaveLength(0);
    expect(importJSON).not.toHaveBeenCalled();
    expect(screen.getByText(T.netWorth.importTooLarge)).toBeVisible();
  });

  it("does not let an older server reload overwrite a newer file replacement", async () => {
    let resolveReload;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve;
          })
      )
    );
    const readers = [];
    class MockFileReader {
      constructor() {
        this.abort = vi.fn();
        readers.push(this);
      }

      readAsText() {}
    }
    vi.stubGlobal("FileReader", MockFileReader);
    const importJSON = vi.fn(() => true);
    const view = render(
      <NetWorthSidebar
        config={{
          cfg: config(),
          reloadSavedConfigs,
          exportJSON: vi.fn(),
          importJSON,
          upd: vi.fn(),
          removeAvailableTag: vi.fn(),
          addAvailableAssetClass: vi.fn(),
          renameAvailableAssetClass: vi.fn(),
          removeAvailableAssetClass: vi.fn(),
          mergeAvailableAssetClasses: vi.fn(),
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /reload from server/i }));
    await waitFor(() => expect(resolveReload).toBeTypeOf("function"));
    const input = view.container.querySelector('input[type="file"]');
    fireEvent.change(input, { target: { files: [new window.File(["file"], "latest.json")] } });
    act(() => readers[0].onload({ target: { result: "file" } }));
    await act(async () => {
      resolveReload({
        ok: true,
        status: 200,
        json: async () => ({ configs: { "meridian:networth": config({ marker: "server" }) } }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(importJSON).toHaveBeenCalledOnce();
    expect(importJSON).toHaveBeenCalledWith("file");
  });

  it("does not read or apply a replacement file until a dirty draft is explicitly discarded", () => {
    const readers = [];
    class MockFileReader {
      constructor() {
        readers.push(this);
      }
      readAsText = vi.fn();
      abort = vi.fn();
    }
    vi.stubGlobal("FileReader", MockFileReader);
    const importJSON = vi.fn(() => true);
    const exportJSON = vi.fn();
    const resetDraft = vi.fn();
    const view = render(
      <NetWorthSidebar
        config={{
          cfg: config(),
          isDirty: true,
          exportJSON,
          importJSON,
          resetDraft,
          upd: vi.fn(),
          removeAvailableTag: vi.fn(),
          addAvailableAssetClass: vi.fn(),
          renameAvailableAssetClass: vi.fn(),
          removeAvailableAssetClass: vi.fn(),
          mergeAvailableAssetClasses: vi.fn(),
        }}
      />
    );
    const file = new window.File(["replacement"], "replacement.json");
    fireEvent.change(view.container.querySelector('input[type="file"]'), {
      target: { files: [file] },
    });

    expect(readers).toHaveLength(0);
    const replacementAlert = screen.getByRole("alert");
    expect(replacementAlert).toHaveTextContent(/unsaved net worth edits/i);
    fireEvent.click(within(replacementAlert).getByRole("button", { name: /export json/i }));
    expect(exportJSON).toHaveBeenCalledOnce();
    fireEvent.click(
      within(replacementAlert).getByRole("button", { name: /discard and continue/i })
    );
    expect(resetDraft).toHaveBeenCalledOnce();
    expect(readers).toHaveLength(1);
    expect(resetDraft.mock.invocationCallOrder[0]).toBeLessThan(
      readers[0].readAsText.mock.invocationCallOrder[0]
    );
    expect(readers[0].readAsText).toHaveBeenCalledWith(file);
    expect(importJSON).not.toHaveBeenCalled();
  });
});

describe("Net Worth round-six privacy consistency", () => {
  it("neutralizes variation geometry and sign color in privacy mode", () => {
    render(
      <VariationChart
        variations={[
          { label: "A", deltas: { EUR: 10 } },
          { label: "B", deltas: { EUR: -20 } },
        ]}
        currency="EUR"
        privacy
      />
    );

    expect(screen.getByTestId("variation-data")).toHaveAttribute("data-values", "[1,1]");
    for (const cell of screen.getAllByTestId("variation-cell")) {
      expect(cell).toHaveAttribute("data-fill", C.textDim);
    }
  });

  it("uses the same neutral return styling for opposite signs", () => {
    const { container } = render(
      <ReturnsBreakdownTable
        baseCurrency="EUR"
        privacy
        perPeriod={[
          {
            openDate: "2026-01-01",
            closeDate: "2026-01-31",
            openValue: 100,
            closeValue: 110,
            netFlow: 10,
            r: 0.1,
            simpleReturn: 0.1,
          },
          {
            openDate: "2026-02-01",
            closeDate: "2026-02-28",
            openValue: 100,
            closeValue: 90,
            netFlow: -10,
            r: -0.1,
            simpleReturn: -0.1,
          },
        ]}
      />
    );
    const rows = [...container.querySelectorAll("tbody tr")];
    expect(rows[0].children[3]).toHaveStyle({ color: C.textDim });
    expect(rows[1].children[3]).toHaveStyle({ color: C.textDim });
    expect(rows[0].children[4]).toHaveStyle({ color: C.muted });
    expect(rows[1].children[4]).toHaveStyle({ color: C.muted });
  });

  it("neutralizes rebalance action existence and mode controls in privacy", () => {
    const account = {
      id: "acct-1",
      name: "Synthetic",
      person: "Alex",
      category: "Broker",
      baseCurrency: "EUR",
      cashCurrency: "EUR",
      cash: 0,
      cashKnown: true,
      rebalanceMode: "full",
      targetMode: "pct",
      assetClasses: [
        {
          id: "class-a",
          name: "A",
          target: 50,
          holdings: [
            {
              id: "holding-a",
              ticker: "FULL",
              currency: "EUR",
              qty: 1,
              costBasis: 100,
              costBasisKnown: true,
              currentValue: 100,
              target: 100,
            },
          ],
        },
        {
          id: "class-b",
          name: "B",
          target: 50,
          holdings: [
            {
              id: "__proto__",
              ticker: "PROTO",
              currency: "EUR",
              qty: 1,
              costBasis: 0,
              costBasisKnown: true,
              currentValue: 0,
              target: 100,
            },
          ],
        },
        {
          id: "class-c",
          name: "C",
          target: 0,
          holdings: [
            {
              id: "holding-zero",
              ticker: "ZERO",
              currency: "EUR",
              qty: 0,
              costBasis: 0,
              costBasisKnown: true,
              currentValue: 0,
              target: 100,
            },
          ],
        },
      ],
    };
    const cfg = config({ rebalanceThreshold: 0, snapshots: [snapshot({ accounts: [account] })] });
    const updateAccount = vi.fn();
    render(
      <table>
        <tbody>
          <AccountDetail
            account={account}
            snapIdx={0}
            accountIdx={0}
            config={{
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
              updateAccount,
              upd: vi.fn(),
              addAvailableAssetClass: vi.fn(),
              applyIbkrImport: vi.fn(),
            }}
            fxRates={{}}
            privacy
            dirtyMap={{ holdings: {} }}
          />
        </tbody>
      </table>
    );

    const row = screen.getByText("PROTO").closest("tr");
    const actionCell = row.querySelector("td:last-child");
    expect(actionCell).toHaveTextContent("•••");
    expect(actionCell).not.toHaveTextContent("+");
    expect(actionCell).toHaveStyle({ color: C.textDim });

    const zeroActionCell = screen.getByText("ZERO").closest("tr").querySelector("td:last-child");
    expect(zeroActionCell).toHaveTextContent("•••");
    for (const label of screen.getAllByText("action:")) {
      expect(label.nextElementSibling).toHaveTextContent("•••");
    }

    const investButton = screen.getByRole("button", { name: "INVEST ONLY" });
    const fullButton = screen.getByRole("button", { name: "FULL REBALANCE" });
    expect(investButton).toBeDisabled();
    expect(fullButton).toBeDisabled();
    for (const button of investButton.parentElement.nextElementSibling.querySelectorAll("button")) {
      expect(button).toBeDisabled();
    }
    fireEvent.click(investButton);
    fireEvent.click(fullButton);
    expect(updateAccount).not.toHaveBeenCalled();
  });
});
