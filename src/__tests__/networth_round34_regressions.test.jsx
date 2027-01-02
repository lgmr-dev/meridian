import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_NETWORTH_CFG } from "../constants";
import BudgetSidebar from "../features/budget/BudgetSidebar";
import { ConfigSyncProvider, useConfigSync } from "../hooks/useConfigSync";
import usePersistedState from "../hooks/usePersistedState";
import {
  migrateNetWorthConfig,
  requiredFxPairsForSnapshot,
} from "../features/networth/useNetWorthConfig";
import { installLocalStorage } from "./helpers/installLocalStorage";

const OLD_NAMESPACE = `dir:v1:${"a".repeat(64)}`;
const NEW_NAMESPACE = `dir:v1:${"b".repeat(64)}`;

function NetWorthValue() {
  const [value] = usePersistedState("meridian:networth", DEFAULT_NETWORTH_CFG);
  return <div>Snapshots {value.snapshots.length}</div>;
}

function MigratingNetWorthValue() {
  const [value] = usePersistedState("meridian:networth", DEFAULT_NETWORTH_CFG, {
    migrateParsedValue: migrateNetWorthConfig,
  });
  return <div>Snapshots {value.snapshots.length}</div>;
}

function Harness({ View = NetWorthValue }) {
  const { syncReady, syncStatus, pendingConflictKeys, keepPendingChanges, useSavedConfigs } =
    useConfigSync();
  return syncReady ? (
    <>
      <View />
      <div>Status {syncStatus}</div>
      <div>Conflicts {pendingConflictKeys.length}</div>
      <button type="button" onClick={keepPendingChanges}>
        Keep local
      </button>
      <button type="button" onClick={useSavedConfigs}>
        Use saved
      </button>
    </>
  ) : (
    <div>loading</div>
  );
}

function EditableHarness() {
  const { syncReady, namespaceBlocked } = useConfigSync();
  const [value, setValue] = usePersistedState("meridian:networth", DEFAULT_NETWORTH_CFG);
  if (!syncReady) return <div>{namespaceBlocked ? "namespace blocked" : "loading"}</div>;
  return (
    <button
      type="button"
      onClick={() =>
        setValue((current) => ({
          ...current,
          snapshots: [...current.snapshots, { id: "local-edit", accounts: [], cashflows: [] }],
        }))
      }
    >
      Add local snapshot ({value.snapshots.length})
    </button>
  );
}

function ReloadHarness({ onLoaded }) {
  const { syncReady, namespaceBlocked, reloadSavedConfigs } = useConfigSync();
  if (!syncReady) return <div>{namespaceBlocked ? "namespace blocked" : "loading"}</div>;
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          onLoaded(await reloadSavedConfigs());
        } catch {}
      }}
    >
      Reload saved configs
    </button>
  );
}

function storedNetWorth() {
  return {
    ...DEFAULT_NETWORTH_CFG,
    snapshots: [{ id: "synthetic-snapshot", date: "2026-01-31", accounts: [], cashflows: [] }],
  };
}

function installConfigFetch(configs, namespaceId = NEW_NAMESPACE) {
  const posts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, options = {}) => {
      if (options.method === "POST") {
        posts.push(JSON.parse(options.body));
        return {
          ok: true,
          json: async () => ({
            namespaceId,
            saved: Object.keys(posts.at(-1).configs),
            configs: posts.at(-1).configs,
          }),
        };
      }
      return { ok: true, json: async () => ({ namespaceId, configs }) };
    })
  );
  return posts;
}

