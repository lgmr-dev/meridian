import { NETWORTH_MAX_HOLDINGS_PER_ACCOUNT } from "../limits";
import { finiteAdd, finiteSubtract } from "../../../utils/finiteMath";

const KNOWN_SECTIONS = new Set(["Statement", "Account Information", "Open Positions"]);

export const IBKR_POSITION_SYMBOL_MISSING = "ibkr_position_symbol_missing";
export const IBKR_POSITION_LIMIT_EXCEEDED = "ibkr_position_limit_exceeded";
export const IBKR_POSITION_IDENTITY_DUPLICATE = "ibkr_position_identity_duplicate";
export const IBKR_STATEMENT_IDENTITY_CONFLICT = "ibkr_statement_identity_conflict";
export const IBKR_CSV_UNTERMINATED_QUOTE = "ibkr_csv_unterminated_quote";
export const IBKR_CSV_INVALID_QUOTE = "ibkr_csv_invalid_quote";
export const IBKR_STATEMENT_FX_INVALID = "ibkr_statement_fx_invalid";

class IBKRStatementError extends Error {
  constructor(code, message, rowNumber = null, details = {}) {
    super(message);
    this.name = "IBKRStatementError";
    this.code = code;
    this.rowNumber = rowNumber;
    Object.assign(this, details);
  }
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseCSV(csvText) {
  const text = stripBom(String(csvText || ""));
  const rows = [];
  let row = [];
  let field = "";
  let fieldState = "start";

  const finishField = () => {
    row.push(field);
    field = "";
    fieldState = "start";
  };

  const finishRow = () => {
    finishField();
    rows.push(row);
    row = [];
  };

  const rejectQuote = () => {
    throw new IBKRStatementError(
      IBKR_CSV_INVALID_QUOTE,
      "IBKR CSV contains invalid quote placement",
      rows.length + 1
    );
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (fieldState === "quoted") {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          fieldState = "after_quote";
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (fieldState === "after_quote") {
      if (ch === ",") {
        finishField();
      } else if (ch === "\n" || ch === "\r") {
        finishRow();
        if (ch === "\r" && text[i + 1] === "\n") i += 1;
      } else {
        rejectQuote();
      }
      continue;
    }

    if (ch === '"') {
      if (fieldState !== "start") rejectQuote();
      fieldState = "quoted";
    } else if (ch === ",") {
      finishField();
    } else if (ch === "\n" || ch === "\r") {
      finishRow();
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
    } else {
      field += ch;
      fieldState = "unquoted";
    }
  }

  if (fieldState === "quoted") {
    throw new IBKRStatementError(
      IBKR_CSV_UNTERMINATED_QUOTE,
      "IBKR CSV contains an unterminated quoted field"
    );
  }

  finishRow();

  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ""));
}

function cleanCell(value) {
  return String(value ?? "").trim();
}

function normalizeHeader(value) {
  return cleanCell(value).toLowerCase().replace(/\s+/g, " ");
}

function headerMap(cells) {
  const map = new Map();
  cells.forEach((cell, idx) => {
    const key = normalizeHeader(cell);
    if (key && !map.has(key)) map.set(key, idx);
  });
  return map;
}

function colIndex(map, ...labels) {
  for (const label of labels) {
    const idx = map.get(normalizeHeader(label));
    if (idx !== undefined) return idx;
  }
  return -1;
}

function rowValue(row, map, ...labels) {
  const idx = colIndex(map, ...labels);
  return idx >= 0 ? cleanCell(row[idx + 2]) : "";
}

function parseNumber(value) {
  let s = cleanCell(value);
  if (!s) return NaN;
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/,/g, "").replace(/\s+/g, "");
  const n = Number(s);
  return negative ? -n : n;
}

function normalizeTicker(value) {
  return cleanCell(value).toUpperCase();
}

function normalizeCurrency(value) {
  return cleanCell(value).toUpperCase();
}

function parseCalendarDate(value) {
  const raw = cleanCell(value);
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const [, yearText, monthText, dayText] = iso;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
      ? raw
      : null;
  }

  const match = raw.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (!match) return null;
  const months = {
    january: 1,
    february: 2,
    march: 3,
    april: 4,
    may: 5,
    june: 6,
    july: 7,
    august: 8,
    september: 9,
    october: 10,
    november: 11,
    december: 12,
  };
  const month = months[match[1].toLowerCase()];
  if (!month) return null;
  const day = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseStatementPeriod(value) {
  const raw = cleanCell(value);
  if (!raw) return null;
  const parts = raw.split(/\s+[-\u2013\u2014]\s+/);
  if (parts.length > 2) return null;
  const startDate = parseCalendarDate(parts[0]);
  const endDate = parseCalendarDate(parts[1] || parts[0]);
  if (!startDate || !endDate || startDate > endDate) return null;
  return { startDate, endDate };
}

