import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  assetClassEntries,
  buildAssetClassBreakdownData,
} from "../features/networth/assetClassAllocation";
import {
  buildNetWorthDirtyMap,
  computeTotalEquity,
  rebaseNetWorthDraft,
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

function snapshot(patch = {}) {
  return {
    id: "snap-1",
    date: "2026-01-31",
    label: "31/01/2026",
    totals: { EUR: 100 },
    persons: {},
    fxRates: {},
    accounts: [],
    cashflows: [],
    groupTags: {},
    groupTagWeights: {},
    categoryTags: {},
    categoryAssetClasses: {},
    ...patch,
  };
}

function config(patch = {}) {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    snapshots: [],
    availableTags: [],
    groupTagWeights: {},
    availableAssetClasses: [],
    ...patch,
  };
}

beforeEach(() => installLocalStorage());

describe("Net Worth round-three material regressions", () => {
  it("treats reserved owner, tag, category, and class labels as data", () => {
    const snap = snapshot({
      groupTags: JSON.parse('{"__proto__":["constructor"]}'),
      groupTagWeights: JSON.parse('{"__proto__":{"constructor":0.5}}'),
      accounts: [
        {
          id: "account-1",
          person: "__proto__",
          category: "constructor",
          name: "Synthetic",
          EUR: 100,
          assetClass: "__proto__",
          tags: ["toString"],
          assetClasses: [],
        },
      ],
    });

    const equity = computeTotalEquity(snap, {}, ["EUR"]);
    const classes = buildAssetClassBreakdownData({
      snap,
      currencies: ["EUR"],
      baseCurrency: "EUR",
    });

    expect(Object.prototype.hasOwnProperty.call(equity, "constructor")).toBe(true);
    expect(equity.constructor.EUR).toBe(50);
    const reservedClass = assetClassEntries(classes).find(
      ([, data]) => data.name === "__proto__"
    )[1];
    expect(reservedClass.total.EUR).toBe(100);
    expect(reservedClass.groups[0].group).toBe("__proto__");
    expect(reservedClass.groups[0].categories[0].name).toBe("constructor");
  });

  it("persists reserved hierarchy metadata without rewriting the global history fallback", () => {
    const initial = config({
      snapshots: [
        snapshot({
          groupTags: { Owner: ["Beneficiary"] },
          groupTagWeights: { Owner: { Beneficiary: 0.5 } },
          accounts: [
            {
              id: "account-1",
              person: "Owner",
              category: "Broker",
              name: "Synthetic",
              EUR: 100,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
      ],
      groupTagWeights: { Owner: { Beneficiary: 0.5 } },
    });
    localStorage.setItem("meridian:networth", JSON.stringify(initial));
    const { result } = renderHook(() => useNetWorthConfig());

    act(() => result.current.renameGroup(0, "Owner", "__proto__"));
    act(() => result.current.updateGroupTags(0, "__proto__", ["constructor"]));
    act(() => result.current.updateGroupTagWeight(0, "__proto__", "constructor", 0.5));

    const next = result.current.cfg;
    expect(next.snapshots[0].accounts[0].person).toBe("__proto__");
    expect(Object.prototype.hasOwnProperty.call(next.snapshots[0].groupTags, "__proto__")).toBe(
      true
    );
    expect(next.snapshots[0].groupTags.__proto__).toEqual(["constructor"]);
    expect(next.snapshots[0].groupTagWeights.__proto__.constructor).toBe(0.5);
    expect(next.groupTagWeights.Owner.Beneficiary).toBe(0.5);
  });

  it("hydrates, rebases, and marks reserved hierarchy keys as own data", () => {
    const base = config({
      snapshots: [
        snapshot({
          groupTags: JSON.parse('{"__proto__":["constructor"]}'),
          groupTagWeights: JSON.parse('{"__proto__":{"constructor":0.5}}'),
          accounts: [
            {
              id: "account-1",
              person: "__proto__",
              category: "constructor",
              name: "Synthetic",
              EUR: 100,
              tags: [],
              assetClasses: [],
            },
          ],
        }),
      ],
      groupTagWeights: JSON.parse('{"__proto__":{"constructor":0.5}}'),
    });
    localStorage.setItem("meridian:networth", JSON.stringify(base));

    const { result } = renderHook(() => useNetWorthConfig());
    expect(
      Object.prototype.hasOwnProperty.call(result.current.cfg.groupTagWeights, "__proto__")
    ).toBe(true);
    expect(result.current.cfg.groupTagWeights.__proto__.constructor).toBe(0.5);

    const local = JSON.parse(JSON.stringify(base));
    local.snapshots[0].groupTags.__proto__ = ["toString"];
    const incoming = JSON.parse(JSON.stringify(base));
    incoming.availableTags = ["remote"];
    const rebased = rebaseNetWorthDraft(base, local, incoming);
    expect(rebased.conflicts).toEqual([]);
    expect(
      Object.prototype.hasOwnProperty.call(rebased.value.snapshots[0].groupTags, "__proto__")
    ).toBe(true);
    expect(rebased.value.snapshots[0].groupTags.__proto__).toEqual(["toString"]);
    expect(rebased.value.availableTags).toEqual(["remote"]);

    const dirty = buildNetWorthDirtyMap(local, base);
    expect(Object.prototype.hasOwnProperty.call(dirty.persons, "__proto__")).toBe(true);
    expect(dirty.persons.__proto__).toBe(true);
  });

  it("keeps frontend cashflow validation strict for the backend canonical shape", () => {
    const valid = config({
      snapshots: [
        snapshot({
          cashflows: [
            {
              id: "cashflow-1",
              date: "2026-01-15",
              amount: 0,
              currency: "EUR",
            },
          ],
        }),
      ],
    });
    const invalid = JSON.parse(JSON.stringify(valid));
    invalid.snapshots[0].cashflows[0].amount = null;

    expect(validateNetWorthPersistedConfig(valid)).toBe(true);
    expect(validateNetWorthPersistedConfig(invalid)).toBe(false);
  });
});
