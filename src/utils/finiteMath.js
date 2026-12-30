export function finiteAdd(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  const result = left + right;
  return Number.isFinite(result) ? result : null;
}

export function finiteSubtract(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  const result = left - right;
  return Number.isFinite(result) ? result : null;
}

export function finiteMultiply(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  const result = left * right;
  return Number.isFinite(result) ? result : null;
}

export function finiteDivide(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return null;
  }
  const result = numerator / denominator;
  return Number.isFinite(result) ? result : null;
}

export function finiteSum(values) {
  let total = 0;
  for (const value of values || []) {
    total = finiteAdd(total, value);
    if (total === null) return null;
  }
  return total;
}

export function roundFiniteToCents(value) {
  if (!Number.isFinite(value)) return null;
  const scaled = finiteMultiply(value, 100);
  if (scaled === null) return value;
  const result = Math.round(scaled) / 100;
  return Number.isFinite(result) ? result : null;
}

export function containsNonFiniteNumber(value, seen = new Set()) {
  if (typeof value === "number") return !Number.isFinite(value);
  if (value === null || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    if (containsNonFiniteNumber(child, seen)) return true;
  }
  return false;
}
