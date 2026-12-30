import { largestAvailableValue } from "./etfRepresentative";

export const STRATEGY_RESULT_MAX_PERSISTED_CHARACTERS = 384 * 1024;

export const STRATEGY_RESULT_STORAGE_KEYS = Object.freeze({
  backtest: "meridian:portfolio:result:backtest",
  optimize: "meridian:portfolio:result:optimize",
  explore: "meridian:portfolio:result:explore",
});

export const EXPLORE_SESSION_ONLY_FIELDS = ["stability.co_association_matrix"];

export function compactExploreResultForPersistence(result) {
  if (!result?.stability?.co_association_matrix) return result;

  const persistedStability = { ...result.stability };
  delete persistedStability.co_association_matrix;
  const priorOmissions = Array.isArray(result._persistence?.omitted_fields)
    ? result._persistence.omitted_fields
    : [];

  return {
    ...result,
    stability: persistedStability,
    _persistence: {
      schema_version: 1,
      ...result._persistence,
      omitted_fields: [...new Set([...priorOmissions, ...EXPLORE_SESSION_ONLY_FIELDS])],
    },
  };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasArrayFields(value, fields) {
  return fields.every((field) => Array.isArray(value[field]));
}

function hasValidComparisons(value) {
  if (value.comparisons == null) return true;
  if (!isRecord(value.comparisons)) return false;
  return Object.values(value.comparisons).every(
    (comparison) => isRecord(comparison) && isRecord(comparison.stats)
  );
}

export function validatePersistedBacktestResult(value) {
  if (value === null) return true;
  return (
    isRecord(value) &&
    isRecord(value.stats) &&
    hasArrayFields(value, [
      "dates",
      "wealth_nominal",
      "wealth_real",
      "drawdown",
      "annual_returns",
      "annual_income",
    ]) &&
    (value.rolling == null || Array.isArray(value.rolling)) &&
    hasValidComparisons(value)
  );
}

export function validatePersistedOptimizeResult(value) {
  if (value === null) return true;
  return (
    isRecord(value) &&
    isRecord(value.stats) &&
    isRecord(value.portfolio_stats) &&
    isRecord(value.optimal_weights) &&
    hasArrayFields(value, [
      "frontier",
      "individual_assets",
      "dates",
      "wealth_nominal",
      "wealth_real",
      "drawdown",
      "annual_returns",
      "annual_income",
    ]) &&
    (value.rolling == null || Array.isArray(value.rolling)) &&
    (value.tickers == null || Array.isArray(value.tickers)) &&
    hasValidComparisons(value)
  );
}

export function validatePersistedExploreResult(value) {
  if (value === null) return true;
  return (
    isRecord(value) &&
    hasArrayFields(value, ["tickers", "clusters", "linkage_matrix", "correlation_matrix"]) &&
    isRecord(value.cluster_labels) &&
    Number.isInteger(value.n_clusters) &&
    Number.isFinite(value.silhouette_score) &&
    validateFundRepresentatives(value) &&
    validateTradingActivity(value) &&
    (value.representative_assets === undefined ||
      validateEtfAssetsSnapshot(value.representative_assets, value.tickers_original_order)) &&
    [value.clusters, ...Object.values(value.cluster_cuts || {}).map((cut) => cut?.clusters)].every(
      (clusters) =>
        Array.isArray(clusters) &&
        clusters.every(
          (cluster) =>
            isRecord(cluster) &&
            (cluster.correlation_representative === undefined ||
              (typeof cluster.correlation_representative === "string" &&
                Array.isArray(cluster.tickers) &&
                cluster.tickers.includes(cluster.correlation_representative)))
        )
    ) &&
    (value.cluster_cuts == null || validateExploreCuts(value))
  );
}

function validDay(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value &&
    ![0, 6].includes(new Date(value).getUTCDay())
  );
}

