const MILESTONE_YEARS = [1, 3, 5, 10, 15, 20, 30, 40, 50, 60];

export function monteCarloMilestoneMonths(simulationMonths) {
  if (!Number.isInteger(simulationMonths) || simulationMonths < 1) return [];
  const milestones = MILESTONE_YEARS.map((year) => year * 12).filter(
    (month) => month <= simulationMonths
  );
  if (!milestones.includes(simulationMonths)) milestones.push(simulationMonths);
  return milestones;
}

export function buildMonteCarloChartData(mcResult) {
  const percentiles = mcResult?.percentiles;
  if (!Array.isArray(percentiles?.p50)) return [];
  const contributions = mcResult?.median_cumulative_contributions_real;
  const rows = percentiles.p50.map((_, month) => ({
    month,
    p50: percentiles.p50[month],
    p90: percentiles.p90?.[month],
    p10: percentiles.p10?.[month],
    p5_95: [percentiles.p5?.[month], percentiles.p95?.[month]],
    p10_90: [percentiles.p10?.[month], percentiles.p90?.[month]],
    p25_75: [percentiles.p25?.[month], percentiles.p75?.[month]],
    ...(Array.isArray(contributions) && contributions.length === percentiles.p50.length
      ? { contributions: contributions[month] }
      : {}),
  }));

  const paths = Array.isArray(mcResult?.sample_paths) ? mcResult.sample_paths : [];
  const explicitMonths =
    Array.isArray(mcResult?.sample_path_months) &&
    paths.every((path) => Array.isArray(path) && path.length === mcResult.sample_path_months.length)
      ? mcResult.sample_path_months
      : null;
  paths.forEach((path, pathIndex) => {
    if (!Array.isArray(path)) return;
    path.forEach((value, valueIndex) => {
      const month = explicitMonths?.[valueIndex] ?? valueIndex * 5;
      if (Number.isInteger(month) && rows[month]) rows[month][`sample_${pathIndex}`] = value;
    });
  });
  return rows;
}
