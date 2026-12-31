import { transactionImportFingerprint } from "./importHash";
import { isoTimestampMicroseconds } from "../../utils/isoTimestamp";
import {
  MAX_IMPORT_SOURCE_EVIDENCE,
  budgetImportSourceEvidence,
  budgetImportSourceSnapshots,
  retainImportSourceEvidence,
} from "./importSourceEvidence";
export { budgetImportSourceSnapshots } from "./importSourceEvidence";

const ZERO_DECIMAL = new Set(
  "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" ")
);
const THREE_DECIMAL = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
export const MAX_HOUSEHOLD_SHARE_PARTS = 1_000_000;

export function budgetCurrencyMinorDigits(currency) {
  if (ZERO_DECIMAL.has(currency)) return 0;
  if (THREE_DECIMAL.has(currency)) return 3;
  return currency === "CLF" || currency === "UYW" ? 4 : 2;
}

export function isValidHouseholdShare(share) {
  return (
    !!share &&
    typeof share === "object" &&
    !Array.isArray(share) &&
    Number.isInteger(share.numerator) &&
    Number.isInteger(share.denominator) &&
    share.numerator >= 0 &&
    share.denominator > 0 &&
    share.numerator <= share.denominator &&
    share.denominator <= MAX_HOUSEHOLD_SHARE_PARTS &&
    (!Object.hasOwn(share, "baseAmount") || Number.isFinite(share.baseAmount))
  );
}

export function householdShareAmount(amount, currency, share) {
  if (!Number.isFinite(amount) || !/^[A-Z]{3}$/.test(currency) || !isValidHouseholdShare(share)) {
    throw new Error("invalid_household_share");
  }
  const [mantissa, exponent = "0"] = String(Math.abs(amount)).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const power = Number(exponent) - fraction.length + budgetCurrencyMinorDigits(currency);
  let numerator = BigInt(whole + fraction) * BigInt(share.numerator);
  let denominator = BigInt(share.denominator);
  if (power >= 0) numerator *= 10n ** BigInt(power);
  else denominator *= 10n ** BigInt(-power);
  const units = (2n * numerator + denominator) / (2n * denominator);
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("invalid_household_share");
  const result = Number(units) / 10 ** budgetCurrencyMinorDigits(currency);
  return result === 0 ? 0 : amount < 0 ? -result : result;
}

export function budgetImportSource(tx) {
  return (
    tx.importSource || {
      date: tx.date,
      amount: tx.amount,
      currency: tx.currency,
      bank: tx.bank ?? "",
      payee: tx.payee ?? "",
      description: tx.description ?? "",
    }
  );
}

function shareIntent(tx) {
  if (!tx) return null;
  const updatedAt =
    tx.updatedAt ||
    tx.updated_at ||
    tx.last_modified_at ||
    tx.created ||
    "1970-01-01T00:00:00.001Z";
  const intent =
    tx.householdShareIntent ||
    (Object.hasOwn(tx, "householdShare") ? { value: tx.householdShare, updatedAt } : null);
  if (!intent?.value || !tx.importSource) return intent;
  const sources = budgetImportSourceSnapshots(tx);
  if (
    (intent.value.baseAmount === undefined &&
      new Set(sources.map((source) => source.amount)).size > 1) ||
    (intent.currency === undefined && new Set(sources.map((source) => source.currency)).size > 1)
  )
    throw new Error("ambiguous_household_share_basis");
  return {
    ...intent,
    currency: intent.currency ?? tx.importSource.currency,
    value: { ...intent.value, baseAmount: intent.value.baseAmount ?? tx.importSource.amount },
  };
}

function intentKey(intent) {
  return JSON.stringify([
    intent.value === null
      ? null
      : {
          denominator: intent.value.denominator,
          numerator: intent.value.numerator,
        },
    intent.updatedAt,
    intent.currency ?? null,
  ]);
}

function activeShare(tx, intent) {
  const currency = intent?.currency ?? tx.importSource?.currency;
  if (!intent?.value || !tx.importSource || tx.currency !== currency) return null;
  return householdShareAmount(
    intent.value.baseAmount ?? tx.importSource.amount,
    currency,
    intent.value
  ) === tx.amount
    ? intent.value
    : null;
}

export function retainTransactionMoves(transactions, ...versions) {
  const moves = new Map(
    versions
      .flatMap((items) => items || [])
      .filter((tx) => tx?.movedFromPeriod)
      .map((tx) => [
        tx.id,
        {
          importBatchId: null,
          sourceImportBatchId: tx.sourceImportBatchId ?? null,
          movedFromPeriod: tx.movedFromPeriod,
        },
      ])
  );
  return transactions.map((tx) => (tx.movedFromPeriod ? tx : { ...tx, ...moves.get(tx.id) }));
}

export function retainBudgetImportSource(winner, other) {
  let next = retainImportSourceEvidence(winner, other);
  const left = shareIntent(winner);
  const right = shareIntent(other);
  let intent = left || right;
  if (left && right) {
    const leftTime = isoTimestampMicroseconds(left.updatedAt);
    const rightTime = isoTimestampMicroseconds(right.updatedAt);
    const leftKey = intentKey(left);
    const rightKey = intentKey(right);
    const leftBase = left.value?.baseAmount;
    const rightBase = right.value?.baseAmount;
    const rightBaseWins =
      rightBase !== undefined && (leftBase === undefined || rightBase > leftBase);
    if (
      rightTime > leftTime ||
      (rightTime === leftTime && (rightKey > leftKey || (rightKey === leftKey && rightBaseWins)))
    )
      intent = right;
  }
  if (intent)
    next = {
      ...next,
      householdShareIntent: { ...intent },
      householdShare: activeShare(next, intent),
    };
  return next;
}

