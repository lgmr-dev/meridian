import { comparePositiveDecimalRatios, publishedPositiveRatio } from "./stockSelectionContract";

function rankDescending(values) {
  const indexed = values.map((v, i) => ({ v: Number.isFinite(v) ? v : null, i }));
  indexed.sort((a, b) => {
    if (a.v == null && b.v == null) return 0;
    if (a.v == null) return 1;
    if (b.v == null) return -1;
    return b.v - a.v;
  });

  const ranks = new Array(values.length);
  let previous = null;
  let previousRank = 0;
  for (let position = 0; position < indexed.length; position++) {
    const item = indexed[position];
    if (item.v == null) {
      ranks[item.i] = values.length + 1;
      continue;
    }
    const rank = previous !== null && item.v === previous ? previousRank : position + 1;
    ranks[item.i] = rank;
    previous = item.v;
    previousRank = rank;
  }
  return ranks;
}

function rankAscending(values) {
  const indexed = values.map((v, i) => ({ v: Number.isFinite(v) ? v : null, i }));
  indexed.sort((a, b) => {
    if (a.v == null && b.v == null) return 0;
    if (a.v == null) return 1;
    if (b.v == null) return -1;
    return a.v - b.v;
  });

  const ranks = new Array(values.length);
  let previous = null;
  let previousRank = 0;
  for (let position = 0; position < indexed.length; position++) {
    const item = indexed[position];
    if (item.v == null) {
      ranks[item.i] = values.length + 1;
      continue;
    }
    const rank = previous !== null && item.v === previous ? previousRank : position + 1;
    ranks[item.i] = rank;
    previous = item.v;
    previousRank = rank;
  }
  return ranks;
}

function rankPositiveDecimalRatios(ratios) {
  const indexed = ratios.map((ratio, i) => {
    const valid =
      ratio != null &&
      comparePositiveDecimalRatios(
        ratio.numerator,
        ratio.denominator,
        ratio.numerator,
        ratio.denominator
      ) === 0;
    return { ratio: valid ? ratio : null, i };
  });
  indexed.sort((a, b) => {
    if (a.ratio == null && b.ratio == null) return 0;
    if (a.ratio == null) return 1;
    if (b.ratio == null) return -1;
    return comparePositiveDecimalRatios(
      a.ratio.numerator,
      a.ratio.denominator,
      b.ratio.numerator,
      b.ratio.denominator
    );
  });

  const ranks = new Array(ratios.length);
  let previous = null;
  let previousRank = 0;
  for (let position = 0; position < indexed.length; position++) {
    const item = indexed[position];
    if (item.ratio == null) {
      ranks[item.i] = ratios.length + 1;
      continue;
    }
    const tied =
      previous != null &&
      comparePositiveDecimalRatios(
        item.ratio.numerator,
        item.ratio.denominator,
        previous.numerator,
        previous.denominator
      ) === 0;
    const rank = tied ? previousRank : position + 1;
    ranks[item.i] = rank;
    previous = item.ratio;
    previousRank = rank;
  }
  return ranks;
}

function getGrowthKey(type) {
  if (type === "reit" || type === "fii") return "earnings_plus_da_momentum";
  return "eps_momentum";
}

