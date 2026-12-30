import { describe, it, expect } from "vitest";
import { listPersonsForSnapshot } from "../features/networth/useNetWorthConfig";

describe("listPersonsForSnapshot", () => {
  it("returns [] when snapshot has no accounts", () => {
    expect(listPersonsForSnapshot({}, {})).toEqual([]);
    expect(listPersonsForSnapshot({ accounts: [] }, {})).toEqual([]);
    expect(listPersonsForSnapshot(null, {})).toEqual([]);
  });

  it("self-owned group → group name is the person", () => {
    const snap = {
      accounts: [
        { person: "Alex", EUR: 1000 },
        { person: "Alex", EUR: 500 },
      ],
      groupTags: {},
    };
    expect(listPersonsForSnapshot(snap, {})).toEqual(["Alex"]);
  });

  it("group with <100% ownership tag → tag is the person, not the group", () => {
    const snap = {
      accounts: [{ person: "Joint", EUR: 1000 }],
      groupTags: { Joint: ["Alex", "Partner"] },
    };
    const groupTagWeights = { Joint: { Alex: 0.6, Partner: 0.4 } };
    const persons = listPersonsForSnapshot(snap, groupTagWeights);
    expect(persons).toContain("Alex");
    expect(persons).toContain("Partner");
    expect(persons).not.toContain("Joint");
  });

  it("ignores 100%-weight tags (those are categorisation, not ownership)", () => {
    const snap = {
      accounts: [{ person: "Alex", EUR: 1000 }],
      groupTags: { Alex: ["Investments"] },
    };
    const groupTagWeights = { Alex: { Investments: 1.0 } };
    expect(listPersonsForSnapshot(snap, groupTagWeights)).toEqual(["Alex"]);
  });

  it("dedupes when one ownership tag appears across multiple groups", () => {
    const snap = {
      accounts: [
        { person: "JointA", EUR: 1000 },
        { person: "JointB", EUR: 500 },
      ],
      groupTags: {
        JointA: ["Alex", "Partner"],
        JointB: ["Alex", "Partner"],
      },
    };
    const groupTagWeights = {
      JointA: { Alex: 0.5, Partner: 0.5 },
      JointB: { Alex: 0.7, Partner: 0.3 },
    };
    const persons = listPersonsForSnapshot(snap, groupTagWeights);
    expect(persons.filter((p) => p === "Alex")).toHaveLength(1);
    expect(persons.filter((p) => p === "Partner")).toHaveLength(1);
  });

  it("filters out empty/null person names", () => {
    const snap = {
      accounts: [{ person: "", EUR: 1000 }],
      groupTags: {},
    };
    expect(listPersonsForSnapshot(snap, {})).toEqual([]);
  });
});
