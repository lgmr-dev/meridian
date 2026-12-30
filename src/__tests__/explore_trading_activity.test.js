import { describe, expect, it } from "vitest";
import { projectExploreRepresentatives } from "../features/strategy/etfRepresentative";
import { validatePersistedExploreResult } from "../features/strategy/strategyResultPersistence";
import {
  exploreResultFixture,
  tradingExploreResultFixture,
} from "../../tests/e2e/fixtures/explore-result";

describe("cached trading activity", () => {
  it.each(["correlation", "most_traded"])("round-trips both choices from a %s run", (method) => {
    const result = JSON.parse(JSON.stringify(tradingExploreResultFixture(method)));
    const before = JSON.stringify(result);
    expect(validatePersistedExploreResult(result)).toBe(true);
    for (const cut of Object.values(result.cluster_cuts)) {
      const view = { ...result, ...cut };
      const medoids = projectExploreRepresentatives(view, "correlation");
      const traded = projectExploreRepresentatives(view, "most_traded");
      const statistics = (r) =>
        r.clusters.map(({ representative: _ignored, ...cluster }) => cluster);
      expect(statistics(medoids)).toEqual(statistics(traded));
      for (const key of [
        "linkage_matrix",
        "correlation_matrix",
        "stability",
        "silhouette_score",
        "cluster_labels",
      ])
        expect(medoids[key]).toBe(traded[key]);
      expect(medoids.clusters[0].representative).toBe("AAA");
      expect(traded.clusters[0].representative).toBe("BBB");
    }
    expect(JSON.stringify(result)).toBe(before);
  });

  it.each([
    [
      "missing snapshot",
      (r) => {
        delete r.representative_volume;
      },
    ],
    [
      "wrong provider",
      (r) => {
        r.representative_volume.provider = "sharadar";
      },
    ],
    [
      "wrong currency",
      (r) => {
        r.representative_volume.currency = "EUR";
      },
    ],
    [
      "wrong method",
      (r) => {
        r.representative_volume.method = "totalAssets";
      },
    ],
    [
      "short window",
      (r) => {
        r.representative_volume.sessions.pop();
      },
    ],
    [
      "duplicate session",
      (r) => {
        r.representative_volume.sessions[1] = r.representative_volume.sessions[0];
      },
    ],
    [
      "weekend",
      (r) => {
        r.representative_volume.sessions[0] = "2019-10-05";
      },
    ],
    [
      "future session",
      (r) => {
        r.representative_volume.sessions[59] = "2020-01-01";
      },
    ],
    [
      "invalid cutoff",
      (r) => {
        r.history_end = r.representative_volume.history_end = "2019-02-30";
      },
    ],
    [
      "missing member",
      (r) => {
        delete r.representative_volume.observations.AAA;
      },
    ],
    [
      "extra member",
      (r) => {
        r.representative_volume.observations.OTHER = r.representative_volume.observations.AAA;
      },
    ],
    [
      "invalid value",
      (r) => {
        r.representative_volume.observations.AAA.value = 1e9;
      },
    ],
    [
      "short evidence",
      (r) => {
        r.representative_volume.observations.AAA.daily_dollar_volume.pop();
      },
    ],
    [
      "zero evidence",
      (r) => {
        r.representative_volume.observations.AAA.daily_dollar_volume[0] = 0;
      },
    ],
    [
      "NaN evidence",
      (r) => {
        r.representative_volume.observations.AAA.daily_dollar_volume[0] = NaN;
      },
    ],
    [
      "infinite evidence",
      (r) => {
        r.representative_volume.observations.AAA.daily_dollar_volume[0] = Infinity;
      },
    ],
    [
      "wrong winner",
      (r) => {
        r.clusters[0].representative = "AAA";
      },
    ],
    [
      "wrong cut winner",
      (r) => {
        r.cluster_cuts[1].clusters[0].representative = "AAA";
      },
    ],
    [
      "conflicting selection",
      (r) => {
        r.representative_selection = { ...r.representative_volume, provider: "sharadar" };
      },
    ],
  ])("rejects %s instead of trusting a saved ranking", (_label, mutate) => {
    const result = tradingExploreResultFixture();
    mutate(result);
    expect(validatePersistedExploreResult(result)).toBe(false);
  });

  it("does not require new volume fields from a legacy result", () => {
    const legacy = exploreResultFixture();
    expect(validatePersistedExploreResult(legacy)).toBe(true);
    expect(
      projectExploreRepresentatives(legacy, "most_traded").clusters[0].representative
    ).toBeNull();
    expect(projectExploreRepresentatives(legacy, "correlation").clusters[0].representative).toBe(
      "AAA"
    );
  });

  it("uses available members, breaks exact ties lexically and leaves wholly missing groups blank", () => {
    const result = tradingExploreResultFixture();
    const rows = result.representative_volume.observations;
    rows.BBB = { ...rows.AAA };
    rows.DDD = { status: "missing_volume", value: null, daily_dollar_volume: null };
    for (const cut of Object.values(result.cluster_cuts)) {
      for (const cluster of cut.clusters)
        cluster.representative = cluster.tickers.includes("CCC")
          ? "CCC"
          : cluster.tickers.includes("AAA")
            ? "AAA"
            : null;
    }
    expect(validatePersistedExploreResult(result)).toBe(true);
    const cut = projectExploreRepresentatives(
      { ...result, ...result.cluster_cuts[3] },
      "most_traded"
    );
    expect(cut.clusters.map((c) => c.representative)).toEqual(["AAA", "CCC", null]);
  });
});
