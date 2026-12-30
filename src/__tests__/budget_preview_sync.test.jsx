import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync";
import usePersistedState from "../hooks/usePersistedState";
import { DEFAULT_BUDGET_CFG } from "../features/budget/useBudgetConfig";
import { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY as KEY } from "../features/budget/datasetIdentity";

const namespaceId = `dir:v1:${"a".repeat(64)}`;
const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
const outbox = () => JSON.parse(localStorage.getItem("meridian:pendingSync") || "null");
const copy = (value) => JSON.parse(JSON.stringify(value));
const rejectedCaches = () =>
  Object.keys(localStorage)
    .filter((key) => key.startsWith("meridian:budgetPreviewRejected:"))
    .map((key) => ({ key, bytes: localStorage.getItem(key) }));
const preview = () => ({
  ...copy(DEFAULT_BUDGET_CFG),
  _budgetDataset: {
    schemaVersion: 1,
    kind: "catalog-preview",
    id,
    sourceFingerprint: "a".repeat(64),
    createdAt: "2026-01-01T00:00:00.000Z",
  },
});
let payload;
let requests;

function setReady(value = preview()) {
  payload = {
    namespaceId,
    retiredKeys: [CURRENT_BUDGET_KEY],
    configs: { [KEY]: value },
    budgetPreview: {
      status: "ready",
      key: KEY,
      datasetId: value._budgetDataset.id,
    },
  };
}

function installQueue(value, version = 1) {
  localStorage.setItem(
    "meridian:pendingSync",
    JSON.stringify({
      schemaVersion: 3,
      namespaceId,
      configs: { [KEY]: value },
      versions: { [KEY]: version },
      trustedKeys: [KEY],
    })
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("meridian:dataNamespace", namespaceId);
  requests = [];
  vi.stubGlobal("navigator", {
    locks: { request: async (_name, _options, operation) => operation() },
  });
  setReady();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options = {}) => {
      if (options.method !== "POST") return { ok: true, json: async () => copy(payload) };
      const sent = JSON.parse(options.body);
      return new Promise((resolve) =>
        requests.push({
          url,
          sent,
          acknowledge: (overrides = {}) =>
            resolve({
              ok: true,
              json: async () => ({
                namespaceId,
                saved: sent.config ? [KEY] : Object.keys(sent.configs),
                configs: sent.config ? { [KEY]: sent.config } : sent.configs,
                errors: {},
                budgetPreview: payload.budgetPreview,
                ...overrides,
              }),
            }),
          reject: (code) =>
            resolve({ ok: false, status: 409, json: async () => ({ detail: { code } }) }),
        })
      );
    })
  );
});

