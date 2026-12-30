import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mergeNetWorth } from "../features/networth/persistedMerge";
import { applyLang } from "../i18n";
import NetWorthSidebar from "../features/networth/NetWorthSidebar";
import { AssetClassChip, GroupTagChips, TagChips } from "../features/networth/NetWorthContent";
import { entityChildSegments, entityIdentityPath } from "../features/networth/entityIdentity";
import {
  snapshotDestructiveIdentitySet,
  useNetWorthConfig,
} from "../features/networth/useNetWorthConfig";

function installLocalStorage(value = null) {
  const store = new Map();
  if (value) store.set("meridian:networth", JSON.stringify(value));
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, next) => store.set(key, String(next)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

async function reloadSavedConfigs(options) {
  const response = await fetch("/api/config/user-configs", options);
  const payload = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status || "error"}`);
  return payload.configs;
}

function snapshot(patch = {}) {
  return {
    id: "snap-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 100 },
    persons: {},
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
    availableTags: ["Owner"],
    availableAssetClasses: ["Equity"],
    groupTagWeights: {},
    snapshots: [snapshot()],
    ...patch,
  };
}

function delivery(writtenAt) {
  return { deviceId: "same-device", version: 7, writtenAt };
}

beforeEach(() => {
  installLocalStorage();
  applyLang("en");
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "replacement-id") });
});

describe("Round 18 causal merge regressions", () => {
  it("uses delivery order for equal-stamped nested deletions in both orientations", () => {
    const snapshotSegments = [["snapshot", "snap-1"]];
    const accountSegments = entityChildSegments(snapshotSegments, "account", "acct-1");
    const classSegments = entityChildSegments(accountSegments, "assetClass", "class-1");
    const holdingSegments = entityChildSegments(classSegments, "holding", "holding-1");
    const holdingPath = entityIdentityPath(holdingSegments);
    const baseSnapshot = snapshot({
      accounts: [
        {
          id: "acct-1",
          person: "Synthetic",
          category: "Broker",
          mode: "structured",
          assetClasses: [
            {
              id: "class-1",
              name: "Equity",
              holdings: [{ id: "holding-1", ticker: "SYN", costBasis: 125 }],
            },
          ],
        },
      ],
      categoryAssetClasses: { "Synthetic|Broker": "Equity" },
    });
    const deletingSnapshot = globalThis.structuredClone(baseSnapshot);
    delete deletingSnapshot.accounts[0].assetClasses[0].holdings[0].costBasis;
    deletingSnapshot.categoryAssetClasses = {};
    const timestamp = "nwts:100";
    const present = config({
      groupTagWeights: { Household: { Owner: 0.4 } },
      snapshots: [baseSnapshot],
      _mergeMeta: {
        groupTagWeights: { Household: { Owner: timestamp } },
        entityFields: { [holdingPath]: { costBasis: timestamp } },
        snapshotMapFields: {
          "snap-1": {
            categoryAssetClasses: { "Synthetic|Broker": timestamp },
          },
        },
      },
    });
    const cleared = config({
      groupTagWeights: {},
      snapshots: [deletingSnapshot],
      _mergeMeta: {
        groupTagWeights: { Household: { Owner: timestamp } },
        entityFields: { [holdingPath]: { costBasis: timestamp } },
        snapshotMapFields: {
          "snap-1": {
            categoryAssetClasses: { "Synthetic|Broker": timestamp },
          },
        },
      },
    });
    const older = delivery("2026-08-30T10:00:00.000Z");
    const newer = delivery("2026-08-30T10:00:00.001Z");

    for (const merged of [
      mergeNetWorth(present, cleared, older, newer),
      mergeNetWorth(cleared, present, newer, older),
    ]) {
      const holding = merged.snapshots[0].accounts[0].assetClasses[0].holdings[0];
      expect(holding).not.toHaveProperty("costBasis");
      expect(merged.groupTagWeights).toEqual({});
      expect(merged.snapshots[0].categoryAssetClasses).toEqual({});
    }
  });

  it("keeps legacy present map entries when the absent side has no per-entry stamp", () => {
    const present = config({
      snapshots: [snapshot({ categoryAssetClasses: { "Synthetic|Broker": "Equity" } })],
      _mergeMeta: {
        snapshotFields: { "snap-1": { categoryAssetClasses: "nwts:100" } },
      },
    });
    const absent = config({
      snapshots: [snapshot({ categoryAssetClasses: {} })],
      _mergeMeta: {
        snapshotFields: { "snap-1": { categoryAssetClasses: "nwts:100" } },
      },
    });

    expect(
      mergeNetWorth(
        present,
        absent,
        delivery("2026-08-30T10:00:00.000Z"),
        delivery("2026-08-30T10:00:00.001Z")
      ).snapshots[0].categoryAssetClasses
    ).toEqual({ "Synthetic|Broker": "Equity" });
  });

  it("keeps legacy present entity fields when the absent side has no field stamp", () => {
    const account = {
      id: "acct-1",
      person: "Synthetic",
      category: "Broker",
      assetClasses: [
        {
          id: "class-1",
          name: "Equity",
          holdings: [{ id: "holding-1", ticker: "SYN", costBasis: 125 }],
        },
      ],
    };
    const absentAccount = globalThis.structuredClone(account);
    delete absentAccount.assetClasses[0].holdings[0].costBasis;
    const present = config({
      snapshots: [snapshot({ accounts: [account] })],
      _mergeMeta: { snapshotFields: { "snap-1": { accounts: "nwts:100" } } },
    });
    const absent = config({
      snapshots: [snapshot({ accounts: [absentAccount] })],
      _mergeMeta: { snapshotFields: { "snap-1": { accounts: "nwts:200" } } },
    });

    const merged = mergeNetWorth(
      present,
      absent,
      delivery("2026-08-30T10:00:00.000Z"),
      delivery("2026-08-30T10:00:00.001Z")
    );

    expect(merged.snapshots[0].accounts[0].assetClasses[0].holdings[0].costBasis).toBe(125);
  });
});

describe("Round 18 replacement boundaries", () => {
  it("resets the dirty draft before starting an explicitly discarded reload", async () => {
    const saved = config();
    const resetDraft = vi.fn();
    const importJSON = vi.fn(() => true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ configs: { "meridian:networth": saved } }),
      }))
    );
    render(
      <NetWorthSidebar
        config={{
          cfg: saved,
          isDirty: true,
          resetDraft,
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
    const alert = screen.getByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: /discard and continue/i }));
    await waitFor(() => expect(importJSON).toHaveBeenCalledWith(saved));
    expect(resetDraft).toHaveBeenCalledOnce();
    expect(resetDraft.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]);
  });

  it("keeps saved snapshot identity when a discarded draft tombstone is reset", () => {
    const saved = config();
    installLocalStorage(saved);
    const view = renderHook(() => useNetWorthConfig());

    act(() =>
      view.result.current.deleteSnapshot(
        "snap-1",
        snapshotDestructiveIdentitySet(view.result.current.cfg.snapshots[0]),
        view.result.current.replacementRevision
      )
    );
    expect(view.result.current.cfg.snapshotTombstones).toHaveProperty("snap-1");
    act(() => view.result.current.resetDraft());
    act(() => expect(view.result.current.importJSON(saved)).toBe(true));

    expect(view.result.current.cfg.snapshots[0].id).toBe("snap-1");
    expect(view.result.current.cfg.snapshotTombstones || {}).not.toHaveProperty("snap-1");
  });

  it("announces replacement failures without removing the latest outcome on a timer", () => {
    vi.useFakeTimers();
    const saved = config();
    const view = render(
      <NetWorthSidebar
        config={{
          cfg: saved,
          isDirty: false,
          resetDraft: vi.fn(),
          exportJSON: vi.fn(),
          importJSON: vi.fn(),
          upd: vi.fn(),
          removeAvailableTag: vi.fn(),
          addAvailableAssetClass: vi.fn(),
          renameAvailableAssetClass: vi.fn(),
          removeAvailableAssetClass: vi.fn(),
          mergeAvailableAssetClasses: vi.fn(),
        }}
      />
    );
    const oversized = new window.File(["x"], "oversized.json");
    Object.defineProperty(oversized, "size", { value: 33 * 1024 * 1024 });
    fireEvent.change(view.container.querySelector('input[type="file"]'), {
      target: { files: [oversized] },
    });

    const outcome = screen.getByRole("alert");
    expect(outcome).toHaveAttribute("aria-live", "assertive");
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole("alert")).toBe(outcome);
    vi.useRealTimers();
  });
});

describe("Round 18 picker accessibility", () => {
  it("gives tag pickers popup state, initial focus, Escape dismissal, and opener restore", async () => {
    render(<TagChips tags={[]} availableTags={["Owner"]} onUpdate={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: /add an existing/i });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("group", { name: /add an existing/i })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Owner" })).toHaveFocus());
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("group", { name: /add an existing/i })).not.toBeInTheDocument();
  });

  it("applies the same popup contract to group tags and asset classes", async () => {
    const view = render(
      <>
        <GroupTagChips
          tags={[]}
          availableTags={["Owner"]}
          onUpdate={vi.fn()}
          groupName="Household"
          groupTagWeights={{}}
          onWeightChange={vi.fn()}
        />
        <AssetClassChip
          value={null}
          inherited={null}
          availableClasses={["Equity"]}
          onChange={vi.fn()}
          onCreateNew={vi.fn()}
        />
      </>
    );
    const triggers = screen.getAllByRole("button", { expanded: false });
    fireEvent.click(triggers[0]);
    expect(screen.getByRole("group", { name: /add an existing/i })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(triggers[0]).toHaveFocus());

    fireEvent.click(triggers[1]);
    expect(triggers[1]).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveFocus());
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    await waitFor(() => expect(triggers[1]).toHaveFocus());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view.unmount();
  });

  it.each([
    ["en", "— (None)"],
    ["pt-BR", "— (Nenhum)"],
  ])("localizes the AssetClassChip clear choice in %s", async (locale, clearLabel) => {
    applyLang(locale);
    render(
      <AssetClassChip
        value="Equity"
        inherited={null}
        availableClasses={["Equity"]}
        onChange={vi.fn()}
        onCreateNew={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(await screen.findByRole("button", { name: clearLabel })).toBeVisible();
  });
});
