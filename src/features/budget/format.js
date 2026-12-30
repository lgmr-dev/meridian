export function normalizeBudgetSignedZero(value) {
  return Object.is(value, -0) ? 0 : value;
}

export function formatBudgetNumber(
  value,
  lang = "en",
  decimals = 0,
  { parentheses = false, zero = "0" } = {}
) {
  if (value == null || !Number.isFinite(value)) return "—";
  const normalized = normalizeBudgetSignedZero(value);
  if (normalized === 0) return zero;
  const absolute = Math.abs(normalized);
  const formatted = new Intl.NumberFormat(lang, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(absolute);
  if (normalized < 0 && parentheses) return `(${formatted})`;
  return `${normalized < 0 ? "-" : ""}${formatted}`;
}

export function formatBudgetCurrency(value, currency, decimals = 0, lang = "en") {
  if (value == null || !Number.isFinite(value)) return "—";
  const normalized = normalizeBudgetSignedZero(value);
  return new Intl.NumberFormat(lang, {
    style: "currency",
    currency,
    notation: Math.abs(normalized) >= 1000 ? "compact" : "standard",
    minimumFractionDigits: decimals,
    maximumFractionDigits: Math.max(decimals, Math.abs(normalized) >= 1000 ? 1 : decimals),
  }).format(normalized);
}

export function formatBudgetPercent(value, lang = "en", decimals = 1) {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(lang, {
    style: "percent",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(normalizeBudgetSignedZero(value));
}

export function formatBudgetDate(value, lang = "en") {
  const dateOnly = typeof value === "string" ? value.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  const parsed = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : value
      ? new Date(value)
      : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat(lang).format(parsed);
}