afterEach(async () => {
  await act(async () => cleanup());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["missing", "corrupt", "identity-mismatch"])(
  "preserves cached/queued preview and never bootstraps a %s server copy",
  async (status) => {
    const local = preview();
    local.decimals = 2;
    localStorage.setItem(KEY, JSON.stringify(local));
    installQueue(local);
    if (status === "identity-mismatch") {
      const remote = preview();
      remote._budgetDataset.id = otherId;
      setReady(remote);
    } else {
      payload = {
        namespaceId,
        retiredKeys: [CURRENT_BUDGET_KEY],
        configs: {},
        budgetPreview: { key: KEY, status },
      };
      if (status === "corrupt") payload.issues = { [KEY]: { key: KEY, code: "config_corrupt" } };
    }
    const mounted = renderHook(() => useConfigSync(), { wrapper });
    await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
    expect(mounted.result.current.budgetPreview.status).toBe(status);
    expect(JSON.parse(localStorage.getItem(KEY))).toEqual(local);
    expect(outbox().configs[KEY]).toEqual(local);
    await act(async () => mounted.result.current.notifyChange(KEY, { ...local, decimals: 1 }));
    expect(outbox().configs[KEY]).toEqual(local);
    mounted.unmount();
    await act(async () => {});
    expect(requests).toEqual([]);
  }
);

it("explicit reload hydrates a newly created copy without queuing a write", async () => {
  payload = {
    namespaceId,
    retiredKeys: [CURRENT_BUDGET_KEY],
    configs: {},
    budgetPreview: { status: "missing", key: KEY },
  };
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  expect(mounted.result.current.namespaceId).toBe(namespaceId);
  setReady();
  await act(async () => mounted.result.current.reloadSavedConfigs({ key: KEY }));
  expect(mounted.result.current.budgetPreview.datasetId).toBe(id);
  expect(JSON.parse(localStorage.getItem(KEY))).toEqual(preview());
  expect(outbox()).toBeNull();
  expect(requests).toEqual([]);
});

it.each(["syntax", "schema", "missing identity"])(
  "explicit Retry preserves rejected %s cache bytes before restoring the healthy copy",
  async (failure) => {
    const rejected =
      failure === "syntax"
        ? "{broken synthetic cache"
        : failure === "schema"
          ? JSON.stringify({ ...preview(), years: [] })
          : JSON.stringify(DEFAULT_BUDGET_CFG);
    localStorage.setItem(KEY, rejected);
    const mounted = renderHook(() => useConfigSync(), { wrapper });
    await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
    expect(mounted.result.current.budgetPreview.status).toBe("corrupt");
    expect(localStorage.getItem(KEY)).toBe(rejected);
    await act(async () => mounted.result.current.reloadSavedConfigs({ key: KEY }));
    expect(mounted.result.current.budgetPreview.status).toBe("ready");
    expect(JSON.parse(localStorage.getItem(KEY))).toEqual(preview());
    expect(rejectedCaches()).toEqual([
      { key: expect.stringContaining(`${namespaceId}:${id}:`), bytes: rejected },
    ]);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBeNull();
    expect(outbox()).toBeNull();
    expect(requests).toEqual([]);
  }
);

it("local cache recovery retains the valid same-copy durable outbox", async () => {
  const rejected = "{broken synthetic mirror";
  const edited = { ...preview(), decimals: 2 };
  localStorage.setItem(KEY, rejected);
  installQueue(edited, 7);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  await act(async () => mounted.result.current.reloadSavedConfigs({ key: KEY }));
  expect(JSON.parse(localStorage.getItem(KEY))).toEqual(edited);
  expect(outbox().versions[KEY]).toBe(7);
  expect(rejectedCaches()[0].bytes).toBe(rejected);
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0].sent.config).toEqual(edited);
  await act(async () => requests[0].acknowledge());
  await waitFor(() => expect(outbox()).toBeNull());
});

it("Retry does not replace or archive a genuinely different cached dataset", async () => {
  const different = { ...preview(), _budgetDataset: { ...preview()._budgetDataset, id: otherId } };
  const bytes = JSON.stringify(different);
  localStorage.setItem(KEY, bytes);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  await act(async () =>
    expect(mounted.result.current.reloadSavedConfigs({ key: KEY })).rejects.toThrow()
  );
  expect(mounted.result.current.budgetPreview.status).toBe("identity-mismatch");
  expect(localStorage.getItem(KEY)).toBe(bytes);
  expect(rejectedCaches()).toEqual([]);
  expect(requests).toEqual([]);
});

it("Retry leaves corruption in place when rejected bytes cannot be preserved", async () => {
  const rejected = "{broken synthetic cache";
  localStorage.setItem(KEY, rejected);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  const original = localStorage.setItem.bind(localStorage);
  vi.spyOn(window.Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key.startsWith("meridian:budgetPreviewRejected:"))
      throw new window.DOMException("synthetic quota", "QuotaExceededError");
    original(key, value);
  });
  await act(async () =>
    expect(mounted.result.current.reloadSavedConfigs({ key: KEY })).rejects.toThrow()
  );
  expect(localStorage.getItem(KEY)).toBe(rejected);
  expect(rejectedCaches()).toEqual([]);
  expect(requests).toEqual([]);
});

it("a stale Current editor cannot author a save or change canonical Budget", async () => {
  const mounted = renderHook(
    () => ({
      sync: useConfigSync(),
      state: usePersistedState(CURRENT_BUDGET_KEY, DEFAULT_BUDGET_CFG),
    }),
    { wrapper }
  );
  await waitFor(() => expect(mounted.result.current.sync.syncReady).toBe(true));
  const previewBytes = localStorage.getItem(KEY);
  await act(async () => mounted.result.current.state[1]((value) => ({ ...value, decimals: 2 })));
  await act(async () => window.dispatchEvent(new window.Event("beforeunload")));
  expect(requests).toEqual([]);
  expect(mounted.result.current.sync.budgetPreview).not.toHaveProperty("sourceChanged");
  expect(localStorage.getItem(KEY)).toBe(previewBytes);
  expect(outbox()).toBeNull();
});

