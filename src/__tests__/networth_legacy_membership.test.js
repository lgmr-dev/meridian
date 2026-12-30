import { describe, expect, it } from "vitest";
import {
  computeTotalEquity,
  listPersonsForSnapshot,
  validateNetWorthPersistedConfig,
  validateNetWorthWriteConfig,
} from "../features/networth/useNetWorthConfig";

describe("legacy full-membership tag compatibility", () => {
  it.each([1, 100])("preserves full membership at stored weight %s", (weight) => {
    const weights = { Synthetic: { Membership: weight } };
    const snapshot = {
      id: "s",
      date: "2099-01-31",
      accounts: [{ id: "a", person: "Synthetic", EUR: 125 }],
      groupTags: { Synthetic: ["Membership"] },
    };
    for (const scope of ["global", "snapshot", "groupSplits"]) {
      const config = {
        baseCurrency: "EUR",
        displayCurrencies: ["EUR"],
        snapshots: [globalThis.structuredClone(snapshot)],
      };
      if (scope === "snapshot") config.snapshots[0].groupTagWeights = weights;
      else config[scope === "groupSplits" ? "groupSplits" : "groupTagWeights"] = weights;
      const before = JSON.stringify(config);
      expect(validateNetWorthPersistedConfig(config)).toBe(true);
      expect(validateNetWorthWriteConfig(config)).toBe(true);
      expect(listPersonsForSnapshot(config.snapshots[0], weights)).toEqual(["Synthetic"]);
      expect(computeTotalEquity(config.snapshots[0], weights, ["EUR"])).toEqual({
        Synthetic: { EUR: 125 },
      });
      expect(JSON.stringify(config)).toBe(before);
    }
  });

  it.each([-0.1, "100", Infinity])("rejects malformed weight %s", (weight) => {
    expect(
      validateNetWorthPersistedConfig({ groupTagWeights: { Synthetic: { Tag: weight } } })
    ).toBe(false);
  });
});
