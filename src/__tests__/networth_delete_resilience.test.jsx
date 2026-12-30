import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import usePersistedState from "../hooks/usePersistedState";
import { mergeNetWorth } from "../features/networth/persistedMerge";
import { entityIdentityPath } from "../features/networth/entityIdentity";
import { sortSnapshots } from "../features/networth/useNetWorthConfig";
import { installLocalStorage } from "./helpers/installLocalStorage";

const KEY = "meridian:networth";
const STALE_TS = "2099-01-01T00:00:00.000Z";
const TOMBSTONE_TS = "2099-01-02T00:00:00.000Z";
const ZOMBIE_META_TS = "2099-01-03T00:00:00.000Z";
const NEWER_THAN_TOMBSTONE_TS = "2099-01-04T00:00:00.000Z";

const snapshot = (patch = {}) => ({
  id: "snap-x",
  date: "2099-01-31",
  label: "31/01/2099",
  totals: { EUR: 0 },
  persons: {},
  fxRates: {},
  accounts: [],
  cashflows: [],
  categoryAssetClasses: {},
  ...patch,
});

const cfg = (patch = {}) => ({
  baseCurrency: "EUR",
  displayCurrencies: ["EUR"],
  snapshots: [],
  availableTags: [],
  groupTagWeights: {},
  availableAssetClasses: [],
  ...patch,
});

function dispatchStorage(key, value) {
  const event = new window.Event("storage");
  Object.defineProperty(event, "key", { value: key });
  Object.defineProperty(event, "newValue", { value: JSON.stringify(value) });
  window.dispatchEvent(event);
}

function dispatchServerHydration(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
  dispatchStorage(key, value);
}

beforeEach(() => {
  installLocalStorage();
});

