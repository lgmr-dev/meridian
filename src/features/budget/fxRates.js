import { safeBudgetDivide } from "./arithmetic";
import { isValidBudgetDate } from "../../utils/isoDate";
import { budgetIncomingWins } from "./schema";
import { isoTimestampMicroseconds } from "../../utils/isoTimestamp";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function finitePositive(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function timestampValue(value) {
  return isoTimestampMicroseconds(value);
}

export function isBudgetIsoDate(value) {
  return typeof value === "string" && ISO_DATE_RE.test(value);
}

export function normalizeBudgetCurrency(code, fallback = "EUR") {
  const cleaned = typeof code === "string" ? code.trim().toUpperCase() : "";
  return cleaned || fallback;
}

export function formatBudgetFxRate(rate, lang = "en") {
  if (!Number.isFinite(rate) || rate <= 0) return "";
  if (rate < 0.0001) {
    return new Intl.NumberFormat(lang, { maximumSignificantDigits: 8 }).format(rate);
  }
  return new Intl.NumberFormat(lang, {
    minimumFractionDigits: 4,
    maximumFractionDigits: 8,
  }).format(rate);
}

export function budgetFxPair(from, to) {
  return `${normalizeBudgetCurrency(from)}/${normalizeBudgetCurrency(to)}`;
}

export function budgetFxRequestKey(req) {
  return `${req.pair}|${req.date}`;
}

export function budgetFxEntryRate(entry) {
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    return finitePositive(entry.rate);
  }
  return finitePositive(entry);
}

function budgetFxEntryDate(entry) {
  return entry && typeof entry === "object" && !Array.isArray(entry) ? entry.date || null : null;
}

function hasImpossibleDatedObservation(entry, requestedDate) {
  const observedDate = budgetFxEntryDate(entry);
  return (
    observedDate !== null && (!isValidBudgetDate(observedDate) || observedDate > requestedDate)
  );
}

function budgetFxEntryTs(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return 0n;
  return timestampValue(entry.updatedAt || entry.fetchedAt || entry.date);
}

function isProvisionalEntry(entry, requestedDate) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.provisional === true) return true;
  const fetchedAt = Date.parse(entry.fetchedAt || "");
  const fetchedDate = Number.isFinite(fetchedAt)
    ? new Date(fetchedAt).toISOString().slice(0, 10)
    : null;
  if (fetchedDate) return fetchedDate < requestedDate;
  if (isBudgetIsoDate(entry.date)) return entry.date < requestedDate;
  return true;
}

function isMaturedProvisionalEntry(
  entry,
  requestedDate,
  today = new Date().toISOString().slice(0, 10)
) {
  return requestedDate <= today && isProvisionalEntry(entry, requestedDate);
}

export function nextBudgetFxMaturityAt(fxRatesByDate, now = Date.now()) {
  let next = null;
  for (const entries of Object.values(fxRatesByDate || {})) {
    for (const [requestedDate, entry] of Object.entries(entries || {})) {
      if (!isBudgetIsoDate(requestedDate) || !isProvisionalEntry(entry, requestedDate)) continue;
      const maturity = Date.parse(`${requestedDate}T00:00:00Z`);
      if (maturity <= now) continue;
      next = next === null ? maturity : Math.min(next, maturity);
    }
  }
  return next;
}

function readDatedRate(fxRatesByDate, pair, date, today) {
  const entry = fxRatesByDate?.[pair]?.[date];
  if (hasImpossibleDatedObservation(entry, date)) return null;
  if (isMaturedProvisionalEntry(entry, date, today)) return null;
  const rate = budgetFxEntryRate(entry);
  return rate ? { rate, date: budgetFxEntryDate(entry), source: "dated" } : null;
}

function readFlatRate(fxRates, pair) {
  const rate = budgetFxEntryRate(fxRates?.[pair]);
  return rate ? { rate, date: budgetFxEntryDate(fxRates?.[pair]), source: "flat" } : null;
}

export function resolveBudgetFxRate(
  fxRates,
  fxRatesByDate,
  from,
  to = "EUR",
  date = null,
  options = {}
) {
  const fromCcy = normalizeBudgetCurrency(from, to);
  const toCcy = normalizeBudgetCurrency(to);
  if (fromCcy === toCcy) return { rate: 1, date: date || null, source: "same" };

  const pair = budgetFxPair(fromCcy, toCcy);
  const invPair = budgetFxPair(toCcy, fromCcy);

  const hasIsoDate = isBudgetIsoDate(date);
  if (hasIsoDate) {
    const today = options.today || new Date().toISOString().slice(0, 10);
    const direct = readDatedRate(fxRatesByDate, pair, date, today);
    if (direct) return direct;
    const inverse = readDatedRate(fxRatesByDate, invPair, date, today);
    if (inverse?.rate > 0) {
      const rate = safeBudgetDivide(1, inverse.rate);
      return rate ? { rate, date: inverse.date, source: "dated-inverse" } : null;
    }
    return null;
  }

  if (options.requireDated) return null;

  const direct = readFlatRate(fxRates, pair);
  if (direct) return direct;
  const inverse = readFlatRate(fxRates, invPair);
  if (inverse?.rate > 0) {
    const rate = safeBudgetDivide(1, inverse.rate);
    return rate ? { rate, date: inverse.date, source: "flat-inverse" } : null;
  }
  return null;
}

