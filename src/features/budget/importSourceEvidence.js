import { budgetMergeTieKey } from "./mergeOrder";

export const MAX_IMPORT_SOURCE_EVIDENCE = 256;

export function budgetImportSourceEvidence(...transactions) {
  const entries = new Map();
  for (const tx of transactions) {
    if (!tx) continue;
    const candidates = [...(tx.importSourceEvidence || [])];
    if (tx.importSource || tx.importFingerprint)
      candidates.push({
        ...(tx.importSource ? { source: tx.importSource } : {}),
        ...(tx.importFingerprint ? { fingerprint: tx.importFingerprint } : {}),
      });
    for (const candidate of candidates) entries.set(budgetMergeTieKey(candidate), candidate);
  }
  if (entries.size > MAX_IMPORT_SOURCE_EVIDENCE) throw new Error("invalid_import_source_evidence");
  return [...entries]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, value]) => value);
}

export function budgetImportSourceSnapshots(tx) {
  const sources = new Map();
  for (const entry of budgetImportSourceEvidence(tx)) {
    if (entry.source) sources.set(budgetMergeTieKey(entry.source), entry.source);
  }
  return [...sources]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, source]) => source);
}

export function retainImportSourceEvidence(winner, other) {
  const evidence = budgetImportSourceEvidence(winner, other);
  if (!evidence.length) return winner;
  const next = { ...winner, importSourceEvidence: evidence };
  const source = budgetImportSourceSnapshots({ importSourceEvidence: evidence })[0];
  const projected =
    evidence.find(
      (entry) => source && budgetMergeTieKey(entry.source) === budgetMergeTieKey(source)
    ) || evidence[0];
  if (source) next.importSource = { ...source };
  if (projected.fingerprint) next.importFingerprint = projected.fingerprint;
  else delete next.importFingerprint;
  return next;
}