it("a peer Current storage update retires locally without canonical writes or drift reads", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  const previewBytes = localStorage.getItem(KEY);
  localStorage.setItem(CURRENT_BUDGET_KEY, JSON.stringify(DEFAULT_BUDGET_CFG));
  await act(async () =>
    window.dispatchEvent(
      new window.StorageEvent("storage", {
        key: CURRENT_BUDGET_KEY,
        newValue: JSON.stringify(DEFAULT_BUDGET_CFG),
      })
    )
  );
  await waitFor(() => expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBeNull());
  expect(mounted.result.current.budgetPreview).not.toHaveProperty("sourceChanged");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(KEY)).toBe(previewBytes);
  expect(requests).toEqual([]);
});

it("failed descriptor revalidation retains the authenticated canonical identity", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  const previewBytes = localStorage.getItem(KEY);
  fetch.mockRejectedValueOnce(new Error("synthetic offline"));
  let accepted;
  await act(async () => {
    accepted = await mounted.result.current.refreshBudgetPreview();
  });
  expect(accepted).toBe(false);
  expect(mounted.result.current.budgetPreview).not.toHaveProperty("sourceChanged");
  expect(mounted.result.current.budgetPreview.datasetId).toBe(id);
  expect(mounted.result.current.budgetPreview.status).toBe("ready");
  expect(localStorage.getItem(KEY)).toBe(previewBytes);
  expect(requests).toEqual([]);
});

it("Retry does not discard an invalid queued preview while recovering its mirror", async () => {
  const rejected = "{broken synthetic cache";
  const invalidQueue = { ...preview(), years: [] };
  localStorage.setItem(KEY, rejected);
  installQueue(invalidQueue);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  await act(async () =>
    expect(mounted.result.current.reloadSavedConfigs({ key: KEY })).rejects.toThrow()
  );
  expect(localStorage.getItem(KEY)).toBe(rejected);
  expect(outbox().configs[KEY]).toEqual(invalidQueue);
  expect(rejectedCaches()).toEqual([]);
  expect(requests).toEqual([]);
});

it("a corrupt mirror cannot erase the previously authenticated copy identity", async () => {
  localStorage.setItem(KEY, "{broken synthetic cache");
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  const different = { ...preview(), _budgetDataset: { ...preview()._budgetDataset, id: otherId } };
  setReady(different);
  await act(async () =>
    expect(mounted.result.current.reloadSavedConfigs({ key: KEY })).rejects.toThrow()
  );
  expect(mounted.result.current.budgetPreview.status).toBe("identity-mismatch");
  expect(localStorage.getItem(KEY)).toBe("{broken synthetic cache");
  expect(rejectedCaches()).toEqual([]);
});

it("an older descriptor response cannot hide newer confirmed canonical unavailability", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  let resolveOlder;
  fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveOlder = resolve;
      })
  );
  let older;
  await act(async () => {
    older = mounted.result.current.refreshBudgetPreview();
  });
  const oldPayload = copy(payload);
  payload.configs = {};
  payload.budgetPreview = { status: "missing", key: KEY, canCreate: false };
  await act(async () => mounted.result.current.refreshBudgetPreview());
  expect(mounted.result.current.budgetPreview.status).toBe("missing");
  await act(async () => {
    resolveOlder({ ok: true, json: async () => oldPayload });
    expect(await older).toBe(false);
  });
  expect(mounted.result.current.budgetPreview.status).toBe("missing");
  expect(requests).toEqual([]);
});

it("descriptor refresh rejects another namespace without replacing preview data", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  const bytes = localStorage.getItem(KEY);
  payload.namespaceId = `dir:v1:${"b".repeat(64)}`;
  await act(async () => expect(mounted.result.current.refreshBudgetPreview()).resolves.toBe(false));
  expect(mounted.result.current.namespaceBlocked).toBe(true);
  expect(localStorage.getItem(KEY)).toBe(bytes);
  expect(requests).toEqual([]);
});

