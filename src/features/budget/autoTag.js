function isNonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function normalizeMerchant(payee, description) {
  const raw = isNonEmpty(payee) ? payee : isNonEmpty(description) ? description : "";
  if (!raw) return "";

  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleUpperCase("de-DE")
    .replace(/\d{2}[./-]\d{2}[./-]\d{2,4}/g, " ")
    .replace(/\d{4}-\d{2}-\d{2}/g, " ")
    .replace(/\*+\s*\d{4,}/g, " ")
    .replace(/\b[A-Z]{2}\d{14,30}\b/g, " ")
    .replace(/\d{8,}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

function dateOrdinal(date) {
  if (!date) return 0;
  const value = String(date).trim();
  let year;
  let month;
  let day;

  let match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    [, year, month, day] = match;
  } else {
    match = value.match(/^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/);
    if (!match) return 0;
    [, day, month, year] = match;
    if (year.length === 2) {
      const yy = Number(year);
      year = String(yy >= 70 ? 1900 + yy : 2000 + yy);
    }
  }

  const ms = Date.UTC(Number(year), Number(month) - 1, Number(day));
  if (!Number.isFinite(ms)) return 0;
  return Math.floor(ms / 86400000);
}

function addEntry(index, key, tag, ordinal) {
  if (!index.has(key)) index.set(key, new Map());
  const bucket = index.get(key);
  const entry = bucket.get(tag) || { count: 0, lastSeen: 0 };
  entry.count += 1;
  entry.lastSeen = Math.max(entry.lastSeen, ordinal);
  bucket.set(tag, entry);
}

export function buildTagIndex(cfg, options = {}) {
  void options;
  const index = new Map();

  for (const yearData of Object.values(cfg?.years || {})) {
    for (const monthData of Object.values(yearData?.months || {})) {
      for (const tx of monthData?.transactions || []) {
        if (tx?.tag == null) continue;
        const merchant = normalizeMerchant(tx.payee, tx.description);
        if (!merchant) continue;
        const ordinal = dateOrdinal(tx.date);
        if (tx.bank) addEntry(index, `${tx.bank}|${merchant}`, tx.tag, ordinal);
        addEntry(index, `|${merchant}`, tx.tag, ordinal);
      }
    }
  }

  return index;
}

export function suggestTag(index, tx, currentYearTags, options = {}) {
  const { minCount = 2, minShare = 0.6, recencyHalfLifeDays = 365 } = options;
  const merchant = normalizeMerchant(tx?.payee, tx?.description);
  if (!merchant) return null;

  let lookupMerchant = merchant;
  if (/^(PAYPAL|KLARNA|SOFORT|STRIPE)/i.test(String(tx?.payee || ""))) {
    const match = String(tx?.description || "").match(/\*([A-Z][\w-]{2,})/i);
    if (match) lookupMerchant = normalizeMerchant(match[1], "");
  }

  const bucket =
    index?.get(`${tx?.bank || ""}|${lookupMerchant}`) || index?.get(`|${lookupMerchant}`);
  if (!bucket) return null;

  const allowed = new Set(currentYearTags || []);
  const now = Date.now() / 86400000;
  const halfLife = recencyHalfLifeDays > 0 ? recencyHalfLifeDays : 365;
  const score = (entry) => {
    const ageDays = Math.max(0, now - (entry.lastSeen || 0));
    return entry.count * (0.5 + 0.5 * Math.exp(-ageDays / halfLife));
  };

  const ranked = [...bucket.entries()]
    .filter(([tag]) => allowed.has(tag))
    .map(([tag, entry]) => ({ tag, entry, score: score(entry) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.entry.count - a.entry.count ||
        b.entry.lastSeen - a.entry.lastSeen ||
        a.tag.localeCompare(b.tag)
    );

  if (ranked.length === 0) return null;
  const top = ranked[0];
  if (top.entry.count < minCount) return null;

  const totalScore = ranked.reduce((sum, item) => sum + item.score, 0);
  if (totalScore <= 0) return null;
  const share = top.score / totalScore;
  if (share < minShare) return null;

  return {
    tag: top.tag,
    confidence: share,
    count: top.entry.count,
    totalSeen: ranked.reduce((sum, item) => sum + item.entry.count, 0),
    alternatives: ranked.slice(1, 3).map((item) => ({
      tag: item.tag,
      count: item.entry.count,
    })),
  };
}