export function computeRankings(
  results,
  pillars = { quality: true, growth: true, momentum: true, value: false }
) {
  if (!results || results.length === 0) return results;

  const n = results.length;
  const type = results[0]?.type || "stock";
  const growthKey = getGrowthKey(type);

  const pillarRanks = {};

  if (pillars.quality) {
    pillarRanks.quality = rankDescending(results.map((r) => r.f_score_sma));
  }
  if (pillars.growth) {
    pillarRanks.growth = rankDescending(results.map((r) => r[growthKey]));
  }
  if (pillars.momentum) {
    pillarRanks.momentum = rankDescending(results.map((r) => r.price_momentum));
  }
  if (pillars.value) {
    pillarRanks.value = rankAscending(
      results.map((r) => (r.p_fv != null && r.p_fv > 0 ? r.p_fv : null))
    );
  }

  const enabledPillars = Object.keys(pillarRanks);
  if (enabledPillars.length === 0) {
    return results.map((r) => ({ ...r, rank: null }));
  }

  const rawSums = new Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let hasNull = false;
    for (const key of enabledPillars) {
      const r = pillarRanks[key][i];
      if (r > n) {
        hasNull = true;
        break;
      }
      sum += r;
    }
    rawSums[i] = hasNull ? null : sum;
  }

  const finalRanks = rankAscending(rawSums);

  return results.map((r, i) => ({
    ...r,
    rank_quality: pillarRanks.quality
      ? pillarRanks.quality[i] <= n
        ? pillarRanks.quality[i]
        : null
      : null,
    rank_growth: pillarRanks.growth
      ? pillarRanks.growth[i] <= n
        ? pillarRanks.growth[i]
        : null
      : null,
    rank_momentum: pillarRanks.momentum
      ? pillarRanks.momentum[i] <= n
        ? pillarRanks.momentum[i]
        : null
      : null,
    rank_value: pillarRanks.value
      ? pillarRanks.value[i] <= n
        ? pillarRanks.value[i]
        : null
      : null,
    rank: rawSums[i] != null ? finalRanks[i] : null,
  }));
}

export function buildPfvLookup(valuationResult) {
  const out = {};
  const rows = valuationResult?.results || [];
  for (const v of rows) {
    if (!v?.ticker || v.error) continue;
    const pfv = v.price_to_fair_value;
    const provider = v.data_provenance?.provider;
    if (!Number.isFinite(pfv) || pfv <= 0 || !["yfinance", "sharadar"].includes(provider)) continue;
    out[v.ticker.toUpperCase()] = { p_fv: pfv, provider };
  }
  return out;
}

export function attachPfv(results, pfvLookup) {
  if (!results || results.length === 0) return results;
  const trustedLookup =
    pfvLookup && typeof pfvLookup === "object" && !Array.isArray(pfvLookup) ? pfvLookup : {};
  return results.map((r) => {
    const qualityRow = { ...r };
    delete qualityRow.p_fv;
    const tk = (qualityRow.ticker || "").toUpperCase();
    const evidence = trustedLookup[tk];
    const pfv = evidence?.p_fv;
    return Number.isFinite(pfv) &&
      pfv > 0 &&
      evidence?.provider === qualityRow.data_provenance?.provider
      ? { ...qualityRow, p_fv: pfv }
      : qualityRow;
  });
}

export function computeFIIRankings(results) {
  if (!results || results.length === 0) return results;

  const pvpRatios = results.map((r) =>
    Number.isFinite(r.price) &&
    r.price > 0 &&
    Number.isFinite(r.valor_patrimonial) &&
    r.valor_patrimonial > 0
      ? { numerator: r.price, denominator: r.valor_patrimonial }
      : null
  );
  const pvpValues = pvpRatios.map((ratio) =>
    ratio != null ? ratio.numerator / ratio.denominator : null
  );
  const pvpRanks = rankPositiveDecimalRatios(pvpRatios);

  const ppvValues = results.map((r) =>
    Number.isFinite(r.p_pv_damo) && r.p_pv_damo > 0 ? r.p_pv_damo : null
  );
  const ppvRanks = rankAscending(ppvValues);

  const rawTotals = results.map((_, i) => {
    const pvpScore = pvpValues[i] != null ? pvpRanks[i] : null;
    const ppvScore = ppvValues[i] != null ? ppvRanks[i] : null;
    return pvpScore != null && ppvScore != null ? pvpScore + ppvScore : null;
  });
  const totalRanks = rankAscending(rawTotals);

  return results.map((r, i) => ({
    ...r,
    p_vp_computed:
      pvpValues[i] != null ? publishedPositiveRatio(r.price, r.valor_patrimonial, 2) : null,
    p_vp_score: pvpValues[i] != null ? pvpRanks[i] : null,
    p_pv_score: ppvValues[i] != null ? ppvRanks[i] : null,
    total_score: rawTotals[i],
    total_rank: rawTotals[i] != null ? totalRanks[i] : null,
  }));
}