it("descriptor refresh respects an explicit namespace-change HTTP rejection", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  const bytes = localStorage.getItem(KEY);
  fetch.mockResolvedValueOnce({
    ok: false,
    status: 409,
    json: async () => ({ detail: { code: "data_namespace_changed" } }),
  });
  await act(async () => expect(mounted.result.current.refreshBudgetPreview()).resolves.toBe(false));
  expect(mounted.result.current.namespaceBlocked).toBe(true);
  expect(localStorage.getItem(KEY)).toBe(bytes);
  expect(requests).toEqual([]);
});

it("Retry does not replace a corrupt mirror from an invalid server document", async () => {
  const bytes = "{broken synthetic cache";
  localStorage.setItem(KEY, bytes);
  setReady({ ...preview(), years: [] });
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  await act(async () =>
    expect(mounted.result.current.reloadSavedConfigs({ key: KEY })).rejects.toThrow()
  );
  expect(localStorage.getItem(KEY)).toBe(bytes);
  expect(rejectedCaches()).toEqual([]);
  expect(requests).toEqual([]);
});

it.each(["missing", "corrupt"])(
  "explicit retry of a restored %s copy preserves and resumes its identified intent",
  async (status) => {
    const edited = { ...preview(), decimals: 2 };
    installQueue(edited);
    payload = {
      namespaceId,
      retiredKeys: [CURRENT_BUDGET_KEY],
      configs: {},
      budgetPreview: { status, key: KEY, canCreate: false },
    };
    if (status === "corrupt") payload.issues = { [KEY]: { key: KEY, code: "config_corrupt" } };
    const mounted = renderHook(() => useConfigSync(), { wrapper });
    await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
    expect(requests).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();

    setReady();
    await act(async () => mounted.result.current.reloadSavedConfigs({ key: KEY }));
    expect(mounted.result.current.budgetPreview.status).toBe("ready");
    expect(JSON.parse(localStorage.getItem(KEY))).toEqual(edited);
    expect(outbox().configs[KEY]).toEqual(edited);
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].sent.config).toEqual(edited);
    expect(requests[0].sent.datasetId).toBe(id);
    await act(async () => requests[0].acknowledge());
    await waitFor(() => expect(outbox()).toBeNull());
  }
);

it("ready startup reconstructs a missing mirror from the matching durable outbox", async () => {
  const edited = { ...preview(), decimals: 2 };
  installQueue(edited);
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  expect(mounted.result.current.budgetPreview.status).toBe("ready");
  expect(JSON.parse(localStorage.getItem(KEY))).toEqual(edited);
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => requests[0].acknowledge());
  await waitFor(() => expect(outbox()).toBeNull());
});

it("preview edits use Budget clocks and only the fixed preview endpoint", async () => {
  localStorage.setItem(KEY, JSON.stringify(preview()));
  const mounted = renderHook(
    () => ({
      sync: useConfigSync(),
      state: usePersistedState(KEY, preview()),
    }),
    { wrapper }
  );
  await waitFor(() => expect(mounted.result.current.sync.syncReady).toBe(true));
  await act(async () => mounted.result.current.state[1]((value) => ({ ...value, decimals: 2 })));
  await waitFor(() => expect(requests).toHaveLength(1), { timeout: 2000 });
  expect(requests[0].url).toMatch(/\/api\/config\/budget-preview$/);
  expect(requests[0].sent.datasetId).toBe(id);
  expect(requests[0].sent.config._mergeMeta.topLevel.decimals).toBeTruthy();
  expect(requests[0].sent.config._budgetDataset).toEqual(preview()._budgetDataset);
  expect(await mounted.result.current.sync.awaitLocalPersistence(KEY)).toBe(true);
  expect(localStorage.getItem("meridian:budget")).toBeNull();
  await act(async () => requests[0].acknowledge());
  await waitFor(() => expect(outbox()).toBeNull());
});

