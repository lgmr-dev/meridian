export function safeBudgetAdd(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  const result = left + right;
  return Number.isFinite(result) ? result : null;
}

export function safeBudgetMultiply(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  const result = left * right;
  return Number.isFinite(result) ? result : null;
}

export function safeBudgetDivide(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return null;
  }
  const result = numerator / denominator;
  return Number.isFinite(result) ? result : null;
}

export function safeBudgetSum(values) {
  let total = 0;
  for (const value of values) {
    total = safeBudgetAdd(total, value);
    if (total === null) return null;
  }
  return total;
}
