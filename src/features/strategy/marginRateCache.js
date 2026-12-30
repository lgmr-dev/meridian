const SCHEMA_VERSION = 1;
const STORAGE_PREFIX = "meridian:strategy:margin-rate:";

function storageKey(currency) {
  return `${STORAGE_PREFIX}${currency}`;
}

function finiteInRange(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

export function normalizeMarginRateQuote(value, expectedCurrency) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.currency !== expectedCurrency) return null;
  if (!finiteInRange(value.benchmark, -1, 1)) return null;
  if (!finiteInRange(value.spread, 0, 0.1)) return null;
  if (!finiteInRange(value.total, -1, 1)) return null;
  if (Math.abs(value.benchmark + value.spread - value.total) > 1e-9) return null;
  if (typeof value.source !== "string" || value.source.length < 1 || value.source.length > 80) {
    return null;
  }
  if (typeof value.as_of !== "string" || value.as_of.length > 32) return null;
  return {
    benchmark: value.benchmark,
    spread: value.spread,
    total: value.total,
    source: value.source,
    as_of: value.as_of,
    currency: expectedCurrency,
  };
}

export function readMarginRateQuote(currency) {
  const key = storageKey(currency);
  try {
    const stored = JSON.parse(window.localStorage.getItem(key));
    if (stored?.schema_version !== SCHEMA_VERSION) throw new Error("unsupported schema");
    const quote = normalizeMarginRateQuote(stored, currency);
    if (!quote) throw new Error("invalid quote");
    return quote;
  } catch {
    try {
      window.localStorage.removeItem(key);
    } catch {}
    return null;
  }
}

export function writeMarginRateQuote(quote) {
  const normalized = normalizeMarginRateQuote(quote, quote?.currency);
  if (!normalized) return false;
  try {
    window.localStorage.setItem(
      storageKey(normalized.currency),
      JSON.stringify({ schema_version: SCHEMA_VERSION, ...normalized })
    );
    return true;
  } catch {
    return false;
  }
}
