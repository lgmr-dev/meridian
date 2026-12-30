import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync";
import { DEFAULT_BUDGET_CFG } from "../features/budget/useBudgetConfig";
import {
  CURRENT_BUDGET_KEY as CURRENT,
  PREVIEW_BUDGET_KEY as BUDGET,
} from "../features/budget/datasetIdentity";

const namespaceId = `dir:v1:${"a".repeat(64)}`;
const otherNamespace = `dir:v1:${"b".repeat(64)}`;
const QUEUE = "meridian:pendingSync";
const VERSIONS = "meridian:versions";
const archiveKey = (namespace = namespaceId) => `meridian:retiredBudgetRecovery:${namespace}`;
const archive = (namespace) => JSON.parse(localStorage.getItem(archiveKey(namespace)) || "null");
const outbox = () => JSON.parse(localStorage.getItem(QUEUE) || "null");
const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
const budget = () => ({
  ...globalThis.structuredClone(DEFAULT_BUDGET_CFG),
  _budgetDataset: {
    schemaVersion: 1,
    kind: "catalog-preview",
    id: "11111111-1111-4111-8111-111111111111",
    sourceFingerprint: "c".repeat(64),
    createdAt: "2026-01-01T00:00:00.000Z",
  },
});
const envelope = (configs, namespace = namespaceId) =>
  JSON.stringify({
    schemaVersion: 3,
    namespaceId: namespace,
    configs,
    versions: Object.fromEntries(Object.keys(configs).map((key) => [key, 7])),
    trustedKeys: Object.keys(configs),
  });
let payload;
let posts;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("meridian:dataNamespace", namespaceId);
  vi.stubGlobal("navigator", {
    locks: { request: async (_name, _options, operation) => operation() },
  });
  payload = {
    namespaceId,
    retiredKeys: [CURRENT],
    configs: { [BUDGET]: budget() },
    budgetPreview: { key: BUDGET, status: "ready", datasetId: budget()._budgetDataset.id },
  };
  posts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options = {}) => {
      if (options.method !== "POST")
        return { ok: true, json: async () => globalThis.structuredClone(payload) };
      posts.push({ url, body: JSON.parse(options.body) });
      return new Promise(() => {});
    })
  );
});

afterEach(async () => {
  await act(async () => cleanup());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["ready", "missing"])(
  "archives Current intent before detaching it with %s canonical storage",
  async (status) => {
    const cacheRaw = ' {"years":{},"marker":"legacy cache"} ';
    const pendingRaw = envelope({
      [CURRENT]: { marker: "unsaved Current" },
      "meridian:denomination": "BRL",
    });
    const versionsRaw = JSON.stringify({ [CURRENT]: 7, "meridian:denomination": 9 });
    localStorage.setItem(CURRENT, cacheRaw);
    localStorage.setItem(QUEUE, pendingRaw);
    localStorage.setItem(VERSIONS, versionsRaw);
    if (status === "missing") {
      payload.configs = {};
      payload.budgetPreview = { status, key: BUDGET, canCreate: true };
    }
    const mounted = renderHook(() => useConfigSync(), { wrapper });
    await waitFor(() => expect(mounted.result.current.budgetRetirement.status).toBe("ready"));
    expect(archive().entries[0]).toMatchObject({
      cacheRaw,
      pendingSyncRaw: pendingRaw,
      versionsRaw,
    });
    expect(localStorage.getItem(CURRENT)).toBeNull();
    expect(JSON.parse(localStorage.getItem(VERSIONS))).not.toHaveProperty(CURRENT);
    expect(outbox().configs).toEqual({ "meridian:denomination": "BRL" });
    expect(mounted.result.current.budgetRetirement).toMatchObject({
      recoveryAvailable: true,
      code: "budget_current_recovered",
    });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body.configs).toEqual({ "meridian:denomination": "BRL" });
    expect(posts[0].body.versions).not.toHaveProperty(CURRENT);
  }
);

it("preserves the retained canonical queued generation and uses only its identified target", async () => {
  const edited = { ...budget(), decimals: 2 };
  const raw = envelope({ [CURRENT]: { old: true }, [BUDGET]: edited });
  localStorage.setItem(QUEUE, raw);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.budgetPreview.status).toBe("ready"));
  expect(archive().entries[0].pendingSyncRaw).toBe(raw);
  expect(outbox().configs).toEqual({ [BUDGET]: edited });
  expect(outbox().versions[BUDGET]).toBe(7);
  expect(JSON.parse(localStorage.getItem(BUDGET))).toEqual(edited);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].url).toMatch(/\/budget-preview$/);
  expect(posts[0].body.config).toEqual(edited);
  expect(posts[0].body.datasetId).toBe(edited._budgetDataset.id);
});