function shouldSkipOpenPositionRow(row) {
  const role = cleanCell(row[1]).toLowerCase();
  if (["header", "total", "subtotal", "sub total", "notes", "note"].includes(role)) return true;
  const firstData = cleanCell(row[2]).toLowerCase();
  return ["total", "subtotal", "sub total", "notes", "note"].includes(firstData);
}

function parseOpenPosition(row, map, warnings, rowNumber) {
  const ticker = normalizeTicker(rowValue(row, map, "Symbol"));
  if (!ticker) {
    throw new IBKRStatementError(
      IBKR_POSITION_SYMBOL_MISSING,
      `IBKR position row ${rowNumber}: symbol is missing`,
      rowNumber
    );
  }
  const qty = parseNumber(rowValue(row, map, "Quantity", "Qty"));
  if (!Number.isFinite(qty)) {
    warnings.push(`Open Positions row skipped: non-finite Quantity for ${ticker || "unknown"}`);
    return null;
  }

  const costBasis = parseNumber(rowValue(row, map, "Cost Basis"));
  if (!Number.isFinite(costBasis)) {
    warnings.push(`Open Positions row skipped: non-finite Cost Basis for ${ticker || "unknown"}`);
    return null;
  }
  const currentValue = parseNumber(rowValue(row, map, "Value"));
  if (!Number.isFinite(currentValue)) {
    warnings.push(`Open Positions row skipped: non-finite Value for ${ticker || "unknown"}`);
    return null;
  }

  return {
    ticker,
    currency: normalizeCurrency(rowValue(row, map, "Currency")),
    qty,
    costBasis,
    currentValue,
    assetCategory: cleanCell(rowValue(row, map, "Asset Category")),
  };
}

function parseNavCashRow(row, map) {
  const assetClass = cleanCell(rowValue(row, map, "Asset Class")).toLowerCase();
  if (assetClass !== "cash") return null;
  const total = parseNumber(rowValue(row, map, "Current Total"));
  return Number.isFinite(total) ? total : null;
}

function parseNavRow(row, map) {
  const assetClass = cleanCell(rowValue(row, map, "Asset Class"));
  if (!assetClass) return null;
  const currentTotal = parseNumber(rowValue(row, map, "Current Total"));
  if (!Number.isFinite(currentTotal)) return null;
  return { assetClass, currentTotal };
}

function isAccrualNavRow(assetClass) {
  return /accruals?$/i.test(String(assetClass || "").trim());
}

function recordStatementIdentity(seen, value, dimension, rowNumber) {
  seen.add(value);
  if (seen.size <= 1) return;
  throw new IBKRStatementError(
    IBKR_STATEMENT_IDENTITY_CONFLICT,
    `IBKR statement identity declarations conflict (${dimension})`,
    rowNumber,
    { dimension }
  );
}

