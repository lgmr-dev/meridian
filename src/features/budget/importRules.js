import { normalizeMerchant } from "./autoTag";
import { budgetIncomingWins } from "./schema";
import { isoTimestampMicroseconds } from "../../utils/isoTimestamp";

export const IMPORT_RULE_SUPPRESS_AUTO_TAG = "suppress_auto_tag";

function cleanText(value) {
  return String(value ?? "").trim();
}

function cleanCurrency(value) {
  return cleanText(value).toUpperCase();
}

function txDirection(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value === 0) return "";
  return value < 0 ? "expense" : "income";
}

function ruleTimestamp(rule) {
  return isoTimestampMicroseconds(rule?.updatedAt || rule?.createdAt);
}

function normalizeRuleMatch(match = {}) {
  const merchant = normalizeMerchant(match.merchant || match.payee, match.description);
  if (!merchant) return null;
  return {
    bank: cleanText(match.bank),
    merchant,
    currency: cleanCurrency(match.currency),
    direction: cleanText(match.direction),
  };
}

export function makeImportRuleMatch(tx = {}) {
  const merchant = normalizeMerchant(tx.payee, tx.description);
  if (!merchant) return null;
  return {
    bank: cleanText(tx.bank),
    merchant,
    currency: cleanCurrency(tx.currency),
    direction: txDirection(tx.amount),
  };
}

export function importRuleKey(ruleOrMatch, action = IMPORT_RULE_SUPPRESS_AUTO_TAG) {
  const match = ruleOrMatch?.match
    ? normalizeRuleMatch(ruleOrMatch.match)
    : normalizeRuleMatch(ruleOrMatch);
  if (!match) return "";
  const ruleAction = cleanText(ruleOrMatch?.action || ruleOrMatch?.type || action);
  return [ruleAction, match.bank, match.merchant, match.currency, match.direction].join("\u001f");
}

function importRuleIdForKey(key) {
  return `budget-import-rule:${key.split("\u001f").map(encodeURIComponent).join(":")}`;
}

export function normalizeImportRule(rule) {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) return null;
  const action = cleanText(rule.action || rule.type);
  if (action !== IMPORT_RULE_SUPPRESS_AUTO_TAG) return null;
  const match = normalizeRuleMatch(rule.match || rule);
  if (!match) return null;
  const key = importRuleKey(match, action);
  return {
    id: cleanText(rule.id) || importRuleIdForKey(key),
    action,
    match,
    reason: cleanText(rule.reason) || "previously_skipped",
    createdAt: cleanText(rule.createdAt),
    updatedAt: cleanText(rule.updatedAt || rule.createdAt),
  };
}

export function makeSuppressAutoTagRule(tx, now = new Date().toISOString()) {
  const match = makeImportRuleMatch(tx);
  if (!match) return null;
  const key = importRuleKey(match, IMPORT_RULE_SUPPRESS_AUTO_TAG);
  return {
    id: importRuleIdForKey(key),
    action: IMPORT_RULE_SUPPRESS_AUTO_TAG,
    match,
    reason: "previously_skipped",
    createdAt: now,
    updatedAt: now,
  };
}

export function normalizeImportRules(rules = []) {
  const byKey = new Map();
  for (const raw of Array.isArray(rules) ? rules : []) {
    const rule = normalizeImportRule(raw);
    if (!rule) continue;
    const key = importRuleKey(rule);
    const existing = byKey.get(key);
    if (
      !existing ||
      budgetIncomingWins(existing, rule, ruleTimestamp(existing), ruleTimestamp(rule))
    ) {
      byKey.set(key, rule);
    }
  }
  return [...byKey.values()];
}

export function mergeImportRules(current = [], incoming = []) {
  return normalizeImportRules([...(current || []), ...(incoming || [])]);
}

export function findImportRuleMatch(rules = [], tx = {}, action = IMPORT_RULE_SUPPRESS_AUTO_TAG) {
  const txMatch = makeImportRuleMatch(tx);
  if (!txMatch) return null;
  for (const rule of normalizeImportRules(rules)) {
    if (rule.action !== action) continue;
    const match = rule.match || {};
    if (match.merchant !== txMatch.merchant) continue;
    if (match.bank && match.bank !== txMatch.bank) continue;
    if (match.currency && match.currency !== txMatch.currency) continue;
    if (match.direction && match.direction !== txMatch.direction) continue;
    return rule;
  }
  return null;
}
