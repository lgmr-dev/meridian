import { describe, expect, it } from "vitest";
import {
  correlationRepresentative,
  projectExploreRepresentatives,
} from "../features/strategy/etfRepresentative";
import {
  validatePersistedExploreResult,
  validateEtfAssetsSnapshot,
} from "../features/strategy/strategyResultPersistence";
import {
  exploreResultMatchesRequest,
  withStrategyProvenance,
} from "../features/strategy/resultProvenance";
import {
  exploreResultFixture,
  etfAumExploreResultFixture,
} from "../../tests/e2e/fixtures/explore-result";

describe("cached Explore representatives", () => {
  it("uses distance medoids, not the largest average correlation, in leaf-order matrices", () => {
    const tickers = ["D", "B", "A", "C"];
    const angles = { A: 0, B: 0.1, C: 0.3, D: 2 };
    const result = {
      tickers,
      tickers_original_order: ["A", "B", "C", "D"],
      representative_selection: { method: "largest_etf_share_class_assets" },
      correlation_matrix: tickers.map((a) => tickers.map((b) => Math.cos(angles[a] - angles[b]))),
    };
    expect(correlationRepresentative({ tickers: [...tickers] }, result)).toBe("B");
    const sums = result.correlation_matrix.map((row) => row.reduce((sum, r) => sum + r, 0));
    expect(sums[tickers.indexOf("C")]).toBeGreaterThan(sums[tickers.indexOf("B")]);
  });

  it("preserves the engine's canonical medoid, singleton and original-order tie decisions", () => {
    const value = etfAumExploreResultFixture();
    value.tickers_original_order = ["BBB", "AAA", "CCC", "DDD"];
    expect(correlationRepresentative(value.clusters[0], value)).toBe("BBB");
    expect(correlationRepresentative({ tickers: ["DDD"] }, value)).toBe("DDD");
    expect(
      correlationRepresentative({ ...value.clusters[0], correlation_representative: "AAA" }, value)
    ).toBe("AAA");
    value.correlation_matrix[0][1] = null;
    expect(correlationRepresentative(value.clusters[0], value)).toBeNull();
    expect(correlationRepresentative({ tickers: [] }, value)).toBeNull();
  });

  it("changes only presentation at every cut and preserves the original snapshot", () => {
    const value = etfAumExploreResultFixture();
    const bytes = JSON.stringify(value);
    for (const cut of Object.values(value.cluster_cuts)) {
      const view = { ...value, ...cut };
      const correlation = projectExploreRepresentatives(view, "correlation");
      const aum = projectExploreRepresentatives(view, "etf_aum");
      const summaries = (r) =>
        r.clusters.map(({ representative: _representative, ...cluster }) => cluster);
      expect(summaries(correlation)).toEqual(summaries(aum));
      for (const key of [
        "linkage_matrix",
        "correlation_matrix",
        "stability",
        "silhouette_score",
        "cluster_labels",
      ])
        expect(correlation[key]).toBe(aum[key]);
    }
    expect(JSON.stringify(value)).toBe(bytes);
  });

  it("validates optional display assets without rewriting original correlation provenance", () => {
    const value = exploreResultFixture();
    value.provenance.request = { representative_method: "correlation" };
    expect(validatePersistedExploreResult(value)).toBe(true);
    value.representative_assets = {
      ...etfAumExploreResultFixture().representative_selection,
      ranking_policy: "largest_available_reported",
    };
    expect(validatePersistedExploreResult(value)).toBe(true);
    expect(projectExploreRepresentatives(value, "etf_aum").clusters[0].representative).toBe("BBB");
    expect(value.clusters[0].representative).toBe("AAA");
    delete value.representative_assets.observations.BBB;
    expect(validatePersistedExploreResult(value)).toBe(false);
  });

  it.each([null, { method: "largest_reported_fund_assets" }])(
    "rejects malformed supplement %j",
    (snapshot) => {
      expect(validateEtfAssetsSnapshot(snapshot, ["AAA"])).toBe(false);
      expect(
        validatePersistedExploreResult({
          ...exploreResultFixture(),
          representative_assets: snapshot,
        })
      ).toBe(false);
    }
  );

  it("rejects malformed or out-of-cluster canonical medoids", () => {
    for (const invalid of [null, "OUTSIDE"]) {
      const value = exploreResultFixture();
      value.clusters[0].correlation_representative = invalid;
      expect(validatePersistedExploreResult(value)).toBe(false);
    }
  });

  it("excludes only the valid display choice from freshness, never computation or source identity", () => {
    const payload = {
      representative_method: "etf_aum",
      denomination: "EUR",
      data_source: "sharadar",
      n_clusters: 0,
      _client_category_selection: "all",
    };
    const saved = withStrategyProvenance(exploreResultFixture(), payload);
    expect(
      exploreResultMatchesRequest(saved, { ...payload, representative_method: "correlation" })
    ).toBe(true);
    for (const patch of [
      { denomination: "USD" },
      { n_clusters: 3 },
      { data_source: "yfinance" },
      { _client_category_selection: "none" },
      { representative_method: null },
    ])
      expect(exploreResultMatchesRequest(saved, { ...payload, ...patch })).toBe(false);
    expect(
      exploreResultMatchesRequest({ ...saved, _client_source_manifest_sha256: "older" }, payload)
    ).toBe(false);
    expect(saved._request_payload).toEqual(payload);
  });
});
