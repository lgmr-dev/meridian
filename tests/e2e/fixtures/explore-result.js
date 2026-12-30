export function exploreResultFixture() {
  const tickers = ["AAA", "BBB", "CCC", "DDD"];
  const cuts = {};
  for (const target of [1, 2, 3]) {
    const groups =
      target === 1
        ? [tickers]
        : target === 2
          ? [tickers.slice(0, 2), tickers.slice(2)]
          : [tickers.slice(0, 2), ["CCC"], ["DDD"]];
    const labels = Object.fromEntries(
      groups.flatMap((members, i) => members.map((t) => [t, i + 1]))
    );
    cuts[target] = {
      target,
      n_clusters: groups.length,
      cluster_labels: labels,
      clusters: groups.map((members, i) => ({
        id: i + 1,
        tickers: members,
        representative: members[0],
        categories: ["Synthetic"],
        avg_intra_corr: members.length > 1 ? 0.6 : 0,
        avg_return: 0.06 + i / 100,
        avg_volatility: 0.15,
        stability: members.length > 1 ? (target === 1 ? 1 : 0.9) : 0,
      })),
      silhouette_score: target === 1 ? 0 : 0.5,
      silhouette_per_ticker: Object.fromEntries(tickers.map((t) => [t, target === 1 ? 0 : 0.5])),
      stability: {
        n_bootstrap: 10000,
        ari_scores: Array(10000).fill(target === 1 ? 1 : 0.8765432109876543),
        ari_mean: target === 1 ? 1 : 0.8765,
        ari_p10: target === 1 ? 1 : 0.8765,
        ari_p90: target === 1 ? 1 : 0.8765,
        silhouette_distribution: { mean: target === 1 ? 0 : 0.5, std: 0.1, p10: 0.3, p90: 0.7 },
        co_association_matrix: tickers.map((a) =>
          tickers.map((b) => (a === b || target === 1 ? 1 : labels[a] === labels[b] ? 0.9 : 0.1))
        ),
      },
    };
  }
  return {
    ...cuts[2],
    cluster_cuts: cuts,
    tickers,
    tickers_original_order: tickers,
    tickers_dropped: [],
    denomination: "USD",
    elapsed_seconds: 0.2,
    history_months: 120,
    history_start: "2010-01",
    history_end: "2019-12",
    categories: Object.fromEntries(tickers.map((t) => [t, "Synthetic"])),
    names: Object.fromEntries(tickers.map((t) => [t, `Synthetic ${t}`])),
    linkage_matrix: [
      [0, 1, 0.1, 2],
      [2, 3, 0.2, 2],
      [4, 5, 0.8, 4],
    ],
    correlation_matrix: tickers.map((a) => tickers.map((b) => (a === b ? 1 : 0.6))),
    cluster_count_selection: { mode: "fixed", requested: 2, target: 2, actual: 2, clamped: false },
    provenance: { request_sha256: "synthetic-explore-inspection" },
  };
}

export function fundAssetsExploreResultFixture() {
  const result = exploreResultFixture();
  const values = { AAA: 100, BBB: 400, CCC: 200, DDD: 300 };
  result.representative_selection = {
    method: "largest_reported_fund_assets",
    provider: "yfinance",
    metric: "totalAssets",
    currency: "USD",
    observations: Object.fromEntries(
      result.tickers.map((ticker) => [
        ticker,
        {
          value: values[ticker],
          retrieved_at: "2026-01-01T00:00:00+00:00",
          status: "available",
        },
      ])
    ),
  };
  for (const cut of Object.values(result.cluster_cuts)) {
    for (const cluster of cut.clusters) {
      cluster.representative = [...cluster.tickers].sort((a, b) => values[b] - values[a])[0];
    }
  }
  return result;
}

export function etfAumExploreResultFixture() {
  const result = fundAssetsExploreResultFixture();
  const selection = result.representative_selection;
  selection.method = "largest_etf_share_class_assets";
  selection.provider = "vanguard_comparison";
  selection.metric = "shareClassTotalNetAssets";
  selection.source_url = "https://investor.vanguard.com/tools-calculators/etf-fund-comparison-tool";
  for (const record of Object.values(selection.observations)) {
    record.reported_value = `$${record.value}.0 M`;
    record.value *= 1_000_000;
    record.precision = 100_000;
    record.as_of = null;
  }
  return result;
}

export function tradingExploreResultFixture(method = "most_traded", provider = "yfinance") {
  const result = exploreResultFixture();
  result.history_end = "2019-12-31";
  const sessions = [];
  const day = new Date("2019-12-31T00:00:00Z");
  while (sessions.length < 60) {
    if (![0, 6].includes(day.getUTCDay())) sessions.unshift(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() - 1);
  }
  const values = { AAA: 100, BBB: 400, CCC: 200, DDD: 300 };
  result.representative_volume = {
    method: "median_daily_dollar_volume",
    provider,
    currency: "USD",
    window_sessions: 60,
    history_end: result.history_end,
    as_of: sessions.at(-1),
    sessions,
    observations: Object.fromEntries(
      result.tickers.map((ticker) => [
        ticker,
        {
          status: "available",
          value: values[ticker],
          daily_dollar_volume: Array(60).fill(values[ticker]),
        },
      ])
    ),
  };
  result.provenance.request = { representative_method: method, data_source: provider };
  for (const cut of Object.values(result.cluster_cuts)) {
    for (const cluster of cut.clusters) {
      cluster.correlation_representative = cluster.representative;
      if (method === "most_traded")
        cluster.representative = [...cluster.tickers].sort((a, b) => values[b] - values[a])[0];
    }
  }
  if (method === "most_traded") result.representative_selection = result.representative_volume;
  return result;
}

export function denseExploreResultFixture() {
  const result = exploreResultFixture();
  const tickers = Array.from({ length: 128 }, (_, i) => `SYN${String(i).padStart(3, "0")}`);
  delete result.cluster_cuts;
  result.tickers = result.tickers_original_order = tickers;
  result.cluster_labels = Object.fromEntries(tickers.map((t, i) => [t, i < 64 ? 1 : 2]));
  result.categories = Object.fromEntries(tickers.map((t) => [t, "Synthetic"]));
  result.names = Object.fromEntries(tickers.map((t) => [t, `Synthetic ${t}`]));
  result.silhouette_per_ticker = Object.fromEntries(tickers.map((t) => [t, 0.5]));
  result.clusters = [tickers.slice(0, 64), tickers.slice(64)].map((members, i) => ({
    ...result.clusters[i],
    tickers: members,
    representative: members[0],
  }));
  result.correlation_matrix = tickers.map((a) =>
    tickers.map((b) =>
      a === b ? 1 : result.cluster_labels[a] === result.cluster_labels[b] ? 0.8 : 0.1
    )
  );
  result.stability.co_association_matrix = result.correlation_matrix;
  result.linkage_matrix = [];
  let nodes = tickers.map((_, id) => ({ id, count: 1 }));
  let height = 0.1;
  while (nodes.length > 1) {
    const next = [];
    for (let i = 0; i < nodes.length; i += 2) {
      const a = nodes[i],
        b = nodes[i + 1];
      next.push({ id: tickers.length + result.linkage_matrix.length, count: a.count + b.count });
      result.linkage_matrix.push([a.id, b.id, height, a.count + b.count]);
    }
    nodes = next;
    height += 0.1;
  }
  return result;
}
