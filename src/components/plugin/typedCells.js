const DECIMAL = /^-?\d+(\.\d+)?$/;
const INTEGER = /^-?\d+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const SECTION_KINDS = Object.freeze([
  "metrics",
  "table",
  "form_lines",
  "notices",
  "comparison",
  "source_viewer",
  "markdown",
  "record_editor",
  "input_form",
  "download",
]);

export const CELL_KINDS = Object.freeze(["money", "percent", "count", "date", "text"]);

export const FIELD_KINDS = Object.freeze([
  "boolean",
  "enum",
  "decimal",
  "text",
  "year_set",
  "by_year",
  "by_year_rows",
]);

export const ROW_KEY_KINDS = Object.freeze(["boolean", "decimal", "text", "date"]);

export const DOWNLOAD_LIMIT_CHARACTERS = 5 * 1024 * 1024;

export function exceedsCodePoints(text, limit) {
  if (text.length <= limit) return false;
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) index += 1;
    }
    count += 1;
    if (count > limit) return true;
  }
  return false;
}

export const DOWNLOAD_TYPES = Object.freeze([
  "text/plain",
  "text/csv",
  "application/json",
  "application/xml",
]);
export const DOWNLOAD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const TABLE_PAGE_ROWS = 2000;

function validScale(scale) {
  return Number.isInteger(scale) && scale >= 0 && scale <= 6;
}

function fractionDigits(value) {
  const point = value.indexOf(".");
  return point === -1 ? 0 : value.length - point - 1;
}

const formatters = new Map();

function numberFormat(locale, options) {
  const key = JSON.stringify([locale, options]);
  let formatter = formatters.get(key);
  if (!formatter) {
    const latin = { ...options, numberingSystem: "latn" };
    try {
      formatter = new Intl.NumberFormat(locale, latin);
    } catch {
      formatter = new Intl.NumberFormat("en", latin);
    }
    formatters.set(key, formatter);
  }
  return formatter;
}

function keepsDigits(value, formatted) {
  return formatted.replace(/\D/g, "") === value.replace(/\D/g, "") ? formatted : null;
}

export function formatCell(cell, formatLocale) {
  if (!cell || typeof cell !== "object" || !CELL_KINDS.includes(cell.kind)) return null;
  try {
    return formatKnownCell(cell, formatLocale);
  } catch {
    return null;
  }
}

function formatKnownCell(cell, formatLocale) {
  const { kind, value } = cell;
  if (value === null || value === undefined) return null;
  if (kind === "money") {
    if (typeof value !== "string" || !DECIMAL.test(value)) return null;
    if (!validScale(cell.scale) || fractionDigits(value) !== cell.scale) return null;
    if (typeof cell.currency !== "string" || !/^[A-Z]{3}$/.test(cell.currency)) return null;
    const formatted = numberFormat(formatLocale, {
      style: "currency",
      currency: cell.currency,
      minimumFractionDigits: cell.scale,
      maximumFractionDigits: cell.scale,
    }).format(value);
    return keepsDigits(value, formatted);
  }
  if (kind === "percent") {
    if (typeof value !== "string" || !DECIMAL.test(value) || !validScale(cell.scale)) return null;
    if (!Number.isFinite(Number(value) * 100)) return null;
    return numberFormat(formatLocale, {
      style: "percent",
      minimumFractionDigits: cell.scale,
      maximumFractionDigits: cell.scale,
    }).format(value);
  }
  if (kind === "count") {
    if (typeof value !== "string" || !INTEGER.test(value)) return null;
    return keepsDigits(
      value,
      numberFormat(formatLocale, { maximumFractionDigits: 0 }).format(value)
    );
  }
  if (kind === "date") {
    return typeof value === "string" && DATE.test(value) ? value : null;
  }
  if (kind === "text") {
    return typeof value === "string" ? value : null;
  }
  return null;
}

export function isNumericCell(cell) {
  return cell?.kind === "money" || cell?.kind === "percent" || cell?.kind === "count";
}

export function isReferencePath(path) {
  return (
    typeof path === "string" && /^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/.test(path) && !path.includes("..")
  );
}

function decimalParts(text) {
  const negative = text.startsWith("-");
  const body = negative ? text.slice(1) : text;
  const point = body.indexOf(".");
  const whole = point === -1 ? body : body.slice(0, point);
  const fraction = point === -1 ? "" : body.slice(point + 1);
  let start = 0;
  while (start < whole.length - 1 && whole[start] === "0") start += 1;
  let end = fraction.length;
  while (end > 0 && fraction[end - 1] === "0") end -= 1;
  const parts = { whole: whole.slice(start), fraction: fraction.slice(0, end) };
  const zero = parts.whole === "0" && parts.fraction === "";
  return { ...parts, sign: zero ? 0 : negative ? -1 : 1 };
}

function compareMagnitude(a, b) {
  if (a.whole.length !== b.whole.length) return a.whole.length < b.whole.length ? -1 : 1;
  if (a.whole !== b.whole) return a.whole < b.whole ? -1 : 1;
  if (a.fraction === b.fraction) return 0;
  return a.fraction < b.fraction ? -1 : 1;
}

function compareDecimal(a, b) {
  if (![a, b].every((text) => typeof text === "string" && DECIMAL.test(text))) return NaN;
  const left = decimalParts(a);
  const right = decimalParts(b);
  if (left.sign !== right.sign) return left.sign < right.sign ? -1 : 1;
  const magnitude = compareMagnitude(left, right);
  return left.sign < 0 ? -magnitude : magnitude;
}

function plainDecimal(number) {
  const text = String(number);
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!match) return text;
  const [, sign, lead, rest = "", exponent] = match;
  const shift = Number(exponent);
  if (shift > 0) return sign + lead + rest + "0".repeat(shift - rest.length);
  return sign + "0." + "0".repeat(-shift - 1) + lead + rest;
}

export function isDecimalText(text) {
  return typeof text === "string" && DECIMAL.test(text);
}

function withinBounds(text, { minimum, maximum } = {}) {
  if (minimum !== undefined && !(compareDecimal(text, minimum) >= 0)) return false;
  if (maximum !== undefined && !(compareDecimal(text, maximum) <= 0)) return false;
  return true;
}

const DECIMAL_STORED_TYPES = Object.freeze(["number", "integer", "string"]);

export function toStoredValue(raw, kind, storedType, bounds) {
  if (kind === "decimal" && !DECIMAL_STORED_TYPES.includes(storedType)) return undefined;
  if (kind === "boolean" || storedType === "boolean") return raw === true;
  if (raw === "" || raw === null || raw === undefined) return undefined;
  if (kind === "decimal" && !withinBounds(String(raw).trim(), bounds)) return undefined;
  if (storedType === "number") {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
    const text = String(raw).trim();
    const number = DECIMAL.test(text) ? finiteOrUndefined(Number(text)) : undefined;
    if (kind === "decimal" && number !== undefined && !withinBounds(plainDecimal(number), bounds)) {
      return undefined;
    }
    return number;
  }
  if (storedType === "integer") {
    const text = String(raw).trim();
    return INTEGER.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : undefined;
  }
  if (kind === "decimal" && storedType === "string") {
    const text = String(raw).trim();
    return DECIMAL.test(text) ? text : undefined;
  }
  return String(raw);
}

function finiteOrUndefined(number) {
  return Number.isFinite(number) ? number : undefined;
}