export function isValidBudgetTransactionReview(tx) {
  const source = tx.importSource;
  if (tx.importSourceEvidence !== undefined) {
    const evidence = tx.importSourceEvidence;
    if (
      !Array.isArray(evidence) ||
      !evidence.length ||
      evidence.length > MAX_IMPORT_SOURCE_EVIDENCE ||
      evidence.some(
        (entry) =>
          !entry ||
          typeof entry !== "object" ||
          Array.isArray(entry) ||
          Object.keys(entry).some((key) => !["source", "fingerprint"].includes(key)) ||
          (!Object.hasOwn(entry, "source") && !Object.hasOwn(entry, "fingerprint")) ||
          (Object.hasOwn(entry, "fingerprint") &&
            (typeof entry.fingerprint !== "string" || !entry.fingerprint)) ||
          (Object.hasOwn(entry, "source") &&
            !isValidBudgetTransactionReview({ importSource: entry.source }))
      )
    )
      return false;
    try {
      budgetImportSourceEvidence(tx);
    } catch {
      return false;
    }
  }
  if (
    source !== undefined &&
    (!source ||
      typeof source !== "object" ||
      Array.isArray(source) ||
      !Number.isFinite(source.amount) ||
      !/^[A-Z]{3}$/.test(source.currency) ||
      typeof source.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(source.date) ||
      source.date.startsWith("0000-") ||
      !Number.isFinite(Date.parse(source.date)) ||
      new Date(source.date).toISOString().slice(0, 10) !== source.date ||
      ["bank", "payee", "description"].some((key) => typeof source[key] !== "string"))
  )
    return false;
  if (tx.householdShare !== undefined && tx.householdShare !== null) {
    const currency = tx.householdShareIntent?.currency ?? source?.currency;
    if (!source || tx.currency !== currency || !isValidHouseholdShare(tx.householdShare))
      return false;
    try {
      shareIntent(tx);
      if (
        tx.amount !==
        householdShareAmount(
          tx.householdShare.baseAmount ?? source.amount,
          currency,
          tx.householdShare
        )
      )
        return false;
    } catch {
      return false;
    }
  }
  if (tx.householdShareIntent !== undefined) {
    const intent = tx.householdShareIntent;
    if (
      !source ||
      !intent ||
      typeof intent !== "object" ||
      Array.isArray(intent) ||
      typeof intent.updatedAt !== "string" ||
      (intent.currency !== undefined &&
        (!/^[A-Z]{3}$/.test(intent.currency) ||
          !budgetImportSourceSnapshots(tx).some((entry) => entry.currency === intent.currency))) ||
      (intent.value !== null && !isValidHouseholdShare(intent.value))
    )
      return false;
    try {
      shareIntent(tx);
      const expected = activeShare(tx, intent);
      if (
        !Object.hasOwn(tx, "householdShare") ||
        (expected === null
          ? tx.householdShare !== null
          : tx.householdShare?.numerator !== expected.numerator ||
            tx.householdShare?.denominator !== expected.denominator ||
            tx.householdShare?.baseAmount !== expected.baseAmount)
      )
        return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function applyBudgetTransactionReview(tx, patch = {}, updatedAt) {
  if (
    !patch ||
    typeof patch !== "object" ||
    Array.isArray(patch) ||
    ["payee", "note"].some((key) => Object.hasOwn(patch, key) && typeof patch[key] !== "string") ||
    (Object.hasOwn(patch, "amount") && !Number.isFinite(patch.amount)) ||
    Object.hasOwn(patch, "householdShare")
  ) {
    throw new Error("invalid_transaction_review");
  }
  const changed = ["payee", "amount", "note"].some(
    (field) => Object.hasOwn(patch, field) && patch[field] !== tx[field]
  );
  if (!changed) return tx;
  let next = { ...tx };
  for (const field of ["payee", "note"]) {
    if (!Object.hasOwn(patch, field)) continue;
    if (typeof patch[field] !== "string") throw new Error("invalid_transaction_review");
    next[field] = patch[field];
  }
  const changesAmount = Object.hasOwn(patch, "amount") && patch.amount !== tx.amount;
  if (changesAmount || Object.hasOwn(patch, "payee")) {
    next.importSource = { ...budgetImportSource(tx) };
    next.importFingerprint = transactionImportFingerprint(tx);
  }
  if (changesAmount) {
    if (!Number.isFinite(patch.amount)) throw new Error("invalid_transaction_review");
    next.amount = patch.amount;
    if (Object.hasOwn(tx, "householdShare") || Object.hasOwn(tx, "householdShareIntent")) {
      next.householdShare = null;
      if (updatedAt) next.householdShareIntent = { value: null, updatedAt };
      else delete next.householdShareIntent;
    }
  }
  next = retainImportSourceEvidence(next);
  if (!isValidBudgetTransactionReview(next)) throw new Error("invalid_transaction_review");
  return next;
}
