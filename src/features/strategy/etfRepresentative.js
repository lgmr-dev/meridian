export function largestAvailableValue(tickers, observations) {
  return (
    tickers
      .filter((ticker) => observations[ticker].status === "available")
      .sort(
        (a, b) => observations[b].value - observations[a].value || (a < b ? -1 : a > b ? 1 : 0)
      )[0] ?? null
  );
}

export function cachedEtfAssets(result) {
  return (
    result?.representative_assets ??
    (result?.representative_selection?.method === "largest_etf_share_class_assets"
      ? result.representative_selection
      : null)
  );
}

export function correlationRepresentative(cluster, result) {
  if (cluster.correlation_representative !== undefined) return cluster.correlation_representative;
  if (!result.representative_selection) return cluster.representative;
  const members = (result.tickers_original_order || result.tickers).filter((ticker) =>
    cluster.tickers.includes(ticker)
  );
  const indices = members.map((ticker) => result.tickers.indexOf(ticker));
  if (!indices.length || indices.some((i) => i < 0)) return null;
  let best = null;
  let minimum = Infinity;
  for (let i = 0; i < indices.length; i++) {
    let total = 0;
    for (const j of indices) {
      const correlation = result.correlation_matrix[indices[i]]?.[j];
      if (!Number.isFinite(correlation) || Math.abs(correlation) > 1) return null;
      total += Math.sqrt((1 - correlation) / 2);
    }
    if (total < minimum) {
      minimum = total;
      best = members[i];
    }
  }
  return best;
}

export function projectExploreRepresentatives(view, method) {
  if (!view) return view;
  if (method === "most_traded") {
    const activity = view.representative_volume;
    return {
      ...view,
      representative_selection: activity || {
        method: "median_daily_dollar_volume",
        observations: {},
      },
      clusters: view.clusters.map((cluster) => ({
        ...cluster,
        representative: activity
          ? largestAvailableValue(cluster.tickers, activity.observations)
          : null,
      })),
    };
  }
  const effective = ["correlation", "etf_aum"].includes(method)
    ? method
    : view.representative_selection?.method === "largest_etf_share_class_assets"
      ? "etf_aum"
      : null;
  if (!effective) return view;
  const assets = cachedEtfAssets(view);
  return {
    ...view,
    representative_selection:
      effective === "correlation"
        ? undefined
        : assets || {
            method: "largest_etf_share_class_assets",
            observations: {},
          },
    clusters: view.clusters.map((cluster) => ({
      ...cluster,
      representative:
        effective === "correlation"
          ? correlationRepresentative(cluster, view)
          : assets
            ? largestAvailableValue(cluster.tickers, assets.observations)
            : null,
    })),
  };
}