export default function parseIBKRStatement(csvText) {
  const rows = parseCSV(csvText);
  const warnings = [];
  const hasKnownStatementShape = rows.some((row) => KNOWN_SECTIONS.has(cleanCell(row[0])));
  if (!hasKnownStatementShape) throw new Error("Not an IBKR activity statement");

  let accountId = null;
  let baseCurrency = null;
  let statementDate = null;
  let statementPeriodStart = null;
  let statementPeriodEnd = null;
  let openHeader = null;
  let navHeader = null;
  let exchangeRateHeader = null;
  const exchangeRates = new Map();
  let cashBase = null;
  const navRows = [];
  let navCurrentTotal = null;
  let navAccrualsTotal = 0;
  let sawOpenPositions = false;
  const positions = [];
  const positionIdentities = new Set();
  const accountIdentities = new Set();
  const baseCurrencyIdentities = new Set();
  const periodIdentities = new Set();

  for (const [rowIndex, row] of rows.entries()) {
    const section = cleanCell(row[0]);
    const role = cleanCell(row[1]).toLowerCase();

    if (section === "Base Currency Exchange Rate") {
      if (role === "header") {
        exchangeRateHeader = headerMap(row.slice(2));
      } else if (role === "data") {
        const currency = normalizeCurrency(
          rowValue(row, exchangeRateHeader || new Map(), "Currency")
        );
        const rate = parseNumber(rowValue(row, exchangeRateHeader || new Map(), "Rate"));
        if (
          !/^[A-Z]{3}$/.test(currency) ||
          !Number.isFinite(rate) ||
          rate <= 0 ||
          (exchangeRates.has(currency) && exchangeRates.get(currency) !== rate)
        ) {
          throw new IBKRStatementError(
            IBKR_STATEMENT_FX_INVALID,
            "IBKR statement exchange rate is invalid or conflicting"
          );
        }
        exchangeRates.set(currency, rate);
      }
      continue;
    }

    if (section === "Statement") {
      const periodIdx = row.findIndex((cell) => normalizeHeader(cell) === "period");
      if (periodIdx >= 0 && row[periodIdx + 1]) {
        const period = parseStatementPeriod(row[periodIdx + 1]);
        if (!period) throw new Error("Not an IBKR activity statement");
        recordStatementIdentity(
          periodIdentities,
          `${period.startDate}/${period.endDate}`,
          "statement period",
          rowIndex + 1
        );
        statementPeriodStart = period.startDate;
        statementPeriodEnd = period.endDate;
        statementDate = period.endDate;
      }
      continue;
    }

    if (section === "Account Information") {
      for (let i = 2; i < row.length - 1; i += 1) {
        const label = normalizeHeader(row[i]);
        const value = cleanCell(row[i + 1]);
        if (["account", "account id", "account number"].includes(label) && value) {
          recordStatementIdentity(accountIdentities, value, "account", rowIndex + 1);
          accountId = value;
        }
        if (label === "base currency" && value) {
          const normalized = normalizeCurrency(value);
          recordStatementIdentity(
            baseCurrencyIdentities,
            normalized,
            "base currency",
            rowIndex + 1
          );
          baseCurrency = normalized;
        }
      }
      continue;
    }

    if (section === "Open Positions") {
      sawOpenPositions = true;
      if (role === "header") {
        openHeader = headerMap(row.slice(2));
        continue;
      }
      if (!openHeader || shouldSkipOpenPositionRow(row)) continue;
      const parsed = parseOpenPosition(row, openHeader, warnings, rowIndex + 1);
      if (parsed) {
        const identity = `${parsed.ticker}|${parsed.currency}`;
        if (positionIdentities.has(identity)) {
          throw new IBKRStatementError(
            IBKR_POSITION_IDENTITY_DUPLICATE,
            `IBKR duplicate position identity ${identity} at row ${rowIndex + 1}`,
            rowIndex + 1,
            { ticker: parsed.ticker, currency: parsed.currency }
          );
        }
        if (positions.length >= NETWORTH_MAX_HOLDINGS_PER_ACCOUNT) {
          throw new IBKRStatementError(
            IBKR_POSITION_LIMIT_EXCEEDED,
            `IBKR position limit of ${NETWORTH_MAX_HOLDINGS_PER_ACCOUNT} exceeded`,
            rowIndex + 1
          );
        }
        positionIdentities.add(identity);
        positions.push(parsed);
      }
      continue;
    }

    if (section === "Net Asset Value") {
      if (role === "header") {
        const candidate = headerMap(row.slice(2));
        if (candidate.has(normalizeHeader("Current Total"))) navHeader = candidate;
        continue;
      }
      if (!navHeader || ["notes", "note"].includes(role)) continue;
      const total = parseNavCashRow(row, navHeader);
      if (cashBase == null && total != null) cashBase = total;
      const navRow = parseNavRow(row, navHeader);
      if (!navRow) continue;
      if (navRow.assetClass.toLowerCase() === "total") {
        navCurrentTotal = navRow.currentTotal;
      } else {
        navRows.push(navRow);
        if (isAccrualNavRow(navRow.assetClass)) {
          const nextAccrualsTotal = finiteAdd(navAccrualsTotal, navRow.currentTotal);
          if (nextAccrualsTotal === null) {
            throw new Error("IBKR NAV arithmetic exceeds the supported numeric range");
          }
          navAccrualsTotal = nextAccrualsTotal;
        }
      }
    }
  }

  if (!statementDate) throw new Error("Not an IBKR activity statement");
  if (!/^[A-Z]{3}$/.test(baseCurrency || "")) {
    throw new Error("IBKR statement base currency is missing or invalid");
  }
  if (!sawOpenPositions) warnings.push("Open Positions section missing");
  if (exchangeRates.has(baseCurrency) && exchangeRates.get(baseCurrency) !== 1) {
    throw new IBKRStatementError(
      IBKR_STATEMENT_FX_INVALID,
      "IBKR statement base currency exchange rate must equal one"
    );
  }
  const statementFxRates = Object.fromEntries(
    [...exchangeRates].map(([currency, rate]) => [`${currency}/${baseCurrency}`, rate])
  );
  const navExpected =
    navCurrentTotal == null ? null : finiteSubtract(navCurrentTotal, navAccrualsTotal);
  if (navCurrentTotal != null && navExpected === null) {
    throw new Error("IBKR NAV arithmetic exceeds the supported numeric range");
  }

  return {
    accountId,
    baseCurrency,
    statementDate,
    statementPeriodStart,
    statementPeriodEnd,
    positions,
    cashBase,
    statementFxRates,
    nav: {
      currentTotal: navCurrentTotal,
      accrualsTotal: navAccrualsTotal,
      expected: navExpected,
      rows: navRows,
    },
    warnings,
  };
}