function validateTradingActivity(value) {
  const snapshot = value.representative_volume;
  const selected =
    value.provenance?.request?.representative_method === "most_traded" ||
    value.representative_selection?.method === "median_daily_dollar_volume";
  if (snapshot === undefined) return !selected;
  const tickers = value.tickers_original_order;
  if (
    !isRecord(snapshot) ||
    snapshot.method !== "median_daily_dollar_volume" ||
    !["yfinance", "sharadar"].includes(snapshot.provider) ||
    snapshot.currency !== "USD" ||
    snapshot.window_sessions !== 60 ||
    snapshot.history_end !== value.history_end ||
    typeof snapshot.history_end !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.history_end) ||
    !Number.isFinite(Date.parse(snapshot.history_end)) ||
    new Date(snapshot.history_end).toISOString().slice(0, 10) !== snapshot.history_end ||
    !Array.isArray(snapshot.sessions) ||
    snapshot.sessions.length > 60 ||
    !snapshot.sessions.every(
      (day, i) =>
        validDay(day) && day <= snapshot.history_end && (!i || day > snapshot.sessions[i - 1])
    ) ||
    snapshot.as_of !== (snapshot.sessions.at(-1) ?? null) ||
    !Array.isArray(tickers) ||
    !tickers.length ||
    tickers.length > 250 ||
    !tickers.every((ticker) => typeof ticker === "string") ||
    new Set(tickers).size !== tickers.length ||
    !isRecord(snapshot.observations) ||
    Object.keys(snapshot.observations).length !== tickers.length ||
    (value.provenance?.request?.data_source !== undefined &&
      snapshot.provider !== value.provenance.request.data_source)
  )
    return false;
  if (
    !tickers.every((ticker) => {
      const row = snapshot.observations[ticker];
      if (!isRecord(row)) return false;
      if (row.status === "available") {
        const values = row.daily_dollar_volume;
        if (
          snapshot.sessions.length !== 60 ||
          !Array.isArray(values) ||
          values.length !== 60 ||
          !values.every((v) => Number.isFinite(v) && v > 0)
        )
          return false;
        const sorted = [...values].sort((a, b) => a - b);
        return (
          Number.isFinite(row.value) &&
          row.value > 0 &&
          row.value === sorted[29] / 2 + sorted[30] / 2
        );
      }
      return (
        [
          "missing_volume",
          "invalid_volume",
          "invalid_prices",
          "invalid_dates",
          "missing_sessions",
          "insufficient_history",
        ].includes(row.status) &&
        row.value === null &&
        row.daily_dollar_volume === null
      );
    })
  )
    return false;
  if (!selected) return true;
  const evidence = value.representative_selection;
  if (
    !isRecord(evidence) ||
    evidence.method !== snapshot.method ||
    evidence.provider !== snapshot.provider ||
    evidence.currency !== snapshot.currency ||
    evidence.window_sessions !== snapshot.window_sessions ||
    evidence.history_end !== snapshot.history_end ||
    evidence.as_of !== snapshot.as_of ||
    JSON.stringify(evidence.sessions) !== JSON.stringify(snapshot.sessions) ||
    !isRecord(evidence.observations) ||
    Object.keys(evidence.observations).length !== tickers.length ||
    !tickers.every((ticker) => {
      const row = evidence.observations[ticker],
        expected = snapshot.observations[ticker];
      return (
        isRecord(row) &&
        row.status === expected.status &&
        row.value === expected.value &&
        JSON.stringify(row.daily_dollar_volume) === JSON.stringify(expected.daily_dollar_volume)
      );
    })
  )
    return false;
  return [
    value.clusters,
    ...Object.values(value.cluster_cuts || {}).map((cut) => cut?.clusters),
  ].every(
    (clusters) =>
      Array.isArray(clusters) &&
      clusters.every(
        (cluster) =>
          Array.isArray(cluster?.tickers) &&
          cluster.tickers.length > 0 &&
          cluster.tickers.every((ticker) => tickers.includes(ticker)) &&
          cluster.representative === largestAvailableValue(cluster.tickers, snapshot.observations)
      )
  );
}

export function validateEtfAssetsSnapshot(selection, tickers) {
  return (
    selection?.method === "largest_etf_share_class_assets" &&
    selection.ranking_policy === "largest_available_reported" &&
    validateFundRepresentatives({
      representative_selection: selection,
      tickers_original_order: tickers,
      clusters: [],
    })
  );
}