it.each([undefined, [BUDGET]])(
  "requires fresh explicit retirement metadata (%j)",
  async (retiredKeys) => {
    payload.retiredKeys = retiredKeys;
    const raw = envelope({ [BUDGET]: { ...budget(), decimals: 2 } });
    localStorage.setItem(QUEUE, raw);
    const mounted = renderHook(() => useConfigSync(), { wrapper });
    await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
    expect(mounted.result.current.budgetRetirement.status).toBe("backend-update-required");
    await act(async () => mounted.result.current.notifyChange(BUDGET, budget()));
    await act(async () => window.dispatchEvent(new window.Event("beforeunload")));
    expect(outbox().configs[BUDGET].decimals).toBe(2);
    expect(posts).toEqual([]);
  }
);

it("rejects Current notify, repair, reset, restore, manual reload and storage-write entrances", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.budgetRetirement.status).toBe("ready"));
  const operation = vi.fn();
  await act(async () => {
    expect(await mounted.result.current.notifyChange(CURRENT, { local: true })).toBeNull();
    expect(await mounted.result.current.withStorageOwnership(CURRENT, operation)).toBeUndefined();
    expect(await mounted.result.current.resetCorruptConfig(CURRENT)).toBe(false);
    expect(await mounted.result.current.restoreLocalConfig(CURRENT)).toBe(false);
    expect(await mounted.result.current.awaitLocalPersistence(CURRENT)).toBe(false);
    await expect(mounted.result.current.repairConfig(CURRENT, {})).rejects.toThrow(
      "budget_current_retired"
    );
    await expect(mounted.result.current.reloadSavedConfigs({ key: CURRENT })).rejects.toThrow(
      "budget_current_retired"
    );
  });
  expect(operation).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(outbox()).toBeNull();
  expect(localStorage.getItem(CURRENT)).toBeNull();
});

it.each(["throw", "silent write"])(
  "never removes only-copy bytes when archive storage fails by %s",
  async (failure) => {
    const cacheRaw = "{malformed legacy cache";
    const pendingRaw = envelope({ [CURRENT]: { onlyCopy: true } });
    localStorage.setItem(CURRENT, cacheRaw);
    localStorage.setItem(QUEUE, pendingRaw);
    const original = localStorage.setItem.bind(localStorage);
    const denied = vi
      .spyOn(window.Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === archiveKey()) {
          if (failure === "throw")
            throw new window.DOMException("synthetic full storage", "QuotaExceededError");
          return;
        }
        original(key, value);
      });
    const mounted = renderHook(() => useConfigSync(), { wrapper });
    await waitFor(() =>
      expect(mounted.result.current.budgetRetirement.status).toBe("recovery-blocked")
    );
    await act(async () => mounted.result.current.useSavedConfigs());
    expect(localStorage.getItem(CURRENT)).toBe(cacheRaw);
    expect(localStorage.getItem(QUEUE)).toBe(pendingRaw);
    expect(archive()).toBeNull();
    expect(posts).toEqual([]);
    denied.mockRestore();
    await act(async () => mounted.result.current.retryHydration());
    await waitFor(() => expect(mounted.result.current.budgetRetirement.status).toBe("ready"));
    expect(archive().entries[0]).toMatchObject({ cacheRaw, pendingSyncRaw: pendingRaw });
    expect(localStorage.getItem(CURRENT)).toBeNull();
    expect(outbox()).toBeNull();
  }
);

it("a crash after archive publication can retry without losing or duplicating the original generation", async () => {
  const raw = envelope({ [CURRENT]: { onlyCopy: true } });
  localStorage.setItem(QUEUE, raw);
  const original = localStorage.removeItem.bind(localStorage);
  const denied = vi.spyOn(window.Storage.prototype, "removeItem").mockImplementation((key) => {
    if (key === QUEUE) throw new Error("synthetic interrupted cleanup");
    original(key);
  });
  const first = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() =>
    expect(first.result.current.budgetRetirement.status).toBe("recovery-blocked")
  );
  expect(archive().entries).toHaveLength(1);
  expect(archive().entries[0].pendingSyncRaw).toBe(raw);
  first.unmount();
  await act(async () => {});
  denied.mockRestore();
  const retry = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(retry.result.current.budgetRetirement.status).toBe("ready"));
  expect(outbox()).toBeNull();
  expect(archive().entries).toHaveLength(1);
  expect(posts).toEqual([]);
});

