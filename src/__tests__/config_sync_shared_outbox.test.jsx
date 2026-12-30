import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync";

const namespaceId = `dir:v1:${"a".repeat(64)}`;
const outbox = () => JSON.parse(localStorage.getItem("meridian:pendingSync") || "null");
const wrapper = ({ children }) => <ConfigSyncProvider>{children}</ConfigSyncProvider>;
let requests;
beforeEach(() => {
  localStorage.clear();
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options = {}) => {
      if (options.method !== "POST")
        return { ok: true, json: async () => ({ namespaceId, configs: {} }) };
      return new Promise((resolve) => {
        const sent = JSON.parse(options.body);
        requests.push({
          sent,
          acknowledge: () =>
            resolve({
              ok: true,
              json: async () => ({
                namespaceId,
                saved: Object.keys(sent.configs),
                configs: sent.configs,
                errors: {},
              }),
            }),
        });
      });
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

it("does not discard a newer tab's generation through a stale use-saved confirmation", async () => {
  const first = { marker: "first" };
  const second = { marker: "second" };
  localStorage.setItem("meridian:dataNamespace", namespaceId);
  localStorage.setItem(
    "meridian:pendingSync",
    JSON.stringify({
      schemaVersion: 3,
      namespaceId,
      configs: { "meridian:realestate": first },
      versions: { "meridian:realestate": 1 },
      trustedKeys: [],
    })
  );
  const mounted = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() =>
    expect(mounted.result.current.pendingConflictKeys).toContain("meridian:realestate")
  );
  const fresh = outbox();
  fresh.configs["meridian:realestate"] = second;
  fresh.versions["meridian:realestate"] = 2;
  fresh.trustedKeys = ["meridian:realestate"];
  localStorage.setItem("meridian:pendingSync", JSON.stringify(fresh));
  await act(async () => mounted.result.current.useSavedConfigs());
  expect(outbox()?.configs["meridian:realestate"]).toEqual(second);
  mounted.unmount();
});

it("keeps other tabs' queued keys and newer same-key generations through a late acknowledgement and remount", async () => {
  const a = renderHook(() => useConfigSync(), { wrapper });
  const b = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(a.result.current.syncReady && b.result.current.syncReady).toBe(true));
  const first = { marker: "first" };
  const second = { marker: "second" };
  await act(async () => a.result.current.notifyChange("meridian:realestate", first));
  await waitFor(() => expect(requests).toHaveLength(1), { timeout: 2000 });
  await act(async () => b.result.current.notifyChange("meridian:denomination", "BRL"));
  expect(outbox().configs["meridian:realestate"]).toEqual(first);
  await act(async () => b.result.current.notifyChange("meridian:realestate", second));
  const generation = outbox().versions["meridian:realestate"];
  await act(async () => requests[0].acknowledge());
  expect(outbox().configs).toMatchObject({
    "meridian:realestate": second,
    "meridian:denomination": "BRL",
  });
  expect(outbox().versions["meridian:realestate"]).toBe(generation);
  a.unmount();
  b.unmount();
  const reloaded = renderHook(() => useConfigSync(), { wrapper });
  await waitFor(() => expect(reloaded.result.current.syncReady).toBe(true));
  expect(outbox().configs).toMatchObject({
    "meridian:realestate": second,
    "meridian:denomination": "BRL",
  });
  reloaded.unmount();
});
