import { describe, expect, it } from "vitest";

import { mergeNetWorth } from "../features/networth/persistedMerge";
import {
  collectionIdentityPath,
  entityChildSegments,
  entityIdentityPath,
} from "../features/networth/entityIdentity";
import { validateNetWorthPersistedConfig } from "../features/networth/useNetWorthConfig";

const snapshotSegments = [["snapshot", "snapshot-1"]];
const accountSegments = entityChildSegments(snapshotSegments, "account", "account-1");
const sourceClassSegments = entityChildSegments(accountSegments, "assetClass", "class-a");
const sourceHoldingPath = entityIdentityPath(
  entityChildSegments(sourceClassSegments, "holding", "holding-1")
);

function holding() {
  return {
    id: "holding-1",
    ticker: "SYN",
    currency: "EUR",
    qty: 1,
    currentValue: 100,
    costBasis: 80,
    costBasisKnown: true,
    target: 100,
  };
}

function branch(assetClassId, timestamp, { withLocation = true, location = assetClassId } = {}) {
  const classes = ["class-a", "class-b", "class-c"].map((id) => ({
    id,
    name: id,
    target: id === assetClassId ? 100 : 0,
    holdings: id === assetClassId ? [holding()] : [],
  }));
  const locationMeta = !withLocation
    ? {}
    : {
        holdingLocations: {
          "snapshot-1": {
            "account-1": {
              "holding-1": { assetClassId: location, timestamp },
            },
          },
        },
      };
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR"],
    availableTags: [],
    availableAssetClasses: ["class-a", "class-b", "class-c"],
    groupTagWeights: {},
    snapshots: [
      {
        id: "snapshot-1",
        date: "2026-01-31",
        label: "31/01/2026",
        accounts: [
          {
            id: "account-1",
            name: "Synthetic",
            person: "Synthetic",
            category: "Broker",
            baseCurrency: "EUR",
            cash: 0,
            cashCurrency: "EUR",
            assetClasses: classes,
          },
        ],
        cashflows: [],
        groupTags: {},
        groupTagWeights: {},
        categoryTags: {},
        categoryAssetClasses: {},
        fxRates: {},
      },
    ],
    _mergeMeta: {
      entityTombstones: { [sourceHoldingPath]: timestamp },
      collectionOrders: {
        [collectionIdentityPath(sourceClassSegments, "holding")]: timestamp,
        [collectionIdentityPath(
          entityChildSegments(accountSegments, "assetClass", assetClassId),
          "holding"
        )]: timestamp,
      },
      ...locationMeta,
    },
  };
}

function liveHoldingClasses(config) {
  return config.snapshots[0].accounts[0].assetClasses
    .filter((assetClass) => assetClass.holdings.length > 0)
    .map((assetClass) => assetClass.id);
}

function holdingInClass(config, assetClassId) {
  return config.snapshots[0].accounts[0].assetClasses.find(
    (assetClass) => assetClass.id === assetClassId
  ).holdings[0];
}

function stampHoldingField(config, assetClassId, field, timestamp) {
  const assetClassSegments = entityChildSegments(accountSegments, "assetClass", assetClassId);
  const holdingPath = entityIdentityPath(
    entityChildSegments(assetClassSegments, "holding", "holding-1")
  );
  config._mergeMeta.entityFields ||= {};
  config._mergeMeta.entityFields[holdingPath] ||= {};
  config._mergeMeta.entityFields[holdingPath][field] = timestamp;
  return config;
}

function renameDestination(config, previousId, nextId) {
  const assetClass = config.snapshots[0].accounts[0].assetClasses.find(
    (candidate) => candidate.id === previousId
  );
  assetClass.id = nextId;
  assetClass.name = nextId;
  config._mergeMeta.holdingLocations["snapshot-1"]["account-1"]["holding-1"].assetClassId = nextId;
  return config;
}

