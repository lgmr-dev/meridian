import { parseLocaleNumber } from "../../utils/localeNumber";

export const INVALID_OPTIONAL_NUMBER = Symbol("invalid optional number");

export function isInvalidOptionalNumber(value) {
  return value === INVALID_OPTIONAL_NUMBER;
}

function parseDraftNumber(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : INVALID_OPTIONAL_NUMBER;
  return parseLocaleNumber(raw) ?? INVALID_OPTIONAL_NUMBER;
}

export function parseOptionalNumber(rawValue) {
  if (String(rawValue ?? "").trim() === "") return undefined;
  return parseDraftNumber(rawValue);
}

export function parseRequiredNumber(rawValue) {
  if (String(rawValue ?? "").trim() === "") return 0;
  return parseDraftNumber(rawValue);
}