function transactionHasBudgetAuthority(tx, yearData) {
  if (!tx?.tag) return false;
  const items = (yearData?.groups || []).flatMap((group) =>
    (group?.categories || []).flatMap((category) => category?.items || [])
  );
  if (Object.prototype.hasOwnProperty.call(tx, "tagItemId")) {
    return Boolean(tx.tagItemId && items.some((item) => item?.id === tx.tagItemId));
  }
  return items.some((item) => item?.name === tx.tag);
}

export function collectBudgetFxIssues(cfg, now = Date.now(), { includeRepairOnly = false } = {}) {
  const baseCurrency = normalizeBudgetCurrency(cfg?.baseCurrency, "EUR");
  const issues = [];
  const today = new Date(now).toISOString().slice(0, 10);

  for (const yearData of Object.values(cfg?.years || {})) {
    if (yearData?.type !== "dynamic") continue;
    for (const monthData of Object.values(yearData.months || {})) {
      for (const tx of monthData?.transactions || []) {
        if (Number(tx?.amount) === 0) continue;
        const from = normalizeBudgetCurrency(tx?.currency, baseCurrency);
        if (from === baseCurrency) continue;
        const authorityRequired = transactionHasBudgetAuthority(tx, yearData);
        if (!authorityRequired && !includeRepairOnly) continue;
        const date = isBudgetIsoDate(tx?.date) ? tx.date : null;
        const pair = budgetFxPair(from, baseCurrency);
        if (!date) {
          issues.push({
            pair,
            from,
            target: baseCurrency,
            date: tx?.date || null,
            reason: "missing_date",
            authorityRequired,
          });
          continue;
        }
        if (
          resolveBudgetFxRate(cfg.fxRates, cfg.fxRatesByDate, from, baseCurrency, date, { today })
        ) {
          continue;
        }
        issues.push({
          pair,
          from,
          target: baseCurrency,
          date,
          reason: "missing_rate",
          authorityRequired,
        });
      }
    }
  }

  return issues.sort((a, b) =>
    a.date === b.date ? a.pair.localeCompare(b.pair) : String(a.date).localeCompare(String(b.date))
  );
}

export function collectMissingBudgetFxRates(cfg, now = Date.now()) {
  const requests = new Map();

  for (const issue of collectBudgetFxIssues(cfg, now, { includeRepairOnly: true })) {
    if (issue.reason !== "missing_rate") continue;
    const req = {
      pair: issue.pair,
      from: issue.from,
      target: issue.target,
      date: issue.date,
    };
    requests.set(budgetFxRequestKey(req), req);
  }
  return [...requests.values()].sort((a, b) =>
    a.date === b.date ? a.pair.localeCompare(b.pair) : a.date.localeCompare(b.date)
  );
}

export function budgetFxIssueState(issues, failures = {}) {
  const failed = issues.filter(
    (issue) =>
      issue.reason === "missing_date" || (failures[budgetFxRequestKey(issue)]?.attempts || 0) >= 3
  );
  return { pendingCount: issues.length - failed.length, failedCount: failed.length };
}

export function makeBudgetFxRateEntry(
  result,
  fetchedAt,
  requestedDate = null,
  updatedAt = fetchedAt
) {
  const rate = budgetFxEntryRate(result?.rate);
  if (!rate) return null;
  if (requestedDate !== null && requestedDate !== undefined) {
    if (
      !isValidBudgetDate(requestedDate) ||
      !isValidBudgetDate(result?.date) ||
      result.date > requestedDate
    ) {
      return null;
    }
  }
  return {
    rate,
    date: isValidBudgetDate(result?.date) ? result.date : null,
    fetchedAt,
    updatedAt,
    provisional:
      isBudgetIsoDate(requestedDate) &&
      requestedDate > new Date(fetchedAt).toISOString().slice(0, 10),
  };
}

export function mergeBudgetFxRatesByDate(current = {}, incoming = {}) {
  const result = {};
  const pairs = new Set([...Object.keys(current || {}), ...Object.keys(incoming || {})]);
  for (const pair of pairs) {
    const currentDates = current?.[pair] || {};
    const incomingDates = incoming?.[pair] || {};
    const mergedDates = {};
    for (const date of new Set([...Object.keys(currentDates), ...Object.keys(incomingDates)])) {
      const currentEntry = currentDates[date];
      const incomingEntry = incomingDates[date];
      if (currentEntry === undefined) {
        mergedDates[date] = clone(incomingEntry);
      } else if (incomingEntry === undefined) {
        mergedDates[date] = clone(currentEntry);
      } else {
        mergedDates[date] = budgetIncomingWins(
          currentEntry,
          incomingEntry,
          budgetFxEntryTs(currentEntry),
          budgetFxEntryTs(incomingEntry)
        )
          ? clone(incomingEntry)
          : clone(currentEntry);
      }
    }
    if (Object.keys(mergedDates).length > 0) result[pair] = mergedDates;
  }
  return result;
}
