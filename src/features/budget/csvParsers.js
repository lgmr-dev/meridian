import { withImportFingerprint } from "./importHash";
import { isValidBudgetDate } from "../../utils/isoDate";

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2, 10);
}

function cleanAmountToken(str) {
  return String(str ?? "")
    .replace(/"/g, "")
    .replace(/\u00A0/g, " ")
    .trim();
}

function stripUtf8Bom(text) {
  return String(text ?? "").replace(/^\uFEFF/, "");
}

function normalizeHeaderToken(str) {
  return stripUtf8Bom(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
}

function parseDecimalNumber(str) {
  const cleaned = cleanAmountToken(str);
  if (!cleaned) return 0;
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(cleaned)) return NaN;
  const normalized = cleaned.replace(/,/g, "");
  const num = Number(normalized);
  return Number.isFinite(num) ? num : NaN;
}

export function parseGermanNumber(str) {
  const cleaned = cleanAmountToken(str);
  if (!cleaned) return 0;
  if (!/^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(cleaned)) return NaN;
  const normalized = cleaned.replace(/\./g, "").replace(",", ".");
  const num = Number(normalized);
  return Number.isFinite(num) ? num : NaN;
}

export function parseBrazilianNumber(str) {
  const brParsed = parseGermanNumber(str);
  if (Number.isFinite(brParsed)) return brParsed;
  return parseDecimalNumber(str);
}

function warningMessage(messages, key, values, fallback) {
  const template = messages?.[key] || fallback;
  return String(template).replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
}

function invalidAmountWarning(bank, row, amount, messages) {
  return warningMessage(
    messages,
    "invalidAmount",
    { bank, row, amount },
    '{bank} row {row}: invalid non-finite or malformed amount "{amount}"'
  );
}

function ignoredAmountWarning(bank, row, amount, messages) {
  const blank = !cleanAmountToken(amount);
  return warningMessage(
    messages,
    blank ? "blankAmount" : "zeroAmount",
    { bank, row },
    blank
      ? "{bank} row {row}: blank amount was not imported"
      : "{bank} row {row}: zero amount was not imported"
  );
}

function conflictingDirectionsWarning(bank, row, messages) {
  return warningMessage(
    messages,
    "conflictingDirections",
    { bank, row },
    "{bank} row {row}: both inflow and outflow are nonzero; row was not imported"
  );
}

function invalidDateWarning(bank, row, value, messages) {
  return warningMessage(
    messages,
    "invalidDate",
    { bank, row, value: String(value || "") },
    '{bank} row {row}: invalid calendar date "{value}"'
  );
}

function structuralRowWarning(bank, row, expectedColumns, actualColumns, messages) {
  return warningMessage(
    messages,
    "truncatedRow",
    { bank, row, actualColumns, expectedColumns },
    "{bank} row {row}: truncated row has {actualColumns} column(s); expected at least {expectedColumns}"
  );
}

function parseDateDotYY(str) {
  if (!str) return "";
  const m = str.trim().match(/^(\d{2})\.(\d{2})\.(\d{2,4})$/);
  if (!m) return str;
  const [, dd, mm, yy] = m;
  let year = yy;
  if (yy.length === 2) {
    const yyNum = parseInt(yy, 10);
    const currentYear = new Date().getFullYear();
    let candidate = Math.floor(currentYear / 100) * 100 + yyNum;
    while (candidate > currentYear + 5) candidate -= 100;
    while (candidate <= currentYear - 95) candidate += 100;
    year = String(candidate).padStart(4, "0");
  }
  return `${year}-${mm}-${dd}`;
}

function parseDateSlash(str) {
  if (!str) return "";
  const m = str.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return str;
  const [, dd, mm, yyyy] = m;
  return `${yyyy}-${mm}-${dd}`;
}

function splitCSVLine(line, sep = ",") {
  const fields = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && i + 1 < line.length && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseDKB(text, messages = {}) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const transactions = [];
  const warnings = [];

  const dataLines = lines.slice(4);
  if (dataLines.length === 0) {
    warnings.push(
      warningMessage(messages, "noDkbRows", {}, "No data rows found after skipping DKB header")
    );
    return { transactions, warnings, rawRowCount: 0 };
  }

  const header = splitCSVLine(dataLines[0], ";").map((h) => h.replace(/"/g, ""));
  const dateIdx = header.findIndex((h) => h.includes("Buchungsdatum"));
  const payeeIdx = header.findIndex((h) => h.includes("Zahlungsempf"));
  const purposeIdx = header.findIndex((h) => h.includes("Verwendungszweck"));
  const amountIdx = header.findIndex((h) => h.includes("Betrag"));

  if (dateIdx < 0 || amountIdx < 0) {
    warnings.push(
      warningMessage(
        messages,
        "missingDkbColumns",
        {},
        "Could not find required DKB columns (Buchungsdatum, Betrag)"
      )
    );
    return { transactions, warnings, rawRowCount: Math.max(0, dataLines.length - 1) };
  }

  for (let i = 1; i < dataLines.length; i++) {
    const fields = splitCSVLine(dataLines[i], ";").map((f) => f.replace(/"/g, ""));
    const requiredColumns = Math.max(dateIdx, amountIdx) + 1;
    if (fields.length < requiredColumns) {
      warnings.push(structuralRowWarning("DKB", i + 5, requiredColumns, fields.length, messages));
      continue;
    }

    const amount = parseGermanNumber(fields[amountIdx]);
    if (!Number.isFinite(amount)) {
      warnings.push(invalidAmountWarning("DKB", i + 5, fields[amountIdx], messages));
      continue;
    }
    if (amount === 0) {
      warnings.push(ignoredAmountWarning("DKB", i + 5, fields[amountIdx], messages));
      continue;
    }

    const date = parseDateDotYY(fields[dateIdx]);
    if (!isValidBudgetDate(date)) {
      warnings.push(invalidDateWarning("DKB", i + 5, fields[dateIdx], messages));
      continue;
    }
    transactions.push({
      id: uuid(),
      date,
      bank: "DKB",
      payee: fields[payeeIdx] || "",
      description: fields[purposeIdx] || "",
      amount,
      currency: "EUR",
      tag: null,
      note: "",
    });
  }

  return { transactions, warnings, rawRowCount: Math.max(0, dataLines.length - 1) };
}

export function parseN26(text, messages = {}) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const transactions = [];
  const warnings = [];

  if (lines.length < 2) {
    warnings.push(warningMessage(messages, "noN26Rows", {}, "N26 CSV has no data rows"));
    return { transactions, warnings, rawRowCount: 0 };
  }

  const header = splitCSVLine(lines[0]);
  const dateIdx = header.findIndex((h) => h.includes("Booking Date"));
  const partnerIdx = header.findIndex((h) => h.includes("Partner Name"));
  const refIdx = header.findIndex((h) => h.includes("Payment Reference"));
  const amountIdx = header.findIndex((h) => h.includes("Amount (EUR)"));

  if (dateIdx < 0 || amountIdx < 0) {
    warnings.push(
      warningMessage(
        messages,
        "missingN26Columns",
        {},
        "Could not find required N26 columns (Booking Date, Amount (EUR))"
      )
    );
    return { transactions, warnings, rawRowCount: Math.max(0, lines.length - 1) };
  }

  for (let i = 1; i < lines.length; i++) {
    const fields = splitCSVLine(lines[i]);
    const requiredColumns = Math.max(dateIdx, amountIdx) + 1;
    if (fields.length < requiredColumns) {
      warnings.push(structuralRowWarning("N26", i + 1, requiredColumns, fields.length, messages));
      continue;
    }

    const amount = parseDecimalNumber(fields[amountIdx]);
    if (!Number.isFinite(amount)) {
      warnings.push(invalidAmountWarning("N26", i + 1, fields[amountIdx], messages));
      continue;
    }
    if (amount === 0) {
      warnings.push(ignoredAmountWarning("N26", i + 1, fields[amountIdx], messages));
      continue;
    }

    const date = fields[dateIdx]?.trim() || "";
    if (!isValidBudgetDate(date)) {
      warnings.push(invalidDateWarning("N26", i + 1, fields[dateIdx], messages));
      continue;
    }
    transactions.push({
      id: uuid(),
      date,
      bank: "N26",
      payee: fields[partnerIdx] || "",
      description: fields[refIdx] || "",
      amount,
      currency: "EUR",
      tag: null,
      note: "",
    });
  }

  return { transactions, warnings, rawRowCount: Math.max(0, lines.length - 1) };
}

export function parseAmex(text, messages = {}) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const transactions = [];
  const warnings = [];

  if (lines.length < 2) {
    warnings.push(warningMessage(messages, "noAmexRows", {}, "Amex CSV has no data rows"));
    return { transactions, warnings, rawRowCount: 0 };
  }

  const header = splitCSVLine(lines[0]);
  const dateIdx = header.findIndex((h) => h.includes("Datum"));
  const descIdx = header.findIndex((h) => h.includes("Beschreibung"));
  const amountIdx = header.findIndex((h) => h.includes("Betrag"));

  if (dateIdx < 0 || amountIdx < 0) {
    warnings.push(
      warningMessage(
        messages,
        "missingAmexColumns",
        {},
        "Could not find required Amex columns (Datum, Betrag)"
      )
    );
    return { transactions, warnings, rawRowCount: Math.max(0, lines.length - 1) };
  }

  for (let i = 1; i < lines.length; i++) {
    const fields = splitCSVLine(lines[i]);
    const requiredColumns = Math.max(dateIdx, amountIdx) + 1;
    if (fields.length < requiredColumns) {
      warnings.push(structuralRowWarning("Amex", i + 1, requiredColumns, fields.length, messages));
      continue;
    }

    const parsed = parseGermanNumber(fields[amountIdx]);
    if (!Number.isFinite(parsed)) {
      warnings.push(invalidAmountWarning("Amex", i + 1, fields[amountIdx], messages));
      continue;
    }
    if (parsed === 0) {
      warnings.push(ignoredAmountWarning("Amex", i + 1, fields[amountIdx], messages));
      continue;
    }
    const amount = -parsed;

    const date = parseDateSlash(fields[dateIdx]);
    if (!isValidBudgetDate(date)) {
      warnings.push(invalidDateWarning("Amex", i + 1, fields[dateIdx], messages));
      continue;
    }
    transactions.push({
      id: uuid(),
      date,
      bank: "Amex",
      payee: fields[descIdx] || "",
      description: "",
      amount,
      currency: "EUR",
      tag: null,
      note: "",
    });
  }

  return { transactions, warnings, rawRowCount: Math.max(0, lines.length - 1) };
}

export function parseC6(text, messages = {}) {
  const lines = stripUtf8Bom(text)
    .split(/\r?\n/)
    .map((line, idx) => ({ line, rowNumber: idx + 1 }))
    .filter(({ line }) => line.trim());
  const transactions = [];
  const warnings = [];

  let headerInfo = null;
  for (let idx = 0; idx < lines.length; idx++) {
    for (const sep of [",", ";"]) {
      const normalized = splitCSVLine(lines[idx].line, sep).map(normalizeHeaderToken);
      if (
        normalized.length >= 3 &&
        normalized.some((h) => h.includes("DATA LANCAMENTO")) &&
        normalized.some((h) => h.includes("ENTRADA")) &&
        normalized.some((h) => h.includes("SAIDA"))
      ) {
        headerInfo = { idx, sep, normalizedHeader: normalized };
        break;
      }
    }
    if (headerInfo) break;
  }

  if (!headerInfo) {
    warnings.push(
      warningMessage(
        messages,
        "missingC6Columns",
        {},
        "Could not find required C6 columns (Data Lançamento, Entrada, Saída)"
      )
    );
    return { transactions, warnings, rawRowCount: 0 };
  }

  const dataLines = lines.slice(headerInfo.idx + 1);
  if (dataLines.length === 0) {
    warnings.push(warningMessage(messages, "noC6Rows", {}, "C6 CSV has no data rows after header"));
    return { transactions, warnings, rawRowCount: 0 };
  }

  const normalizedHeader = headerInfo.normalizedHeader;
  const dateIdx = normalizedHeader.findIndex((h) => h.includes("DATA LANCAMENTO"));
  const titleIdx = normalizedHeader.findIndex((h) => h.includes("TITULO"));
  const descIdx = normalizedHeader.findIndex((h) => h.includes("DESCRI"));
  const entradaIdx = normalizedHeader.findIndex((h) => h.includes("ENTRADA"));
  const saidaIdx = normalizedHeader.findIndex((h) => h.includes("SAIDA"));

  if (dateIdx < 0 || entradaIdx < 0 || saidaIdx < 0) {
    warnings.push(
      warningMessage(
        messages,
        "missingC6Columns",
        {},
        "Could not find required C6 columns (Data Lançamento, Entrada, Saída)"
      )
    );
    return { transactions, warnings, rawRowCount: dataLines.length };
  }

  for (const row of dataLines) {
    const fields = splitCSVLine(row.line, headerInfo.sep);
    const requiredColumns = Math.max(dateIdx, entradaIdx, saidaIdx) + 1;
    if (fields.length < requiredColumns) {
      warnings.push(
        structuralRowWarning("C6", row.rowNumber, requiredColumns, fields.length, messages)
      );
      continue;
    }

    const entradaRaw = entradaIdx >= 0 ? fields[entradaIdx] : "";
    const saidaRaw = saidaIdx >= 0 ? fields[saidaIdx] : "";
    const entradaParsed = entradaRaw?.trim() ? parseBrazilianNumber(entradaRaw) : 0;
    const saidaParsed = saidaRaw?.trim() ? parseBrazilianNumber(saidaRaw) : 0;
    if (!Number.isFinite(entradaParsed) || !Number.isFinite(saidaParsed)) {
      warnings.push(
        invalidAmountWarning(
          "C6",
          row.rowNumber,
          `${entradaRaw || ""}${saidaRaw ? ` / ${saidaRaw}` : ""}`,
          messages
        )
      );
      continue;
    }
    const entrada = entradaParsed || 0;
    const saida = saidaParsed || 0;

    if (entrada !== 0 && saida !== 0) {
      warnings.push(conflictingDirectionsWarning("C6", row.rowNumber, messages));
      continue;
    }

    const brlAmount = entrada > 0 ? entrada : -Math.abs(saida);
    if (brlAmount === 0) {
      warnings.push(
        ignoredAmountWarning("C6", row.rowNumber, `${entradaRaw || ""}${saidaRaw || ""}`, messages)
      );
      continue;
    }

    const date = parseDateSlash(fields[dateIdx]);
    if (!isValidBudgetDate(date)) {
      warnings.push(invalidDateWarning("C6", row.rowNumber, fields[dateIdx], messages));
      continue;
    }
    transactions.push({
      id: uuid(),
      date,
      bank: "C6",
      payee: fields[titleIdx] || "",
      description: fields[descIdx] || "",
      amount: brlAmount,
      currency: "BRL",
      tag: null,
      note: "",
    });
  }

  return { transactions, warnings, rawRowCount: dataLines.length };
}

export function detectBank(text) {
  const cleanedText = stripUtf8Bom(text);
  const upper = cleanedText.slice(0, 2000).toUpperCase();
  if (upper.includes("BUCHUNGSDATUM") && cleanedText.includes(";")) return "DKB";
  if (upper.includes("BOOKING DATE") && upper.includes("AMOUNT (EUR)")) return "N26";
  if (upper.includes("DATUM") && upper.includes("BESCHREIBUNG") && upper.includes("BETRAG"))
    return "Amex";
  if (upper.includes("DATA LAN") || upper.includes("ENTRADA(R$)") || upper.includes("ENTRADA"))
    return "C6";
  return null;
}

export function parseCSV(text, messages = {}) {
  const cleanedText = stripUtf8Bom(text);
  const bank = detectBank(cleanedText);
  if (!bank)
    return {
      transactions: [],
      warnings: [
        warningMessage(
          messages,
          "unknownFormat",
          {},
          "Could not detect bank format. Supported: DKB, N26, Amex, C6."
        ),
      ],
      rawRowCount: 0,
      detectedBank: null,
    };

  let result;
  switch (bank) {
    case "DKB":
      result = parseDKB(cleanedText, messages);
      break;
    case "N26":
      result = parseN26(cleanedText, messages);
      break;
    case "Amex":
      result = parseAmex(cleanedText, messages);
      break;
    case "C6":
      result = parseC6(cleanedText, messages);
      break;
    default:
      result = {
        transactions: [],
        warnings: [warningMessage(messages, "unknownBank", {}, "Unknown bank")],
        rawRowCount: 0,
      };
  }
  return {
    ...result,
    transactions: (result.transactions || []).map(withImportFingerprint),
    detectedBank: bank,
  };
}
