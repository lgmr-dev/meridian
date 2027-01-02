import { StrictMode, useLayoutEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RemoteChangesBanner from "../components/ui/RemoteChangesBanner.jsx";
import { DEFAULT_NETWORTH_CFG } from "../constants.js";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync.jsx";
import useDenomination from "../hooks/useDenomination";
import usePersistedState from "../hooks/usePersistedState";
import { useNetWorthConfig } from "../features/networth/useNetWorthConfig.js";
import { DEFAULT_BUDGET_CFG } from "../features/budget/useBudgetConfig";
import { PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";

const KEY = "meridian:retirement";
const TEST_NAMESPACE = `dir:v1:${"a".repeat(64)}`;
const BUDGET_IDENTITY = {
  schemaVersion: 1,
  kind: "catalog-preview",
  id: "11111111-1111-4111-8111-111111111111",
  sourceFingerprint: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
};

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

function withMeta(value, version = 1) {
  return {
    ...value,
    _meta: {
      deviceId: "saved-device",
      writtenAt: "2026-07-22T03:00:00.000Z",
      version,
    },
  };
}

function withScalarMeta(value, version = 1) {
  return {
    value,
    _meta: {
      deviceId: "saved-device",
      writtenAt: "2026-07-22T03:00:00.000Z",
      version,
    },
  };
}

function mockConfigFetch(configs) {
  const posts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options = {}) => {
      if (options.method === "POST") {
        posts.push(JSON.parse(options.body));
        return {
          ok: true,
          json: async () => ({
            namespaceId: TEST_NAMESPACE,
            saved: Object.keys(posts.at(-1).configs),
            configs: posts.at(-1).configs,
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          namespaceId: TEST_NAMESPACE,
          configs,
          retiredKeys: ["meridian:budget"],
          ...(configs[PREVIEW_BUDGET_KEY]
            ? {
                budgetPreview: {
                  key: PREVIEW_BUDGET_KEY,
                  status: "ready",
                  datasetId: BUDGET_IDENTITY.id,
                },
              }
            : {}),
        }),
      };
    })
  );
  return posts;
}

function Harness() {
  const [value, setValue] = usePersistedState(KEY, { count: 0 });
  const { syncReady } = useConfigSync();
  return (
    <>
      <div data-testid="sync-ready">{String(syncReady)}</div>
      <button type="button" onClick={() => setValue({ count: value.count + 1 })}>
        Count {value.count}
      </button>
      <RemoteChangesBanner />
    </>
  );
}

function RestartHarness() {
  const { syncReady, dataDirectoryRestartRequired } = useConfigSync();
  return (
    <div>
      Ready {String(syncReady)} Restart {String(dataDirectoryRestartRequired)}
    </div>
  );
}

function SaveRestartHarness() {
  const [value, setValue] = usePersistedState(KEY, { count: 0 });
  const { syncReady, dataDirectoryRestartRequired } = useConfigSync();
  return (
    <>
      <button type="button" disabled={!syncReady} onClick={() => setValue({ count: 8 })}>
        Save {value.count}
      </button>
      <div>Restart {String(dataDirectoryRestartRequired)}</div>
    </>
  );
}

function NullableHarness() {
  const [value, setValue] = usePersistedState(KEY, "saved");
  const { syncReady } = useConfigSync();
  return (
    <button type="button" disabled={!syncReady} onClick={() => setValue(null)}>
      Clear {String(value)}
    </button>
  );
}

function DenominationHarness() {
  const [denomination] = useDenomination();
  const { syncReady } = useConfigSync();
  return <div>{syncReady ? denomination : "loading"}</div>;
}

function BudgetHarness() {
  const [value] = usePersistedState(PREVIEW_BUDGET_KEY, {
    ...DEFAULT_BUDGET_CFG,
    _budgetDataset: BUDGET_IDENTITY,
    years: {},
    yearTombstones: {},
    imports: { appliedHashes: [] },
  });
  const { syncReady } = useConfigSync();
  return (
    <>
      <div data-testid="sync-ready">{String(syncReady)}</div>
      <div>Years {Object.keys(value.years).sort().join(",")}</div>
      <RemoteChangesBanner />
    </>
  );
}