it("archives corrupt outbox bytes but never discards them before an explicit conflict decision", async () => {
  const raw = '{"configs":{"meridian:budget":{"onlyCopy":true}},"versions":';
  localStorage.setItem(QUEUE, raw);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.pendingOutboxCorrupt).toBe(true));
  await waitFor(() =>
    expect(mounted.result.current.budgetRetirement.code).toBe("budget_recovery_outbox_corrupt")
  );
  expect(localStorage.getItem(QUEUE)).toBe(raw);
  expect(archive().entries[0].pendingSyncRaw).toBe(raw);
  await act(async () => mounted.result.current.useSavedConfigs());
  expect(localStorage.getItem(QUEUE)).toBeNull();
  expect(archive().entries[0].pendingSyncRaw).toBe(raw);
  expect(posts).toEqual([]);
});

it("preserves an old tab's reintroduced Current generation without a network drift read", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.budgetRetirement.status).toBe("ready"));
  const canonicalRaw = localStorage.getItem(BUDGET);
  for (const generation of [1, 2]) {
    const raw = envelope({ [CURRENT]: { generation } });
    localStorage.setItem(CURRENT, JSON.stringify({ generation }));
    localStorage.setItem(QUEUE, raw);
    await act(async () =>
      window.dispatchEvent(new window.StorageEvent("storage", { key: QUEUE, newValue: raw }))
    );
    expect(outbox()).toBeNull();
    expect(archive().entries.at(-1).pendingSyncRaw).toBe(raw);
  }
  expect(archive().entries).toHaveLength(2);
  expect(localStorage.getItem(BUDGET)).toBe(canonicalRaw);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("restores and retires only the target namespace's Current archive while retaining the source archive", async () => {
  localStorage.setItem(CURRENT, JSON.stringify({ marker: "source only" }));
  const first = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(first.result.current.budgetRetirement.status).toBe("ready"));
  const sourceArchive = localStorage.getItem(archiveKey());
  first.unmount();
  await act(async () => {});
  payload.namespaceId = otherNamespace;
  const targetRaw = JSON.stringify({ marker: "target only" });
  localStorage.setItem(`meridian:dataNamespaceArchive:${otherNamespace}:budget`, targetRaw);
  const target = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(target.result.current.namespaceId).toBe(otherNamespace));
  expect(archive(otherNamespace).entries[0].cacheRaw).toBe(targetRaw);
  expect(localStorage.getItem(archiveKey())).toBe(sourceArchive);
  expect(localStorage.getItem(CURRENT)).toBeNull();
  expect(posts).toEqual([]);
});

it("refuses retirement deletion without the shared browser storage lock", async () => {
  vi.stubGlobal("navigator", {});
  const raw = JSON.stringify({ onlyCopy: true });
  localStorage.setItem(CURRENT, raw);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() =>
    expect(mounted.result.current.budgetRetirement.status).toBe("recovery-blocked")
  );
  expect(localStorage.getItem(CURRENT)).toBe(raw);
  expect(posts).toEqual([]);
});

it("archives the old namespace's retired intent before the first cross-directory hydration", async () => {
  const cacheRaw = JSON.stringify({ marker: "previous directory" });
  const pendingRaw = envelope({ [CURRENT]: { marker: "previous pending" } });
  localStorage.setItem(CURRENT, cacheRaw);
  localStorage.setItem(QUEUE, pendingRaw);
  payload.namespaceId = otherNamespace;
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.namespaceId).toBe(otherNamespace));
  expect(archive().entries[0]).toMatchObject({ cacheRaw, pendingSyncRaw: pendingRaw });
  expect(archive(otherNamespace)).toBeNull();
  expect(localStorage.getItem(CURRENT)).toBeNull();
  expect(outbox()).toBeNull();
  expect(posts).toEqual([]);
});

it("offers recovery and preserves the previous namespace when its archive cannot be published", async () => {
  const cacheRaw = JSON.stringify({ marker: "previous directory only copy" });
  localStorage.setItem(CURRENT, cacheRaw);
  payload.namespaceId = otherNamespace;
  const setItem = localStorage.setItem.bind(localStorage);
  vi.spyOn(window.Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key === archiveKey())
      throw new window.DOMException("synthetic quota", "QuotaExceededError");
    setItem(key, value);
  });
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.namespaceBlocked).toBe(true));
  expect(mounted.result.current.budgetRetirement).toMatchObject({
    status: "recovery-blocked",
    recoveryAvailable: true,
    code: "budget_recovery_storage_failed",
  });
  expect(localStorage.getItem("meridian:dataNamespace")).toBe(namespaceId);
  expect(localStorage.getItem(CURRENT)).toBe(cacheRaw);
  expect(posts).toEqual([]);
});

