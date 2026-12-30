import { budgetImportSourceEvidence } from "./importSourceEvidence";

const inFlightHashes = new Set();

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function makeImportIdempotencyKey(contentBytes) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Budget CSV import requires Web Crypto SHA-256 support.");
  }
  const payload = contentBytes instanceof Uint8Array ? contentBytes : new Uint8Array(contentBytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", payload);
  return bytesToHex(new Uint8Array(digest));
}

export function makeImportMonthKey(contentHash, year, month) {
  return `${contentHash}:${String(year)}-${String(month).padStart(2, "0")}`;
}

export function normalizeImportedPayee(payee) {
  return String(payee ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function makeImportFingerprint(tx = {}) {
  const amount = Number(tx.amount);
  const stableAmount = Number.isFinite(amount) ? String(amount) : String(tx.amount ?? "");
  return [
    String(tx.date || ""),
    stableAmount,
    String(tx.currency || ""),
    String(tx.bank || ""),
    normalizeImportedPayee(tx.payee),
  ].join("|");
}

export function transactionImportFingerprint(tx = {}) {
  return tx.importFingerprint || makeImportFingerprint(tx.importSource || tx);
}

export function withImportFingerprint(tx = {}) {
  return {
    ...tx,
    importFingerprint: transactionImportFingerprint(tx),
  };
}

export function matchImportedTransactions(parsedTransactions = [], existingTransactions = []) {
  return matchImportedTransactionsDetailed(parsedTransactions, existingTransactions).map(
    ({ match }) => match
  );
}

export function matchImportedTransactionsDetailed(
  parsedTransactions = [],
  existingTransactions = []
) {
  const byFingerprint = new Map();
  for (const tx of existingTransactions || []) {
    const fingerprints = new Set([transactionImportFingerprint(tx)]);
    for (const evidence of budgetImportSourceEvidence(tx)) {
      if (evidence.fingerprint) fingerprints.add(evidence.fingerprint);
      if (evidence.source) fingerprints.add(makeImportFingerprint(evidence.source));
    }
    for (const fingerprint of fingerprints) {
      if (!fingerprint) continue;
      if (!byFingerprint.has(fingerprint)) byFingerprint.set(fingerprint, []);
      byFingerprint.get(fingerprint).push(tx);
    }
  }

  return (parsedTransactions || []).map((tx) => {
    const candidates = [...(byFingerprint.get(transactionImportFingerprint(tx)) || [])];
    const match = candidates[0] || null;
    return {
      match,
      candidates,
      ambiguous: !!match,
    };
  });
}

export function beginImportForHash(contentHash) {
  if (inFlightHashes.has(contentHash)) return false;
  inFlightHashes.add(contentHash);
  return true;
}

export function finishImportForHash(contentHash) {
  inFlightHashes.delete(contentHash);
}