describe("Net Worth delete resilience", () => {
  it("sorts same-label snapshots by last_modified_at so the newest sorts last", () => {
    const snapshots = [
      snapshot({ id: "newer", last_modified_at: "2099-01-02T00:00:00.000Z" }),
      snapshot({ id: "older", last_modified_at: "2099-01-01T00:00:00.000Z" }),
    ];

    sortSnapshots(snapshots);

    expect(snapshots.map((snap) => snap.id)).toEqual(["older", "newer"]);
  });

  it("prunes zombie snapshot metadata for tombstoned snapshots", () => {
    const merged = mergeNetWorth(
      cfg({
        snapshots: [snapshot({ id: "live" })],
        snapshotTombstones: { "snap-x": TOMBSTONE_TS },
        _mergeMeta: {
          snapshots: { "snap-x": ZOMBIE_META_TS, live: ZOMBIE_META_TS },
          snapshotFields: {
            "snap-x": { accounts: ZOMBIE_META_TS },
            live: { accounts: ZOMBIE_META_TS },
          },
        },
      }),
      cfg()
    );

    expect(merged._mergeMeta.snapshots["snap-x"]).toBeUndefined();
    expect(merged._mergeMeta.snapshotFields["snap-x"]).toBeUndefined();
    expect(merged._mergeMeta.snapshots.live).toBe(ZOMBIE_META_TS);
    expect(merged._mergeMeta.snapshotFields.live.accounts).toBe(ZOMBIE_META_TS);
  });

  it("keeps a tombstoned snapshot deleted across later stale merge rounds", () => {
    const first = mergeNetWorth(
      cfg({
        snapshotTombstones: { "snap-x": TOMBSTONE_TS },
        _mergeMeta: {
          snapshots: { "snap-x": ZOMBIE_META_TS },
          snapshotFields: { "snap-x": { accounts: ZOMBIE_META_TS } },
        },
      }),
      cfg({
        _mergeMeta: {
          snapshots: { "snap-x": ZOMBIE_META_TS },
          snapshotFields: { "snap-x": { accounts: ZOMBIE_META_TS } },
        },
      })
    );

    expect(first.snapshots.map((snap) => snap.id)).not.toContain("snap-x");
    expect(first._mergeMeta.snapshots["snap-x"]).toBeUndefined();

    const second = mergeNetWorth(
      first,
      cfg({
        snapshots: [snapshot({ id: "snap-x", last_modified_at: STALE_TS })],
        _mergeMeta: {
          snapshots: { "snap-x": ZOMBIE_META_TS },
          snapshotFields: { "snap-x": { accounts: ZOMBIE_META_TS } },
        },
      })
    );

    expect(second.snapshots.map((snap) => snap.id)).not.toContain("snap-x");
    expect(second._mergeMeta.snapshots["snap-x"]).toBeUndefined();
    expect(second._mergeMeta.snapshotFields["snap-x"]).toBeUndefined();
  });

  it("drops a tombstoned snapshot even when its last_modified_at is newer than the tombstone", () => {
    const merged = mergeNetWorth(
      cfg({
        snapshots: [snapshot({ id: "snap-x", last_modified_at: NEWER_THAN_TOMBSTONE_TS })],
        snapshotTombstones: { "snap-x": TOMBSTONE_TS },
        _mergeMeta: {
          snapshots: { "snap-x": NEWER_THAN_TOMBSTONE_TS },
          snapshotFields: { "snap-x": { accounts: NEWER_THAN_TOMBSTONE_TS } },
        },
      }),
      cfg({
        snapshots: [snapshot({ id: "snap-x", last_modified_at: NEWER_THAN_TOMBSTONE_TS })],
        snapshotTombstones: { "snap-x": TOMBSTONE_TS },
        _mergeMeta: {
          snapshots: { "snap-x": NEWER_THAN_TOMBSTONE_TS },
          snapshotFields: { "snap-x": { accounts: NEWER_THAN_TOMBSTONE_TS } },
        },
      })
    );

    expect(merged.snapshots.map((snap) => snap.id)).not.toContain("snap-x");
    expect(merged.snapshotTombstones["snap-x"]).toBe(TOMBSTONE_TS);
    expect(merged._mergeMeta.snapshots["snap-x"]).toBeUndefined();
    expect(merged._mergeMeta.snapshotFields["snap-x"]).toBeUndefined();
  });

  it("preserves entity tombstones and disjoint account edits", () => {
    const baseline = "1970-01-01T00:00:00.001Z";
    const account = (id, name) => ({ id, name, person: "Joint", assetClasses: [] });
    const current = cfg({
      snapshots: [snapshot({ accounts: [account("a", "Alpha edited"), account("b", "Beta")] })],
      _mergeMeta: {
        entityFields: {
          "snapshot:snap-x/account:a": { name: ZOMBIE_META_TS, person: baseline },
          "snapshot:snap-x/account:b": { name: baseline, person: baseline },
        },
      },
    });
    const incoming = cfg({
      snapshots: [snapshot({ accounts: [account("a", "Alpha"), account("b", "Beta edited")] })],
      _mergeMeta: {
        entityFields: {
          "snapshot:snap-x/account:a": { name: baseline, person: baseline },
          "snapshot:snap-x/account:b": { name: NEWER_THAN_TOMBSTONE_TS, person: baseline },
        },
      },
    });

    const merged = mergeNetWorth(current, incoming);
    const accounts = Object.fromEntries(merged.snapshots[0].accounts.map((row) => [row.id, row]));

    expect(accounts.a.name).toBe("Alpha edited");
    expect(accounts.b.name).toBe("Beta edited");
  });

  it("never expires snapshot or cashflow tombstones by wall-clock age", () => {
    const cashflowPath = entityIdentityPath([
      ["snapshot", "snap-x"],
      ["cashflow", "cf-a"],
    ]);
    const merged = mergeNetWorth(
      cfg({
        snapshots: [snapshot({ cashflows: [] })],
        snapshotTombstones: { "deleted-snapshot": "2000-01-01T00:00:00.000Z" },
        _mergeMeta: { entityTombstones: { [cashflowPath]: "2000-01-01T00:00:00.000Z" } },
      }),
      cfg({
        snapshots: [
          snapshot({
            cashflows: [{ id: "cf-a", date: "2099-01-15", amount: 100, currency: "EUR" }],
          }),
        ],
      })
    );

    expect(merged.snapshotTombstones["deleted-snapshot"]).toBe("2000-01-01T00:00:00.000Z");
    expect(merged.snapshots[0].cashflows).toEqual([]);
    expect(merged._mergeMeta.entityTombstones[cashflowPath]).toBe("2000-01-01T00:00:00.000Z");
  });

  it("writes merged storage-event state back to localStorage", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify(
        cfg({
          snapshotTombstones: { "snap-x": TOMBSTONE_TS },
          _mergeMeta: {
            snapshots: { "snap-x": ZOMBIE_META_TS },
            snapshotFields: { "snap-x": { accounts: ZOMBIE_META_TS } },
          },
        })
      )
    );
    const { result } = renderHook(() => usePersistedState(KEY, cfg()));
    const rawServerValue = cfg({
      snapshots: [snapshot({ id: "snap-x", last_modified_at: STALE_TS })],
      _mergeMeta: {
        snapshots: { "snap-x": ZOMBIE_META_TS },
        snapshotFields: { "snap-x": { accounts: ZOMBIE_META_TS } },
      },
    });

    act(() => {
      dispatchServerHydration(KEY, rawServerValue);
    });

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem(KEY));
      expect(stored.snapshotTombstones["snap-x"]).toBe(TOMBSTONE_TS);
      expect(stored.snapshots.map((snap) => snap.id)).not.toContain("snap-x");
      expect(stored._mergeMeta.snapshots["snap-x"]).toBeUndefined();
      expect(result.current[0].snapshots.map((snap) => snap.id)).not.toContain("snap-x");
    });
  });
});