it("retains byte-exact legacy bytes across remount without a legacy export workflow", async () => {
  const raw = ' {"old":true} ';
  localStorage.setItem(CURRENT, raw);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.budgetRetirement.recoveryAvailable).toBe(true));
  const storedArchive = localStorage.getItem(archiveKey());
  expect(JSON.parse(storedArchive).entries[0].cacheRaw).toBe(raw);
  await act(async () => mounted.unmount());
  const remounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(remounted.result.current.budgetRetirement.status).toBe("ready"));
  expect(remounted.result.current).not.toHaveProperty("downloadRetiredBudgetRecovery");
  expect(localStorage.getItem(CURRENT)).toBeNull();
  expect(localStorage.getItem(archiveKey())).toBe(storedArchive);
  expect(JSON.parse(localStorage.getItem(BUDGET))).toEqual(payload.configs[BUDGET]);
  expect(posts).toEqual([]);
});

it("retires a legacy unbound Current queue without granting unrelated local intent trust", async () => {
  localStorage.removeItem("meridian:dataNamespace");
  const raw = JSON.stringify({
    configs: { [CURRENT]: { legacy: true }, "meridian:retirement": { count: 5 } },
    versions: { [CURRENT]: 2, "meridian:retirement": 3 },
  });
  localStorage.setItem(QUEUE, raw);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  expect(archive().entries[0]).toMatchObject({ pendingSyncRaw: raw, sourceNamespaceId: null });
  expect(outbox().configs).toEqual({ "meridian:retirement": { count: 5 } });
  expect(outbox().trustedKeys).toEqual([]);
  expect(mounted.result.current.pendingConflictKeys).toEqual(["meridian:retirement"]);
  expect(posts).toEqual([]);
});

it.each([QUEUE, CURRENT, VERSIONS])(
  "verifies cleanup readback after a silent %s storage failure",
  async (failedKey) => {
    const cacheRaw = JSON.stringify({ original: "cache" });
    const pendingRaw = envelope({ [CURRENT]: { original: "queue" } });
    const versionsRaw = JSON.stringify({ [CURRENT]: 7 });
    localStorage.setItem(CURRENT, cacheRaw);
    localStorage.setItem(QUEUE, pendingRaw);
    localStorage.setItem(VERSIONS, versionsRaw);
    const originalSet = localStorage.setItem.bind(localStorage);
    const originalRemove = localStorage.removeItem.bind(localStorage);
    const set = vi.spyOn(window.Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key !== failedKey) originalSet(key, value);
    });
    const remove = vi.spyOn(window.Storage.prototype, "removeItem").mockImplementation((key) => {
      if (key !== failedKey) originalRemove(key);
    });
    const mounted = renderHook(() => useConfigSync(), { wrapper });
    await waitFor(() =>
      expect(mounted.result.current.budgetRetirement.status).toBe("recovery-blocked")
    );
    expect(archive().entries[0]).toMatchObject({
      cacheRaw,
      pendingSyncRaw: pendingRaw,
      versionsRaw,
    });
    expect(posts).toEqual([]);
    set.mockRestore();
    remove.mockRestore();
    await act(async () => mounted.result.current.retryHydration());
    await waitFor(() => expect(mounted.result.current.budgetRetirement.status).toBe("ready"));
    expect(outbox()).toBeNull();
    expect(localStorage.getItem(CURRENT)).toBeNull();
    expect(JSON.parse(localStorage.getItem(VERSIONS))).not.toHaveProperty(CURRENT);
    expect(archive().entries[0]).toMatchObject({
      cacheRaw,
      pendingSyncRaw: pendingRaw,
      versionsRaw,
    });
  }
);

it("does not overwrite an invalid recovery archive or detach newly encountered Current bytes", async () => {
  const oldArchive = "{invalid pre-existing recovery archive";
  const cacheRaw = JSON.stringify({ onlyCopy: true });
  localStorage.setItem(archiveKey(), oldArchive);
  localStorage.setItem(CURRENT, cacheRaw);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() =>
    expect(mounted.result.current.budgetRetirement.status).toBe("recovery-blocked")
  );
  expect(localStorage.getItem(archiveKey())).toBe(oldArchive);
  expect(localStorage.getItem(CURRENT)).toBe(cacheRaw);
  expect(posts).toEqual([]);
});