it("a failed durable outbox cannot authorize switching away from the draft", async () => {
  localStorage.setItem(KEY, JSON.stringify(preview()));
  const mounted = renderHook(
    () => ({
      sync: useConfigSync(),
      state: usePersistedState(KEY, preview()),
    }),
    { wrapper }
  );
  await waitFor(() => expect(mounted.result.current.sync.syncReady).toBe(true));
  const original = localStorage.setItem.bind(localStorage);
  const denied = vi.spyOn(window.Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key === "meridian:pendingSync")
      throw new window.DOMException("synthetic quota", "QuotaExceededError");
    original(key, value);
  });
  await act(async () => mounted.result.current.state[1]((value) => ({ ...value, decimals: 2 })));
  expect(await mounted.result.current.sync.awaitLocalPersistence(KEY)).toBe(false);
  expect(outbox()).toBeNull();
  denied.mockRestore();
});

it("a replacement event cannot install another preview generation", async () => {
  localStorage.setItem(KEY, JSON.stringify(preview()));
  const mounted = renderHook(
    () => ({
      sync: useConfigSync(),
      state: usePersistedState(KEY, preview()),
    }),
    { wrapper }
  );
  await waitFor(() => expect(mounted.result.current.sync.syncReady).toBe(true));
  const wrong = preview();
  wrong._budgetDataset.id = otherId;
  await act(async () =>
    window.dispatchEvent(
      new window.CustomEvent("meridian:persisted-replace", {
        detail: { key: KEY, newValue: JSON.stringify(wrong), force: true },
      })
    )
  );
  expect(mounted.result.current.state[0]._budgetDataset.id).toBe(id);
  expect(requests).toEqual([]);
});

it("retains newer same-dataset cross-tab intent through a late acknowledgement", async () => {
  const a = renderHook(() => useConfigSync(), { wrapper });
  const b = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(a.result.current.syncReady && b.result.current.syncReady).toBe(true));
  const first = { ...preview(), decimals: 1 };
  const second = { ...preview(), decimals: 2 };
  await act(async () => a.result.current.notifyChange(KEY, first));
  await waitFor(() => expect(requests).toHaveLength(1), { timeout: 2000 });
  await act(async () => b.result.current.notifyChange(KEY, second));
  const version = outbox().versions[KEY];
  await act(async () => requests[0].acknowledge());
  expect(outbox().configs[KEY]).toEqual(second);
  expect(outbox().versions[KEY]).toBe(version);
  a.unmount();
  b.unmount();
});

it("does not adopt a wrong-dataset acknowledgement or drain its outbox", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  const edited = { ...preview(), decimals: 1 };
  await act(async () => mounted.result.current.notifyChange(KEY, edited));
  await waitFor(() => expect(requests).toHaveLength(1), { timeout: 2000 });
  const wrong = copy(edited);
  wrong._budgetDataset.id = otherId;
  await act(async () => requests[0].acknowledge({ configs: { [KEY]: wrong } }));
  expect(outbox().configs[KEY]).toEqual(edited);
  expect(mounted.result.current.budgetPreview.status).toBe("unavailable");
  expect(JSON.parse(localStorage.getItem(KEY))).toEqual(preview());
});

it("deleted preview rejects save without fallback to Current or automatic recreation", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  const edited = { ...preview(), decimals: 1 };
  await act(async () => mounted.result.current.notifyChange(KEY, edited));
  await waitFor(() => expect(requests).toHaveLength(1), { timeout: 2000 });
  await act(async () => requests[0].reject("budget_preview_missing"));
  expect(outbox().configs[KEY]).toEqual(edited);
  expect(mounted.result.current.budgetPreview.status).toBe("unavailable");
  mounted.unmount();
  await act(async () => {});
  expect(requests).toHaveLength(1);
});

it("splits ordinary and preview queued keys into independent destination requests", async () => {
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(mounted.result.current.syncReady).toBe(true));
  await act(async () => {
    await mounted.result.current.notifyChange("meridian:denomination", "BRL");
    await mounted.result.current.notifyChange(KEY, { ...preview(), decimals: 2 });
  });
  await waitFor(() => expect(requests).toHaveLength(1), { timeout: 2000 });
  expect(requests[0].sent.configs).toEqual({ "meridian:denomination": "BRL" });
  await act(async () => requests[0].acknowledge());
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1].sent.datasetId).toBe(id);
  await act(async () => requests[1].acknowledge());
  await waitFor(() => expect(outbox()).toBeNull());
});
