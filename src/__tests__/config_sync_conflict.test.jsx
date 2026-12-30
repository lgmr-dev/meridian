import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RemoteChangesBanner from "../components/ui/RemoteChangesBanner.jsx";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync.jsx";
import usePersistedState from "../hooks/usePersistedState";
import { applyLang } from "../i18n";

const TEST_NAMESPACE = `dir:v1:${"a".repeat(64)}`;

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

function installCrypto(deviceId = "dev-local") {
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => deviceId) });
}

function mockConfigFetch(configs = {}) {
  const posts = [];
  const fetchMock = vi.fn(async (_url, options = {}) => {
    if (options.method === "POST") {
      posts.push(JSON.parse(options.body));
      return {
        ok: true,
        json: async () => ({
          namespaceId: TEST_NAMESPACE,
          saved: Object.keys(posts.at(-1).configs || {}),
          configs: posts.at(-1).configs || {},
        }),
      };
    }
    return { ok: true, json: async () => ({ namespaceId: TEST_NAMESPACE, configs }) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, posts };
}

function SyncProbe() {
  const {
    syncReady,
    syncStatus,
    syncError,
    hasRemoteChanges,
    configIssues,
    pendingConflictKeys,
    retryHydration,
  } = useConfigSync();
  return (
    <>
      <div data-testid="sync-ready">{String(syncReady)}</div>
      <div data-testid="sync-status">{syncStatus}</div>
      <div data-testid="sync-error">{syncError || ""}</div>
      <div data-testid="remote-changes">{String(hasRemoteChanges)}</div>
      <div data-testid="networth-issue">{configIssues["meridian:networth"] || ""}</div>
      <div data-testid="budget-issue">{configIssues["meridian:realestate"] || ""}</div>
      <div data-testid="conflict-keys">{pendingConflictKeys.join(",")}</div>
      <button type="button" onClick={retryHydration}>
        Retry hydration
      </button>
    </>
  );
}

function KeyScopedWriteHarness() {
  const { notifyChange } = useConfigSync();
  return (
    <>
      <button
        type="button"
        onClick={() => notifyChange("meridian:networth", { snapshots: [], marker: "healthy-edit" })}
      >
        Edit Net Worth
      </button>
      <button
        type="button"
        onClick={() => notifyChange("meridian:realestate", { marker: "blocked-edit" })}
      >
        Edit secondary config
      </button>
    </>
  );
}

function PersistHarness() {
  const [value, setValue] = usePersistedState("meridian:retirement", { count: 0 });
  return (
    <button type="button" onClick={() => setValue({ count: value.count + 1 })}>
      Count {value.count}
    </button>
  );
}

function CorruptConfigProbe() {
  const { corruptConfigKeys, notifyChange, resetCorruptConfig, syncError } = useConfigSync();
  return (
    <>
      <div data-testid="corrupt-keys">{corruptConfigKeys.join(",")}</div>
      <div data-testid="corrupt-error">{syncError || ""}</div>
      <button type="button" onClick={() => notifyChange("meridian:realestate", { years: [] })}>
        Queue secondary config
      </button>
      <button type="button" onClick={() => resetCorruptConfig("meridian:realestate")}>
        Reset Budget
      </button>
    </>
  );
}

function PartialAckProbe() {
  const { notifyChange } = useConfigSync();
  return (
    <button
      type="button"
      onClick={() => {
        notifyChange("meridian:realestate", { schemaVersion: 999 });
        notifyChange("meridian:retirement", { count: 1 });
      }}
    >
      Queue mixed batch
    </button>
  );
}

describe("ConfigSyncProvider multi-device metadata", () => {
  beforeEach(() => {
    installLocalStorage();
    installCrypto();
    vi.stubGlobal("navigator", {
      locks: { request: async (_name, _options, operation) => operation() },
    });
    applyLang("en");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("generates a stable deviceId and persists it across remounts", async () => {
    const { fetchMock } = mockConfigFetch({});

    const first = render(
      <ConfigSyncProvider>
        <SyncProbe />
      </ConfigSyncProvider>
    );
    await waitFor(() => expect(screen.getByTestId("sync-ready")).toHaveTextContent("true"));
    expect(localStorage.getItem("meridian:deviceId")).toBe("dev-local");
    first.unmount();

    render(
      <ConfigSyncProvider>
        <SyncProbe />
      </ConfigSyncProvider>
    );
    await waitFor(() => expect(screen.getByTestId("sync-ready")).toHaveTextContent("true"));
    expect(localStorage.getItem("meridian:deviceId")).toBe("dev-local");
    expect(fetchMock).toHaveBeenCalled();
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it("surfaces a backend load failure without treating saved data as absent", async () => {
    localStorage.setItem("meridian:retirement", JSON.stringify({ count: 7 }));
    const fetchMock = vi.fn(async () => ({ ok: false, status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ConfigSyncProvider>
        <SyncProbe />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByTestId("sync-ready")).toHaveTextContent("true"));
    expect(screen.getByTestId("sync-status")).toHaveTextContent("error");
    expect(screen.getByTestId("sync-error")).toHaveTextContent(
      "saved configuration could not be loaded"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
  });

  it("fails closed and retries when saved secondary config hydration cannot reach local storage", async () => {
    localStorage.setItem("meridian:dataNamespace", TEST_NAMESPACE);
    const savedBudget = {
      schemaVersion: 2,
      baseCurrency: "USD",
      years: {},
      _meta: { deviceId: "saved-device", writtenAt: "2026-08-08T10:00:00.000Z", version: 2 },
    };
    const localBudget = { schemaVersion: 2, baseCurrency: "EUR", years: {} };
    localStorage.setItem("meridian:realestate", JSON.stringify(localBudget));
    mockConfigFetch({ "meridian:realestate": savedBudget });
    const originalSetItem = localStorage.setItem;
    let failBudgetWrite = true;
    localStorage.setItem = (key, value) => {
      if (failBudgetWrite && key === "meridian:realestate") {
        throw new globalThis.DOMException("synthetic quota failure", "QuotaExceededError");
      }
      return originalSetItem(key, value);
    };

    render(
      <ConfigSyncProvider>
        <SyncProbe />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByTestId("sync-status")).toHaveTextContent("error"));
    expect(screen.getByTestId("sync-ready")).toHaveTextContent("false");
    expect(screen.getByTestId("sync-error")).not.toHaveTextContent("");
    expect(JSON.parse(localStorage.getItem("meridian:realestate"))).toEqual(localBudget);

    failBudgetWrite = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry hydration" }));
    await waitFor(() => expect(screen.getByTestId("sync-ready")).toHaveTextContent("true"));
    expect(JSON.parse(localStorage.getItem("meridian:realestate"))).toMatchObject({
      baseCurrency: "USD",
    });
  });

  it("includes deviceId and versions in POST bodies", async () => {
    const { posts } = mockConfigFetch({});

    render(
      <ConfigSyncProvider>
        <SyncProbe />
        <PersistHarness />
      </ConfigSyncProvider>
    );
    await waitFor(() => expect(screen.getByTestId("sync-ready")).toHaveTextContent("true"));

    fireEvent.click(screen.getByRole("button", { name: "Count 0" }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("meridian:retirement"))).toEqual({ count: 1 })
    );

    await act(async () => {
      window.dispatchEvent(new window.Event("beforeunload"));
    });

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].deviceId).toBe("dev-local");
    expect(posts[0].configs["meridian:retirement"]).toEqual({ count: 1 });
    expect(posts[0].versions["meridian:retirement"]).toBe(1);
  });

  it("replaces local state with the exact value committed by the backend", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) => {
        if (options.method !== "POST") {
          return {
            ok: true,
            json: async () => ({ namespaceId: TEST_NAMESPACE, configs: {} }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            namespaceId: TEST_NAMESPACE,
            saved: ["meridian:retirement"],
            configs: {
              "meridian:retirement": {
                count: 7,
                _meta: { deviceId: "dev-remote", version: 4 },
              },
            },
          }),
        };
      })
    );

    render(
      <ConfigSyncProvider>
        <SyncProbe />
        <PersistHarness />
      </ConfigSyncProvider>
    );
    await waitFor(() => expect(screen.getByTestId("sync-ready")).toHaveTextContent("true"));
    fireEvent.click(screen.getByRole("button", { name: "Count 0" }));
    await act(async () => {
      window.dispatchEvent(new window.Event("beforeunload"));
    });

    await waitFor(() => expect(screen.getByRole("button", { name: "Count 7" })).toBeVisible());
    expect(JSON.parse(localStorage.getItem("meridian:retirement")).count).toBe(7);
  });

  it("surfaces corrupt saved Net Worth data and blocks automatic writes", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (_url, options = {}) => {
      if (options.method === "POST") throw new Error("unexpected write");
      return {
        ok: false,
        status: 409,
        json: async () => ({
          detail: { code: "config_corrupt", key: "meridian:networth" },
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ConfigSyncProvider>
        <SyncProbe />
        <PersistHarness />
      </ConfigSyncProvider>
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("sync-ready")).toHaveTextContent("true");
    expect(screen.getByTestId("sync-status")).toHaveTextContent("error");
    expect(screen.getByTestId("networth-issue")).toHaveTextContent("corrupt");

    fireEvent.click(screen.getByRole("button", { name: "Count 0" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("isolates corrupt keys while acknowledging a healthy Net Worth write", async () => {
    vi.useFakeTimers();
    const posts = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) => {
        if (options.method === "POST") {
          const body = JSON.parse(options.body);
          posts.push(body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              namespaceId: TEST_NAMESPACE,
              saved: Object.keys(body.configs),
              configs: body.configs,
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            namespaceId: TEST_NAMESPACE,
            configs: {
              "meridian:networth": {
                snapshots: [],
                _meta: { deviceId: "dev-remote", version: 1 },
              },
            },
            issues: {
              "meridian:realestate": { code: "config_corrupt", key: "meridian:realestate" },
              "meridian:tax": { code: "config_corrupt", key: "meridian:tax" },
            },
          }),
        };
      })
    );

    render(
      <ConfigSyncProvider>
        <SyncProbe />
        <KeyScopedWriteHarness />
      </ConfigSyncProvider>
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("sync-ready")).toHaveTextContent("true");
    expect(screen.getByTestId("budget-issue")).toHaveTextContent("corrupt");

    fireEvent.click(screen.getByRole("button", { name: "Edit Net Worth" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit secondary config" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(posts).toHaveLength(1);
    expect(Object.keys(posts[0].configs)).toEqual(["meridian:networth"]);
    expect(posts[0].configs["meridian:networth"].marker).toBe("healthy-edit");
    expect(JSON.parse(localStorage.getItem("meridian:pendingSync")).configs).toEqual({
      "meridian:realestate": { marker: "blocked-edit" },
    });
  });

  it("isolates a conflicting key while acknowledging a healthy Net Worth write", async () => {
    vi.useFakeTimers();
    localStorage.setItem(
      "meridian:pendingSync",
      JSON.stringify({
        schemaVersion: 2,
        configs: { "meridian:realestate": { marker: "local-budget" } },
        versions: { "meridian:realestate": 1 },
        trustedKeys: [],
      })
    );
    const posts = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) => {
        if (options.method === "POST") {
          const body = JSON.parse(options.body);
          posts.push(body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              namespaceId: TEST_NAMESPACE,
              saved: Object.keys(body.configs),
              configs: body.configs,
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            namespaceId: TEST_NAMESPACE,
            configs: {
              "meridian:realestate": {
                marker: "remote-budget",
                _meta: { deviceId: "dev-remote", version: 2 },
              },
              "meridian:networth": {
                snapshots: [],
                _meta: { deviceId: "dev-remote", version: 1 },
              },
            },
            issues: {},
          }),
        };
      })
    );

    render(
      <ConfigSyncProvider>
        <SyncProbe />
        <KeyScopedWriteHarness />
      </ConfigSyncProvider>
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("conflict-keys")).toHaveTextContent("meridian:realestate");

    fireEvent.click(screen.getByRole("button", { name: "Edit Net Worth" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(posts).toHaveLength(1);
    expect(Object.keys(posts[0].configs)).toEqual(["meridian:networth"]);
    expect(JSON.parse(localStorage.getItem("meridian:pendingSync")).configs).toEqual({
      "meridian:realestate": { marker: "local-budget" },
    });
    expect(screen.getByTestId("sync-status")).toHaveTextContent("conflict");
  });

  it("retains a failed save in a durable outbox and retries the identical version", async () => {
    vi.useFakeTimers();
    const posts = [];
    let postAttempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) => {
        if (options.method !== "POST") {
          return {
            ok: true,
            json: async () => ({ namespaceId: TEST_NAMESPACE, configs: {} }),
          };
        }
        posts.push(JSON.parse(options.body));
        postAttempt += 1;
        if (postAttempt === 1) return { ok: false, status: 503, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            namespaceId: TEST_NAMESPACE,
            saved: Object.keys(posts.at(-1).configs),
            configs: posts.at(-1).configs,
          }),
        };
      })
    );

    render(
      <ConfigSyncProvider>
        <SyncProbe />
        <PersistHarness />
      </ConfigSyncProvider>
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId("sync-ready")).toHaveTextContent("true");

    fireEvent.click(screen.getByRole("button", { name: "Count 0" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(posts).toHaveLength(1);
    expect(screen.getByTestId("sync-status")).toHaveTextContent("error");
    expect(screen.getByTestId("sync-error")).toHaveTextContent("HTTP 503");
    expect(JSON.parse(localStorage.getItem("meridian:pendingSync")).configs).toEqual({
      "meridian:retirement": { count: 1 },
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
    expect(screen.getByTestId("sync-status")).toHaveTextContent("saved");
    expect(localStorage.getItem("meridian:pendingSync")).toBeNull();
  });

  it("drains acknowledged keys while retaining only a per-key rejected secondary write", async () => {
    vi.useFakeTimers();
    const posts = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) => {
        if (options.method !== "POST") {
          return {
            ok: true,
            json: async () => ({ namespaceId: TEST_NAMESPACE, configs: {}, errors: {} }),
          };
        }
        const body = JSON.parse(options.body);
        posts.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            namespaceId: TEST_NAMESPACE,
            configs: body.configs["meridian:retirement"]
              ? { "meridian:retirement": body.configs["meridian:retirement"] }
              : {},
            saved: body.configs["meridian:retirement"] ? ["meridian:retirement"] : [],
            errors: body.configs["meridian:realestate"]
              ? { "meridian:realestate": { code: "config_invalid" } }
              : {},
          }),
        };
      })
    );

    render(
      <ConfigSyncProvider>
        <SyncProbe />
        <PartialAckProbe />
      </ConfigSyncProvider>
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: "Queue mixed batch" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(posts[0].configs).toEqual({
      "meridian:realestate": { schemaVersion: 999 },
      "meridian:retirement": { count: 1 },
    });
    expect(JSON.parse(localStorage.getItem("meridian:pendingSync")).configs).toEqual({
      "meridian:realestate": { schemaVersion: 999 },
    });
    expect(screen.getByTestId("sync-status")).toHaveTextContent("error");
    expect(screen.getByTestId("sync-error")).toHaveTextContent(
      "meridian:realestate: config_invalid"
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(posts[1].configs).toEqual({ "meridian:realestate": { schemaVersion: 999 } });
  });

  it("blocks corruption reported in a partial acknowledgement while draining healthy keys", async () => {
    vi.useFakeTimers();
    const posts = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) => {
        if (options.method !== "POST") {
          return {
            ok: true,
            json: async () => ({ namespaceId: TEST_NAMESPACE, configs: {}, errors: {} }),
          };
        }
        const body = JSON.parse(options.body);
        posts.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            namespaceId: TEST_NAMESPACE,
            configs: body.configs["meridian:retirement"]
              ? { "meridian:retirement": body.configs["meridian:retirement"] }
              : {},
            saved: body.configs["meridian:retirement"] ? ["meridian:retirement"] : [],
            errors: body.configs["meridian:realestate"]
              ? { "meridian:realestate": { code: "saved_config_unreadable" } }
              : {},
          }),
        };
      })
    );

    render(
      <ConfigSyncProvider>
        <SyncProbe />
        <PartialAckProbe />
        <CorruptConfigProbe />
      </ConfigSyncProvider>
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: "Queue mixed batch" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(posts[0].configs).toEqual({
      "meridian:realestate": { schemaVersion: 999 },
      "meridian:retirement": { count: 1 },
    });
    expect(JSON.parse(localStorage.getItem("meridian:pendingSync")).configs).toEqual({
      "meridian:realestate": { schemaVersion: 999 },
    });
    expect(screen.getByTestId("sync-status")).toHaveTextContent("error");
    expect(screen.getByTestId("sync-error")).toHaveTextContent(
      "meridian:realestate: saved_config_unreadable"
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(posts).toHaveLength(1);
    expect(screen.getByTestId("corrupt-keys")).toHaveTextContent("meridian:realestate");
  });

  it("detects a remote write that is newer only below millisecond precision", async () => {
    localStorage.setItem("meridian:deviceId", "dev-local");
    localStorage.setItem("meridian:lastSyncAt", "2026-05-17T09:00:00.123400Z");
    mockConfigFetch({
      "meridian:retirement": {
        count: 2,
        _meta: { deviceId: "dev-remote", writtenAt: "2026-05-17T09:00:00.123499Z", version: 5 },
      },
    });

    render(
      <ConfigSyncProvider>
        <SyncProbe />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByTestId("remote-changes")).toHaveTextContent("true"));
  });

  it("clicking Dismiss hides RemoteChangesBanner", async () => {
    localStorage.setItem("meridian:deviceId", "dev-local");
    localStorage.setItem("meridian:lastSyncAt", "2026-05-17T08:00:00.000Z");
    mockConfigFetch({
      "meridian:retirement": {
        count: 2,
        _meta: { deviceId: "dev-remote", writtenAt: "2026-05-17T09:00:00.000Z", version: 5 },
      },
    });

    render(
      <ConfigSyncProvider>
        <RemoteChangesBanner />
      </ConfigSyncProvider>
    );

    await waitFor(() =>
      expect(screen.getByText("Newer changes from another device")).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(screen.queryByText("Newer changes from another device")).not.toBeInTheDocument()
    );
  });

  it("requires explicit discard before a remote-change reload can drop a dirty draft", async () => {
    localStorage.setItem("meridian:deviceId", "dev-local");
    localStorage.setItem("meridian:lastSyncAt", "2026-05-17T08:00:00.000Z");
    mockConfigFetch({
      "meridian:retirement": {
        count: 2,
        _meta: { deviceId: "dev-remote", writtenAt: "2026-05-17T09:00:00.000Z", version: 5 },
      },
    });
    const explicitUnloadWasPrevented = [];
    const reloadPage = vi.fn(() => {
      const unload = new window.Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      explicitUnloadWasPrevented.push(unload.defaultPrevented);
    });

    render(
      <ConfigSyncProvider>
        <RemoteChangesBanner hasUnsavedChanges onReload={reloadPage} />
      </ConfigSyncProvider>
    );

    await screen.findByText("Newer changes from another device");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    expect(reloadPage).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Reloading will discard unsaved changes.");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    expect(reloadPage).not.toHaveBeenCalled();
    expect(screen.getByText("Newer changes from another device")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Reload" })).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    expect(reloadPage).not.toHaveBeenCalled();
    expect(screen.getByText("Newer changes from another device")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard and reload" }));
    expect(reloadPage).toHaveBeenCalledTimes(1);
    expect(explicitUnloadWasPrevented).toEqual([false]);
  });

  it("retains immediate remote-change reload when no draft is dirty", async () => {
    localStorage.setItem("meridian:deviceId", "dev-local");
    localStorage.setItem("meridian:lastSyncAt", "2026-05-17T08:00:00.000Z");
    mockConfigFetch({
      "meridian:retirement": {
        count: 2,
        _meta: { deviceId: "dev-remote", writtenAt: "2026-05-17T09:00:00.000Z", version: 5 },
      },
    });
    const reloadPage = vi.fn();

    render(
      <ConfigSyncProvider>
        <RemoteChangesBanner onReload={reloadPage} />
      </ConfigSyncProvider>
    );

    await screen.findByText("Newer changes from another device");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));

    expect(reloadPage).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Reloading will discard unsaved changes.")).not.toBeInTheDocument();
  });

  it("prevents native unload only while a registered draft is dirty", async () => {
    mockConfigFetch({});
    const view = render(
      <ConfigSyncProvider>
        <RemoteChangesBanner hasUnsavedChanges />
      </ConfigSyncProvider>
    );
    await waitFor(() => expect(fetch).toHaveBeenCalled());

    const dirtyUnload = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    view.rerender(
      <ConfigSyncProvider>
        <RemoteChangesBanner hasUnsavedChanges={false} />
      </ConfigSyncProvider>
    );
    const cleanUnload = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  it("does NOT flag remote changes on a fresh first-mount (no LAST_SYNC yet)", async () => {
    localStorage.setItem("meridian:deviceId", "dev-local");
    mockConfigFetch({
      "meridian:retirement": {
        count: 2,
        _meta: { deviceId: "dev-remote", writtenAt: "2026-05-17T09:00:00.000Z", version: 5 },
      },
    });

    render(
      <ConfigSyncProvider>
        <SyncProbe />
      </ConfigSyncProvider>
    );

    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("meridian:versions"))).toEqual({
        "meridian:retirement": 5,
      })
    );
    expect(screen.getByTestId("remote-changes")).toHaveTextContent("false");
    expect(localStorage.getItem("meridian:lastSyncAt")).not.toBeNull();
  });
});