function renameHoldingIdentity(config, nextId) {
  for (const assetClass of config.snapshots[0].accounts[0].assetClasses) {
    for (const item of assetClass.holdings) item.id = nextId;
  }
  const holdings = config._mergeMeta.holdingLocations["snapshot-1"]["account-1"];
  const location = holdings["holding-1"];
  delete holdings["holding-1"];
  Object.defineProperty(holdings, nextId, {
    value: location,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return config;
}

describe("Net Worth round-thirteen material regressions", () => {
  it("converges concurrent cross-class moves on the newer parent-independent location", () => {
    const older = branch("class-b", "nwts:100");
    const newer = branch("class-c", "nwts:101");

    for (const merged of [mergeNetWorth(older, newer), mergeNetWorth(newer, older)]) {
      expect(liveHoldingClasses(merged)).toEqual(["class-c"]);
      expect(merged._mergeMeta.holdingLocations["snapshot-1"]["account-1"]["holding-1"]).toEqual({
        assetClassId: "class-c",
        timestamp: "nwts:101",
      });
    }
  });

  it("uses one order-independent destination for equal relocation timestamps", () => {
    const left = branch("class-b", "nwts:100");
    const right = branch("class-c", "nwts:100");

    expect(liveHoldingClasses(mergeNetWorth(left, right))).toEqual(["class-b"]);
    expect(liveHoldingClasses(mergeNetWorth(right, left))).toEqual(["class-b"]);
  });

  it("uses the same Unicode code-point tie order as the backend", () => {
    const privateUse = renameDestination(branch("class-b", "nwts:100"), "class-b", "\uE000");
    const astral = renameDestination(branch("class-c", "nwts:100"), "class-c", "😀");

    expect(liveHoldingClasses(mergeNetWorth(privateUse, astral))).toEqual(["\uE000"]);
    expect(liveHoldingClasses(mergeNetWorth(astral, privateUse))).toEqual(["\uE000"]);
  });

  it("keeps prototype-like holding identities own-property-safe", () => {
    const older = renameHoldingIdentity(branch("class-b", "nwts:100"), "__proto__");
    const newer = renameHoldingIdentity(branch("class-c", "nwts:101"), "__proto__");

    expect(liveHoldingClasses(mergeNetWorth(older, newer))).toEqual(["class-c"]);
    expect(liveHoldingClasses(mergeNetWorth(newer, older))).toEqual(["class-c"]);
  });

  it("lets an equal-time deletion win instead of resurrecting a moved holding", () => {
    const moved = branch("class-c", "nwts:100");
    const deleted = branch("class-a", "nwts:100", { location: null });
    deleted.snapshots[0].accounts[0].assetClasses[0].holdings = [];

    expect(liveHoldingClasses(mergeNetWorth(moved, deleted))).toEqual([]);
    expect(liveHoldingClasses(mergeNetWorth(deleted, moved))).toEqual([]);
  });

  it("allows a newer winning relocation back into a previously tombstoned class", () => {
    const movedAway = branch("class-b", "nwts:100");
    const movedBack = branch("class-a", "nwts:200");
    movedBack._mergeMeta.entityTombstones[sourceHoldingPath] = "nwts:100";

    expect(liveHoldingClasses(mergeNetWorth(movedAway, movedBack))).toEqual(["class-a"]);
    expect(liveHoldingClasses(mergeNetWorth(movedBack, movedAway))).toEqual(["class-a"]);
  });

  it("preserves a newer concurrent holding-field edit at the winning destination", () => {
    const moved = stampHoldingField(branch("class-b", "nwts:200"), "class-b", "qty", "nwts:10");
    const edited = stampHoldingField(branch("class-a", "nwts:100"), "class-a", "qty", "nwts:150");
    holdingInClass(edited, "class-a").qty = 5;

    for (const merged of [mergeNetWorth(moved, edited), mergeNetWorth(edited, moved)]) {
      expect(liveHoldingClasses(merged)).toEqual(["class-b"]);
      expect(holdingInClass(merged, "class-b").qty).toBe(5);
    }
  });

  it("keeps a field edited as part of the winning relocation", () => {
    const movedAndEdited = stampHoldingField(
      branch("class-b", "nwts:200"),
      "class-b",
      "qty",
      "nwts:200"
    );
    holdingInClass(movedAndEdited, "class-b").qty = 8;
    const concurrent = stampHoldingField(
      branch("class-a", "nwts:100"),
      "class-a",
      "qty",
      "nwts:150"
    );
    holdingInClass(concurrent, "class-a").qty = 5;

    for (const merged of [
      mergeNetWorth(movedAndEdited, concurrent),
      mergeNetWorth(concurrent, movedAndEdited),
    ]) {
      expect(liveHoldingClasses(merged)).toEqual(["class-b"]);
      expect(holdingInClass(merged, "class-b").qty).toBe(8);
    }
  });

  it("fails closed for irreconcilable legacy cross-parent duplicates", () => {
    const left = branch("class-b", "nwts:100", { withLocation: false });
    const right = branch("class-c", "nwts:101", { withLocation: false });

    expect(() => mergeNetWorth(left, right)).toThrow(/legacy holding location is ambiguous/);
  });

  it("orders every authored location after the implicit legacy baseline", () => {
    const legacy = branch("class-b", "nwts:50", { withLocation: false });
    const authored = branch("class-c", "nwts:100");

    expect(liveHoldingClasses(mergeNetWorth(legacy, authored))).toEqual(["class-c"]);
    expect(liveHoldingClasses(mergeNetWorth(authored, legacy))).toEqual(["class-c"]);
  });

  it("accepts legacy shapes without location metadata but rejects account-wide duplicate IDs", () => {
    const legacy = branch("class-b", "nwts:100", { withLocation: false });
    expect(validateNetWorthPersistedConfig(legacy)).toBe(true);

    legacy.snapshots[0].accounts[0].assetClasses[2].holdings = [holding()];
    expect(validateNetWorthPersistedConfig(legacy)).toBe(false);

    const inconsistent = branch("class-b", "nwts:100");
    inconsistent._mergeMeta.holdingLocations["snapshot-1"]["account-1"]["holding-1"].assetClassId =
      "class-c";
    expect(validateNetWorthPersistedConfig(inconsistent)).toBe(false);
  });
});