function MountedNetWorthHarness() {
  const { cfg } = useNetWorthConfig();
  return <div>Snapshots {cfg.snapshots.length}</div>;
}

function NetWorthHarness() {
  const { syncReady } = useConfigSync();
  return (
    <>
      <div data-testid="sync-ready">{String(syncReady)}</div>
      {syncReady && <MountedNetWorthHarness />}
    </>
  );
}

function renderStrict() {
  return render(
    <StrictMode>
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    </StrictMode>
  );
}

async function flushBeforeUnload() {
  await act(async () => {
    window.dispatchEvent(new window.Event("beforeunload"));
    await Promise.resolve();
  });
}

describe("config sync under React StrictMode", () => {
  beforeEach(() => {
    installLocalStorage();
    vi.stubGlobal("navigator", {
      locks: { request: async (_name, _options, operation) => operation() },
    });
    vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "local-device") });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("hydrates existing backend data without queueing or posting mounted state", async () => {
    localStorage.setItem("meridian:dataNamespace", TEST_NAMESPACE);
    localStorage.setItem(KEY, JSON.stringify({ count: 3 }));
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });

    renderStrict();

    await waitFor(() => expect(screen.getByRole("button", { name: "Count 7" })).toBeVisible());
    expect(screen.getByTestId("sync-ready")).toHaveTextContent("true");
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);
  });

  it("mounts when the browser denies access to the durable queue key", async () => {
    const originalGetItem = localStorage.getItem;
    localStorage.getItem = (key) => {
      if (key === "meridian:pendingSync") {
        const denied = new Error("denied");
        denied.name = "SecurityError";
        throw denied;
      }
      return originalGetItem(key);
    };
    mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });

    expect(() => renderStrict()).not.toThrow();
    await waitFor(() => expect(screen.getByRole("button", { name: "Count 7" })).toBeVisible());
    expect(screen.getByTestId("sync-ready")).toHaveTextContent("true");
  });

  it("blocks hydration while a selected data directory still requires backend restart", async () => {
    localStorage.setItem("meridian:dataDirectoryRestartPending", "1");
    localStorage.setItem(KEY, JSON.stringify({ count: 3 }));
    const fetchMock = vi.fn(async (url) => {
      expect(String(url)).toContain("/api/config/data-dir");
      return { ok: true, json: async () => ({ restartRequired: true }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ConfigSyncProvider>
        <RestartHarness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Ready false Restart true")).toBeVisible());
    expect(localStorage.getItem(KEY)).toBe(JSON.stringify({ count: 3 }));
    expect(fetchMock).not.toHaveBeenCalledWith("/api/config/user-configs");
  });

  it("adopts the backend restart gate when another client selected the directory", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({ detail: "data_directory_restart_required" }),
      }))
    );

    render(
      <ConfigSyncProvider>
        <RestartHarness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Ready false Restart true")).toBeVisible());
    expect(localStorage.getItem("meridian:dataDirectoryRestartPending")).toBe("1");
  });

  it("stops retrying a save when the backend requires a data-directory restart", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) =>
        options.method === "POST"
          ? {
              ok: false,
              status: 409,
              json: async () => ({ detail: "data_directory_restart_required" }),
            }
          : {
              ok: true,
              status: 200,
              json: async () => ({ namespaceId: TEST_NAMESPACE, configs: { [KEY]: { count: 7 } } }),
            }
      )
    );

    render(
      <ConfigSyncProvider>
        <SaveRestartHarness />
      </ConfigSyncProvider>
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save 7" }));
    await flushBeforeUnload();

    await waitFor(() => expect(screen.getByText("Restart true")).toBeVisible());
    expect(localStorage.getItem("meridian:dataDirectoryRestartPending")).toBe("1");
  });

  it("archives old local authority only after the restarted backend activates the new root", async () => {
    vi.stubGlobal("navigator", {
      locks: { request: async (_name, _options, operation) => operation() },
    });
    localStorage.setItem("meridian:dataDirectoryRestartPending", "1");
    localStorage.setItem(KEY, JSON.stringify({ count: 3 }));
    localStorage.setItem(
      "meridian:pendingSync",
      JSON.stringify({
        schemaVersion: 2,
        configs: { [KEY]: { count: 4 } },
        versions: { [KEY]: 2 },
        trustedKeys: [KEY],
      })
    );
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (String(url).endsWith("/api/config/data-dir")) {
        return { ok: true, json: async () => ({ restartRequired: false }) };
      }
      expect(options.method).toBeUndefined();
      return {
        ok: true,
        json: async () => ({
          namespaceId: TEST_NAMESPACE,
          configs: { [KEY]: withMeta({ count: 9 }, 5) },
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Count 9" })).toBeVisible());
    expect(localStorage.getItem("meridian:dataDirectoryRestartPending")).toBeNull();
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
    expect(JSON.parse(localStorage.getItem(KEY))).toMatchObject({ count: 9 });
    expect(
      JSON.parse(localStorage.getItem(`meridian:dataNamespaceArchive:null:retirement`))
    ).toEqual({ count: 3 });
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(
      0
    );
  });

  it("hydrates the additive scalar denomination config", async () => {
    const posts = mockConfigFetch({
      "meridian:denomination": withScalarMeta("EUR", 5),
    });

    render(
      <StrictMode>
        <ConfigSyncProvider>
          <DenominationHarness />
        </ConfigSyncProvider>
      </StrictMode>
    );

    await waitFor(() => expect(screen.getByText("EUR")).toBeVisible());
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);
  });

  it("requires consent before migrating a legacy local denomination", async () => {
    localStorage.setItem("meridian:denomination", JSON.stringify("EUR"));
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });

    render(
      <StrictMode>
        <ConfigSyncProvider>
          <DenominationHarness />
          <RemoteChangesBanner />
        </ConfigSyncProvider>
      </StrictMode>
    );

    await waitFor(() => expect(screen.getByText("EUR")).toBeVisible());
    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(posts).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "KEEP LOCAL" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs).toEqual({ "meridian:denomination": "EUR" });
  });

  it("does not persist a completed Net Worth mount migration that returns previous state", async () => {
    const key = "meridian:networth";
    const saved = withMeta(
      {
        ...DEFAULT_NETWORTH_CFG,
        snapshotTombstones: {},
        _mergeMeta: {
          topLevel: {},
          snapshots: {},
          snapshotFields: {},
          groupTagWeights: {},
        },
      },
      5
    );
    const posts = mockConfigFetch({ [key]: saved });

    render(
      <StrictMode>
        <ConfigSyncProvider>
          <NetWorthHarness />
        </ConfigSyncProvider>
      </StrictMode>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 0")).toBeVisible());
    await flushBeforeUnload();

    expect(posts).toHaveLength(0);
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
    expect(JSON.parse(localStorage.getItem("meridian:versions"))[key]).toBe(5);
  });

  it("persists one genuine local edit exactly once", async () => {
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });
    renderStrict();
    await waitFor(() => expect(screen.getByRole("button", { name: "Count 7" })).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: "Count 7" }));
    await flushBeforeUnload();

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs).toEqual({ [KEY]: { count: 8 } });
  });

  it("persists a genuine transition to null", async () => {
    const posts = mockConfigFetch({
      [KEY]: {
        value: "saved",
        _meta: {
          deviceId: "saved-device",
          writtenAt: "2026-07-22T03:00:00.000Z",
          version: 5,
        },
      },
    });
    render(
      <StrictMode>
        <ConfigSyncProvider>
          <NullableHarness />
        </ConfigSyncProvider>
      </StrictMode>
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Clear saved" })).toBeEnabled());

    fireEvent.click(screen.getByRole("button", { name: "Clear saved" }));
    await flushBeforeUnload();

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs).toEqual({ [KEY]: null });
  });

  it("does not echo a remote storage update", async () => {
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });
    renderStrict();
    await waitFor(() => expect(screen.getByRole("button", { name: "Count 7" })).toBeVisible());

    const remote = withMeta({ count: 9 }, 6);
    localStorage.setItem(KEY, JSON.stringify(remote));
    const persistSpy = vi.spyOn(localStorage, "setItem");
    act(() => {
      window.dispatchEvent(
        new window.StorageEvent("storage", { key: KEY, newValue: JSON.stringify(remote) })
      );
    });

    await waitFor(() => expect(screen.getByRole("button", { name: "Count 9" })).toBeVisible());
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);
    expect(persistSpy).not.toHaveBeenCalledWith(KEY, expect.any(String));
  });

  it("does not echo a remote value that a newer remote update replaces before its effect", async () => {
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });
    const newest = JSON.stringify(withMeta({ count: 9 }, 6));
    function SupersededRemoteHarness() {
      const [value] = usePersistedState(KEY, { count: 0 });
      useLayoutEffect(() => {
        if (value.count !== 7) return;
        localStorage.setItem(KEY, newest);
        window.dispatchEvent(new window.StorageEvent("storage", { key: KEY, newValue: newest }));
      }, [value]);
      return <div>Count {value.count}</div>;
    }

    render(
      <StrictMode>
        <ConfigSyncProvider>
          <SupersededRemoteHarness />
        </ConfigSyncProvider>
      </StrictMode>
    );

    await waitFor(() => expect(screen.getByText("Count 9")).toBeVisible());
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);
    expect(localStorage.getItem(KEY)).toBe(newest);
  });

  it("clears a latched hydration issue when an equal valid remote value arrives", async () => {
    localStorage.setItem(KEY, "{not-json");
    const { result } = renderHook(() => usePersistedState(KEY, { count: 0 }));
    expect(result.current[0]).toEqual({ count: 0 });
    expect(result.current[2].persistenceIssue).toBe("hydrate");

    act(() => {
      window.dispatchEvent(
        new window.StorageEvent("storage", {
          key: KEY,
          newValue: JSON.stringify({ count: 0 }),
        })
      );
    });

    await waitFor(() => expect(result.current[2].persistenceIssue).toBeNull());
    expect(result.current[0]).toEqual({ count: 0 });
  });

  it("migrates a local cached config only after explicit consent", async () => {
    localStorage.setItem(KEY, JSON.stringify({ count: 4 }));
    const posts = mockConfigFetch({});

    renderStrict();

    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(posts).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "KEEP LOCAL" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs).toEqual({ [KEY]: { count: 4 } });
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
  });

  it.each([
    ["malformed JSON", "{not-json"],
    ["invalid outer shape", JSON.stringify([])],
    [
      "partial current envelope",
      JSON.stringify({
        schemaVersion: 2,
        configs: { [KEY]: { count: 3 } },
        versions: {},
        trustedKeys: [KEY],
      }),
    ],
  ])("blocks hydration for a %s save queue until saved data is chosen", async (_label, raw) => {
    localStorage.setItem(KEY, JSON.stringify({ count: 3 }));
    localStorage.setItem("meridian:pendingSync", raw);
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });

    renderStrict();

    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(screen.getByRole("alert")).toHaveTextContent(/local save queue is damaged/i);
    expect(screen.getByRole("button", { name: "Count 3" })).toBeVisible();
    expect(localStorage.getItem("meridian:pendingSync")).toBe(raw);
    fireEvent.click(screen.getByRole("button", { name: "Count 3" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Count 4" })).toBeVisible());
    expect(localStorage.getItem("meridian:pendingSync")).toBe(raw);
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "USE SAVED DATA" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Count 7" })).toBeVisible());
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);
  });

  it("rebuilds a corrupt save queue from local state only after KEEP LOCAL", async () => {
    const raw = "{not-json";
    localStorage.setItem(KEY, JSON.stringify({ count: 3 }));
    localStorage.setItem("meridian:pendingSync", raw);
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });

    renderStrict();

    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    expect(localStorage.getItem("meridian:pendingSync")).toBe(raw);

    fireEvent.click(screen.getByRole("button", { name: "KEEP LOCAL" }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs).toEqual({ [KEY]: { count: 3 } });
    expect(posts[0].versions[KEY]).toBe(6);
    await waitFor(() => expect(localStorage.getItem("meridian:pendingSync")).toBeNull());
    expect(screen.getByRole("button", { name: "Count 3" })).toBeVisible();
  });

  it("drops a legacy queued value already present in saved data", async () => {
    localStorage.setItem(KEY, JSON.stringify({ count: 7 }));
    localStorage.setItem(
      "meridian:pendingSync",
      JSON.stringify({ configs: { [KEY]: { count: 7 } }, versions: { [KEY]: 1 } })
    );
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });

    renderStrict();

    await waitFor(() => expect(screen.getByTestId("sync-ready")).toHaveTextContent("true"));
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);
  });

  it("retries a trusted durable edit after validating it against newer saved metadata", async () => {
    localStorage.setItem("meridian:dataNamespace", TEST_NAMESPACE);
    localStorage.setItem(KEY, JSON.stringify({ count: 8 }));
    localStorage.setItem(
      "meridian:pendingSync",
      JSON.stringify({
        schemaVersion: 3,
        namespaceId: TEST_NAMESPACE,
        configs: { [KEY]: { count: 8 } },
        versions: { [KEY]: 6 },
        trustedKeys: [KEY],
      })
    );
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 7) });

    renderStrict();

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs).toEqual({ [KEY]: { count: 8 } });
    expect(posts[0].versions[KEY]).toBe(8);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("blocks a differing legacy queue until the user keeps the local copy", async () => {
    localStorage.setItem(KEY, JSON.stringify({ count: 3 }));
    localStorage.setItem(
      "meridian:pendingSync",
      JSON.stringify({ configs: { [KEY]: { count: 3 } }, versions: { [KEY]: 1 } })
    );
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });

    renderStrict();

    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "KEEP LOCAL" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs).toEqual({ [KEY]: { count: 3 } });
    expect(posts[0].versions[KEY]).toBe(6);
  });

  it("can discard a differing legacy queue and load the saved copy without posting", async () => {
    localStorage.setItem(KEY, JSON.stringify({ count: 3 }));
    localStorage.setItem(
      "meridian:pendingSync",
      JSON.stringify({ configs: { [KEY]: { count: 3 } }, versions: { [KEY]: 1 } })
    );
    const posts = mockConfigFetch({ [KEY]: withMeta({ count: 7 }, 5) });

    renderStrict();
    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: "USE SAVED DATA" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Count 7" })).toBeVisible());
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
    await flushBeforeUnload();
    expect(posts).toHaveLength(0);
  });

  it("replaces rather than merges a specialized config when saved data is chosen", async () => {
    const budgetKey = PREVIEW_BUDGET_KEY;
    const local = {
      ...DEFAULT_BUDGET_CFG,
      _budgetDataset: BUDGET_IDENTITY,
      years: { 2025: { type: "dynamic", groups: [], months: {} } },
      yearTombstones: {},
      imports: { appliedHashes: [] },
    };
    const saved = withMeta(
      {
        ...DEFAULT_BUDGET_CFG,
        _budgetDataset: BUDGET_IDENTITY,
        years: { 2026: { type: "dynamic", groups: [], months: {} } },
        yearTombstones: {},
        imports: { appliedHashes: [] },
      },
      5
    );
    localStorage.setItem(budgetKey, JSON.stringify(local));
    localStorage.setItem(
      "meridian:pendingSync",
      JSON.stringify({ configs: { [budgetKey]: local }, versions: { [budgetKey]: 1 } })
    );
    const posts = mockConfigFetch({ [budgetKey]: saved });

    render(
      <StrictMode>
        <ConfigSyncProvider>
          <BudgetHarness />
        </ConfigSyncProvider>
      </StrictMode>
    );
    await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: "USE SAVED DATA" }));

    await waitFor(() => expect(screen.getByText("Years 2026")).toBeVisible());
    expect(screen.queryByText(/2025/)).not.toBeInTheDocument();
    expect(posts).toHaveLength(0);
  });
});
