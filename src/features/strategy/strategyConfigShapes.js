function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isValidBacktestWeightsShape(weights) {
  return (
    Array.isArray(weights) &&
    weights.every((row) => isRecord(row) && typeof row.ticker === "string")
  );
}

export function isValidOptimizeTickersShape(tickers) {
  return (
    Array.isArray(tickers) &&
    tickers.every((row) => isRecord(row) && typeof row.ticker === "string")
  );
}

export function isValidOptimizeGroupsShape(groups) {
  return (
    Array.isArray(groups) && groups.every((row) => isRecord(row) && typeof row.name === "string")
  );
}

export function isValidBLViewsShape(views) {
  return Array.isArray(views) && views.every(isRecord);
}

export function isValidExploreCategoriesShape(categories) {
  return Array.isArray(categories) && categories.every((category) => typeof category === "string");
}