describe("Net Worth round-thirty-four material regressions", () => {
  beforeEach(() => {
    installLocalStorage();
    vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "synthetic-device") });
    let lockTail = Promise.resolve();
    vi.stubGlobal("navigator", {
      locks: {
        request: vi.fn((_name, _options, callback) => {
          const result = lockTail.then(callback);
          lockTail = result.catch(() => {});
          return result;
        }),
      },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("does not render or post a previous namespace into an empty selected directory", async () => {
    localStorage.setItem("meridian:dataNamespace", OLD_NAMESPACE);
    localStorage.setItem("meridian:networth", JSON.stringify(storedNetWorth()));
    const posts = installConfigFetch({});

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 0")).toBeVisible());
    expect(screen.getByText("Status idle")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(posts).toEqual([]);
    expect(localStorage.getItem("meridian:dataNamespace")).toBe(NEW_NAMESPACE);
    expect(
      localStorage.getItem(`meridian:dataNamespaceArchive:${OLD_NAMESPACE}:networth`)
    ).not.toBeNull();
  });

  it("does not render a previous namespace when the selected directory omits Net Worth", async () => {
    localStorage.setItem("meridian:dataNamespace", OLD_NAMESPACE);
    localStorage.setItem("meridian:networth", JSON.stringify(storedNetWorth()));
    const posts = installConfigFetch({
      "meridian:retirement": {
        synthetic: true,
        _meta: {
          deviceId: "saved-device",
          writtenAt: "2026-01-01T00:00:00.000Z",
          version: 1,
        },
      },
    });

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 0")).toBeVisible());
    expect(posts).toEqual([]);
  });

  it("installs the selected directory's own Net Worth instead of its previous cache", async () => {
    localStorage.setItem("meridian:dataNamespace", OLD_NAMESPACE);
    localStorage.setItem("meridian:networth", JSON.stringify(storedNetWorth()));
    const targetNetWorth = {
      ...DEFAULT_NETWORTH_CFG,
      snapshots: [
        { id: "target-one", date: "2026-01-31", accounts: [], cashflows: [] },
        { id: "target-two", date: "2026-02-28", accounts: [], cashflows: [] },
      ],
    };
    const posts = installConfigFetch({ "meridian:networth": targetNetWorth });

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 2")).toBeVisible());
    expect(posts).toEqual([]);
    expect(
      JSON.parse(localStorage.getItem(`meridian:dataNamespaceArchive:${OLD_NAMESPACE}:networth`))
        .snapshots
    ).toHaveLength(1);
  });

  it("serializes simultaneous tab hydration without overwriting the old namespace archive", async () => {
    localStorage.setItem("meridian:dataNamespace", OLD_NAMESPACE);
    localStorage.setItem("meridian:networth", JSON.stringify(storedNetWorth()));
    const posts = installConfigFetch({});

    render(
      <>
        <ConfigSyncProvider>
          <Harness />
        </ConfigSyncProvider>
        <ConfigSyncProvider>
          <Harness />
        </ConfigSyncProvider>
      </>
    );

    await waitFor(() => expect(screen.getAllByText("Snapshots 0")).toHaveLength(2));
    expect(posts).toEqual([]);
    expect(localStorage.getItem("meridian:dataNamespace")).toBe(NEW_NAMESPACE);
    expect(
      JSON.parse(localStorage.getItem(`meridian:dataNamespaceArchive:${OLD_NAMESPACE}:networth`))
        .snapshots
    ).toHaveLength(1);
    expect(localStorage.getItem("meridian:networth")).toBeNull();
  });

  it("blocks a namespace transition when an exclusive browser lock is unavailable", async () => {
    vi.stubGlobal("navigator", {});
    localStorage.setItem("meridian:dataNamespace", OLD_NAMESPACE);
    localStorage.setItem("meridian:networth", JSON.stringify(storedNetWorth()));
    const posts = installConfigFetch({});

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("loading")).toBeVisible());
    expect(posts).toEqual([]);
    expect(localStorage.getItem("meridian:dataNamespace")).toBe(OLD_NAMESPACE);
    expect(JSON.parse(localStorage.getItem("meridian:networth")).snapshots).toHaveLength(1);
  });

  it("requires explicit consent before importing unbound legacy local Net Worth", async () => {
    localStorage.setItem("meridian:networth", JSON.stringify(storedNetWorth()));
    const posts = installConfigFetch({});

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 1")).toBeVisible());
    expect(screen.getByText("Conflicts 1")).toBeVisible();
    expect(posts).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Keep local" }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].namespaceId).toBe(NEW_NAMESPACE);
    expect(posts[0].configs["meridian:networth"].snapshots).toHaveLength(1);
  });

  it("preserves a differing same-key unbound local copy until Keep local is chosen", async () => {
    const localNetWorth = storedNetWorth();
    const savedNetWorth = {
      ...storedNetWorth(),
      snapshots: [
        ...storedNetWorth().snapshots,
        { id: "saved-second", date: "2026-02-28", accounts: [], cashflows: [] },
      ],
    };
    localStorage.setItem("meridian:networth", JSON.stringify(localNetWorth));
    const posts = installConfigFetch({ "meridian:networth": savedNetWorth });

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 1")).toBeVisible());
    expect(screen.getByText("Conflicts 1")).toBeVisible();
    expect(posts).toEqual([]);
    expect(JSON.parse(localStorage.getItem("meridian:networth")).snapshots).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Keep local" }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs["meridian:networth"].snapshots).toHaveLength(1);
  });

  it("installs a differing saved copy only after Use saved is chosen", async () => {
    const savedNetWorth = {
      ...storedNetWorth(),
      snapshots: [
        ...storedNetWorth().snapshots,
        { id: "saved-second", date: "2026-02-28", accounts: [], cashflows: [] },
      ],
    };
    localStorage.setItem("meridian:networth", JSON.stringify(storedNetWorth()));
    const posts = installConfigFetch({ "meridian:networth": savedNetWorth });

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 1")).toBeVisible());
    expect(screen.getByText("Conflicts 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use saved" }));

    await waitFor(() => expect(screen.getByText("Snapshots 2")).toBeVisible());
    expect(screen.getByText("Conflicts 0")).toBeVisible();
    expect(posts).toEqual([]);
  });

  it("installs the saved copy when Use saved is chosen before the view subscribes", async () => {
    const savedNetWorth = {
      ...storedNetWorth(),
      snapshots: [
        ...storedNetWorth().snapshots,
        { id: "saved-second", date: "2026-02-28", accounts: [], cashflows: [] },
      ],
    };
    localStorage.setItem("meridian:networth", JSON.stringify(storedNetWorth()));
    const posts = installConfigFetch({ "meridian:networth": savedNetWorth });
    const clickOnFirstPaint = new window.MutationObserver(() => {
      const useSaved = screen.queryByRole("button", { name: "Use saved" });
      if (!useSaved) return;
      clickOnFirstPaint.disconnect();
      useSaved.click();
    });
    clickOnFirstPaint.observe(document.body, { childList: true, subtree: true });

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Conflicts 0")).toBeVisible());
    await waitFor(() => expect(screen.getByText("Snapshots 2")).toBeVisible());
    expect(posts).toEqual([]);
  });

  it("keeps the saved copy selectable after the view migrates the conflicting local copy", async () => {
    const legacyNetWorth = storedNetWorth();
    delete legacyNetWorth.schemaVersion;
    const savedNetWorth = {
      ...legacyNetWorth,
      snapshots: [
        ...legacyNetWorth.snapshots,
        { id: "saved-second", date: "2026-02-28", accounts: [], cashflows: [] },
      ],
    };
    localStorage.setItem("meridian:networth", JSON.stringify(legacyNetWorth));
    const posts = installConfigFetch({ "meridian:networth": savedNetWorth });
    const page = (
      <ConfigSyncProvider>
        <Harness View={MigratingNetWorthValue} />
      </ConfigSyncProvider>
    );

    const firstVisit = render(page);
    await waitFor(() => expect(screen.getByText("Conflicts 1")).toBeVisible());
    firstVisit.unmount();
    render(page);

    await waitFor(() => expect(screen.getByText("Conflicts 1")).toBeVisible());
    expect(screen.getByText("Snapshots 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use saved" }));
    await waitFor(() => expect(screen.getByText("Snapshots 2")).toBeVisible());
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].configs["meridian:networth"].snapshots).toHaveLength(2);
  });

  it("binds semantically equal unbound and saved copies without a conflict", async () => {
    const netWorth = storedNetWorth();
    localStorage.setItem("meridian:networth", JSON.stringify(netWorth));
    const posts = installConfigFetch({ "meridian:networth": netWorth });

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 1")).toBeVisible());
    expect(screen.getByText("Conflicts 0")).toBeVisible();
    expect(posts).toEqual([]);
  });

  it("applies the first-bind conflict boundary to other active persisted keys", async () => {
    const localConfig = { synthetic: "local" };
    const savedConfig = { synthetic: "saved" };
    localStorage.setItem("meridian:realestate", JSON.stringify(localConfig));
    const posts = installConfigFetch({ "meridian:realestate": savedConfig });

    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Conflicts 1")).toBeVisible());
    expect(JSON.parse(localStorage.getItem("meridian:realestate"))).toEqual(localConfig);
    expect(posts).toEqual([]);
  });

  it("archives a bound pending outbox and restores it only when switching back", async () => {
    const netWorth = storedNetWorth();
    localStorage.setItem("meridian:dataNamespace", OLD_NAMESPACE);
    localStorage.setItem("meridian:networth", JSON.stringify(netWorth));
    localStorage.setItem("meridian:versions", JSON.stringify({ "meridian:networth": 4 }));
    localStorage.setItem(
      "meridian:pendingSync",
      JSON.stringify({
        schemaVersion: 3,
        namespaceId: OLD_NAMESPACE,
        configs: { "meridian:networth": netWorth },
        versions: { "meridian:networth": 4 },
        trustedKeys: ["meridian:networth"],
      })
    );
    const postsToNew = installConfigFetch({});

    const firstMount = render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 0")).toBeVisible());
    expect(screen.getByText("Status idle")).toBeVisible();
    expect(postsToNew).toEqual([]);
    expect(
      localStorage.getItem(`meridian:dataNamespaceArchive:${OLD_NAMESPACE}:pendingSync`)
    ).not.toBeNull();

    firstMount.unmount();
    const postsToOld = installConfigFetch({}, OLD_NAMESPACE);
    render(
      <ConfigSyncProvider>
        <Harness />
      </ConfigSyncProvider>
    );

    await waitFor(() => expect(screen.getByText("Snapshots 1")).toBeVisible());
    await waitFor(() => expect(postsToOld).toHaveLength(1));
    expect(postsToOld[0].namespaceId).toBe(OLD_NAMESPACE);
    expect(postsToOld[0].configs["meridian:networth"].snapshots).toHaveLength(1);
  });

  it.each([
    ["a stale 409", false],
    ["a mismatched successful acknowledgement", true],
  ])("blocks rendering and preserves the outbox after %s", async (_label, successful) => {
    localStorage.setItem("meridian:dataNamespace", OLD_NAMESPACE);
    let postCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, options = {}) => {
        if (options.method !== "POST") {
          return {
            ok: true,
            json: async () => ({
              namespaceId: OLD_NAMESPACE,
              configs: { "meridian:networth": storedNetWorth() },
            }),
          };
        }
        postCount += 1;
        return successful
          ? {
              ok: true,
              status: 200,
              json: async () => ({
                namespaceId: NEW_NAMESPACE,
                saved: ["meridian:networth"],
                configs: { "meridian:networth": storedNetWorth() },
              }),
            }
          : {
              ok: false,
              status: 409,
              json: async () => ({ detail: { code: "data_namespace_changed" } }),
            };
      })
    );

    render(
      <ConfigSyncProvider>
        <EditableHarness />
      </ConfigSyncProvider>
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Add local snapshot/ })).toBeVisible()
    );
    fireEvent.click(screen.getByRole("button", { name: /Add local snapshot/ }));
    fireEvent(window, new window.Event("beforeunload"));

    await waitFor(() => expect(screen.getByText("namespace blocked")).toBeVisible());
    expect(postCount).toBe(1);
    const pending = JSON.parse(localStorage.getItem("meridian:pendingSync"));
    expect(pending.namespaceId).toBe(OLD_NAMESPACE);
    expect(pending.configs["meridian:networth"].snapshots).toHaveLength(2);
  });

  it("blocks a manual reload response from a different mounted namespace before returning configs", async () => {
    localStorage.setItem("meridian:dataNamespace", OLD_NAMESPACE);
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        reads += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            namespaceId: reads === 1 ? OLD_NAMESPACE : NEW_NAMESPACE,
            configs: { "meridian:networth": storedNetWorth() },
          }),
        };
      })
    );
    const onLoaded = vi.fn();

    render(
      <ConfigSyncProvider>
        <ReloadHarness onLoaded={onLoaded} />
      </ConfigSyncProvider>
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Reload saved configs" })).toBeVisible()
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload saved configs" }));

    await waitFor(() => expect(screen.getByText("namespace blocked")).toBeVisible());
    expect(onLoaded).not.toHaveBeenCalled();
    expect(localStorage.getItem("meridian:dataNamespace")).toBe(OLD_NAMESPACE);
  });

  it("routes the Budget manual reload sibling through the ConfigSync-owned loader", async () => {
    const savedBudget = { years: {}, availableTags: [], fxRates: { "BRL/EUR": 1 } };
    const reloadSavedConfigs = vi.fn(async () => ({
      "meridian:budget-catalog-preview": savedBudget,
    }));
    const importJSON = vi.fn(() => true);

    render(
      <BudgetSidebar
        config={{
          cfg: savedBudget,
          exportJSON: vi.fn(),
          importJSON,
          upd: vi.fn(),
          addAvailableTag: vi.fn(),
          removeAvailableTag: vi.fn(),
          reloadSavedConfigs,
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /reload from server/i }));

    await waitFor(() => expect(reloadSavedConfigs).toHaveBeenCalledOnce());
    expect(importJSON).toHaveBeenCalledWith(JSON.stringify(savedBudget), { mergeDirty: true });
  });

  it("excludes blank all-zero holdings from required FX until they become specified", () => {
    const holding = {
      id: "blank-holding",
      ticker: "",
      currency: "USD",
      qty: 0,
      costBasis: 0,
      currentValue: 0,
    };
    const snapshot = {
      id: "snapshot",
      date: "2026-08-31",
      accounts: [
        {
          id: "account",
          mode: "holdings",
          baseCurrency: "EUR",
          cash: 0,
          cashKnown: false,
          cashCurrency: "EUR",
          assetClasses: [
            {
              id: "class",
              name: "Stocks",
              holdings: [
                {
                  id: "specified-holding",
                  ticker: "EUR-SYN",
                  currency: "EUR",
                  qty: 1,
                  costBasis: 10,
                  currentValue: 10,
                },
                holding,
              ],
            },
          ],
        },
      ],
      cashflows: [],
    };
    const config = { baseCurrency: "EUR", displayCurrencies: ["EUR"] };

    expect(requiredFxPairsForSnapshot(config, snapshot)).toEqual([]);
    expect(
      requiredFxPairsForSnapshot(config, {
        ...snapshot,
        accounts: [
          {
            ...snapshot.accounts[0],
            assetClasses: [
              {
                ...snapshot.accounts[0].assetClasses[0],
                holdings: [
                  ...snapshot.accounts[0].assetClasses[0].holdings.slice(0, 1),
                  { ...holding, ticker: "SYN" },
                ],
              },
            ],
          },
        ],
      })
    ).toEqual([{ base: "EUR", target: "USD" }]);
  });
});