function validateFundRepresentatives(value) {
  const method = value.provenance?.request?.representative_method;
  if (
    method !== undefined &&
    (!["correlation", "market_cap", "etf_aum", "most_traded"].includes(method) ||
      (method !== "correlation") !== (value.representative_selection !== undefined))
  )
    return false;
  if (
    method === "most_traded" ||
    value.representative_selection?.method === "median_daily_dollar_volume"
  )
    return method === undefined || method === "most_traded";
  if (value.representative_selection === undefined) return true;
  const selection = value.representative_selection;
  const etfAum = selection?.method === "largest_etf_share_class_assets";
  const tickers = value.tickers_original_order;
  if (
    !isRecord(selection) ||
    (selection.ranking_policy !== undefined &&
      (!etfAum || selection.ranking_policy !== "largest_available_reported")) ||
    (etfAum
      ? selection.provider !== "vanguard_comparison" ||
        selection.metric !== "shareClassTotalNetAssets" ||
        selection.source_url !==
          "https://investor.vanguard.com/tools-calculators/etf-fund-comparison-tool"
      : selection.method !== "largest_reported_fund_assets" ||
        selection.provider !== "yfinance" ||
        selection.metric !== "totalAssets") ||
    (method !== undefined && (method === "etf_aum") !== etfAum) ||
    selection.currency !== "USD" ||
    !isRecord(selection.observations) ||
    !Array.isArray(tickers) ||
    !tickers.length ||
    !tickers.every((ticker) => typeof ticker === "string") ||
    new Set(tickers).size !== tickers.length ||
    Object.keys(selection.observations).length !== tickers.length
  )
    return false;
  const observations = selection.observations;
  if (
    !tickers.every((ticker) => {
      const observation = observations[ticker];
      if (!isRecord(observation)) return false;
      if (etfAum) {
        if (observation.as_of !== null) return false;
        if (observation.status === "available") {
          const parsed =
            typeof observation.reported_value === "string" &&
            /^\$([0-9]{1,4})(?:\.([0-9]{1,3}))? ([MBT])$/.exec(observation.reported_value);
          if (!parsed) return false;
          const [, whole, fraction = "", unit] = parsed;
          const precision = { M: 1e6, B: 1e9, T: 1e12 }[unit] / 10 ** fraction.length;
          const amount = Number(whole + fraction) * precision;
          if (observation.value !== amount || observation.precision !== precision) return false;
        } else if (observation.precision !== null || observation.reported_value !== null)
          return false;
      }
      if (observation.status === "available")
        return (
          Number.isFinite(observation.value) &&
          observation.value > 0 &&
          typeof observation.retrieved_at === "string" &&
          /(?:Z|[+-]\d{2}:\d{2})$/.test(observation.retrieved_at) &&
          Number.isFinite(Date.parse(observation.retrieved_at))
        );
      return (
        [
          "provider_unavailable",
          "invalid_metadata",
          "unsupported_currency",
          "missing_assets",
        ].includes(observation.status) &&
        observation.value === null &&
        observation.retrieved_at === null
      );
    })
  )
    return false;
  const groups = [
    value.clusters,
    ...Object.values(value.cluster_cuts || {}).map((cut) => cut?.clusters),
  ];
  return groups.every(
    (clusters) =>
      Array.isArray(clusters) &&
      clusters.every((cluster) => {
        if (
          !Array.isArray(cluster?.tickers) ||
          !cluster.tickers.length ||
          !cluster.tickers.every((ticker) => tickers.includes(ticker))
        )
          return false;
        if (selection.ranking_policy === "largest_available_reported")
          return cluster.representative === largestAvailableValue(cluster.tickers, observations);
        const complete = cluster.tickers.every(
          (ticker) => observations[ticker].status === "available"
        );
        if (!complete) return cluster.representative === null;
        const winner = [...cluster.tickers].sort(
          (a, b) => observations[b].value - observations[a].value || (a < b ? -1 : a > b ? 1 : 0)
        )[0];
        if (!etfAum) return cluster.representative === winner;
        const lower = observations[winner].value - observations[winner].precision;
        const clear = cluster.tickers.every(
          (ticker) =>
            ticker === winner || lower > observations[ticker].value + observations[ticker].precision
        );
        return cluster.representative === (clear ? winner : null);
      })
  );
}

