import { getActiveLocale } from "../i18n";

const formatters = new Map();

function numberFormat(locale, options) {
  const key = `${locale}|${JSON.stringify(options ?? {})}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}

export function formatNumber(value, options, locale = getActiveLocale()) {
  return numberFormat(locale, options).format(value);
}

export function formatFixed(value, digits, locale = getActiveLocale()) {
  const fixed = value.toFixed(digits);
  if (!Number.isFinite(value)) return fixed;
  return numberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(fixed);
}

export function formatRounded(value, maxDigits, locale = getActiveLocale()) {
  const fixed = value.toFixed(maxDigits);
  if (!Number.isFinite(value)) return String(Number(fixed));
  return numberFormat(locale, {
    maximumFractionDigits: maxDigits,
    useGrouping: false,
    signDisplay: "negative",
  }).format(fixed);
}

export function toCanonicalDecimalText(value, locale = getActiveLocale()) {
  const text = String(value ?? "").trim();
  if (!text) return null;

  const portuguese = locale === "pt-BR";
  const grouped = portuguese
    ? /^[+-]?(?:(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?|,\d+)$/
    : /^[+-]?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?|\.\d+)$/;
  if (!grouped.test(text)) return null;

  return portuguese ? text.replaceAll(".", "").replace(",", ".") : text.replaceAll(",", "");
}

export function toLocaleDecimalText(canonical, locale = getActiveLocale()) {
  const text = String(canonical ?? "");
  return locale === "pt-BR" ? text.replace(".", ",") : text;
}

export function parseLocaleNumber(value, locale = getActiveLocale()) {
  const normalized = toCanonicalDecimalText(value, locale);
  if (normalized === null) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatPlainNumber(value, locale = getActiveLocale()) {
  if (!Number.isFinite(value)) return "";
  return numberFormat(locale === "pt-BR" ? "pt-BR" : "en-US", {
    useGrouping: false,
    maximumSignificantDigits: 21,
  }).format(value === 0 ? 0 : value);
}

export function formatPlainValue(value, locale = getActiveLocale()) {
  if (value == null) return "";
  return Number.isFinite(value) ? formatPlainNumber(value, locale) : String(value);
}