function validateExploreCuts(value) {
  if (!isRecord(value.cluster_cuts) || !Array.isArray(value.tickers_original_order)) return false;
  const tickers = value.tickers_original_order;
  const cuts = Object.entries(value.cluster_cuts);
  if (cuts.length < 1 || cuts.length > 30 || cuts.length >= tickers.length) return false;
  if (new Set(tickers).size !== tickers.length || !tickers.every((t) => typeof t === "string"))
    return false;
  if (
    value.tickers.length !== tickers.length ||
    new Set(value.tickers).size !== tickers.length ||
    !value.tickers.every((t) => tickers.includes(t))
  )
    return false;
  if (
    value.correlation_matrix.length !== tickers.length ||
    !value.correlation_matrix.every(
      (row) =>
        Array.isArray(row) &&
        row.length === tickers.length &&
        row.every((r) => Number.isFinite(r) && Math.abs(r) <= 1)
    )
  )
    return false;
  if (value.linkage_matrix.length !== tickers.length - 1) return false;
  const sizes = tickers.map(() => 1);
  const used = new Set();
  for (const [i, row] of value.linkage_matrix.entries()) {
    if (!Array.isArray(row) || row.length !== 4) return false;
    const [left, right, height, count] = row;
    if (
      ![left, right].every(
        (id) => Number.isInteger(id) && id >= 0 && id < tickers.length + i && !used.has(id)
      ) ||
      left === right
    )
      return false;
    if (!Number.isFinite(height) || height < 0 || count !== sizes[left] + sizes[right])
      return false;
    used.add(left);
    used.add(right);
    sizes.push(count);
  }
  if (!Number.isInteger(value.cluster_count_selection?.target)) return false;
  if (!value.cluster_cuts[value.cluster_count_selection.target]) return false;
  return cuts.every(([key, cut], i) => {
    if (key !== String(i + 1) || !isRecord(cut) || cut.target !== i + 1) return false;
    if (!Array.isArray(cut.clusters) || !isRecord(cut.cluster_labels)) return false;
    if (cut.n_clusters !== cut.clusters.length || cut.n_clusters < 1 || cut.n_clusters > cut.target)
      return false;
    if (!Number.isFinite(cut.silhouette_score) || !isRecord(cut.silhouette_per_ticker))
      return false;
    const members = [];
    const valid = cut.clusters.every((cluster, index) => {
      if (
        !isRecord(cluster) ||
        cluster.id !== index + 1 ||
        !Array.isArray(cluster.tickers) ||
        !cluster.tickers.length
      )
        return false;
      if (
        !Array.isArray(cluster.categories) ||
        !cluster.categories.every((c) => typeof c === "string")
      )
        return false;
      if (
        !cluster.tickers.includes(cluster.representative) &&
        !(value.representative_selection && cluster.representative === null)
      )
        return false;
      if (
        !Number.isFinite(cluster.avg_intra_corr) ||
        Math.abs(cluster.avg_intra_corr) > 1 ||
        !Number.isFinite(cluster.avg_return) ||
        !Number.isFinite(cluster.avg_volatility) ||
        cluster.avg_volatility < 0
      )
        return false;
      members.push(...cluster.tickers);
      return cluster.tickers.every(
        (t) =>
          tickers.includes(t) &&
          cut.cluster_labels[t] === cluster.id &&
          Number.isFinite(cut.silhouette_per_ticker[t])
      );
    });
    if (!valid || members.length !== tickers.length || new Set(members).size !== tickers.length)
      return false;
    if (cut.stability != null) {
      const s = cut.stability;
      if (
        !isRecord(s) ||
        !Number.isInteger(s.n_bootstrap) ||
        s.n_bootstrap < 1 ||
        !isRecord(s.silhouette_distribution)
      )
        return false;
      if (
        ![s.ari_mean, s.ari_p10, s.ari_p90, s.silhouette_distribution.mean].every(Number.isFinite)
      )
        return false;
      if (
        !Array.isArray(s.co_association_matrix) ||
        s.co_association_matrix.length !== tickers.length
      )
        return false;
      if (
        !s.co_association_matrix.every(
          (row) =>
            Array.isArray(row) &&
            row.length === tickers.length &&
            row.every((p) => Number.isFinite(p) && p >= 0 && p <= 1)
        )
      )
        return false;
      if (
        !cut.clusters.every(
          (cluster) =>
            Number.isFinite(cluster.stability) && cluster.stability >= 0 && cluster.stability <= 1
        )
      )
        return false;
    }
    return true;
  });
}

const commonOptions = {
  maxSerializedCharacters: STRATEGY_RESULT_MAX_PERSISTED_CHARACTERS,
  discardStoredOnFailure: true,
};

export const STRATEGY_RESULT_PERSISTENCE_OPTIONS = Object.freeze({
  backtest: Object.freeze({
    ...commonOptions,
    validatePersistedValue: validatePersistedBacktestResult,
  }),
  optimize: Object.freeze({
    ...commonOptions,
    validatePersistedValue: validatePersistedOptimizeResult,
  }),
  explore: Object.freeze({
    ...commonOptions,
    toPersistedValue: compactExploreResultForPersistence,
    validatePersistedValue: validatePersistedExploreResult,
  }),
});
