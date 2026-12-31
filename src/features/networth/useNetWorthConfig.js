import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_NETWORTH_CFG, NETWORTH_SCHEMA_VERSION } from "../../constants";
import usePersistedState from "../../hooks/usePersistedState";
import useLatestState from "../../hooks/useLatestState";
import { useConfigSync } from "../../hooks/useConfigSync.jsx";
import { fetchFxRate } from "../../utils/fetchFxRate";
import { mergeAssetClassTargetGraphs, validateCashTargets } from "./rebalance";
import { validCashTarget } from "./cashTarget";
import {
  convertAmount,
  findDirectBalanceSource,
  accountSourceMode,
  hasAccountCashSource,
  isSpecifiedHolding,
  trustedFxRatesForSnapshot,
} from "./aggregateHoldings";
import { computeReturnsTimeline } from "./returns";
import {
  containsNonFiniteNumber,
  finiteAdd,
  finiteDivide,
  finiteMultiply,
  finiteSubtract,
  roundFiniteToCents,
} from "../../utils/finiteMath";
import { reconcileNav } from "./ibkr/reconcile";
import {
  findSnapshotBrokerImportConflict,
  ibkrImportDatesAreValid,
  ibkrPositionFingerprint,
  snapshotBrokerImportOwnershipIsUnique,
} from "./ibkr/planIdentity";
import {
  categoryIdentityKey,
  legacyCategoryIdentityKey,
  parseCategoryIdentityKey,
} from "./hierarchyIdentity";
import {
  entityChildSegments,
  entityIdentityPath,
  legacyEntityIdentityPath,
  migrateEntityIdentityMetadata,
  parseEntityIdentityPath,
} from "./entityIdentity";
import {
  copySafeRecord,
  createSafeRecord,
  deleteRecordValue,
  ensureRecordValue,
  getRecordValue,
  hasRecordValue,
  setRecordValue,
} from "./safeRecord";
import {
  NETWORTH_MAX_JSON_BYTES,
  NETWORTH_MAX_HOLDINGS_PER_ACCOUNT,
  NETWORTH_MAX_SERIALIZED_CHARACTERS,
  netWorthConfigWithinLimits,
  utf8ByteLength,
} from "./limits";

export { accountSourceMode, isSpecifiedHolding } from "./aggregateHoldings";

export function normalizeCurrencyCode(code) {
  return typeof code === "string" ? code.trim().toUpperCase() : code;
}

function collectDeletedHoldingIds(entityTombstones, holdingLocationSources) {
  const result = new Map();
  const remember = (snapshotId, accountId, holdingId) => {
    const accountKey = JSON.stringify([String(snapshotId), String(accountId)]);
    if (!result.has(accountKey)) result.set(accountKey, new Set());
    result.get(accountKey).add(String(holdingId));
  };

  for (const [path, timestamp] of Object.entries(entityTombstones || {})) {
    if (!timestamp) continue;
    const segments = parseEntityIdentityPath(path);
    if (
      !segments ||
      segments.length !== 4 ||
      JSON.stringify(segments.map(([kind]) => kind)) !==
        JSON.stringify(["snapshot", "account", "assetClass", "holding"])
    ) {
      continue;
    }
    remember(segments[0][1], segments[1][1], segments[3][1]);
  }

  for (const locations of holdingLocationSources) {
    for (const [snapshotId, accounts] of Object.entries(locations || {})) {
      for (const [accountId, holdings] of Object.entries(accounts || {})) {
        for (const [holdingId, location] of Object.entries(holdings || {})) {
          if (location?.assetClassId === null) remember(snapshotId, accountId, holdingId);
        }
      }
    }
  }
  return result;
}

function markImportedHoldingIdentityDeleted(parsed, snapshotId, accountId, holdingId) {
  const importedLocation = getRecordValue(
    getRecordValue(
      getRecordValue(parsed?._mergeMeta?.holdingLocations, snapshotId, {}),
      accountId,
      {}
    ),
    holdingId
  );
  if (importedLocation) importedLocation.assetClassId = null;
}

export function isCanonicalCurrencyCode(code) {
  return typeof code === "string" && /^[A-Z]{3}$/.test(code);
}

const REBALANCE_MODES = new Set(["invest", "full"]);
const TARGET_MODES = new Set(["pct", "cash"]);
const ACCOUNT_MODES = new Set(["manual", "structured"]);

export function assetClassKey(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function canonicalAssetClassName(name, pool) {
  const cleaned = String(name ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (!cleaned) return "";
  const key = cleaned.toLowerCase();
  const match = (pool || []).find((p) => assetClassKey(p) === key);
  return match || cleaned;
}

function destructiveIdentityToken(...segments) {
  return JSON.stringify(segments.map((segment) => String(segment ?? "")));
}

function canonicalIdentitySet(tokens) {
  return [...new Set(tokens)].sort();
}

function identitySetsEqual(left, right) {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    JSON.stringify(canonicalIdentitySet(left)) === JSON.stringify(canonicalIdentitySet(right))
  );
}

export function snapshotDestructiveIdentitySet(snapshot) {
  if (!snapshot?.id) return [];
  const tokens = [destructiveIdentityToken("snapshot", snapshot.id)];
  for (const account of snapshot.accounts || []) {
    tokens.push(
      destructiveIdentityToken("account", snapshot.id, account?.id),
      destructiveIdentityToken(
        "account-location",
        snapshot.id,
        account?.id,
        account?.person,
        account?.category
      )
    );
    for (const tag of account?.tags || []) {
      tokens.push(destructiveIdentityToken("account-tag", snapshot.id, account?.id, tag));
    }
    if (account?.assetClass) {
      tokens.push(
        destructiveIdentityToken(
          "account-asset-class",
          snapshot.id,
          account?.id,
          assetClassKey(account.assetClass)
        )
      );
    }
    for (const assetClass of account?.assetClasses || []) {
      tokens.push(
        destructiveIdentityToken(
          "asset-class",
          snapshot.id,
          account?.id,
          assetClass?.id,
          assetClassKey(assetClass?.name)
        )
      );
      for (const holding of assetClass?.holdings || []) {
        tokens.push(
          destructiveIdentityToken("holding", snapshot.id, account?.id, assetClass?.id, holding?.id)
        );
      }
    }
  }
  for (const cashflow of snapshot.cashflows || []) {
    tokens.push(destructiveIdentityToken("cashflow", snapshot.id, cashflow?.id));
  }
  for (const mapName of ["groupTags", "groupTagWeights", "categoryTags", "categoryAssetClasses"]) {
    for (const key of Object.keys(snapshot[mapName] || {})) {
      tokens.push(destructiveIdentityToken("metadata", snapshot.id, mapName, key));
    }
  }
  return canonicalIdentitySet(tokens);
}

export function assetClassMutationIdentitySet(config, names) {
  const classKeys = new Set((names || []).map(assetClassKey).filter(Boolean));
  if (classKeys.size === 0) return [];
  const tokens = [];
  for (const name of config?.availableAssetClasses || []) {
    const key = assetClassKey(name);
    if (classKeys.has(key)) tokens.push(destructiveIdentityToken("pool", key));
  }
  for (const snapshot of config?.snapshots || []) {
    for (const account of snapshot?.accounts || []) {
      const directKey = assetClassKey(account?.assetClass);
      if (classKeys.has(directKey)) {
        tokens.push(destructiveIdentityToken("account", snapshot?.id, account?.id, directKey));
      }
      for (const assetClass of account?.assetClasses || []) {
        const key = assetClassKey(assetClass?.name);
        if (!classKeys.has(key)) continue;
        tokens.push(
          destructiveIdentityToken("asset-class", snapshot?.id, account?.id, assetClass?.id, key)
        );
        for (const holding of assetClass?.holdings || []) {
          tokens.push(
            destructiveIdentityToken(
              "holding",
              snapshot?.id,
              account?.id,
              assetClass?.id,
              holding?.id
            )
          );
        }
      }
    }
    for (const [categoryKey, name] of Object.entries(snapshot?.categoryAssetClasses || {})) {
      const key = assetClassKey(name);
      if (classKeys.has(key)) {
        tokens.push(destructiveIdentityToken("category", snapshot?.id, categoryKey, key));
      }
    }
  }
  return canonicalIdentitySet(tokens);
}

function normalizeCurrencyList(currencies) {
  return [...new Set((currencies || []).map(normalizeCurrencyCode).filter(Boolean))];
}

function hierarchyKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function hierarchyCategoryKeyMatches(key, person, category) {
  const canonicalTuple = parseCategoryIdentityKey(key);
  if (canonicalTuple) {
    return (
      hierarchyKey(canonicalTuple[0]) === hierarchyKey(person) &&
      hierarchyKey(canonicalTuple[1]) === hierarchyKey(category)
    );
  }
  const separator = String(key || "").indexOf("::");
  if (separator < 0) return false;
  return (
    hierarchyKey(key.slice(0, separator)) === hierarchyKey(person) &&
    hierarchyKey(key.slice(separator + 2)) === hierarchyKey(category)
  );
}

function applyGroupTagWeight(weights, groupName, tagName, weight) {
  const groupWeights = ensureRecordValue(weights, groupName);
  if (weight >= 1) {
    delete groupWeights[tagName];
    if (Object.keys(groupWeights).length === 0) delete weights[groupName];
  } else {
    setRecordValue(groupWeights, tagName, weight);
  }
}

function canApplyGroupTagWeight(weights, groupName, tagName, weight) {
  const groupWeights = createSafeRecord();
  for (const [name, value] of Object.entries(getRecordValue(weights, groupName, {}))) {
    setRecordValue(groupWeights, name, value);
  }
  if (weight >= 1) delete groupWeights[tagName];
  else setRecordValue(groupWeights, tagName, weight);
  const ownershipSum = Object.values(groupWeights).reduce((sum, value) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric < 1 ? sum + numeric : sum;
  }, 0);
  return ownershipSum <= 1 + 1e-9;
}

function materializeSnapshotGroupTagWeights(snapshot, fallbackWeights) {
  if (!snapshot.groupTagWeights) {
    snapshot.groupTagWeights = JSON.parse(JSON.stringify(fallbackWeights || {}));
  }
  return snapshot.groupTagWeights;
}

function isoFromDateUTC(date) {
  if (!(date instanceof Date) || isNaN(date.getTime())) return null;
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function parseISODateUTC(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const [, yyyy, mm, dd] = match;
  const date = new Date(Date.UTC(+yyyy, +mm - 1, +dd));
  if (
    date.getUTCDate() !== +dd ||
    date.getUTCMonth() !== +mm - 1 ||
    date.getUTCFullYear() !== +yyyy
  ) {
    return null;
  }
  return date;
}

function labelFromISODate(value) {
  const date = parseISODateUTC(value);
  if (!date) return null;
  return `${String(date.getUTCDate()).padStart(2, "0")}/${String(date.getUTCMonth() + 1).padStart(
    2,
    "0"
  )}/${date.getUTCFullYear()}`;
}

function todayISODate() {
  return new Date().toISOString().slice(0, 10);
}

export function labelToISODate(label) {
  const d = parseDDMMYYYY(label);
  return d ? isoFromDateUTC(d) : null;
}

export function parseDDMMYYYY(str) {
  if (!str || typeof str !== "string") return null;
  const m = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const d = new Date(Date.UTC(+yyyy, +mm - 1, +dd));
  if (d.getUTCDate() !== +dd || d.getUTCMonth() !== +mm - 1 || d.getUTCFullYear() !== +yyyy)
    return null;
  return d;
}

function parseSnapshotDateUTC(snap) {
  const hasLabel = typeof snap?.label === "string" && snap.label.length > 0;
  const hasDate = typeof snap?.date === "string" && snap.date.length > 0;
  const labelDate = hasLabel ? parseDDMMYYYY(snap.label) : null;
  const isoDate = hasDate ? parseISODateUTC(snap.date) : null;
  if ((hasLabel && !labelDate) || (hasDate && !isoDate)) return null;
  if (labelDate && isoDate && isoFromDateUTC(labelDate) !== isoFromDateUTC(isoDate)) return null;
  return labelDate || isoDate;
}

function snapshotDayGap(prev, curr) {
  const prevDate = parseSnapshotDateUTC(prev);
  const currDate = parseSnapshotDateUTC(curr);
  if (!prevDate || !currDate) return null;
  const days = Math.round((currDate.getTime() - prevDate.getTime()) / 86_400_000);
  return Number.isFinite(days) ? days : null;
}

export function localCivilToday(d = new Date()) {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return { label: `${dd}/${mm}/${year}`, year: String(year) };
}

export function todayDDMMYYYY() {
  return localCivilToday().label;
}

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2, 10);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function optionalString(value) {
  return value === undefined || value === null || typeof value === "string";
}

function optionalFiniteNumber(value) {
  return (
    value === undefined || value === null || (typeof value === "number" && Number.isFinite(value))
  );
}

function optionalBoolean(value) {
  return value === undefined || typeof value === "boolean";
}

function optionalCurrencyCode(value) {
  return value === undefined || value === null || isCanonicalCurrencyCode(value);
}

function stringArray(value) {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function optionalStringArray(value) {
  return value === undefined || stringArray(value);
}

function uniqueStrings(value) {
  return Array.isArray(value) ? [...new Set(value)] : value;
}

function hasUniqueStringMembership(value) {
  return stringArray(value) && new Set(value).size === value.length;
}

function optionalStringArrayRecord(value) {
  return (
    value === undefined ||
    (isRecord(value) && Object.values(value).every((entry) => stringArray(entry)))
  );
}

function optionalStringRecord(value) {
  return (
    value === undefined ||
    (isRecord(value) && Object.values(value).every((entry) => typeof entry === "string"))
  );
}

function optionalWeightRecord(value) {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return Object.values(value).every((weights) => {
    if (!isRecord(weights)) return false;
    const values = Object.values(weights);
    if (
      values.some((weight) => typeof weight !== "number" || !Number.isFinite(weight) || weight < 0)
    ) {
      return false;
    }
    return (
      values.filter((weight) => weight < 1).reduce((sum, weight) => sum + weight, 0) <= 1 + 1e-9
    );
  });
}

function optionalStringTimestampRecord(value) {
  return (
    value === undefined ||
    (isRecord(value) && Object.values(value).every((entry) => isMergeTimestamp(entry)))
  );
}

function optionalNestedTimestampRecord(value) {
  return (
    value === undefined ||
    (isRecord(value) &&
      Object.values(value).every(
        (entry) =>
          isRecord(entry) && Object.values(entry).every((timestamp) => isMergeTimestamp(timestamp))
      ))
  );
}

function optionalTripleTimestampRecord(value) {
  return (
    value === undefined ||
    (isRecord(value) &&
      Object.values(value).every(
        (entry) =>
          isRecord(entry) &&
          Object.values(entry).every(
            (nested) =>
              isRecord(nested) &&
              Object.values(nested).every((timestamp) => isMergeTimestamp(timestamp))
          )
      ))
  );
}

function optionalHoldingLocationRecord(value) {
  return (
    value === undefined ||
    (isRecord(value) &&
      Object.values(value).every(
        (accounts) =>
          isRecord(accounts) &&
          Object.values(accounts).every(
            (holdings) =>
              isRecord(holdings) &&
              Object.values(holdings).every(
                (location) =>
                  isRecord(location) &&
                  (location.assetClassId === null || typeof location.assetClassId === "string") &&
                  isMergeTimestamp(location.timestamp)
              )
          )
      ))
  );
}

function isMergeTimestamp(value) {
  if (typeof value !== "string") return false;
  if (/^nwts:(0|[1-9]\d*)$/.test(value)) return true;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function optionalMergeMeta(value) {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return (
    ["topLevel", "snapshots", "entityTombstones", "collectionOrders"].every((field) =>
      optionalStringTimestampRecord(value[field])
    ) &&
    ["snapshotFields", "groupTagWeights", "entityFields"].every((field) =>
      optionalNestedTimestampRecord(value[field])
    ) &&
    optionalTripleTimestampRecord(value.snapshotMapFields) &&
    optionalHoldingLocationRecord(value.holdingLocations)
  );
}

function isCurrencyPair(value) {
  return typeof value === "string" && /^[A-Z]{3}\/[A-Z]{3}$/.test(value);
}

function uniquePresentIds(rows) {
  const ids = rows.map((row) => row?.id).filter(Boolean);
  return ids.length === new Set(ids).size;
}

function optionalEnum(value, allowed) {
  return value === undefined || allowed.has(value);
}

function quoteProvenanceIsCanonical(pair, quote, requestedDay) {
  if (!isRecord(quote)) return true;
  const [, targetCurrency] = pair.split("/");
  if (quote.pair !== undefined && quote.pair !== pair) return false;
  if (quote.targetCurrency !== undefined && quote.targetCurrency !== targetCurrency) return false;
  if (quote.requestedDate !== undefined && quote.requestedDate !== requestedDay) return false;
  if (typeof quote.date !== "string") return false;
  const observed = parseISODateUTC(quote.date);
  const requested = parseISODateUTC(requestedDay);
  return !!observed && !!requested && observed <= requested;
}

export function validateNetWorthPersistedConfig(value) {
  if (!isRecord(value)) return false;
  if (
    Object.prototype.hasOwnProperty.call(value, "schemaVersion") &&
    value.schemaVersion !== NETWORTH_SCHEMA_VERSION
  ) {
    return false;
  }
  const baseCurrency = value.baseCurrency ?? DEFAULT_NETWORTH_CFG.baseCurrency;
  const displayCurrencies =
    value.displayCurrencies === undefined
      ? DEFAULT_NETWORTH_CFG.displayCurrencies
      : value.displayCurrencies;
  if (!isCanonicalCurrencyCode(baseCurrency)) return false;
  if (
    !stringArray(displayCurrencies) ||
    displayCurrencies.length === 0 ||
    displayCurrencies.some((currency) => !isCanonicalCurrencyCode(currency)) ||
    new Set(displayCurrencies).size !== displayCurrencies.length ||
    !displayCurrencies.includes(baseCurrency)
  ) {
    return false;
  }
  if (!optionalStringArray(value.availableTags)) return false;
  if (!optionalStringArray(value.availableAssetClasses)) return false;
  if (
    value.rebalanceThreshold !== undefined &&
    (typeof value.rebalanceThreshold !== "number" ||
      !Number.isFinite(value.rebalanceThreshold) ||
      value.rebalanceThreshold < 0 ||
      value.rebalanceThreshold > 50)
  ) {
    return false;
  }
  if (!optionalWeightRecord(value.groupTagWeights) || !optionalWeightRecord(value.groupSplits)) {
    return false;
  }
  if (!optionalStringTimestampRecord(value.snapshotTombstones)) return false;
  if (!optionalMergeMeta(value._mergeMeta)) return false;
  const snapshots = value.snapshots === undefined ? [] : value.snapshots;
  if (!Array.isArray(snapshots)) return false;

  const snapshotDates = new Set();
  if (!uniquePresentIds(snapshots)) return false;
  for (const snapshot of snapshots) {
    if (!isRecord(snapshot)) return false;
    if (![snapshot.id, snapshot.date, snapshot.label].every(optionalString)) return false;
    if (snapshot.last_modified_at !== undefined && !isMergeTimestamp(snapshot.last_modified_at)) {
      return false;
    }
    const parsedDate = parseSnapshotDateUTC(snapshot);
    if ((snapshot.date || snapshot.label) && !parsedDate) return false;
    if (parsedDate) {
      const date = isoFromDateUTC(parsedDate);
      if (snapshotDates.has(date)) return false;
      snapshotDates.add(date);
    }
    const accounts = snapshot.accounts === undefined ? [] : snapshot.accounts;
    const cashflows = snapshot.cashflows === undefined ? [] : snapshot.cashflows;
    if (!Array.isArray(accounts) || !Array.isArray(cashflows)) return false;
    if (!optionalStringArrayRecord(snapshot.groupTags)) return false;
    if (!optionalWeightRecord(snapshot.groupTagWeights)) return false;
    if (!optionalStringArrayRecord(snapshot.categoryTags)) return false;
    if (!optionalStringRecord(snapshot.categoryAssetClasses)) return false;
    if (
      snapshot.fxRatesPartial !== undefined &&
      snapshot.fxRatesPartial !== null &&
      (!isRecord(snapshot.fxRatesPartial) ||
        !optionalStringArray(snapshot.fxRatesPartial.missingPairs) ||
        (snapshot.fxRatesPartial.missingPairs || []).some((pair) => !isCurrencyPair(pair)) ||
        !optionalStringArray(snapshot.fxRatesPartial.missingCashflowIds) ||
        !optionalString(snapshot.fxRatesPartial.fetchedAt))
    ) {
      return false;
    }
    if (
      !uniquePresentIds(accounts) ||
      !uniquePresentIds(cashflows) ||
      !snapshotBrokerImportOwnershipIsUnique(accounts)
    ) {
      return false;
    }
    if (snapshot.totals !== undefined) {
      if (!isRecord(snapshot.totals)) return false;
      if (Object.keys(snapshot.totals).some((currency) => !isCanonicalCurrencyCode(currency))) {
        return false;
      }
      if (Object.values(snapshot.totals).some((total) => !optionalFiniteNumber(total)))
        return false;
    }
    if (snapshot.fxRates !== undefined) {
      if (!isRecord(snapshot.fxRates)) return false;
      for (const [pair, quote] of Object.entries(snapshot.fxRates)) {
        if (!isCurrencyPair(pair)) return false;
        const rate = isRecord(quote) ? quote.rate : quote;
        if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return false;
        if (
          isRecord(quote) &&
          (![quote.date, quote.requestedDate].every(optionalString) ||
            (quote.pair !== undefined && !isCurrencyPair(quote.pair)) ||
            !optionalCurrencyCode(quote.targetCurrency) ||
            !quoteProvenanceIsCanonical(pair, quote, isoFromDateUTC(parsedDate)))
        ) {
          return false;
        }
      }
    }
    for (const account of accounts) {
      if (!isRecord(account) || !optionalString(account.id)) return false;
      if (
        ![account.name, account.person, account.category, account.assetClass].every(
          optionalString
        ) ||
        !optionalEnum(account.mode, ACCOUNT_MODES) ||
        !optionalEnum(account.rebalanceMode, REBALANCE_MODES) ||
        !optionalEnum(account.targetMode, TARGET_MODES) ||
        !optionalCurrencyCode(account.baseCurrency) ||
        !optionalCurrencyCode(account.cashCurrency) ||
        !optionalStringArray(account.tags) ||
        !optionalBoolean(account.cashKnown) ||
        !validCashTarget(account.cashTarget) ||
        !optionalStringArray(account.appliedImportIds) ||
        (account.brokerBinding !== undefined &&
          account.brokerBinding !== null &&
          (!isRecord(account.brokerBinding) ||
            ![account.brokerBinding.provider, account.brokerBinding.accountId].every(
              optionalString
            )))
      ) {
        return false;
      }
      for (const field of ["cash", "costBasis"]) {
        if (!optionalFiniteNumber(account[field])) return false;
      }
      if (account.manualBalances !== undefined) {
        if (
          !isRecord(account.manualBalances) ||
          Object.keys(account.manualBalances).some(
            (currency) => !isCanonicalCurrencyCode(currency)
          ) ||
          Object.values(account.manualBalances).some(
            (balance) => typeof balance !== "number" || !Number.isFinite(balance)
          )
        ) {
          return false;
        }
      }
      for (const currency of displayCurrencies) {
        if (!optionalFiniteNumber(account[currency])) return false;
      }
      const assetClasses = account.assetClasses === undefined ? [] : account.assetClasses;
      if (!Array.isArray(assetClasses)) return false;
      if (!uniquePresentIds(assetClasses)) return false;
      const accountHoldingIds = new Set();
      for (const assetClass of assetClasses) {
        if (!isRecord(assetClass) || !optionalString(assetClass.id)) return false;
        if (![assetClass.name, assetClass.targetType].every(optionalString)) return false;
        if (!optionalBoolean(assetClass.placeholder)) return false;
        if (!optionalFiniteNumber(assetClass.target)) return false;
        const holdings = assetClass.holdings === undefined ? [] : assetClass.holdings;
        if (!Array.isArray(holdings)) return false;
        if (!uniquePresentIds(holdings)) return false;
        for (const holding of holdings) {
          if (!isRecord(holding) || !optionalString(holding.id)) return false;
          if (holding.id && accountHoldingIds.has(holding.id)) return false;
          if (holding.id) accountHoldingIds.add(holding.id);
          const recordedLocation = getRecordValue(
            getRecordValue(
              getRecordValue(value._mergeMeta?.holdingLocations, snapshot.id, {}),
              account.id,
              {}
            ),
            holding.id
          );
          if (recordedLocation && recordedLocation.assetClassId !== assetClass.id) return false;
          if (
            ![holding.ticker, holding.targetType].every(optionalString) ||
            !optionalCurrencyCode(holding.currency) ||
            !optionalBoolean(holding.costBasisKnown)
          ) {
            return false;
          }
          if (
            [holding.qty, holding.costBasis, holding.currentValue, holding.target].some(
              (number) => !optionalFiniteNumber(number)
            )
          ) {
            return false;
          }
        }
      }
    }
    for (const cashflow of cashflows) {
      if (
        !isRecord(cashflow) ||
        ![cashflow.id, cashflow.date, cashflow.currency].every(optionalString)
      ) {
        return false;
      }
      if (
        !optionalCurrencyCode(cashflow.currency) ||
        ![cashflow.owner, cashflow.note, cashflow.accountId].every(optionalString)
      ) {
        return false;
      }
      if (cashflow.date != null && cashflow.date !== "" && !parseISODateUTC(cashflow.date)) {
        return false;
      }
      if (typeof cashflow.amount !== "number" || !Number.isFinite(cashflow.amount)) return false;
      if (cashflow.fxRate !== undefined) {
        if (!isRecord(cashflow.fxRate)) return false;
        if (
          typeof cashflow.fxRate.rate !== "number" ||
          !Number.isFinite(cashflow.fxRate.rate) ||
          cashflow.fxRate.rate <= 0
        ) {
          return false;
        }
        const cashflowPair = `${normalizeCurrencyCode(cashflow.currency)}/${baseCurrency}`;
        if (
          !isCurrencyPair(cashflowPair) ||
          (cashflow.fxRate.pair !== undefined && !isCurrencyPair(cashflow.fxRate.pair)) ||
          !optionalCurrencyCode(cashflow.fxRate.targetCurrency) ||
          ![cashflow.fxRate.date, cashflow.fxRate.requestedDate].every(optionalString) ||
          !quoteProvenanceIsCanonical(cashflowPair, cashflow.fxRate, cashflow.date)
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function targetValueIsInRange(value, targetMode) {
  if (value === undefined || value === null) return true;
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    (targetMode === "cash" || value <= 100)
  );
}

export function validateNetWorthWriteConfig(value) {
  if (!validateNetWorthPersistedConfig(value) || !netWorthConfigWithinLimits(value)) return false;
  if (!hasUniqueStringMembership(value.availableTags || [])) return false;
  for (const snapshot of value.snapshots || []) {
    for (const membership of Object.values(snapshot.groupTags || {})) {
      if (!hasUniqueStringMembership(membership)) return false;
    }
    for (const membership of Object.values(snapshot.categoryTags || {})) {
      if (!hasUniqueStringMembership(membership)) return false;
    }
    for (const account of snapshot.accounts || []) {
      if (!hasUniqueStringMembership(account.tags || [])) return false;
      const targetMode = account.targetMode === "cash" ? "cash" : "pct";
      for (const assetClass of account.assetClasses || []) {
        if (!targetValueIsInRange(assetClass.target, targetMode)) return false;
        for (const holding of assetClass.holdings || []) {
          if (!targetValueIsInRange(holding.target, targetMode)) return false;
        }
      }
    }
  }
  return true;
}

export function invalidateSnapshotDateBoundFx(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return snapshot;
  snapshot.fxRates = {};
  delete snapshot.fxRatesFetchedAt;
  delete snapshot.fxRatesPartial;
  return snapshot;
}

function invalidateSnapshotBaseCurrencyBoundFx(snapshot) {
  invalidateSnapshotDateBoundFx(snapshot);
  for (const cashflow of snapshot?.cashflows || []) delete cashflow.fxRate;
  return snapshot;
}

function timestampValue(value) {
  if (typeof value === "string" && /^nwts:(0|[1-9]\d*)$/.test(value)) {
    return BigInt(value.slice(5));
  }
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? BigInt(parsed) * 1_000_000n : 0n;
}

export function fxRefreshChangesState({
  existingRates,
  incomingRates,
  existingPartial,
  newPartial,
}) {
  const prev = existingRates || {};
  const incoming = incomingRates || {};
  for (const pair of new Set([...Object.keys(prev), ...Object.keys(incoming)])) {
    const p = prev[pair];
    const n = incoming[pair];
    if (!p || !n) return true;
    if (p.rate !== n.rate || p.date !== n.date || p.requestedDate !== n.requestedDate) return true;
  }
  const a = existingPartial || null;
  const b = newPartial || null;
  if (!a && !b) return false;
  if (!a || !b) return true;
  const aKey = (a.missingPairs || []).slice().sort().join("|");
  const bKey = (b.missingPairs || []).slice().sort().join("|");
  const aCashflows = (a.missingCashflowIds || []).slice().sort().join("|");
  const bCashflows = (b.missingCashflowIds || []).slice().sort().join("|");
  return aKey !== bKey || aCashflows !== bCashflows;
}

export function migrateMissingIds(cfg) {
  let mutated = false;
  const usedSnapshotIds = new Set(
    (cfg?.snapshots || []).map((snapshot) => snapshot?.id).filter(Boolean)
  );
  const snapshotTombstones = cfg?.snapshotTombstones || {};
  const entityTombstones = cfg?._mergeMeta?.entityTombstones || {};
  for (const snap of cfg?.snapshots || []) {
    if (!snap.id) {
      const day = isoFromDateUTC(parseSnapshotDateUTC(snap));
      if (!day) throw new TypeError("legacy snapshot date is invalid");
      const id = `legacy-snapshot:${day}`;
      if (usedSnapshotIds.has(id) || hasRecordValue(snapshotTombstones, id)) {
        throw new TypeError("legacy snapshot identity collides with existing history");
      }
      snap.id = id;
      usedSnapshotIds.add(id);
      mutated = true;
    }
    const snapshotSegments = [["snapshot", String(snap.id)]];
    const hasEntityTombstone = (segments) =>
      hasRecordValue(entityTombstones, entityIdentityPath(segments)) ||
      hasRecordValue(entityTombstones, legacyEntityIdentityPath(segments));
    const usedCashflowIds = new Set((snap.cashflows || []).map((row) => row?.id).filter(Boolean));
    for (const [cashflowIndex, cashflow] of (snap.cashflows || []).entries()) {
      if (!cashflow.id) {
        const id = `legacy-cashflow:${snap.id}:${cashflowIndex}`;
        if (
          usedCashflowIds.has(id) ||
          hasEntityTombstone(entityChildSegments(snapshotSegments, "cashflow", id))
        ) {
          throw new TypeError("legacy cashflow identity collides with existing history");
        }
        cashflow.id = id;
        usedCashflowIds.add(id);
        mutated = true;
      }
    }
    const usedAccountIds = new Set((snap.accounts || []).map((row) => row?.id).filter(Boolean));
    for (const [accountIndex, acct] of (snap.accounts || []).entries()) {
      if (!acct.id) {
        const id = `legacy-account:${snap.id}:${accountIndex}`;
        if (
          usedAccountIds.has(id) ||
          hasEntityTombstone(entityChildSegments(snapshotSegments, "account", id))
        ) {
          throw new TypeError("legacy account identity collides with existing history");
        }
        acct.id = id;
        usedAccountIds.add(id);
        mutated = true;
      }
      const accountSegments = entityChildSegments(snapshotSegments, "account", acct.id);
      const usedClassIds = new Set((acct.assetClasses || []).map((row) => row?.id).filter(Boolean));
      for (const [classIndex, cls] of (acct.assetClasses || []).entries()) {
        if (!cls.id) {
          const id = `legacy-asset-class:${acct.id}:${classIndex}`;
          if (
            usedClassIds.has(id) ||
            hasEntityTombstone(entityChildSegments(accountSegments, "assetClass", id))
          ) {
            throw new TypeError("legacy asset-class identity collides with existing history");
          }
          cls.id = id;
          usedClassIds.add(id);
          mutated = true;
        }
        const classSegments = entityChildSegments(accountSegments, "assetClass", cls.id);
        const usedHoldingIds = new Set((cls.holdings || []).map((row) => row?.id).filter(Boolean));
        for (const [holdingIndex, holding] of (cls.holdings || []).entries()) {
          if (!holding.id) {
            const id = `legacy-holding:${cls.id}:${holdingIndex}`;
            if (
              usedHoldingIds.has(id) ||
              hasEntityTombstone(entityChildSegments(classSegments, "holding", id))
            ) {
              throw new TypeError("legacy holding identity collides with existing history");
            }
            holding.id = id;
            usedHoldingIds.add(id);
            mutated = true;
          }
        }
      }
    }
  }
  return migrateEntityIdentityMetadata(cfg) || mutated;
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function snapshotCurrencyTotal(snapshot, currency) {
  const value = snapshot?.totals?.[currency];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function netWorthPercentChange(current, baseline) {
  if (!Number.isFinite(current) || !Number.isFinite(baseline) || baseline === 0) return null;
  return finiteDivide(finiteSubtract(current, baseline), Math.abs(baseline));
}

export function cashflowDateIsInParentPeriod(config, snapshotId, cashflowDate) {
  const cashflowDay = parseISODateUTC(cashflowDate);
  if (!cashflowDay) return false;
  const snapshots = [...(config?.snapshots || [])];
  sortSnapshots(snapshots);
  const index = snapshots.findIndex((snapshot) => snapshot.id === snapshotId);
  if (index <= 0) return false;
  const openDay = parseSnapshotDateUTC(snapshots[index - 1]);
  const closeDay = parseSnapshotDateUTC(snapshots[index]);
  return Boolean(openDay && closeDay && cashflowDay > openDay && cashflowDay <= closeDay);
}

export function cashflowsOutsideParentPeriods(config) {
  const snapshots = [...(config?.snapshots || [])];
  sortSnapshots(snapshots);
  return snapshots.flatMap((snapshot, index) => {
    const open = index > 0 ? parseSnapshotDateUTC(snapshots[index - 1]) : null;
    const close = parseSnapshotDateUTC(snapshot);
    return (snapshot.cashflows || [])
      .filter((flow) => {
        const day = parseISODateUTC(flow.date);
        return !(day && open && close && day > open && day <= close);
      })
      .map((flow) => ({ snapshot, flow }));
  });
}

export function planCashflowPeriodMove(config, sourceId, cashflowId) {
  const sources = (config?.snapshots || []).filter((snapshot) => snapshot.id === sourceId);
  if (sources.length !== 1 || !cashflowId) return null;
  const flows = (sources[0].cashflows || []).filter((flow) => flow.id === cashflowId);
  if (flows.length !== 1 || !Number.isFinite(flows[0].amount)) return null;
  const flow = flows[0];
  if (cashflowDateIsInParentPeriod(config, sourceId, flow.date)) return null;
  const snapshots = [...config.snapshots];
  sortSnapshots(snapshots);
  const day = parseISODateUTC(flow.date);
  const targets = snapshots.filter((snapshot, index) => {
    const open = index > 0 ? parseSnapshotDateUTC(snapshots[index - 1]) : null;
    const close = parseSnapshotDateUTC(snapshot);
    return day && open && close && day > open && day <= close;
  });
  if (targets.length !== 1) return null;
  const target = targets[0];
  if (cashflowIdentityIsUsed(config, target, cashflowId)) return null;
  return { sourceId, targetId: target.id, cashflowId, fingerprint: JSON.stringify(config) };
}

function cashflowIdentityIsUsed(config, snapshot, cashflowId) {
  if ((snapshot.cashflows || []).some((flow) => flow.id === cashflowId)) return true;
  const segments = [
    ["snapshot", String(snapshot.id)],
    ["cashflow", String(cashflowId)],
  ];
  const tombstones = config._mergeMeta?.entityTombstones || {};
  return (
    hasRecordValue(tombstones, entityIdentityPath(segments)) ||
    hasRecordValue(tombstones, legacyEntityIdentityPath(segments))
  );
}

export function planSnapshotDelete(config, snapshotId) {
  const snapshots = [...(config?.snapshots || [])];
  sortSnapshots(snapshots);
  const index = snapshots.findIndex((snapshot) => snapshot.id === snapshotId);
  if (index < 0) return { target: null, count: 0 };
  const flows = snapshots[index].cashflows || [];
  const target = snapshots[index + 1] || null;
  if (
    cashflowsOutsideParentPeriods(config).some(
      ({ snapshot }) => snapshot.id === snapshotId || snapshot.id === target?.id
    )
  )
    return { blocked: "orphan" };
  if (index === 0 && target?.cashflows?.length) return { blocked: "opening" };
  if (target && flows.some((flow) => cashflowIdentityIsUsed(config, target, flow.id)))
    return { blocked: "conflict" };
  return { target, count: flows.length };
}

export function applyCashflowPeriodMove(config, plan) {
  const current = planCashflowPeriodMove(config, plan?.sourceId, plan?.cashflowId);
  if (!current || current.targetId !== plan.targetId || current.fingerprint !== plan.fingerprint) {
    return config;
  }
  const next = JSON.parse(JSON.stringify(config));
  const source = next.snapshots.find((snapshot) => snapshot.id === plan.sourceId);
  const target = next.snapshots.find((snapshot) => snapshot.id === plan.targetId);
  const index = source.cashflows.findIndex((flow) => flow.id === plan.cashflowId);
  const [flow] = source.cashflows.splice(index, 1);
  target.cashflows = [...(target.cashflows || []), flow].sort((a, b) =>
    a.date.localeCompare(b.date)
  );
  return validateNetWorthWriteConfig(next) ? next : config;
}

function emptyCurrencyTotals(currencies) {
  const totals = {};
  for (const cur of currencies) totals[cur] = 0;
  return totals;
}

function recordFxWarning(
  warnings,
  seen,
  { account, currency, from, to, reason, scope = "currency" }
) {
  const fromCur = normalizeCurrencyCode(from);
  const toCur = normalizeCurrencyCode(to);
  const key = `${account || ""}|${currency || toCur}|${fromCur}/${toCur}|${reason}|${scope}`;
  if (seen.has(key)) return;
  seen.add(key);
  warnings.push({
    account: account || "",
    currency: normalizeCurrencyCode(currency || toCur),
    pair: `${fromCur}/${toCur}`,
    reason,
    scope,
  });
}

function convertSnapshotAmount(amount, from, to, fxRates, warnings, seen, context) {
  const converted = convertAmount(amount, from, to, fxRates);
  if (!converted.ok) {
    recordFxWarning(warnings, seen, {
      account: context?.account,
      currency: context?.currency || to,
      from,
      to,
      reason: converted.reason,
      scope: context?.scope,
    });
    return null;
  }
  return converted.value;
}

function clearDirectAccountCurrencyCaches(acct) {
  for (const key of Object.keys(acct || {})) {
    if (isCanonicalCurrencyCode(key)) delete acct[key];
  }
}

function legacyDirectBalanceEntries(acct) {
  const entries = [];
  for (const [currency, balance] of Object.entries(acct || {})) {
    if (!isCanonicalCurrencyCode(currency)) continue;
    const parsedBalance = finiteNumber(balance);
    if (parsedBalance !== null) entries.push([currency, parsedBalance]);
  }
  return entries.some(([, balance]) => balance !== 0)
    ? entries.filter(([, balance]) => balance !== 0)
    : entries;
}

function backfillDirectAccountCurrencies(acct, currencies, fxRates, warnings, seen) {
  const hasAuthoritativeMap = isRecord(acct.manualBalances);
  const source = findDirectBalanceSource(acct, currencies);
  if (!source) {
    if (hasAuthoritativeMap) clearDirectAccountCurrencyCaches(acct);
    return false;
  }
  if (!hasAuthoritativeMap) {
    acct.manualBalances = createSafeRecord();
    for (const [currency, balance] of legacyDirectBalanceEntries(acct)) {
      setRecordValue(acct.manualBalances, currency, balance);
    }
    if (Object.keys(acct.manualBalances).length === 0) {
      setRecordValue(acct.manualBalances, source.cur, source.value);
    }
  }
  clearDirectAccountCurrencyCaches(acct);
  const projectedCurrencies = normalizeCurrencyList([
    ...currencies,
    normalizeCurrencyCode(acct.baseCurrency),
  ]);
  for (const cur of projectedCurrencies) {
    const authoredValue = finiteNumber(acct.manualBalances[cur]);
    if (authoredValue !== null) {
      acct[cur] = round2(authoredValue);
      continue;
    }
    if (cur === source.cur) {
      acct[cur] = round2(source.value);
      continue;
    }
    if (source.value === 0) {
      acct[cur] = 0;
      continue;
    }
    const converted = convertSnapshotAmount(
      source.value,
      source.cur,
      cur,
      fxRates,
      warnings,
      seen,
      {
        account: acct.name,
        currency: cur,
      }
    );
    if (converted === null) {
      delete acct[cur];
      continue;
    }
    acct[cur] = round2(converted);
  }
  return true;
}

function hasStructuredAccountSource(account) {
  return accountSourceMode({ ...account, mode: undefined }) === "structured";
}

export function requiredFxPairsForSnapshot(cfg, snapshot) {
  const pivot = normalizeCurrencyCode(cfg?.baseCurrency || "EUR");
  const currencies = new Set([pivot, ...(cfg?.displayCurrencies || [])].map(normalizeCurrencyCode));
  for (const account of snapshot?.accounts || []) {
    currencies.add(normalizeCurrencyCode(account.baseCurrency || pivot));
    if (accountSourceMode(account) === "manual") {
      for (const currency of Object.keys(account.manualBalances || {})) {
        currencies.add(normalizeCurrencyCode(currency));
      }
    } else {
      if (account.cashCurrency) currencies.add(normalizeCurrencyCode(account.cashCurrency));
      if (account.cashTarget?.currency) currencies.add(account.cashTarget.currency);
      for (const assetClass of account.assetClasses || []) {
        for (const holding of assetClass.holdings || []) {
          if (!isSpecifiedHolding(holding)) continue;
          if (holding.currency) currencies.add(normalizeCurrencyCode(holding.currency));
        }
      }
    }
  }
  for (const cashflow of snapshot?.cashflows || []) {
    if (cashflow.currency) currencies.add(normalizeCurrencyCode(cashflow.currency));
  }
  return [...currencies]
    .filter((currency) => currency && currency !== pivot)
    .sort()
    .map((currency) => ({ base: pivot, target: currency }));
}

export function sortSnapshots(snaps) {
  snaps.sort((a, b) => {
    const pa = parseDDMMYYYY(a.label);
    const pb = parseDDMMYYYY(b.label);
    const modifiedA = timestampValue(a.last_modified_at);
    const modifiedB = timestampValue(b.last_modified_at);
    const modifiedOrder = modifiedA === modifiedB ? 0 : modifiedA < modifiedB ? -1 : 1;
    if (!pa && !pb) return (a.date || "").localeCompare(b.date || "") || modifiedOrder;
    if (!pa) return 1;
    if (!pb) return -1;
    return pa - pb || modifiedOrder;
  });
}

function round2(value) {
  return roundFiniteToCents(value);
}

export function listPersonsForSnapshot(snap, groupTagWeights) {
  if (!snap?.accounts || snap.accounts.length === 0) return [];

  const allGroups = [...new Set(snap.accounts.map((a) => a.person))];
  const groupTags = snap.groupTags || {};
  const weights = snap.groupTagWeights || groupTagWeights || {};

  const ownedGroupNames = new Set();
  const ownershipTargets = new Set();

  for (const group of allGroups) {
    const tags = getRecordValue(groupTags, group, []);
    const gWeights = getRecordValue(weights, group, {});
    let hasOwnership = false;
    for (const tag of tags) {
      const w = getRecordValue(gWeights, tag, undefined);
      if (w !== undefined && w < 1) {
        ownershipTargets.add(tag);
        hasOwnership = true;
      }
    }
    if (hasOwnership) ownedGroupNames.add(group);
  }

  const selfOwnedGroups = allGroups.filter((g) => !ownedGroupNames.has(g));
  return [...new Set([...selfOwnedGroups, ...ownershipTargets])].filter(Boolean);
}

export function computeTotalEquity(snap, groupTagWeights, currencies) {
  if (!snap?.accounts || snap.accounts.length === 0) return {};

  const allGroups = [...new Set(snap.accounts.map((a) => a.person))];
  const groupTags = snap.groupTags || {};
  const weights = snap.groupTagWeights || groupTagWeights || {};

  const ownershipByGroup = createSafeRecord();
  const ownedGroupNames = new Set();
  const ownershipTargets = new Set();

  for (const group of allGroups) {
    const tags = getRecordValue(groupTags, group, []);
    const gWeights = getRecordValue(weights, group, {});
    const ownership = createSafeRecord();
    for (const tag of tags) {
      const w = getRecordValue(gWeights, tag, undefined);
      if (w !== undefined && w < 1) {
        setRecordValue(ownership, tag, w);
        ownershipTargets.add(tag);
      }
    }
    if (Object.keys(ownership).length > 0) {
      setRecordValue(ownershipByGroup, group, ownership);
      ownedGroupNames.add(group);
    }
  }

  const selfOwnedGroups = allGroups.filter((g) => !ownedGroupNames.has(g));
  const persons = [...new Set([...selfOwnedGroups, ...ownershipTargets])];

  const equity = createSafeRecord();
  for (const p of persons) {
    const personTotals = setRecordValue(equity, p, createSafeRecord());
    for (const cur of currencies) personTotals[cur] = 0;
  }

  const groupTotals = createSafeRecord();
  for (const acct of snap.accounts) {
    const g = acct.person;
    let totals = getRecordValue(groupTotals, g, null);
    if (!totals) {
      totals = setRecordValue(groupTotals, g, createSafeRecord());
      for (const cur of currencies) totals[cur] = 0;
    }
    for (const cur of currencies) {
      const value = finiteNumber(acct[cur]);
      totals[cur] = totals[cur] === null || value === null ? null : finiteAdd(totals[cur], value);
    }
  }

  for (const [group, totals] of Object.entries(groupTotals)) {
    const ownership = getRecordValue(ownershipByGroup, group, null);
    if (ownership && Object.keys(ownership).length > 0) {
      for (const [tag, fraction] of Object.entries(ownership)) {
        let personTotals = getRecordValue(equity, tag, null);
        if (!personTotals) {
          personTotals = setRecordValue(equity, tag, createSafeRecord());
          for (const cur of currencies) personTotals[cur] = 0;
        }
        for (const cur of currencies) {
          personTotals[cur] =
            personTotals[cur] === null || totals[cur] === null
              ? null
              : finiteAdd(personTotals[cur], finiteMultiply(totals[cur], fraction));
        }
      }
    } else {
      const personTotals = getRecordValue(equity, group, null);
      if (personTotals) {
        for (const cur of currencies) {
          personTotals[cur] =
            personTotals[cur] === null || totals[cur] === null
              ? null
              : finiteAdd(personTotals[cur], totals[cur]);
        }
      }
    }
  }

  for (const p of Object.keys(equity)) {
    const personTotals = getRecordValue(equity, p, {});
    for (const cur of currencies) {
      if (personTotals[cur] !== null) {
        personTotals[cur] = round2(personTotals[cur]);
      }
    }
  }

  return equity;
}

export function recomputeSnapshotTotalsInPlace(cfg, snap) {
  const currencies = normalizeCurrencyList(cfg.displayCurrencies || ["EUR", "BRL"]);
  if (!snap) return;

  if (!Array.isArray(snap.accounts) || snap.accounts.length === 0) {
    snap.totals = emptyCurrencyTotals(currencies);
    snap.persons = {};
    snap.fxWarnings = [];
    snap.financialAvailability = { currencies: {}, missingAccountIds: [] };
    for (const currency of currencies) {
      snap.financialAvailability.currencies[currency] = { available: true, reasons: [] };
    }
    return;
  }

  const snapFx = trustedFxRatesForSnapshot(snap);
  snap.fxWarnings = [];
  const fxWarningSeen = new Set();
  const missingAccountIds = [];

  for (const acct of snap.accounts) {
    const classes = acct.assetClasses || [];
    const hasSpecifiedHoldings = classes.some(
      (cls) => Array.isArray(cls.holdings) && cls.holdings.some(isSpecifiedHolding)
    );
    const hasCashSource = hasAccountCashSource(acct);
    const sourceMode = accountSourceMode(acct);
    if (sourceMode === "manual") {
      const hasDirectSource = backfillDirectAccountCurrencies(
        acct,
        currencies,
        snapFx,
        snap.fxWarnings,
        fxWarningSeen
      );
      if (!hasDirectSource) {
        for (const cur of currencies) delete acct[cur];
        missingAccountIds.push(acct.id || acct.name || "unknown-account");
      }
      continue;
    }
    if (!hasSpecifiedHoldings && !hasCashSource) {
      for (const cur of currencies) delete acct[cur];
      missingAccountIds.push(acct.id || acct.name || "unknown-account");
      continue;
    }
    const base = normalizeCurrencyCode(acct.baseCurrency || cfg.baseCurrency || "EUR");
    const cashCurrency = normalizeCurrencyCode(acct.cashCurrency || base);
    const parsedCash = finiteNumber(acct.cash);
    const cash = parsedCash ?? 0;
    let totalBase = 0;
    let sourceComplete = true;
    if (parsedCash === null && acct.cashKnown === true) {
      recordFxWarning(snap.fxWarnings, fxWarningSeen, {
        account: acct.name,
        currency: base,
        from: cashCurrency,
        to: base,
        reason: "invalid_amount",
        scope: "portfolio",
      });
      sourceComplete = false;
    }
    if (cash !== 0) {
      const convertedCash = convertSnapshotAmount(
        cash,
        cashCurrency,
        base,
        snapFx,
        snap.fxWarnings,
        fxWarningSeen,
        { account: acct.name, currency: base, scope: "portfolio" }
      );
      if (convertedCash !== null) {
        const nextTotal = finiteAdd(totalBase, convertedCash);
        if (nextTotal === null) {
          recordFxWarning(snap.fxWarnings, fxWarningSeen, {
            account: acct.name,
            currency: base,
            from: base,
            to: base,
            reason: "numeric_overflow",
            scope: "portfolio",
          });
          sourceComplete = false;
        } else totalBase = nextTotal;
      } else sourceComplete = false;
    }
    for (const cls of classes) {
      for (const h of cls.holdings || []) {
        if (!isSpecifiedHolding(h)) continue;
        const val = finiteNumber(h.currentValue);
        const hCurrency = normalizeCurrencyCode(h.currency || base);
        if (val === null) {
          recordFxWarning(snap.fxWarnings, fxWarningSeen, {
            account: acct.name,
            currency: base,
            from: hCurrency,
            to: base,
            reason: "invalid_amount",
            scope: "portfolio",
          });
          sourceComplete = false;
        } else if (val === 0 || hCurrency === base) {
          const nextTotal = finiteAdd(totalBase, val);
          if (nextTotal === null) {
            recordFxWarning(snap.fxWarnings, fxWarningSeen, {
              account: acct.name,
              currency: base,
              from: hCurrency,
              to: base,
              reason: "numeric_overflow",
              scope: "portfolio",
            });
            sourceComplete = false;
          } else totalBase = nextTotal;
        } else {
          const convertedHolding = convertSnapshotAmount(
            val,
            hCurrency,
            base,
            snapFx,
            snap.fxWarnings,
            fxWarningSeen,
            { account: acct.name, currency: base, scope: "portfolio" }
          );
          if (convertedHolding !== null) {
            const nextTotal = finiteAdd(totalBase, convertedHolding);
            if (nextTotal === null) {
              recordFxWarning(snap.fxWarnings, fxWarningSeen, {
                account: acct.name,
                currency: base,
                from: hCurrency,
                to: base,
                reason: "numeric_overflow",
                scope: "portfolio",
              });
              sourceComplete = false;
            } else totalBase = nextTotal;
          } else sourceComplete = false;
        }
      }
    }
    if (!sourceComplete) {
      for (const cur of currencies) delete acct[cur];
      continue;
    }
    for (const cur of currencies) {
      if (cur === base) {
        acct[cur] = round2(totalBase);
      } else if (totalBase === 0) {
        acct[cur] = 0;
      } else {
        const convertedTotal = convertSnapshotAmount(
          totalBase,
          base,
          cur,
          snapFx,
          snap.fxWarnings,
          fxWarningSeen,
          { account: acct.name, currency: cur }
        );
        if (convertedTotal === null) {
          delete acct[cur];
        } else {
          acct[cur] = round2(convertedTotal);
        }
      }
    }
  }

  const totals = emptyCurrencyTotals(currencies);
  for (const acct of snap.accounts) {
    for (const cur of currencies) {
      const value = finiteNumber(acct[cur]);
      if (value !== null && totals[cur] !== null) {
        const nextTotal = finiteAdd(totals[cur], value);
        if (nextTotal === null) {
          totals[cur] = null;
          recordFxWarning(snap.fxWarnings, fxWarningSeen, {
            account: acct.name,
            currency: cur,
            from: cur,
            to: cur,
            reason: "numeric_overflow",
          });
        } else totals[cur] = nextTotal;
      }
    }
  }

  const missingFinancialSource = missingAccountIds.length > 0;
  const portfolioUnavailable =
    missingFinancialSource || snap.fxWarnings.some((warning) => warning.scope === "portfolio");
  const unavailableCurrencies = new Set(snap.fxWarnings.map((warning) => warning.currency));
  snap.totals = {};
  snap.financialAvailability = { currencies: {}, missingAccountIds };
  for (const cur of currencies) {
    const available = !portfolioUnavailable && !unavailableCurrencies.has(cur);
    snap.totals[cur] = available ? round2(totals[cur]) : null;
    const reasons = [];
    if (missingFinancialSource) reasons.push("missing_financial_source");
    const applicableWarnings = snap.fxWarnings.filter(
      (warning) => warning.scope === "portfolio" || warning.currency === cur
    );
    if (applicableWarnings.some((warning) => warning.reason === "numeric_overflow")) {
      reasons.push("numeric_overflow");
    }
    if (applicableWarnings.some((warning) => warning.reason !== "numeric_overflow")) {
      reasons.push("missing_or_unproven_fx");
    }
    snap.financialAvailability.currencies[cur] = {
      available,
      reasons,
    };
  }

  const equity = computeTotalEquity(snap, cfg.groupTagWeights || {}, currencies);
  snap.persons = {};
  for (const [person, personTotals] of Object.entries(equity)) {
    for (const cur of currencies) {
      if (portfolioUnavailable || unavailableCurrencies.has(cur)) personTotals[cur] = null;
    }
    setRecordValue(snap.persons, person, { totals: personTotals });
  }
}

export function projectNetWorthFinancialState(value) {
  if (!isRecord(value)) return value;
  if (containsNonFiniteNumber(value)) {
    throw new TypeError("net worth config contains a non-finite numeric value");
  }
  const next = JSON.parse(JSON.stringify(value));
  for (const snapshot of next.snapshots || []) {
    recomputeSnapshotTotalsInPlace(next, snapshot);
  }
  if (containsNonFiniteNumber(next)) {
    throw new TypeError("net worth projection produced a non-finite numeric value");
  }
  return next;
}

function migrateSnapshotCategoryMetadata(snapshot, snapshotMapMeta) {
  const hierarchyPairs = [];
  const seenPairs = new Set();
  for (const account of snapshot.accounts || []) {
    const tuple = [String(account?.person ?? ""), String(account?.category ?? "")];
    const tupleKey = JSON.stringify(tuple);
    if (!seenPairs.has(tupleKey)) {
      seenPairs.add(tupleKey);
      hierarchyPairs.push(tuple);
    }
  }

  const canonicalCategoryKey = (key, field) => {
    const canonicalTuple = parseCategoryIdentityKey(key);
    const matches = canonicalTuple
      ? [canonicalTuple]
      : hierarchyPairs.filter(
          ([person, category]) => legacyCategoryIdentityKey(person, category) === key
        );
    if (matches.length !== 1) {
      throw new TypeError(`ambiguous legacy ${field} key`);
    }
    return categoryIdentityKey(matches[0][0], matches[0][1]);
  };

  for (const field of ["categoryTags", "categoryAssetClasses"]) {
    if (snapshot[field]) {
      const migrated = createSafeRecord();
      for (const [key, value] of Object.entries(snapshot[field])) {
        const canonicalKey = canonicalCategoryKey(key, field);
        const existing = getRecordValue(migrated, canonicalKey, undefined);
        if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(value)) {
          throw new TypeError(`conflicting ${field} entries`);
        }
        setRecordValue(migrated, canonicalKey, value);
      }
      snapshot[field] = migrated;
    }

    if (snapshotMapMeta?.[field]) {
      const migratedMeta = createSafeRecord();
      for (const [key, timestamp] of Object.entries(snapshotMapMeta[field])) {
        const canonicalKey = canonicalCategoryKey(key, `_mergeMeta.snapshotMapFields.${field}`);
        const existing = getRecordValue(migratedMeta, canonicalKey, undefined);
        setRecordValue(
          migratedMeta,
          canonicalKey,
          existing === undefined || timestampValue(timestamp) >= timestampValue(existing)
            ? timestamp
            : existing
        );
      }
      snapshotMapMeta[field] = migratedMeta;
    }
  }
}

export function migrateNetWorthConfig(prev) {
  if (!isRecord(prev)) throw new TypeError("Net Worth config must be an object");
  const next = JSON.parse(JSON.stringify(prev));
  if (
    Object.prototype.hasOwnProperty.call(next, "schemaVersion") &&
    next.schemaVersion !== NETWORTH_SCHEMA_VERSION
  ) {
    throw new TypeError("unsupported Net Worth schema version");
  }
  next.schemaVersion = NETWORTH_SCHEMA_VERSION;
  migrateMissingIds(next);
  if (!next.availableTags) next.availableTags = DEFAULT_NETWORTH_CFG.availableTags;
  next.availableTags = uniqueStrings(next.availableTags);
  delete next.owners;
  if (
    next.groupSplits &&
    (!next.groupTagWeights || Object.keys(next.groupTagWeights).length === 0)
  ) {
    next.groupTagWeights = { ...next.groupSplits };
    const snaps = next.snapshots || [];
    if (snaps.length > 0) {
      const latest = snaps.reduce((selected, candidate) => {
        if (!selected) return candidate;
        const selectedDay = parseSnapshotDateUTC(selected)?.getTime() ?? -Infinity;
        const candidateDay = parseSnapshotDateUTC(candidate)?.getTime() ?? -Infinity;
        return candidateDay >= selectedDay ? candidate : selected;
      }, null);
      if (!latest.groupTags) latest.groupTags = {};
      for (const [group, splits] of Object.entries(next.groupSplits)) {
        const existing = getRecordValue(latest.groupTags, group, []);
        for (const personName of Object.keys(splits)) {
          if (!existing.includes(personName)) existing.push(personName);
        }
        setRecordValue(latest.groupTags, group, existing);
      }
    }
  }
  delete next.groupSplits;
  if (!next.groupTagWeights) next.groupTagWeights = {};
  for (const snapshot of next.snapshots || []) {
    for (const field of ["groupTags", "categoryTags"]) {
      for (const key of Object.keys(snapshot[field] || {})) {
        setRecordValue(
          snapshot[field],
          key,
          uniqueStrings(getRecordValue(snapshot[field], key, []))
        );
      }
    }
    for (const account of snapshot.accounts || []) {
      if (Array.isArray(account.tags)) account.tags = uniqueStrings(account.tags);
    }
    const parsedDay = parseSnapshotDateUTC(snapshot);
    if (parsedDay) {
      snapshot.date = isoFromDateUTC(parsedDay);
      snapshot.label = labelFromISODate(snapshot.date);
    }
    migrateSnapshotCategoryMetadata(
      snapshot,
      getRecordValue(next._mergeMeta?.snapshotMapFields, snapshot.id, undefined)
    );
  }
  if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
  {
    const seen = new Map();
    const deduped = [];
    for (const p of next.availableAssetClasses) {
      const k = assetClassKey(p);
      if (!k) continue;
      if (seen.has(k)) continue;
      const display = String(p).trim().replace(/\s+/g, " ");
      seen.set(k, display);
      deduped.push(display);
    }
    next.availableAssetClasses = deduped;
  }
  const existingNames = new Set(next.availableAssetClasses);
  const poolByKey = new Map();
  for (const p of next.availableAssetClasses) poolByKey.set(assetClassKey(p), p);
  for (const snap of next.snapshots || []) {
    if (!snap.categoryAssetClasses) snap.categoryAssetClasses = {};
    for (const acct of snap.accounts || []) {
      const legacyCurrency = normalizeCurrencyCode(acct.currency);
      const legacyCurrentValue = finiteNumber(acct.currentValue);
      const directCandidates = normalizeCurrencyList([
        acct.baseCurrency,
        legacyCurrency,
        next.baseCurrency,
        ...(next.displayCurrencies || []),
      ]);
      const directSource = findDirectBalanceSource(acct, directCandidates);
      const shouldPromoteLegacyValue =
        !isRecord(acct.manualBalances) &&
        (!directSource || (legacyCurrentValue !== 0 && directSource.value === 0));
      if (
        acct.mode !== "structured" &&
        isCanonicalCurrencyCode(legacyCurrency) &&
        legacyCurrentValue !== null &&
        shouldPromoteLegacyValue &&
        !hasStructuredAccountSource(acct)
      ) {
        acct.mode = "manual";
        acct.baseCurrency = legacyCurrency;
        acct[legacyCurrency] = legacyCurrentValue;
      }
      if (accountSourceMode(acct) === "manual" && !isRecord(acct.manualBalances)) {
        const legacyBalances = createSafeRecord();
        for (const [currency, balance] of legacyDirectBalanceEntries(acct)) {
          setRecordValue(legacyBalances, currency, balance);
        }
        if (Object.keys(legacyBalances).length > 0) {
          acct.manualBalances = legacyBalances;
        } else {
          const fallbackSource = findDirectBalanceSource(acct, directCandidates);
          if (fallbackSource) {
            acct.manualBalances = createSafeRecord();
            setRecordValue(acct.manualBalances, fallbackSource.cur, fallbackSource.value);
          }
        }
      }
      for (const cls of acct.assetClasses || []) {
        if (!cls.name) continue;
        const k = assetClassKey(cls.name);
        const canonical = poolByKey.get(k);
        if (canonical) {
          cls.name = canonical;
        } else {
          const cleaned = String(cls.name).trim().replace(/\s+/g, " ");
          if (cleaned && !existingNames.has(cleaned)) {
            next.availableAssetClasses.push(cleaned);
            existingNames.add(cleaned);
            poolByKey.set(k, cleaned);
          }
          cls.name = cleaned;
        }
      }
      if (acct.assetClass) {
        const canonical = poolByKey.get(assetClassKey(acct.assetClass));
        if (canonical) acct.assetClass = canonical;
      }
    }
    for (const [key, v] of Object.entries(snap.categoryAssetClasses || {})) {
      if (!v) continue;
      const canonical = poolByKey.get(assetClassKey(v));
      if (canonical) setRecordValue(snap.categoryAssetClasses, key, canonical);
    }
  }
  for (const snap of next.snapshots || []) {
    if (!Array.isArray(snap.accounts)) snap.accounts = [];
    for (const acct of snap.accounts || []) {
      if (!Array.isArray(acct.tags)) acct.tags = [];
      delete acct.region;
      delete acct.allocationAccountId;
    }
    delete snap.geography;
    delete snap.allocationSnapshotRefs;
    if (!Array.isArray(snap.cashflows)) snap.cashflows = [];
  }
  return next;
}

export function _stripMergeMeta(state) {
  if (!state || typeof state !== "object") return state;
  const rest = { ...state };
  delete rest._mergeMeta;
  if (Array.isArray(rest.snapshots)) {
    rest.snapshots = rest.snapshots.map((s) => {
      if (s && typeof s === "object" && "last_modified_at" in s) {
        const sRest = { ...s };
        delete sRest.last_modified_at;
        return sRest;
      }
      return s;
    });
  }
  return rest;
}

const REBASE_MISSING = Symbol("rebase-missing");
const REBASE_HOUSEKEEPING_FIELDS = new Set(["_mergeMeta", "_meta", "last_modified_at"]);
const REBASE_DERIVED_SNAPSHOT_FIELDS = new Set([
  "totals",
  "persons",
  "fxWarnings",
  "financialAvailability",
]);

function cloneRebaseValue(value) {
  if (value === REBASE_MISSING || value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
}

function rebaseEqual(left, right) {
  if (left === REBASE_MISSING || right === REBASE_MISSING) return left === right;
  return JSON.stringify(left) === JSON.stringify(right);
}

function isIdArray(...values) {
  const rows = values.flatMap((value) => (Array.isArray(value) ? value : []));
  return (
    rows.length > 0 &&
    rows.every((row) => isRecord(row) && typeof row.id === "string" && row.id.length > 0)
  );
}

function rebaseArrayById(base, local, incoming, path, conflicts, kind) {
  const map = (rows) => new Map((rows || []).map((row) => [row.id, row]));
  const baseMap = map(base);
  const localMap = map(local);
  const incomingMap = map(incoming);
  const mergedById = new Map();
  for (const id of new Set([...baseMap.keys(), ...localMap.keys(), ...incomingMap.keys()])) {
    const merged = rebaseValue(
      baseMap.has(id) ? baseMap.get(id) : REBASE_MISSING,
      localMap.has(id) ? localMap.get(id) : REBASE_MISSING,
      incomingMap.has(id) ? incomingMap.get(id) : REBASE_MISSING,
      `${path}[id=${id}]`,
      conflicts,
      kind === "snapshots" ? "snapshot" : kind === "accounts" ? "account" : null
    );
    if (merged !== REBASE_MISSING) mergedById.set(id, merged);
  }

  const ids = (rows) => (rows || []).map((row) => row.id);
  const baseIds = ids(base);
  const localIds = ids(local);
  const incomingIds = ids(incoming);
  const liveBaseIds = baseIds.filter((id) => mergedById.has(id));
  const localBaseIds = localIds.filter((id) => baseMap.has(id) && mergedById.has(id));
  const incomingBaseIds = incomingIds.filter((id) => baseMap.has(id) && mergedById.has(id));
  const localReordered = !rebaseEqual(localBaseIds, liveBaseIds);
  const incomingReordered = !rebaseEqual(incomingBaseIds, liveBaseIds);
  let orderedIds;
  if (localReordered && incomingReordered && !rebaseEqual(localBaseIds, incomingBaseIds)) {
    conflicts.push(`${path}.$order`);
    orderedIds = localIds.filter((id) => mergedById.has(id));
  } else {
    orderedIds = (localReordered ? localIds : incomingIds).filter((id) => mergedById.has(id));
  }

  const secondaryIds = localReordered ? incomingIds : localIds;
  for (const [index, id] of secondaryIds.entries()) {
    if (!mergedById.has(id) || orderedIds.includes(id)) continue;
    if (localReordered || incomingReordered) {
      orderedIds.push(id);
      continue;
    }
    const nextAnchor = secondaryIds
      .slice(index + 1)
      .find((candidate) => orderedIds.includes(candidate));
    if (nextAnchor) orderedIds.splice(orderedIds.indexOf(nextAnchor), 0, id);
    else orderedIds.push(id);
  }
  return orderedIds.map((id) => mergedById.get(id));
}

function rebaseValue(base, local, incoming, path, conflicts, kind = "root") {
  if (rebaseEqual(local, base)) return cloneRebaseValue(incoming);
  if (rebaseEqual(incoming, base) || rebaseEqual(local, incoming)) return cloneRebaseValue(local);

  if (local === REBASE_MISSING || incoming === REBASE_MISSING) {
    conflicts.push(path);
    return cloneRebaseValue(local);
  }

  if (
    Array.isArray(base) &&
    Array.isArray(local) &&
    Array.isArray(incoming) &&
    isIdArray(base, local, incoming)
  ) {
    return rebaseArrayById(base, local, incoming, path, conflicts, kind);
  }

  if (isRecord(base) && isRecord(local) && isRecord(incoming)) {
    const result = createSafeRecord();
    const isSnapshot = kind === "snapshot";
    const isAccount = kind === "account";
    const accountBalanceIsDerived =
      isAccount &&
      [base, local, incoming].some(
        (account) =>
          isRecord(account?.manualBalances) ||
          hasAccountCashSource(account) ||
          (account?.assetClasses || []).some((assetClass) =>
            (assetClass.holdings || []).some(isSpecifiedHolding)
          )
      );
    for (const key of new Set([
      ...Object.keys(base),
      ...Object.keys(local),
      ...Object.keys(incoming),
    ])) {
      if (REBASE_HOUSEKEEPING_FIELDS.has(key)) {
        if (Object.prototype.hasOwnProperty.call(incoming, key)) {
          setRecordValue(result, key, cloneRebaseValue(incoming[key]));
        }
        continue;
      }
      if (isSnapshot && REBASE_DERIVED_SNAPSHOT_FIELDS.has(key)) {
        if (Object.prototype.hasOwnProperty.call(incoming, key)) {
          setRecordValue(result, key, cloneRebaseValue(incoming[key]));
        }
        continue;
      }
      if (accountBalanceIsDerived && /^[A-Z]{3}$/.test(key)) {
        if (Object.prototype.hasOwnProperty.call(incoming, key)) {
          setRecordValue(result, key, cloneRebaseValue(incoming[key]));
        }
        continue;
      }
      const merged = rebaseValue(
        Object.prototype.hasOwnProperty.call(base, key) ? base[key] : REBASE_MISSING,
        Object.prototype.hasOwnProperty.call(local, key) ? local[key] : REBASE_MISSING,
        Object.prototype.hasOwnProperty.call(incoming, key) ? incoming[key] : REBASE_MISSING,
        path ? `${path}.${key}` : key,
        conflicts,
        kind === "root" && key === "snapshots"
          ? "snapshots"
          : isSnapshot && key === "accounts"
            ? "accounts"
            : null
      );
      if (merged !== REBASE_MISSING) setRecordValue(result, key, merged);
    }
    return result;
  }

  conflicts.push(path);
  return cloneRebaseValue(local);
}

export function rebaseNetWorthDraft(base, localDraft, incoming) {
  const conflicts = [];
  const value = rebaseValue(base || {}, localDraft || {}, incoming || {}, "networth", conflicts);
  return { value, conflicts: [...new Set(conflicts)] };
}

function emptyDirtyMap() {
  return {
    snapshots: createSafeRecord(),
    accounts: createSafeRecord(),
    holdings: createSafeRecord(),
    categories: createSafeRecord(),
    persons: createSafeRecord(),
  };
}

function categoryKey(person, category) {
  return categoryIdentityKey(person, category);
}

function shallowArrayEqual(a, b) {
  const aa = Array.isArray(a) ? a : [];
  const bb = Array.isArray(b) ? b : [];
  if (aa.length !== bb.length) return false;
  for (let i = 0; i < aa.length; i++) {
    if (aa[i] !== bb[i]) return false;
  }
  return true;
}

function canonicalValue(row, field) {
  const numericField =
    ["qty", "costBasis", "currentValue", "cash", "target"].includes(field) ||
    /^[A-Z]{3}$/.test(field);
  if (numericField) {
    const value = row?.[field];
    if (value === undefined || value === null || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : value;
  }
  if (!row || row[field] === undefined) return undefined;
  const value = row[field];
  if (field === "currency" || field === "baseCurrency" || field === "cashCurrency") {
    return normalizeCurrencyCode(value);
  }
  return value;
}

function fieldsChanged(left, right, fields) {
  for (const field of fields) {
    const lv = canonicalValue(left, field);
    const rv = canonicalValue(right, field);
    if (Array.isArray(lv) || Array.isArray(rv)) {
      if (!shallowArrayEqual(lv, rv)) return true;
    } else if (lv !== rv) {
      return true;
    }
  }
  return false;
}

function markLineage(map, snapId, account) {
  if (snapId) setRecordValue(map.snapshots, snapId, true);
  if (!account) return;
  if (account.id) setRecordValue(map.accounts, account.id, true);
  if (account.person) setRecordValue(map.persons, account.person, true);
  setRecordValue(map.categories, categoryKey(account.person, account.category), true);
}

function markHoldingLineage(map, snapId, account, holdingId) {
  if (holdingId) setRecordValue(map.holdings, holdingId, true);
  markLineage(map, snapId, account);
}

function indexById(rows) {
  const map = new Map();
  for (let i = 0; i < (rows || []).length; i++) {
    const row = rows[i];
    const id = row?.id || `__idx_${i}`;
    map.set(id, row);
  }
  return map;
}

function indexHoldings(account) {
  const map = new Map();
  for (const cls of account?.assetClasses || []) {
    for (const holding of cls.holdings || []) {
      if (holding?.id) map.set(holding.id, { assetClassId: cls?.id, holding });
    }
  }
  return map;
}

function indexAssetClasses(account) {
  return indexById(account?.assetClasses || []);
}

function accountCurrencyFields(left, right, configuredCurrencies) {
  const fields = new Set(configuredCurrencies || []);
  for (const account of [left, right]) {
    for (const key of Object.keys(account || {})) {
      if (/^[A-Z]{3}$/.test(key)) fields.add(key);
    }
    for (const key of Object.keys(account?.manualBalances || {})) fields.add(key);
  }
  return [...fields];
}

function markAllHoldings(map, snapId, account) {
  for (const { holding } of indexHoldings(account).values()) {
    markHoldingLineage(map, snapId, account, holding.id);
  }
}

function objectKeys(left, right) {
  return new Set([...Object.keys(left || {}), ...Object.keys(right || {})]);
}

function shallowNestedTagWeightsEqual(left, right, group) {
  const leftWeights = getRecordValue(left, group, {});
  const rightWeights = getRecordValue(right, group, {});
  for (const tag of objectKeys(leftWeights, rightWeights)) {
    if (getRecordValue(leftWeights, tag) !== getRecordValue(rightWeights, tag)) return false;
  }
  return true;
}

function mapsHaveAnyDirty(map) {
  return Object.values(map).some((section) => Object.keys(section).length > 0);
}

function jsonChanged(left, right, fallback) {
  return JSON.stringify(left ?? fallback) !== JSON.stringify(right ?? fallback);
}

function cashTargetsEqual(left, right) {
  if (left == null || right == null) return left == null && right == null;
  return (
    validCashTarget(left) &&
    validCashTarget(right) &&
    left.amount === right.amount &&
    left.currency === right.currency
  );
}

export function buildNetWorthDirtyMap(draftState, persistedState) {
  const dirty = emptyDirtyMap();
  const draft = _stripMergeMeta(draftState);
  const persisted = _stripMergeMeta(persistedState);
  const draftSnaps = indexById(draft?.snapshots || []);
  const persistedSnaps = indexById(persisted?.snapshots || []);
  const topLevelWeights = persisted?.groupTagWeights || {};
  const draftTopLevelWeights = draft?.groupTagWeights || {};
  const configuredCurrencies = new Set([
    ...(draft?.displayCurrencies || []),
    ...(persisted?.displayCurrencies || []),
  ]);

  for (const snapId of new Set([...draftSnaps.keys(), ...persistedSnaps.keys()])) {
    const leftSnap = draftSnaps.get(snapId);
    const rightSnap = persistedSnaps.get(snapId);
    const visibleSnapId = leftSnap?.id || rightSnap?.id || snapId;

    if (!leftSnap || !rightSnap) {
      if (visibleSnapId) setRecordValue(dirty.snapshots, visibleSnapId, true);
      for (const acct of leftSnap?.accounts || rightSnap?.accounts || []) {
        markLineage(dirty, visibleSnapId, acct);
        markAllHoldings(dirty, visibleSnapId, acct);
      }
      continue;
    }

    if (
      fieldsChanged(leftSnap, rightSnap, ["label", "date", "fxRatesFetchedAt"]) ||
      jsonChanged(leftSnap.cashflows, rightSnap.cashflows, []) ||
      jsonChanged(leftSnap.fxRates, rightSnap.fxRates, {}) ||
      jsonChanged(leftSnap.fxRatesPartial, rightSnap.fxRatesPartial, null)
    ) {
      setRecordValue(dirty.snapshots, visibleSnapId, true);
    }

    for (const person of objectKeys(leftSnap.groupTags, rightSnap.groupTags)) {
      if (
        !shallowArrayEqual(
          getRecordValue(leftSnap.groupTags, person),
          getRecordValue(rightSnap.groupTags, person)
        )
      ) {
        setRecordValue(dirty.snapshots, visibleSnapId, true);
        setRecordValue(dirty.persons, person, true);
      }
    }

    const leftWeights = leftSnap.groupTagWeights || draftTopLevelWeights;
    const rightWeights = rightSnap.groupTagWeights || topLevelWeights;
    for (const person of objectKeys(leftWeights, rightWeights)) {
      if (!shallowNestedTagWeightsEqual(leftWeights, rightWeights, person)) {
        setRecordValue(dirty.snapshots, visibleSnapId, true);
        setRecordValue(dirty.persons, person, true);
      }
    }

    for (const key of objectKeys(leftSnap.categoryAssetClasses, rightSnap.categoryAssetClasses)) {
      if (
        getRecordValue(leftSnap.categoryAssetClasses, key) !==
        getRecordValue(rightSnap.categoryAssetClasses, key)
      ) {
        setRecordValue(dirty.snapshots, visibleSnapId, true);
        setRecordValue(dirty.categories, key, true);
        const [person] = parseCategoryIdentityKey(key) || [];
        if (person) setRecordValue(dirty.persons, person, true);
      }
    }

    for (const key of objectKeys(leftSnap.categoryTags, rightSnap.categoryTags)) {
      if (
        !shallowArrayEqual(
          getRecordValue(leftSnap.categoryTags, key),
          getRecordValue(rightSnap.categoryTags, key)
        )
      ) {
        setRecordValue(dirty.snapshots, visibleSnapId, true);
        setRecordValue(dirty.categories, key, true);
        const [person] = parseCategoryIdentityKey(key) || [];
        if (person) setRecordValue(dirty.persons, person, true);
      }
    }

    const leftAccounts = indexById(leftSnap.accounts || []);
    const rightAccounts = indexById(rightSnap.accounts || []);

    for (const accountId of new Set([...leftAccounts.keys(), ...rightAccounts.keys()])) {
      const leftAcct = leftAccounts.get(accountId);
      const rightAcct = rightAccounts.get(accountId);
      const lineageAcct = leftAcct || rightAcct;

      if (!leftAcct || !rightAcct) {
        markLineage(dirty, visibleSnapId, lineageAcct);
        markAllHoldings(dirty, visibleSnapId, lineageAcct);
        continue;
      }

      if (
        fieldsChanged(leftAcct, rightAcct, [
          "name",
          "person",
          "category",
          "baseCurrency",
          "cash",
          "cashCurrency",
          "cashKnown",
          "costBasis",
          "mode",
          "tags",
          "assetClass",
          "rebalanceMode",
          "targetMode",
          ...accountCurrencyFields(leftAcct, rightAcct, configuredCurrencies),
        ]) ||
        !cashTargetsEqual(leftAcct.cashTarget, rightAcct.cashTarget) ||
        jsonChanged(leftAcct.manualBalances, rightAcct.manualBalances, {}) ||
        jsonChanged(leftAcct.appliedImportIds, rightAcct.appliedImportIds, []) ||
        jsonChanged(leftAcct.brokerBinding, rightAcct.brokerBinding, null)
      ) {
        markLineage(dirty, visibleSnapId, leftAcct);
        if (
          leftAcct.person !== rightAcct.person ||
          leftAcct.category !== rightAcct.category ||
          leftAcct.id !== rightAcct.id
        ) {
          markLineage(dirty, visibleSnapId, rightAcct);
        }
      }

      const leftClasses = indexAssetClasses(leftAcct);
      const rightClasses = indexAssetClasses(rightAcct);
      const leftClassOrder = (leftAcct.assetClasses || []).map((assetClass) => assetClass?.id);
      const rightClassOrder = (rightAcct.assetClasses || []).map((assetClass) => assetClass?.id);
      if (!shallowArrayEqual(leftClassOrder, rightClassOrder)) {
        markLineage(dirty, visibleSnapId, leftAcct);
        markAllHoldings(dirty, visibleSnapId, leftAcct);
        markAllHoldings(dirty, visibleSnapId, rightAcct);
      }
      for (const classId of new Set([...leftClasses.keys(), ...rightClasses.keys()])) {
        const leftClass = leftClasses.get(classId);
        const rightClass = rightClasses.get(classId);
        if (
          !leftClass ||
          !rightClass ||
          fieldsChanged(leftClass, rightClass, ["name", "target", "targetType", "placeholder"])
        ) {
          markLineage(dirty, visibleSnapId, leftAcct);
          for (const holding of leftClass?.holdings || rightClass?.holdings || []) {
            markHoldingLineage(dirty, visibleSnapId, leftAcct, holding.id);
          }
        }
      }

      const leftHoldings = indexHoldings(leftAcct);
      const rightHoldings = indexHoldings(rightAcct);
      for (const holdingId of new Set([...leftHoldings.keys(), ...rightHoldings.keys()])) {
        const leftEntry = leftHoldings.get(holdingId);
        const rightEntry = rightHoldings.get(holdingId);
        if (
          !leftEntry ||
          !rightEntry ||
          leftEntry.assetClassId !== rightEntry.assetClassId ||
          fieldsChanged(leftEntry.holding, rightEntry.holding, [
            "ticker",
            "qty",
            "costBasis",
            "costBasisKnown",
            "currentValue",
            "currency",
            "target",
            "targetType",
          ])
        ) {
          markHoldingLineage(dirty, visibleSnapId, leftAcct, holdingId);
        }
      }
    }
  }

  return mapsHaveAnyDirty(dirty) ? dirty : emptyDirtyMap();
}

export function useNetWorthConfig() {
  const { reloadSavedConfigs } = useConfigSync();
  const [persisted, setPersisted, persistence] = usePersistedState(
    "meridian:networth",
    DEFAULT_NETWORTH_CFG,
    {
      validateParsedValue: validateNetWorthPersistedConfig,
      migrateParsedValue: migrateNetWorthConfig,
      projectValue: projectNetWorthFinancialState,
      maxSerializedCharacters: NETWORTH_MAX_SERIALIZED_CHARACTERS,
    }
  );

  const [draft, draftRef, replaceDraft] = useLatestState(() =>
    JSON.parse(JSON.stringify(persisted))
  );
  const [draftResetVersion, setDraftResetVersion] = useState(0);
  const [replacementRevision, setReplacementRevision] = useState(0);
  const [saveConflictCount, setSaveConflictCount] = useState(0);
  const [saveValidationError, setSaveValidationError] = useState(false);
  const [ibkrApplyRequest, setIbkrApplyRequest] = useState(null);
  const [ibkrApplyOutcome, setIbkrApplyOutcome] = useState(null);
  const skipResetRef = useRef(false);
  const persistedRef = useRef(persisted);
  const draftBaseRef = useRef(JSON.parse(JSON.stringify(persisted)));
  const replacementRevisionRef = useRef(0);
  const fxRefreshGenerationRef = useRef(new Map());
  const fxAbortControllersRef = useRef(new Map());
  const fxMountedRef = useRef(true);
  const fxBulkGenerationRef = useRef(0);
  const fxBulkPromiseRef = useRef(null);
  const [fxRefreshProgress, setFxRefreshProgress] = useState(null);
  const [creationFxRequests, setCreationFxRequests] = useState([]);
  const startedCreationFxRef = useRef(new Set());

  const advanceReplacementRevision = useCallback(() => {
    const nextRevision = replacementRevisionRef.current + 1;
    replacementRevisionRef.current = nextRevision;
    fxBulkGenerationRef.current += 1;
    fxBulkPromiseRef.current = null;
    for (const controller of fxAbortControllersRef.current.values()) controller.abort();
    fxAbortControllersRef.current.clear();
    setFxRefreshProgress(null);
    setCreationFxRequests([]);
    setReplacementRevision(nextRevision);
  }, []);

  useEffect(() => {
    const abortControllers = fxAbortControllersRef.current;
    fxMountedRef.current = true;
    return () => {
      fxMountedRef.current = false;
      fxBulkGenerationRef.current += 1;
      fxBulkPromiseRef.current = null;
      for (const controller of abortControllers.values()) controller.abort();
      abortControllers.clear();
    };
  }, []);

  const _applySnapshotTombstonesToDraft = (state, tombstones) => {
    const liveTombstones = tombstones || {};
    if (!state || typeof state !== "object" || Object.keys(liveTombstones).length === 0)
      return state;
    const next = JSON.parse(JSON.stringify(state));
    next.snapshotTombstones = copySafeRecord(next.snapshotTombstones, liveTombstones);
    if (Array.isArray(next.snapshots)) {
      next.snapshots = next.snapshots.filter(
        (snap) => !snap?.id || !getRecordValue(next.snapshotTombstones, snap.id, null)
      );
    }
    return next;
  };

  useEffect(() => {
    const persistedChanged = JSON.stringify(persistedRef.current) !== JSON.stringify(persisted);
    const wasDirty =
      JSON.stringify(_stripMergeMeta(draftRef.current)) !==
      JSON.stringify(_stripMergeMeta(persistedRef.current));
    persistedRef.current = JSON.parse(JSON.stringify(persisted));
    if (skipResetRef.current) {
      skipResetRef.current = false;
      const stamped = JSON.parse(JSON.stringify(persisted));
      draftBaseRef.current = stamped;
      replaceDraft(stamped);
      setSaveConflictCount(0);
      return;
    }
    if (persistedChanged) advanceReplacementRevision();
    if (wasDirty) {
      const tombstones = persisted?.snapshotTombstones || {};
      if (Object.keys(tombstones).length > 0) {
        const current = draftRef.current;
        const nextDraft = _applySnapshotTombstonesToDraft(current, tombstones);
        if (JSON.stringify(current) !== JSON.stringify(nextDraft)) replaceDraft(nextDraft);
      }
      return;
    }
    const nextDraft = JSON.parse(JSON.stringify(persisted));
    draftBaseRef.current = nextDraft;
    replaceDraft(nextDraft);
  }, [advanceReplacementRevision, persisted, draftRef, replaceDraft]);

  const isDirty = useMemo(
    () => JSON.stringify(_stripMergeMeta(draft)) !== JSON.stringify(_stripMergeMeta(persisted)),
    [draft, persisted]
  );
  const dirtyMap = useMemo(() => buildNetWorthDirtyMap(draft, persisted), [draft, persisted]);

  const saveDraft = useCallback(() => {
    const { value, conflicts } = rebaseNetWorthDraft(
      draftBaseRef.current,
      draftRef.current,
      persistedRef.current
    );
    if (conflicts.length > 0) {
      setSaveConflictCount(conflicts.length);
      setSaveValidationError(false);
      return false;
    }
    setSaveConflictCount(0);
    for (const snapshot of value.snapshots || []) recomputeSnapshotTotalsInPlace(value, snapshot);
    const valueForValidation = JSON.parse(JSON.stringify(value));
    if (valueForValidation._mergeMeta) delete valueForValidation._mergeMeta.holdingLocations;
    if (!validateNetWorthWriteConfig(valueForValidation)) {
      setSaveValidationError(true);
      return false;
    }
    skipResetRef.current = true;
    setSaveValidationError(false);
    setPersisted(value);
    return true;
  }, [setPersisted, draftRef]);

  const resetDraft = useCallback(() => {
    advanceReplacementRevision();
    const nextDraft = JSON.parse(JSON.stringify(persisted));
    draftBaseRef.current = nextDraft;
    replaceDraft(nextDraft);
    setSaveConflictCount(0);
    setSaveValidationError(false);
    setDraftResetVersion((version) => version + 1);
  }, [advanceReplacementRevision, persisted, replaceDraft]);

  useEffect(() => {
    setPersisted((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      if (!migrateMissingIds(next)) return prev;
      return next;
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const cfg = draft;
  const setCfg = useCallback(
    (updater) => {
      setSaveConflictCount(0);
      setSaveValidationError(false);
      const previous = draftRef.current;
      const next = typeof updater === "function" ? updater(previous) : updater;
      replaceDraft(next);
      return next !== previous;
    },
    [draftRef, replaceDraft]
  );

  useMemo(() => {
    let needsUpdate = persisted.schemaVersion !== NETWORTH_SCHEMA_VERSION;
    for (const snap of persisted.snapshots || []) {
      for (const acct of snap.accounts || []) {
        if (!Array.isArray(acct.tags)) {
          acct.tags = [];
          needsUpdate = true;
        }
      }
    }
    if (!persisted.availableTags) needsUpdate = true;
    if (persisted.owners !== undefined) needsUpdate = true;
    for (const snap of persisted.snapshots || []) {
      if (snap.geography !== undefined) {
        needsUpdate = true;
        break;
      }
      for (const acct of snap.accounts || []) {
        if (acct.allocationAccountId !== undefined || acct.region !== undefined) {
          needsUpdate = true;
          break;
        }
      }
      if (needsUpdate) break;
    }
    if (persisted.groupSplits !== undefined) needsUpdate = true;
    if (!persisted.groupTagWeights) needsUpdate = true;
    if (!Array.isArray(persisted.availableAssetClasses)) needsUpdate = true;
    for (const snap of persisted.snapshots || []) {
      if (!snap.categoryAssetClasses) {
        needsUpdate = true;
        break;
      }
    }
    for (const snap of persisted.snapshots || []) {
      if (!Array.isArray(snap.accounts) || !Array.isArray(snap.cashflows)) {
        needsUpdate = true;
        break;
      }
    }
    if (!needsUpdate && Array.isArray(persisted.availableAssetClasses)) {
      const known = new Set(persisted.availableAssetClasses);
      for (const snap of persisted.snapshots || []) {
        if (needsUpdate) break;
        for (const acct of snap.accounts || []) {
          if (needsUpdate) break;
          for (const cls of acct.assetClasses || []) {
            if (cls.name && !known.has(cls.name)) {
              needsUpdate = true;
              break;
            }
          }
        }
      }
    }
    if (!needsUpdate && Array.isArray(persisted.availableAssetClasses)) {
      const seen = new Map();
      for (const p of persisted.availableAssetClasses) {
        const k = assetClassKey(p);
        if (!k) continue;
        if (seen.has(k) && seen.get(k) !== p) {
          needsUpdate = true;
          break;
        }
        if (!seen.has(k)) seen.set(k, p);
      }
      if (!needsUpdate) {
        const checkRef = (v) => {
          if (!v) return false;
          const canonical = seen.get(assetClassKey(v));
          return canonical !== undefined && canonical !== v;
        };
        outer: for (const snap of persisted.snapshots || []) {
          for (const acct of snap.accounts || []) {
            for (const cls of acct.assetClasses || []) {
              if (checkRef(cls.name)) {
                needsUpdate = true;
                break outer;
              }
            }
            if (checkRef(acct.assetClass)) {
              needsUpdate = true;
              break outer;
            }
          }
          for (const v of Object.values(snap.categoryAssetClasses || {})) {
            if (checkRef(v)) {
              needsUpdate = true;
              break outer;
            }
          }
        }
      }
    }
    if (needsUpdate) {
      skipResetRef.current = true;
      setPersisted((prev) => migrateNetWorthConfig(prev));
      replaceDraft(migrateNetWorthConfig(draftRef.current));
    }
  }, [draftRef, replaceDraft]);

  const upd = useCallback((path, val) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const previousBaseCurrency = normalizeCurrencyCode(prev.baseCurrency || "EUR");
      let nextVal = val;
      if (path === "baseCurrency") {
        nextVal = normalizeCurrencyCode(val);
        if (!isCanonicalCurrencyCode(nextVal)) return prev;
      } else if (path === "displayCurrencies") {
        nextVal = normalizeCurrencyList(val);
        if (
          nextVal.length === 0 ||
          nextVal.some((currency) => !isCanonicalCurrencyCode(currency))
        ) {
          return prev;
        }
      }
      const parts = path.split(".");
      let obj = next;
      for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
      obj[parts[parts.length - 1]] = nextVal;
      if (path === "baseCurrency" || path === "displayCurrencies") {
        const base = normalizeCurrencyCode(next.baseCurrency || "EUR");
        const display = normalizeCurrencyList(next.displayCurrencies || []);
        if (base && !display.includes(base)) display.unshift(base);
        next.baseCurrency = base;
        next.displayCurrencies = display;
        for (const snap of next.snapshots || []) {
          if (path === "baseCurrency" && base !== previousBaseCurrency) {
            invalidateSnapshotBaseCurrencyBoundFx(snap);
          }
          recomputeSnapshotTotalsInPlace(next, snap);
        }
      }
      return next;
    });
  }, []);

  const duplicateSnapshot = useCallback(
    (label) => {
      const requestedDate = labelToISODate(label);
      if (!requestedDate) return false;
      if ((draftRef.current?.snapshots || []).some((snapshot) => snapshot.date === requestedDate)) {
        return false;
      }
      const newSnapshotId = uuid();
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        if (next.snapshots.length === 0) {
          const newSnap = {
            id: newSnapshotId,
            date: requestedDate,
            label,
            totals: { BRL: 0, EUR: 0 },
            persons: {},
            fxRates: {},
            accounts: [],
            cashflows: [],
          };
          invalidateSnapshotDateBoundFx(newSnap);
          recomputeSnapshotTotalsInPlace(next, newSnap);
          next.snapshots.push(newSnap);
        } else {
          const sorted = [...next.snapshots];
          sortSnapshots(sorted);
          const last = sorted[sorted.length - 1];
          const clone = JSON.parse(JSON.stringify(last));
          delete clone.triad;
          delete clone.sidePanel;
          delete clone.patrimonyByPerson;
          delete clone.strategies;
          delete clone.passiveIncomePotential;
          delete clone.geography;
          for (const acct of clone.accounts || []) {
            if (!Array.isArray(acct.tags)) acct.tags = [];
            delete acct.region;
          }
          const newSnap = {
            ...clone,
            id: newSnapshotId,
            date: requestedDate,
            label,
            cashflows: [],
          };
          invalidateSnapshotDateBoundFx(newSnap);
          recomputeSnapshotTotalsInPlace(next, newSnap);
          next.snapshots.push(newSnap);
        }
        sortSnapshots(next.snapshots);
        return next;
      });
      setCreationFxRequests((requests) => [
        ...requests,
        { id: newSnapshotId, date: requestedDate },
      ]);
      return newSnapshotId;
    },
    [draftRef]
  );

  const updateSnapshot = useCallback((idx, patch) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      if (idx < 0 || idx >= next.snapshots.length) return next;
      const previousDate = next.snapshots[idx].date;
      const normalizedPatch = { ...patch };
      if (normalizedPatch.label && normalizedPatch.date === undefined) {
        normalizedPatch.date = labelToISODate(normalizedPatch.label) || next.snapshots[idx].date;
      }
      if (normalizedPatch.date && normalizedPatch.label === undefined) {
        normalizedPatch.label = labelFromISODate(normalizedPatch.date) || next.snapshots[idx].label;
      }
      if (
        normalizedPatch.label &&
        normalizedPatch.date &&
        labelToISODate(normalizedPatch.label) !== normalizedPatch.date
      ) {
        return prev;
      }
      if (
        normalizedPatch.date &&
        next.snapshots.some(
          (snapshot, snapshotIndex) =>
            snapshotIndex !== idx && snapshot.date === normalizedPatch.date
        )
      ) {
        return prev;
      }
      Object.assign(next.snapshots[idx], normalizedPatch);
      if (normalizedPatch.date && normalizedPatch.date !== previousDate) {
        invalidateSnapshotDateBoundFx(next.snapshots[idx]);
        recomputeSnapshotTotalsInPlace(next, next.snapshots[idx]);
      }
      sortSnapshots(next.snapshots);
      return next;
    });
  }, []);

  const deleteSnapshot = useCallback(
    (snapshotRef, expectedIdentitySet, expectedRevision) => {
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision !== replacementRevisionRef.current ||
        !Array.isArray(expectedIdentitySet)
      ) {
        return false;
      }
      const preflightSnapshot = (draftRef.current.snapshots || []).find(
        (snapshot, index) => snapshot.id === snapshotRef || index === snapshotRef
      );
      if (
        !preflightSnapshot ||
        !identitySetsEqual(snapshotDestructiveIdentitySet(preflightSnapshot), expectedIdentitySet)
      ) {
        return false;
      }
      let accepted = false;
      setCfg((prev) => {
        if (expectedRevision !== replacementRevisionRef.current) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        const idx =
          typeof snapshotRef === "string"
            ? next.snapshots.findIndex((snapshot) => snapshot.id === snapshotRef)
            : snapshotRef;
        if (idx < 0 || idx >= next.snapshots.length) return prev;
        if (
          !identitySetsEqual(
            snapshotDestructiveIdentitySet(next.snapshots[idx]),
            expectedIdentitySet
          )
        ) {
          return prev;
        }
        const plan = planSnapshotDelete(next, next.snapshots[idx].id);
        if (plan.blocked) return prev;
        const [deleted] = next.snapshots.splice(idx, 1);
        if (plan.target && plan.count > 0) {
          plan.target.cashflows = [...(plan.target.cashflows || []), ...deleted.cashflows].sort(
            (a, b) => a.date.localeCompare(b.date)
          );
          delete plan.target.fxRatesFetchedAt;
          delete plan.target.fxRatesPartial;
        }
        if (deleted?.id) {
          if (!next.snapshotTombstones) next.snapshotTombstones = createSafeRecord();
          setRecordValue(next.snapshotTombstones, deleted.id, new Date().toISOString());
        }
        accepted = true;
        return next;
      });
      return accepted;
    },
    [draftRef]
  );

  const addCashflow = useCallback((snapIdx, cf) => {
    if (typeof cf?.amount !== "number" || !Number.isFinite(cf.amount)) return false;
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap) return next;
      const cashflowDate = cf?.date || todayISODate();
      if (!cashflowDateIsInParentPeriod(next, snap.id, cashflowDate)) return prev;
      const currency = normalizeCurrencyCode(cf?.currency || next.baseCurrency || "EUR");
      if (!isCanonicalCurrencyCode(currency)) return prev;
      if (!Array.isArray(snap.cashflows)) snap.cashflows = [];
      snap.cashflows.push({
        id: cf?.id || uuid(),
        date: cashflowDate,
        amount: cf.amount,
        currency,
        owner: cf?.owner || "",
        note: cf?.note || "",
      });
      snap.cashflows.sort((a, b) => (a.date || "").localeCompare(b.date || ""));
      return next;
    });
    return true;
  }, []);

  const updateCashflow = useCallback((snapIdx, cfIdx, patch) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap?.cashflows?.[cfIdx]) return next;
      const normalizedPatch = { ...patch };
      if (normalizedPatch.currency !== undefined) {
        normalizedPatch.currency = normalizeCurrencyCode(normalizedPatch.currency);
        if (!isCanonicalCurrencyCode(normalizedPatch.currency)) return prev;
      }
      if (
        normalizedPatch.amount !== undefined &&
        (typeof normalizedPatch.amount !== "number" || !Number.isFinite(normalizedPatch.amount))
      ) {
        return next;
      }
      if (
        normalizedPatch.date !== undefined &&
        !cashflowDateIsInParentPeriod(next, snap.id, normalizedPatch.date)
      ) {
        return prev;
      }
      const cashflow = snap.cashflows[cfIdx];
      const dateChanged =
        normalizedPatch.date !== undefined && normalizedPatch.date !== cashflow.date;
      const currencyChanged =
        normalizedPatch.currency !== undefined &&
        normalizedPatch.currency !== normalizeCurrencyCode(cashflow.currency);
      if (dateChanged || currencyChanged) {
        delete cashflow.fxRate;
        delete snap.fxRatesFetchedAt;
        delete snap.fxRatesPartial;
      }
      Object.assign(cashflow, normalizedPatch);
      snap.cashflows.sort((a, b) => (a.date || "").localeCompare(b.date || ""));
      return next;
    });
  }, []);

  const moveCashflowToPeriod = useCallback(
    (plan, expectedRevision) => {
      if (replacementRevisionRef.current !== expectedRevision) return false;
      return setCfg((prev) => applyCashflowPeriodMove(prev, plan));
    },
    [setCfg]
  );

  const removeCashflow = useCallback((snapIdx, cfIdx) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap?.cashflows) return next;
      snap.cashflows.splice(cfIdx, 1);
      return next;
    });
  }, []);

  const addAccount = useCallback((snapIdx, account) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap) return next;
      const normalizedAccount = { ...account };
      if (!validCashTarget(normalizedAccount.cashTarget)) return prev;
      for (const field of ["baseCurrency", "cashCurrency"]) {
        if (normalizedAccount[field] === undefined) continue;
        normalizedAccount[field] = normalizeCurrencyCode(normalizedAccount[field]);
        if (!isCanonicalCurrencyCode(normalizedAccount[field])) return prev;
      }
      if (!snap.accounts) snap.accounts = [];
      normalizedAccount.tags = Array.isArray(normalizedAccount.tags)
        ? uniqueStrings(normalizedAccount.tags)
        : [];
      if (!normalizedAccount.id) normalizedAccount.id = uuid();
      delete normalizedAccount.region;
      snap.accounts.push(normalizedAccount);
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const updateAccount = useCallback((snapIdx, accountIdx, patch) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap || !snap.accounts || !snap.accounts[accountIdx]) return next;
      if (Object.prototype.hasOwnProperty.call(patch, "region")) {
        patch = { ...patch };
        delete patch.region;
      }
      patch = { ...patch };
      if (!validCashTarget(patch.cashTarget)) return prev;
      if (patch.mode !== undefined && !ACCOUNT_MODES.has(patch.mode)) return prev;
      for (const field of ["baseCurrency", "cashCurrency"]) {
        if (patch[field] === undefined) continue;
        patch[field] = normalizeCurrencyCode(patch[field]);
        if (!isCanonicalCurrencyCode(patch[field])) return prev;
      }
      if (patch.tags !== undefined) {
        if (!Array.isArray(patch.tags)) return prev;
        patch.tags = uniqueStrings(patch.tags);
      }
      if (Object.prototype.hasOwnProperty.call(patch, "cashTarget")) {
        const account = snap.accounts[accountIdx];
        const baseline = draftBaseRef.current.snapshots
          ?.find((entry) => entry.id === snap.id)
          ?.accounts?.find((entry) => entry.id === account.id);
        if (baseline && cashTargetsEqual(patch.cashTarget, baseline.cashTarget)) {
          if (Object.prototype.hasOwnProperty.call(baseline, "cashTarget")) {
            patch.cashTarget = cloneRebaseValue(baseline.cashTarget);
          } else {
            delete account.cashTarget;
            delete patch.cashTarget;
          }
        }
      }
      Object.assign(snap.accounts[accountIdx], patch);
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const removeAccount = useCallback((snapshotRef, accountRef) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snapIdx =
        typeof snapshotRef === "string"
          ? next.snapshots.findIndex((snapshot) => snapshot.id === snapshotRef)
          : snapshotRef;
      const snap = next.snapshots[snapIdx];
      if (!snap || !snap.accounts) return next;
      const accountIdx =
        typeof accountRef === "string"
          ? snap.accounts.findIndex((account) => account.id === accountRef)
          : accountRef;
      if (accountIdx < 0 || accountIdx >= snap.accounts.length) return next;
      snap.accounts.splice(accountIdx, 1);
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const removeGroup = useCallback(
    (snapshotRef, personName, expectedAccountIds, expectedRevision) => {
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision !== replacementRevisionRef.current ||
        !Array.isArray(expectedAccountIds)
      ) {
        return false;
      }
      const preflightSnapshot = (draftRef.current.snapshots || []).find(
        (snapshot, index) => snapshot.id === snapshotRef || index === snapshotRef
      );
      const preflightIds = (preflightSnapshot?.accounts || [])
        .filter((account) => account.person === personName)
        .map((account) => account.id)
        .sort();
      if (JSON.stringify(preflightIds) !== JSON.stringify([...expectedAccountIds].sort())) {
        return false;
      }
      let accepted = false;
      setCfg((prev) => {
        if (expectedRevision !== replacementRevisionRef.current) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        const snapIdx =
          typeof snapshotRef === "string"
            ? next.snapshots.findIndex((snapshot) => snapshot.id === snapshotRef)
            : snapshotRef;
        const snap = next.snapshots[snapIdx];
        if (!snap || !snap.accounts) return prev;
        const currentAccountIds = snap.accounts
          .filter((account) => account.person === personName)
          .map((account) => account.id)
          .sort();
        if (
          Array.isArray(expectedAccountIds) &&
          JSON.stringify(currentAccountIds) !== JSON.stringify([...expectedAccountIds].sort())
        ) {
          return prev;
        }
        materializeSnapshotGroupTagWeights(snap, next.groupTagWeights);
        snap.accounts = snap.accounts.filter((a) => a.person !== personName);
        delete snap.groupTags?.[personName];
        delete snap.groupTagWeights?.[personName];
        for (const mapName of ["categoryTags", "categoryAssetClasses"]) {
          const map = snap[mapName];
          if (!map) continue;
          for (const key of Object.keys(map)) {
            const tuple = parseCategoryIdentityKey(key);
            if (tuple?.[0] === personName) delete map[key];
          }
        }
        recomputeSnapshotTotalsInPlace(next, snap);
        accepted = true;
        return next;
      });
      return accepted;
    },
    [draftRef]
  );

  const removeCategory = useCallback(
    (snapshotRef, personName, categoryName, expectedAccountIds, expectedRevision) => {
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision !== replacementRevisionRef.current ||
        !Array.isArray(expectedAccountIds)
      ) {
        return false;
      }
      const preflightSnapshot = (draftRef.current.snapshots || []).find(
        (snapshot, index) => snapshot.id === snapshotRef || index === snapshotRef
      );
      const preflightIds = (preflightSnapshot?.accounts || [])
        .filter((account) => account.person === personName && account.category === categoryName)
        .map((account) => account.id)
        .sort();
      if (JSON.stringify(preflightIds) !== JSON.stringify([...expectedAccountIds].sort())) {
        return false;
      }
      let accepted = false;
      setCfg((prev) => {
        if (expectedRevision !== replacementRevisionRef.current) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        const snapIdx =
          typeof snapshotRef === "string"
            ? next.snapshots.findIndex((snapshot) => snapshot.id === snapshotRef)
            : snapshotRef;
        const snap = next.snapshots[snapIdx];
        if (!snap || !snap.accounts) return prev;
        const currentAccountIds = snap.accounts
          .filter((account) => account.person === personName && account.category === categoryName)
          .map((account) => account.id)
          .sort();
        if (
          Array.isArray(expectedAccountIds) &&
          JSON.stringify(currentAccountIds) !== JSON.stringify([...expectedAccountIds].sort())
        ) {
          return prev;
        }
        snap.accounts = snap.accounts.filter(
          (a) => !(a.person === personName && a.category === categoryName)
        );
        const metadataKey = categoryIdentityKey(personName, categoryName);
        delete snap.categoryTags?.[metadataKey];
        delete snap.categoryAssetClasses?.[metadataKey];
        recomputeSnapshotTotalsInPlace(next, snap);
        accepted = true;
        return next;
      });
      return accepted;
    },
    [draftRef]
  );

  const reorderAccounts = useCallback((snapIdx, fromIndex, toIndex) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap || !snap.accounts) return next;
      const [moved] = snap.accounts.splice(fromIndex, 1);
      snap.accounts.splice(toIndex, 0, moved);
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const moveAccount = useCallback(
    (snapshotRef, accountRef, newPerson, newCategory, expectedAccountIds, toIndex) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const snapIdx =
          typeof snapshotRef === "string"
            ? next.snapshots.findIndex((snapshot) => snapshot.id === snapshotRef)
            : snapshotRef;
        const snap = next.snapshots[snapIdx];
        if (!snap || !Array.isArray(snap.accounts)) return prev;
        let accountIdx = accountRef;
        if (Array.isArray(expectedAccountIds)) {
          const currentIds = snap.accounts.map((account) => account.id);
          if (JSON.stringify(currentIds) !== JSON.stringify(expectedAccountIds)) return prev;
          accountIdx = snap.accounts.findIndex((account) => account.id === accountRef);
        }
        if (!snap.accounts[accountIdx]) return prev;
        if (Array.isArray(expectedAccountIds)) {
          if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= snap.accounts.length) {
            return prev;
          }
          const [moved] = snap.accounts.splice(accountIdx, 1);
          moved.person = newPerson;
          moved.category = newCategory;
          snap.accounts.splice(toIndex, 0, moved);
        } else {
          snap.accounts[accountIdx].person = newPerson;
          snap.accounts[accountIdx].category = newCategory;
        }
        recomputeSnapshotTotalsInPlace(next, snap);
        return next;
      });
    },
    []
  );

  const moveCategory = useCallback((snapshotRef, fromPerson, category, toPerson, expectedIds) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snapIdx =
        typeof snapshotRef === "string"
          ? next.snapshots.findIndex((snapshot) => snapshot.id === snapshotRef)
          : snapshotRef;
      const snap = next.snapshots[snapIdx];
      if (!snap || !snap.accounts) return next;
      if (fromPerson === toPerson) return prev;
      if (Array.isArray(expectedIds)) {
        const currentIds = snap.accounts
          .filter((account) => account.person === fromPerson && account.category === category)
          .map((account) => account.id)
          .sort();
        if (JSON.stringify(currentIds) !== JSON.stringify([...expectedIds].sort())) return prev;
      }
      const destinationKey = categoryIdentityKey(toPerson, category);
      if (
        snap.accounts.some(
          (account) =>
            account.person === toPerson && hierarchyKey(account.category) === hierarchyKey(category)
        ) ||
        [snap.categoryTags, snap.categoryAssetClasses].some(
          (map) =>
            map &&
            Object.keys(map).some((key) => hierarchyCategoryKeyMatches(key, toPerson, category))
        )
      ) {
        return prev;
      }
      for (const acct of snap.accounts) {
        if (acct.person === fromPerson && acct.category === category) {
          acct.person = toPerson;
        }
      }
      if (snap.categoryTags) {
        const oldKey = categoryIdentityKey(fromPerson, category);
        const newKey = destinationKey;
        if (Object.prototype.hasOwnProperty.call(snap.categoryTags, oldKey)) {
          setRecordValue(snap.categoryTags, newKey, snap.categoryTags[oldKey]);
          delete snap.categoryTags[oldKey];
        }
      }
      if (snap.categoryAssetClasses) {
        const oldKey = categoryIdentityKey(fromPerson, category);
        const newKey = destinationKey;
        if (Object.prototype.hasOwnProperty.call(snap.categoryAssetClasses, oldKey)) {
          setRecordValue(snap.categoryAssetClasses, newKey, snap.categoryAssetClasses[oldKey]);
          delete snap.categoryAssetClasses[oldKey];
        }
      }
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const updateAccountTags = useCallback((snapIdx, accountIdx, tags) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap || !snap.accounts || !snap.accounts[accountIdx]) return next;
      if (!Array.isArray(tags)) return prev;
      snap.accounts[accountIdx].tags = uniqueStrings(tags);
      return next;
    });
  }, []);

  const updateGroupTags = useCallback((snapIdx, person, tags) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap) return next;
      if (!snap.groupTags) snap.groupTags = {};
      if (!Array.isArray(tags)) return prev;
      setRecordValue(snap.groupTags, person, uniqueStrings(tags));
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const updateCategoryTags = useCallback((snapIdx, person, category, tags) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap) return next;
      if (!snap.categoryTags) snap.categoryTags = {};
      if (!Array.isArray(tags)) return prev;
      setRecordValue(snap.categoryTags, categoryIdentityKey(person, category), uniqueStrings(tags));
      return next;
    });
  }, []);

  const setAccounts = useCallback((snapIdx, newAccounts) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap) return next;
      snap.accounts = newAccounts;
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const removeAvailableTag = useCallback((tagName) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      next.availableTags = (next.availableTags || []).filter((t) => t !== tagName);
      if (next.groupTagWeights) {
        for (const group of Object.keys(next.groupTagWeights)) {
          delete next.groupTagWeights[group][tagName];
          if (Object.keys(next.groupTagWeights[group]).length === 0) {
            delete next.groupTagWeights[group];
          }
        }
      }
      for (const snap of next.snapshots || []) {
        for (const acct of snap.accounts || []) {
          if (Array.isArray(acct.tags)) {
            acct.tags = acct.tags.filter((t) => t !== tagName);
          }
        }
        if (snap.groupTags) {
          for (const key of Object.keys(snap.groupTags)) {
            snap.groupTags[key] = snap.groupTags[key].filter((t) => t !== tagName);
          }
        }
        if (snap.categoryTags) {
          for (const key of Object.keys(snap.categoryTags)) {
            snap.categoryTags[key] = snap.categoryTags[key].filter((t) => t !== tagName);
          }
        }
        if (snap.groupTagWeights) {
          for (const group of Object.keys(snap.groupTagWeights)) {
            delete snap.groupTagWeights[group][tagName];
            if (Object.keys(snap.groupTagWeights[group]).length === 0) {
              delete snap.groupTagWeights[group];
            }
          }
        }
        recomputeSnapshotTotalsInPlace(next, snap);
      }
      return next;
    });
  }, []);

  const updateGroupTagWeight = useCallback(
    (snapIdxOrGroup, groupOrTag, tagOrWeight, maybeWeight) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const scoped = typeof snapIdxOrGroup === "number";
        if (scoped) {
          const snap = next.snapshots?.[snapIdxOrGroup];
          if (!snap) return next;
          const groupName = groupOrTag;
          const tagName = tagOrWeight;
          const weight = maybeWeight;
          const baseWeights = snap.groupTagWeights || next.groupTagWeights || {};
          if (!canApplyGroupTagWeight(baseWeights, groupName, tagName, weight)) return prev;
          materializeSnapshotGroupTagWeights(snap, next.groupTagWeights);
          applyGroupTagWeight(snap.groupTagWeights, groupName, tagName, weight);
          recomputeSnapshotTotalsInPlace(next, snap);
        } else {
          const groupName = snapIdxOrGroup;
          const tagName = groupOrTag;
          const weight = tagOrWeight;
          if (!next.groupTagWeights) next.groupTagWeights = {};
          if (!canApplyGroupTagWeight(next.groupTagWeights, groupName, tagName, weight))
            return prev;
          applyGroupTagWeight(next.groupTagWeights, groupName, tagName, weight);
          for (const snap of next.snapshots || []) {
            recomputeSnapshotTotalsInPlace(next, snap);
          }
        }
        return next;
      });
    },
    []
  );

  const renameGroup = useCallback((snapIdx, oldPerson, newName) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots?.[snapIdx];
      if (!snap || !oldPerson || !newName || oldPerson === newName) return next;
      const cleanedName = String(newName).trim().replace(/\s+/g, " ");
      materializeSnapshotGroupTagWeights(snap, next.groupTagWeights);
      const targetHasGroupMetadata = [snap.groupTags, snap.groupTagWeights].some(
        (map) =>
          map &&
          cleanedName !== oldPerson &&
          Object.keys(map).some(
            (key) => key !== oldPerson && hierarchyKey(key) === hierarchyKey(cleanedName)
          )
      );
      const categoryMetadataCollision = [snap.categoryTags, snap.categoryAssetClasses].some(
        (map) => {
          if (!map || cleanedName === oldPerson) return false;
          return Object.keys(map).some((key) => {
            const tuple = parseCategoryIdentityKey(key);
            if (!tuple || tuple[0] !== oldPerson) return false;
            const category = tuple[1];
            return Object.keys(map).some(
              (candidate) =>
                candidate !== key && hierarchyCategoryKeyMatches(candidate, cleanedName, category)
            );
          });
        }
      );
      if (
        !cleanedName ||
        targetHasGroupMetadata ||
        categoryMetadataCollision ||
        (snap.accounts || []).some(
          (account) =>
            account.person !== oldPerson &&
            hierarchyKey(account.person) === hierarchyKey(cleanedName)
        )
      ) {
        return prev;
      }
      for (const acct of snap.accounts || []) {
        if (acct.person === oldPerson) acct.person = cleanedName;
      }
      if (snap.groupTags && Object.prototype.hasOwnProperty.call(snap.groupTags, oldPerson)) {
        setRecordValue(snap.groupTags, cleanedName, snap.groupTags[oldPerson]);
        delete snap.groupTags[oldPerson];
      }
      if (
        snap.groupTagWeights &&
        Object.prototype.hasOwnProperty.call(snap.groupTagWeights, oldPerson)
      ) {
        setRecordValue(snap.groupTagWeights, cleanedName, snap.groupTagWeights[oldPerson]);
        delete snap.groupTagWeights[oldPerson];
      }
      for (const mapName of ["categoryTags", "categoryAssetClasses"]) {
        const map = snap[mapName];
        if (!map) continue;
        for (const key of Object.keys(map)) {
          const tuple = parseCategoryIdentityKey(key);
          if (!tuple || tuple[0] !== oldPerson) continue;
          setRecordValue(map, categoryIdentityKey(cleanedName, tuple[1]), map[key]);
          delete map[key];
        }
      }
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const renameCategory = useCallback((snapIdx, person, oldCat, newCat) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots?.[snapIdx];
      if (!snap || !person || typeof oldCat !== "string" || !newCat || oldCat === newCat) {
        return next;
      }
      const cleanedCategory = String(newCat).trim().replace(/\s+/g, " ");
      const oldCategoryKey = categoryIdentityKey(person, oldCat);
      const newCategoryKey = categoryIdentityKey(person, cleanedCategory);
      const metadataCollision = [snap.categoryTags, snap.categoryAssetClasses].some(
        (map) =>
          map &&
          newCategoryKey !== oldCategoryKey &&
          Object.keys(map).some(
            (key) =>
              key !== oldCategoryKey && hierarchyCategoryKeyMatches(key, person, cleanedCategory)
          )
      );
      if (
        !cleanedCategory ||
        metadataCollision ||
        (snap.accounts || []).some(
          (account) =>
            account.person === person &&
            account.category !== oldCat &&
            hierarchyKey(account.category) === hierarchyKey(cleanedCategory)
        )
      ) {
        return prev;
      }
      for (const acct of snap.accounts || []) {
        if (acct.person === person && acct.category === oldCat) acct.category = cleanedCategory;
      }
      for (const mapName of ["categoryTags", "categoryAssetClasses"]) {
        const map = snap[mapName];
        if (!map) continue;
        const oldKey = oldCategoryKey;
        const newKey = newCategoryKey;
        if (Object.prototype.hasOwnProperty.call(map, oldKey)) {
          setRecordValue(map, newKey, map[oldKey]);
          delete map[oldKey];
        }
      }
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const addAvailableAssetClass = useCallback((name) => {
    if (!name) return;
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
      const canonical = canonicalAssetClassName(name, next.availableAssetClasses);
      if (!canonical) return next;
      if (!next.availableAssetClasses.some((p) => assetClassKey(p) === assetClassKey(canonical))) {
        next.availableAssetClasses.push(canonical);
      }
      return next;
    });
  }, []);

  const updateAccountAssetClass = useCallback((snapIdx, acctIdx, className) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[acctIdx];
      if (!acct) return next;
      if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
      const canonical = className
        ? canonicalAssetClassName(className, next.availableAssetClasses)
        : "";
      acct.assetClass = canonical || null;
      if (
        canonical &&
        !next.availableAssetClasses.some((p) => assetClassKey(p) === assetClassKey(canonical))
      ) {
        next.availableAssetClasses.push(canonical);
      }
      return next;
    });
  }, []);

  const updateCategoryAssetClass = useCallback((snapIdx, person, category, className) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      if (!snap) return next;
      if (!snap.categoryAssetClasses) snap.categoryAssetClasses = {};
      if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
      const key = categoryIdentityKey(person, category);
      const canonical = className
        ? canonicalAssetClassName(className, next.availableAssetClasses)
        : "";
      if (canonical) {
        setRecordValue(snap.categoryAssetClasses, key, canonical);
        if (
          !next.availableAssetClasses.some((p) => assetClassKey(p) === assetClassKey(canonical))
        ) {
          next.availableAssetClasses.push(canonical);
        }
      } else {
        delete snap.categoryAssetClasses[key];
      }
      return next;
    });
  }, []);

  const renameAvailableAssetClass = useCallback((oldName, newName) => {
    if (!oldName) return;
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
      const oldKey = assetClassKey(oldName);
      const oldIdx = next.availableAssetClasses.findIndex((p) => assetClassKey(p) === oldKey);
      if (oldIdx < 0) return next;
      const cleaned = String(newName ?? "")
        .trim()
        .replace(/\s+/g, " ");
      if (!cleaned) return next;
      const newKey = assetClassKey(cleaned);
      if (newKey === oldKey) {
        next.availableAssetClasses[oldIdx] = cleaned;
        for (const snap of next.snapshots || []) {
          for (const acct of snap.accounts || []) {
            for (const cls of acct.assetClasses || []) {
              if (assetClassKey(cls.name) === oldKey) cls.name = cleaned;
            }
            if (acct.assetClass && assetClassKey(acct.assetClass) === oldKey) {
              acct.assetClass = cleaned;
            }
          }
          for (const [k, v] of Object.entries(snap.categoryAssetClasses || {})) {
            if (assetClassKey(v) === oldKey) snap.categoryAssetClasses[k] = cleaned;
          }
          recomputeSnapshotTotalsInPlace(next, snap);
        }
        return next;
      }
      const clash = next.availableAssetClasses.find((p) => assetClassKey(p) === newKey);
      if (clash) return next;
      next.availableAssetClasses[oldIdx] = cleaned;
      for (const snap of next.snapshots || []) {
        for (const acct of snap.accounts || []) {
          for (const cls of acct.assetClasses || []) {
            if (assetClassKey(cls.name) === oldKey) cls.name = cleaned;
          }
          if (acct.assetClass && assetClassKey(acct.assetClass) === oldKey) {
            acct.assetClass = cleaned;
          }
        }
        for (const [k, v] of Object.entries(snap.categoryAssetClasses || {})) {
          if (assetClassKey(v) === oldKey) snap.categoryAssetClasses[k] = cleaned;
        }
        recomputeSnapshotTotalsInPlace(next, snap);
      }
      return next;
    });
  }, []);

  const removeAvailableAssetClass = useCallback(
    (name, expectedIdentitySet, expectedRevision) => {
      if (
        !name ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision !== replacementRevisionRef.current ||
        !identitySetsEqual(
          assetClassMutationIdentitySet(draftRef.current, [name]),
          expectedIdentitySet
        )
      ) {
        return false;
      }
      let accepted = false;
      setCfg((prev) => {
        if (
          expectedRevision !== replacementRevisionRef.current ||
          !identitySetsEqual(assetClassMutationIdentitySet(prev, [name]), expectedIdentitySet)
        ) {
          return prev;
        }
        const next = JSON.parse(JSON.stringify(prev));
        if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
        const targetKey = assetClassKey(name);
        next.availableAssetClasses = next.availableAssetClasses.filter(
          (p) => assetClassKey(p) !== targetKey
        );
        for (const snap of next.snapshots || []) {
          for (const acct of snap.accounts || []) {
            for (const cls of acct.assetClasses || []) {
              if (assetClassKey(cls.name) === targetKey) cls.name = "";
            }
            if (acct.assetClass && assetClassKey(acct.assetClass) === targetKey) {
              acct.assetClass = null;
            }
          }
          for (const [k, v] of Object.entries(snap.categoryAssetClasses || {})) {
            if (assetClassKey(v) === targetKey) delete snap.categoryAssetClasses[k];
          }
          recomputeSnapshotTotalsInPlace(next, snap);
        }
        accepted = true;
        return next;
      });
      return accepted;
    },
    [draftRef]
  );

  const mergeAvailableAssetClasses = useCallback(
    (sourceName, targetName, expectedIdentitySet, expectedRevision) => {
      if (!sourceName || !targetName) return { ok: false, reason: "invalid_target_graph" };
      if (
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision !== replacementRevisionRef.current ||
        !identitySetsEqual(
          assetClassMutationIdentitySet(draftRef.current, [sourceName, targetName]),
          expectedIdentitySet
        )
      ) {
        return { ok: false, reason: "stale_confirmation" };
      }
      const prepare = (prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
        const srcKey = assetClassKey(sourceName);
        const tgtKey = assetClassKey(targetName);
        if (srcKey === tgtKey) return { ok: false, reason: "same_target" };
        const target = next.availableAssetClasses.find((p) => assetClassKey(p) === tgtKey);
        if (!target) return { ok: false, reason: "missing_target" };
        for (const snap of next.snapshots || []) {
          for (const acct of snap.accounts || []) {
            if (Array.isArray(acct.assetClasses) && acct.assetClasses.length > 0) {
              const srcCls = acct.assetClasses.find((cls) => assetClassKey(cls.name) === srcKey);
              const tgtCls = acct.assetClasses.find((cls) => assetClassKey(cls.name) === tgtKey);
              if (srcCls && tgtCls) {
                const merged = mergeAssetClassTargetGraphs(
                  srcCls,
                  tgtCls,
                  acct.targetMode === "cash" ? "cash" : "pct"
                );
                if (!merged.ok) return merged;
                acct.assetClasses = acct.assetClasses.filter((cls) => cls !== srcCls);
                Object.assign(tgtCls, merged.merged, { name: target });
              } else if (srcCls) {
                srcCls.name = target;
              } else if (tgtCls) {
                tgtCls.name = target;
              }
            }
            if (acct.assetClass && assetClassKey(acct.assetClass) === srcKey) {
              acct.assetClass = target;
            }
            if (acct.assetClass && assetClassKey(acct.assetClass) === tgtKey) {
              acct.assetClass = target;
            }
          }
          for (const [k, v] of Object.entries(snap.categoryAssetClasses || {})) {
            if (assetClassKey(v) === srcKey || assetClassKey(v) === tgtKey) {
              snap.categoryAssetClasses[k] = target;
            }
          }
          recomputeSnapshotTotalsInPlace(next, snap);
        }
        next.availableAssetClasses = next.availableAssetClasses.filter(
          (p) => assetClassKey(p) !== srcKey
        );
        return { ok: true, value: next };
      };

      const preflight = prepare(draftRef.current);
      if (!preflight.ok) return preflight;
      let outcome = { ok: false, reason: "stale_confirmation" };
      setCfg((prev) => {
        if (
          expectedRevision !== replacementRevisionRef.current ||
          !identitySetsEqual(
            assetClassMutationIdentitySet(prev, [sourceName, targetName]),
            expectedIdentitySet
          )
        ) {
          return prev;
        }
        const prepared = prepare(prev);
        outcome = prepared.ok ? { ok: true } : prepared;
        return prepared.ok ? prepared.value : prev;
      });
      return outcome;
    },
    [draftRef]
  );

  const addAssetClass = useCallback((snapIdx, accountIdx, name) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[accountIdx];
      if (!acct) return next;
      acct.mode = "structured";
      if (!acct.assetClasses) acct.assetClasses = [];
      if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
      const canonical = name ? canonicalAssetClassName(name, next.availableAssetClasses) : "";
      acct.assetClasses.push({
        id: uuid(),
        name: canonical,
        placeholder: !canonical,
        target: 0,
        targetType: "pct",
        holdings: [],
      });
      if (
        canonical &&
        !next.availableAssetClasses.some((p) => assetClassKey(p) === assetClassKey(canonical))
      ) {
        next.availableAssetClasses.push(canonical);
      }
      recomputeSnapshotTotalsInPlace(next, next.snapshots[snapIdx]);
      return next;
    });
  }, []);

  const updateAssetClass = useCallback((snapIdx, accountIdx, classId, patch) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[accountIdx];
      if (!acct?.assetClasses) return next;
      acct.mode = "structured";
      const cls = acct.assetClasses.find((c) => c.id === classId);
      if (cls) {
        const normalizedPatch = { ...patch };
        if (
          Object.prototype.hasOwnProperty.call(normalizedPatch, "target") &&
          !targetValueIsInRange(normalizedPatch.target, acct.targetMode === "cash" ? "cash" : "pct")
        ) {
          return prev;
        }
        if (normalizedPatch.name !== undefined) {
          if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
          const canonical = canonicalAssetClassName(
            normalizedPatch.name,
            next.availableAssetClasses
          );
          normalizedPatch.name = canonical;
          if (canonical) normalizedPatch.placeholder = false;
          if (
            canonical &&
            !next.availableAssetClasses.some((p) => assetClassKey(p) === assetClassKey(canonical))
          ) {
            next.availableAssetClasses.push(canonical);
          }
        }
        Object.assign(cls, normalizedPatch);
      }
      recomputeSnapshotTotalsInPlace(next, next.snapshots[snapIdx]);
      return next;
    });
  }, []);

  const alignAssetClassTargetToHoldings = useCallback(
    (snapshotId, accountId, classId, expectedTarget, expectedSum) => {
      setCfg((prev) => {
        const snapshot = prev.snapshots?.find((row) => row.id === snapshotId);
        const account = snapshot?.accounts?.find((row) => row.id === accountId);
        const cls = account?.assetClasses?.find((row) => row.id === classId);
        if (!cls || account.targetMode !== "cash" || cls.target !== expectedTarget) return prev;
        const targets = validateCashTargets(
          (cls.holdings || []).map((holding) => ({ target: holding.target ?? 0 }))
        );
        if (!targets.valid || targets.sum !== expectedSum || targets.sum === cls.target)
          return prev;
        const next = JSON.parse(JSON.stringify(prev));
        next.snapshots
          .find((row) => row.id === snapshotId)
          .accounts.find((row) => row.id === accountId)
          .assetClasses.find((row) => row.id === classId).target = targets.sum;
        return next;
      });
    },
    [setCfg]
  );

  const removeAssetClass = useCallback((snapIdx, accountIdx, classId) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[accountIdx];
      if (!acct?.assetClasses) return next;
      acct.mode = "structured";
      acct.assetClasses = acct.assetClasses.filter((c) => c.id !== classId);
      recomputeSnapshotTotalsInPlace(next, next.snapshots[snapIdx]);
      return next;
    });
  }, []);

  const addHolding = useCallback((snapIdx, accountIdx, classId) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[accountIdx];
      if (!acct?.assetClasses) return next;
      acct.mode = "structured";
      const cls = acct.assetClasses.find((c) => c.id === classId);
      if (!cls) return next;
      if (!cls.holdings) cls.holdings = [];
      const holdingCount = acct.assetClasses.reduce(
        (count, assetClass) => count + (assetClass.holdings || []).length,
        0
      );
      if (holdingCount >= NETWORTH_MAX_HOLDINGS_PER_ACCOUNT) return prev;
      const base = normalizeCurrencyCode(acct.baseCurrency || next.baseCurrency || "EUR");
      cls.holdings.push({
        id: uuid(),
        ticker: "",
        currency: base,
        target: 0,
        qty: 0,
        costBasis: 0,
        costBasisKnown: true,
        currentValue: 0,
      });
      recomputeSnapshotTotalsInPlace(next, next.snapshots[snapIdx]);
      return next;
    });
  }, []);

  const updateHolding = useCallback((snapIdx, accountIdx, classId, holdingId, patch) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[accountIdx];
      if (!acct?.assetClasses) return next;
      acct.mode = "structured";
      const cls = acct.assetClasses.find((c) => c.id === classId);
      if (!cls?.holdings) return next;
      const h = cls.holdings.find((x) => x.id === holdingId);
      const normalizedPatch = { ...patch };
      if (
        Object.prototype.hasOwnProperty.call(normalizedPatch, "target") &&
        !targetValueIsInRange(normalizedPatch.target, acct.targetMode === "cash" ? "cash" : "pct")
      ) {
        return prev;
      }
      if (normalizedPatch.currency !== undefined) {
        normalizedPatch.currency = normalizeCurrencyCode(normalizedPatch.currency);
        if (!isCanonicalCurrencyCode(normalizedPatch.currency)) return prev;
      }
      if (h) {
        const clearingCostBasis =
          Object.prototype.hasOwnProperty.call(normalizedPatch, "costBasis") &&
          normalizedPatch.costBasis === undefined;
        Object.assign(h, normalizedPatch);
        if (clearingCostBasis) {
          delete h.costBasis;
          delete h.costBasisKnown;
        }
      }
      recomputeSnapshotTotalsInPlace(next, next.snapshots[snapIdx]);
      return next;
    });
  }, []);

  const removeHolding = useCallback((snapIdx, accountIdx, classId, holdingId) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[accountIdx];
      if (!acct?.assetClasses) return next;
      acct.mode = "structured";
      const cls = acct.assetClasses.find((c) => c.id === classId);
      if (!cls?.holdings) return next;
      cls.holdings = cls.holdings.filter((h) => h.id !== holdingId);
      recomputeSnapshotTotalsInPlace(next, next.snapshots[snapIdx]);
      return next;
    });
  }, []);

  const moveHolding = useCallback((snapIdx, accountIdx, fromClassId, toClassId, holdingId) => {
    setCfg((prev) => {
      if (fromClassId === toClassId) return prev;
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots?.[snapIdx];
      const acct = snap?.accounts?.[accountIdx];
      if (!acct?.assetClasses) return prev;
      acct.mode = "structured";
      const fromCls = acct.assetClasses.find((c) => c.id === fromClassId);
      const toCls = acct.assetClasses.find((c) => c.id === toClassId);
      if (!fromCls?.holdings || !toCls) return prev;
      const holdingIdx = fromCls.holdings.findIndex((h) => h.id === holdingId);
      if (holdingIdx < 0) return prev;
      const [holding] = fromCls.holdings.splice(holdingIdx, 1);
      if (!Array.isArray(toCls.holdings)) toCls.holdings = [];
      toCls.holdings.push(holding);
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const reorderAssetClass = useCallback((snapIdx, accountIdx, fromIdx, toIdx) => {
    setCfg((prev) => {
      if (fromIdx === toIdx) return prev;
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[accountIdx];
      const arr = acct?.assetClasses;
      if (!Array.isArray(arr)) return prev;
      acct.mode = "structured";
      if (fromIdx < 0 || fromIdx >= arr.length || toIdx < 0 || toIdx >= arr.length) return prev;
      const [moved] = arr.splice(fromIdx, 1);
      arr.splice(toIdx, 0, moved);
      return next;
    });
  }, []);

  const applyIbkrImportPlan = useCallback((prev, plan) => {
    const trust = plan?.trust;
    if (
      trust?.provider !== "ibkr" ||
      !trust.snapshotId ||
      !ibkrImportDatesAreValid(trust.snapshotDate, trust.statementDate) ||
      !trust.accountId ||
      typeof trust.positionsFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/i.test(trust.statementId || "") ||
      trust.parseComplete !== true ||
      trust.reconciliationStatus !== "ok"
    ) {
      return prev;
    }

    const snap = (prev.snapshots || []).find((candidate) => candidate.id === trust.snapshotId);
    if (!snap || snap.date !== trust.snapshotDate) {
      return prev;
    }
    const acct = (snap.accounts || []).find((candidate) => candidate.id === trust.accountId);
    if (!acct || !String(trust.providerAccountId || "").trim()) return prev;

    if (
      findSnapshotBrokerImportConflict(snap.accounts, trust.accountId, {
        provider: "ibkr",
        providerAccountId: trust.providerAccountId,
        statementId: trust.statementId,
      })
    ) {
      return prev;
    }

    const existingBinding = acct.brokerBinding;
    if (
      existingBinding &&
      (existingBinding.provider !== "ibkr" || existingBinding.accountId !== trust.providerAccountId)
    ) {
      return prev;
    }
    if (!existingBinding && trust.firstLinkConfirmed !== true) return prev;
    if ((acct.appliedImportIds || []).includes(trust.statementId)) return prev;

    const expectedNav = finiteNumber(trust.expectedNav);
    const statementCurrency = normalizeCurrencyCode(trust.baseCurrency);
    const statementFxRates = trust.statementFxRates ?? {};
    if (
      typeof statementFxRates !== "object" ||
      Array.isArray(statementFxRates) ||
      Object.entries(statementFxRates).some(
        ([pair, rate]) =>
          !/^[A-Z]{3}\/[A-Z]{3}$/.test(pair) ||
          pair.split("/")[1] !== statementCurrency ||
          typeof rate !== "number" ||
          !Number.isFinite(rate) ||
          rate <= 0 ||
          (pair === `${statementCurrency}/${statementCurrency}` && rate !== 1)
      )
    )
      return prev;
    const cashAmount = finiteNumber(plan?.cash?.amount);
    const cashCurrency = normalizeCurrencyCode(plan?.cash?.currency);
    if (
      expectedNav === null ||
      !/^[A-Z]{3}$/.test(statementCurrency || "") ||
      cashAmount === null ||
      cashCurrency !== statementCurrency ||
      !Array.isArray(plan?.matched) ||
      !Array.isArray(plan?.new) ||
      !Array.isArray(plan?.removed)
    ) {
      return prev;
    }

    if (ibkrPositionFingerprint(acct, statementCurrency) !== trust.positionsFingerprint) {
      return prev;
    }

    const currentHoldings = (acct.assetClasses || []).flatMap((cls) => cls.holdings || []);
    const currentIds = new Set(currentHoldings.map((holding) => holding.id).filter(Boolean));
    const currentClassIds = new Set(
      (acct.assetClasses || []).map((assetClass) => assetClass.id).filter(Boolean)
    );
    const coveredIds = new Set();
    const statementKeys = new Set();
    const holdingKey = (holding) =>
      `${String(holding?.ticker || "")
        .trim()
        .toUpperCase()}|${normalizeCurrencyCode(holding?.currency || statementCurrency)}`;
    const coverId = (id) => {
      if (!id || !currentIds.has(id) || coveredIds.has(id)) return false;
      coveredIds.add(id);
      return true;
    };

    for (const item of plan.matched) {
      const holding = currentHoldings.find((candidate) => candidate.id === item?.holdingId);
      if (!holding || !coverId(item.holdingId)) return prev;
      const key = holdingKey(holding);
      const [ticker, currency] = key.split("|");
      if (!ticker || !/^[A-Z]{3}$/.test(currency || "") || statementKeys.has(key)) return prev;
      statementKeys.add(key);
      if (
        finiteNumber(item?.patch?.qty) === null ||
        finiteNumber(item?.patch?.costBasis) === null ||
        finiteNumber(item?.patch?.currentValue) === null
      ) {
        return prev;
      }
      if (item.duplicateHoldingIds != null && !Array.isArray(item.duplicateHoldingIds)) {
        return prev;
      }
      for (const duplicateId of item.duplicateHoldingIds || []) {
        if (!coverId(duplicateId)) return prev;
      }
    }
    for (const item of plan.new) {
      const ticker = String(item?.ticker || "")
        .trim()
        .toUpperCase();
      const currency = normalizeCurrencyCode(item?.currency);
      const key = `${ticker}|${currency}`;
      const classChoice = item?.classChoice;
      const targetsExistingClass =
        classChoice?.kind === "existing" && currentClassIds.has(classChoice.assetClassId);
      const createsClass =
        classChoice?.kind === "create" && Boolean(String(classChoice.name || "").trim());
      if (
        !ticker ||
        !/^[A-Z]{3}$/.test(currency || "") ||
        statementKeys.has(key) ||
        (!targetsExistingClass && !createsClass) ||
        finiteNumber(item?.qty) === null ||
        finiteNumber(item?.costBasis) === null ||
        finiteNumber(item?.currentValue) === null
      ) {
        return prev;
      }
      statementKeys.add(key);
    }
    for (const item of plan.removed) {
      if (item?.action !== "delete" || !coverId(item.holdingId)) return prev;
    }
    if (
      currentHoldings.some((holding) => isSpecifiedHolding(holding) && !coveredIds.has(holding.id))
    ) {
      return prev;
    }

    const next = JSON.parse(JSON.stringify(prev));
    const nextSnap = (next.snapshots || []).find((candidate) => candidate.id === trust.snapshotId);
    const nextAcct = (nextSnap.accounts || []).find(
      (candidate) => candidate.id === trust.accountId
    );
    if (!nextAcct) return prev;
    nextAcct.mode = "structured";
    if (!Array.isArray(nextAcct.assetClasses)) nextAcct.assetClasses = [];

    const normalizeHoldingKey = (holding) =>
      `${String(holding?.ticker || "")
        .trim()
        .toUpperCase()}|${normalizeCurrencyCode(holding?.currency || nextAcct.baseCurrency || next.baseCurrency || "EUR")}`;
    const findHoldingLocation = (holdingId) => {
      for (const cls of nextAcct.assetClasses || []) {
        const holding = (cls.holdings || []).find((h) => h.id === holdingId);
        if (holding) return { cls, holding };
      }
      return null;
    };
    const existingKeys = () => {
      const keys = new Set();
      for (const cls of nextAcct.assetClasses || []) {
        for (const h of cls.holdings || []) keys.add(normalizeHoldingKey(h));
      }
      return keys;
    };
    const ensureAssetClass = (item) => {
      const classChoice = item?.classChoice;
      if (classChoice?.kind === "existing") {
        return nextAcct.assetClasses.find((cls) => cls.id === classChoice.assetClassId) || null;
      }
      if (classChoice?.kind !== "create") return null;
      const rawName = String(classChoice.name || "").trim();
      if (!rawName) return null;
      if (!Array.isArray(next.availableAssetClasses)) next.availableAssetClasses = [];
      const canonical = canonicalAssetClassName(rawName, next.availableAssetClasses);
      if (!canonical) return null;
      const canonicalKey = assetClassKey(canonical);
      const existing = nextAcct.assetClasses.find(
        (cls) => assetClassKey(cls.name) === canonicalKey
      );
      if (existing) return existing;
      const cls = {
        id: uuid(),
        name: canonical,
        target: 0,
        targetType: "pct",
        holdings: [],
      };
      nextAcct.assetClasses.push(cls);
      if (!next.availableAssetClasses.some((p) => assetClassKey(p) === canonicalKey)) {
        next.availableAssetClasses.push(canonical);
      }
      return cls;
    };

    for (const item of plan?.matched || []) {
      const location = findHoldingLocation(item.holdingId);
      if (!location) continue;
      const patch = item.patch || {};
      for (const field of ["qty", "costBasis", "currentValue"]) {
        if (patch[field] === undefined) continue;
        const value = Number(patch[field]);
        if (!Number.isFinite(value)) continue;
        if (location.holding[field] !== value) {
          location.holding[field] = value;
        }
        if (field === "costBasis" && location.holding.costBasisKnown !== true) {
          location.holding.costBasisKnown = true;
        }
      }
      for (const duplicateId of item.duplicateHoldingIds || []) {
        for (const cls of nextAcct.assetClasses || []) {
          if (!Array.isArray(cls.holdings)) continue;
          cls.holdings = cls.holdings.filter((holding) => holding.id !== duplicateId);
        }
      }
    }

    let keys = existingKeys();
    for (const item of plan?.new || []) {
      const ticker = String(item.ticker || "")
        .trim()
        .toUpperCase();
      const currency = normalizeCurrencyCode(
        item.currency || nextAcct.baseCurrency || next.baseCurrency || "EUR"
      );
      if (!ticker || !currency) continue;
      const key = `${ticker}|${currency}`;
      if (keys.has(key)) continue;
      const cls = ensureAssetClass(item);
      if (!cls) continue;
      if (!Array.isArray(cls.holdings)) cls.holdings = [];
      cls.holdings.push({
        id: uuid(),
        ticker,
        currency,
        target: 0,
        qty: Number.isFinite(Number(item.qty)) ? Number(item.qty) : 0,
        costBasis: Number.isFinite(Number(item.costBasis)) ? Number(item.costBasis) : 0,
        costBasisKnown: Number.isFinite(Number(item.costBasis)),
        currentValue: Number.isFinite(Number(item.currentValue)) ? Number(item.currentValue) : 0,
      });
      keys.add(key);
    }

    for (const item of plan?.removed || []) {
      if (item.action !== "delete") continue;
      for (const cls of nextAcct.assetClasses || []) {
        if (!Array.isArray(cls.holdings)) continue;
        const before = cls.holdings.length;
        cls.holdings = cls.holdings.filter((h) => h.id !== item.holdingId);
        if (cls.holdings.length !== before) break;
      }
    }

    nextAcct.cash = cashAmount;
    nextAcct.cashCurrency = cashCurrency;
    nextAcct.cashKnown = true;

    nextAcct.brokerBinding = {
      provider: "ibkr",
      accountId: trust.providerAccountId,
    };
    nextAcct.appliedImportIds = [...(nextAcct.appliedImportIds || []), trust.statementId];

    if (!netWorthConfigWithinLimits(next)) return prev;
    recomputeSnapshotTotalsInPlace(next, nextSnap);
    const finalPositions = (nextAcct.assetClasses || []).flatMap((cls) =>
      (cls.holdings || []).filter(isSpecifiedHolding)
    );
    const postApplyReconciliation = reconcileNav({
      nav: { expected: expectedNav },
      positions: finalPositions,
      cashBase: nextAcct.cash,
      baseCurrency: statementCurrency,
      fxRates: statementFxRates,
    });
    if (postApplyReconciliation.status !== "ok") return prev;
    return next;
  }, []);

  const applyIbkrImport = useCallback((plan) => {
    const requestId = uuid();
    setIbkrApplyOutcome(null);
    setIbkrApplyRequest({ requestId, plan, phase: "requested" });
    return requestId;
  }, []);

  useEffect(() => {
    if (ibkrApplyRequest?.phase !== "requested") return;
    const preflight = applyIbkrImportPlan(draft, ibkrApplyRequest.plan);
    if (preflight === draft) {
      setIbkrApplyOutcome({
        requestId: ibkrApplyRequest.requestId,
        status: "rejected",
        reason: "stale_preview",
      });
      setIbkrApplyRequest(null);
      return;
    }
    setIbkrApplyRequest((current) =>
      current?.requestId === ibkrApplyRequest.requestId
        ? { ...current, phase: "committing" }
        : current
    );
    setCfg((prev) => applyIbkrImportPlan(prev, ibkrApplyRequest.plan));
  }, [applyIbkrImportPlan, draft, ibkrApplyRequest, setCfg]);

  useEffect(() => {
    if (ibkrApplyRequest?.phase !== "committing") return;
    const trust = ibkrApplyRequest.plan?.trust;
    const snapshot = (draft.snapshots || []).find(
      (candidate) => candidate.id === trust?.snapshotId
    );
    const targetAccount = (snapshot?.accounts || []).find(
      (candidate) => candidate.id === trust?.accountId
    );
    const applied = (targetAccount?.appliedImportIds || []).includes(trust?.statementId);
    setIbkrApplyOutcome({
      requestId: ibkrApplyRequest.requestId,
      status: applied ? "applied" : "rejected",
      reason: applied ? null : "stale_preview",
    });
    setIbkrApplyRequest(null);
  }, [draft, ibkrApplyRequest]);

  const updateAccountCash = useCallback((snapIdx, accountIdx, cash, cashCurrency) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const acct = next.snapshots?.[snapIdx]?.accounts?.[accountIdx];
      if (!acct) return next;
      acct.mode = "structured";
      if (cash !== undefined) {
        if (typeof cash !== "number" || !Number.isFinite(cash)) return prev;
        acct.cash = cash;
        acct.cashKnown = true;
      }
      if (cashCurrency !== undefined) {
        const normalizedCurrency = normalizeCurrencyCode(cashCurrency);
        if (!isCanonicalCurrencyCode(normalizedCurrency)) return prev;
        acct.cashCurrency = normalizedCurrency;
      }
      recomputeSnapshotTotalsInPlace(next, next.snapshots[snapIdx]);
      return next;
    });
  }, []);

  const fetchFxPairsAsOf = useCallback(async (pairs, asOf, signal) => {
    const rates = {};
    const missingPairs = [];
    await Promise.all(
      (pairs || []).map(async ({ base, target }) => {
        const pair = `${base}/${target}`;
        const res = await fetchFxRate(base, target, {
          ...(asOf ? { date: asOf } : {}),
          ...(signal ? { signal } : {}),
        });
        if (Number.isFinite(Number(res?.rate)) && Number(res.rate) > 0) {
          rates[pair] = { rate: Number(res.rate), date: res.date, requestedDate: asOf };
        } else {
          missingPairs.push(pair);
        }
      })
    );
    return { rates, missingPairs };
  }, []);

  const fetchCashflowRates = useCallback(async (snapshot, baseCurrency, signal) => {
    const ratesById = createSafeRecord();
    const missingCashflowIds = [];
    await Promise.all(
      (snapshot?.cashflows || []).map(async (cashflow) => {
        const currency = normalizeCurrencyCode(cashflow?.currency || baseCurrency);
        if (!cashflow?.id || currency === baseCurrency) return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(cashflow.date || "")) {
          missingCashflowIds.push(cashflow.id);
          return;
        }
        const result = await fetchFxRate(currency, baseCurrency, {
          date: cashflow.date,
          ...(signal ? { signal } : {}),
        });
        if (!Number.isFinite(Number(result?.rate)) || Number(result.rate) <= 0) {
          missingCashflowIds.push(cashflow.id);
          return;
        }
        setRecordValue(ratesById, cashflow.id, {
          pair: `${currency}/${baseCurrency}`,
          rate: Number(result.rate),
          date: result.date,
          requestedDate: cashflow.date,
          targetCurrency: baseCurrency,
        });
      })
    );
    return { ratesById, missingCashflowIds };
  }, []);

  const fxRequestFingerprint = useCallback((config, snapshot) => {
    const baseCurrency = normalizeCurrencyCode(config?.baseCurrency || "EUR");
    const pairs = requiredFxPairsForSnapshot(config, snapshot)
      .map(({ base, target }) => `${base}/${target}`)
      .sort();
    const cashflows = (snapshot?.cashflows || [])
      .map((cashflow) => ({
        id: cashflow?.id || "",
        date: cashflow?.date || "",
        currency: normalizeCurrencyCode(cashflow?.currency || baseCurrency),
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
    return JSON.stringify({ baseCurrency, pairs, cashflows });
  }, []);

  const refreshFxRates = useCallback(
    async (snapIdx) => {
      const requestedSnapshot = draftRef.current?.snapshots?.[snapIdx];
      const snapshotId = requestedSnapshot?.id;
      const asOf = requestedSnapshot?.date;
      if (!snapshotId || !asOf) return {};
      if (fxBulkPromiseRef.current) {
        fxBulkGenerationRef.current += 1;
        fxBulkPromiseRef.current = null;
        for (const activeController of fxAbortControllersRef.current.values()) {
          activeController.abort();
        }
        fxAbortControllersRef.current.clear();
        if (fxMountedRef.current) setFxRefreshProgress(null);
      }
      fxAbortControllersRef.current.get(snapshotId)?.abort();
      const controller = new AbortController();
      fxAbortControllersRef.current.set(snapshotId, controller);
      const generation = (fxRefreshGenerationRef.current.get(snapshotId) || 0) + 1;
      fxRefreshGenerationRef.current.set(snapshotId, generation);
      const pairs = requiredFxPairsForSnapshot(draftRef.current, requestedSnapshot);
      const baseCurrency = normalizeCurrencyCode(draftRef.current.baseCurrency || "EUR");
      const requestFingerprint = fxRequestFingerprint(draftRef.current, requestedSnapshot);
      const replacementAtStart = replacementRevisionRef.current;
      const timeout = setTimeout(() => controller.abort(), 30_000);
      const [{ rates, missingPairs }, cashflowResult] = await Promise.all([
        fetchFxPairsAsOf(pairs, asOf, controller.signal),
        fetchCashflowRates(requestedSnapshot, baseCurrency, controller.signal),
      ]).finally(() => {
        clearTimeout(timeout);
        if (fxAbortControllersRef.current.get(snapshotId) === controller) {
          fxAbortControllersRef.current.delete(snapshotId);
        }
      });
      if (controller.signal.aborted) return {};
      const stampedAt = new Date().toISOString();
      const allPairsFetched =
        missingPairs.length === 0 && cashflowResult.missingCashflowIds.length === 0;
      setCfg((prev) => {
        if (!fxMountedRef.current || replacementRevisionRef.current !== replacementAtStart)
          return prev;
        if (fxRefreshGenerationRef.current.get(snapshotId) !== generation) return prev;
        const currentIndex = prev.snapshots.findIndex((snapshot) => snapshot.id === snapshotId);
        if (currentIndex < 0) return prev;
        const snap = prev.snapshots[currentIndex];
        if (snap.date !== asOf) return prev;
        if (fxRequestFingerprint(prev, snap) !== requestFingerprint) return prev;
        const existingRates = snap.fxRates || {};
        const existingPartial = snap.fxRatesPartial || null;
        const newPartial = allPairsFetched
          ? null
          : {
              fetchedAt: stampedAt,
              missingPairs,
              missingCashflowIds: cashflowResult.missingCashflowIds,
            };
        const nextRates = { ...existingRates };
        for (const { base, target } of pairs) delete nextRates[`${base}/${target}`];
        Object.assign(nextRates, rates);
        const cashflowRatesChanged = (snap.cashflows || []).some((cashflow) => {
          const incomingRate = getRecordValue(cashflowResult.ratesById, cashflow.id, undefined);
          return JSON.stringify(cashflow.fxRate || null) !== JSON.stringify(incomingRate || null);
        });
        if (
          !cashflowRatesChanged &&
          !fxRefreshChangesState({
            existingRates,
            incomingRates: nextRates,
            existingPartial,
            newPartial,
          })
        ) {
          return prev;
        }
        const next = JSON.parse(JSON.stringify(prev));
        next.snapshots[currentIndex].fxRates = nextRates;
        for (const cashflow of next.snapshots[currentIndex].cashflows || []) {
          const incomingRate = getRecordValue(cashflowResult.ratesById, cashflow.id, undefined);
          if (incomingRate) cashflow.fxRate = incomingRate;
          else delete cashflow.fxRate;
        }
        if (allPairsFetched) {
          next.snapshots[currentIndex].fxRatesFetchedAt = stampedAt;
          delete next.snapshots[currentIndex].fxRatesPartial;
        } else {
          next.snapshots[currentIndex].fxRatesPartial = newPartial;
        }
        recomputeSnapshotTotalsInPlace(next, next.snapshots[currentIndex]);
        return next;
      });
      return rates;
    },
    [fetchCashflowRates, fetchFxPairsAsOf, fxRequestFingerprint, draftRef]
  );

  const refreshAllFxRates = useCallback(
    (onProgress) => {
      if (fxBulkPromiseRef.current) return fxBulkPromiseRef.current;
      const operation = fxBulkGenerationRef.current + 1;
      fxBulkGenerationRef.current = operation;
      for (const controller of fxAbortControllersRef.current.values()) controller.abort();
      fxAbortControllersRef.current.clear();
      const snaps = draftRef.current?.snapshots || [];
      if (fxMountedRef.current) setFxRefreshProgress({ done: 0, total: snaps.length });
      const isActive = () => fxMountedRef.current && fxBulkGenerationRef.current === operation;
      const run = (async () => {
        const perSnap = [];
        for (let i = 0; i < snaps.length; i++) {
          if (!isActive()) break;
          const snapshotId = snaps[i]?.id;
          const asOf = snaps[i]?.date;
          if (!snapshotId || !asOf) continue;
          const controller = new AbortController();
          fxAbortControllersRef.current.set(snapshotId, controller);
          const generation = (fxRefreshGenerationRef.current.get(snapshotId) || 0) + 1;
          fxRefreshGenerationRef.current.set(snapshotId, generation);
          const pairs = requiredFxPairsForSnapshot(draftRef.current, snaps[i]);
          const baseCurrency = normalizeCurrencyCode(draftRef.current.baseCurrency || "EUR");
          const requestFingerprint = fxRequestFingerprint(draftRef.current, snaps[i]);
          const [{ rates, missingPairs }, cashflowResult] = await Promise.all([
            fetchFxPairsAsOf(pairs, asOf, controller.signal),
            fetchCashflowRates(snaps[i], baseCurrency, controller.signal),
          ]);
          if (fxAbortControllersRef.current.get(snapshotId) === controller) {
            fxAbortControllersRef.current.delete(snapshotId);
          }
          if (!isActive()) break;
          if (!controller.signal.aborted) {
            perSnap.push({
              snapshotId,
              asOf,
              generation,
              pairs,
              rates,
              missingPairs,
              cashflowResult,
              requestFingerprint,
            });
          }
          const progress = { done: i + 1, total: snaps.length };
          setFxRefreshProgress(progress);
          if (onProgress) onProgress(progress.done, progress.total);
        }
        if (!isActive()) return 0;
        const stampedAt = new Date().toISOString();
        setCfg((prev) => {
          if (fxBulkGenerationRef.current !== operation) return prev;
          const next = JSON.parse(JSON.stringify(prev));
          let anyChanged = false;
          for (const {
            snapshotId,
            asOf,
            generation,
            pairs,
            rates,
            missingPairs,
            cashflowResult,
            requestFingerprint,
          } of perSnap) {
            if (fxRefreshGenerationRef.current.get(snapshotId) !== generation) continue;
            const idx = next.snapshots.findIndex((snapshot) => snapshot.id === snapshotId);
            if (idx < 0 || next.snapshots[idx].date !== asOf) continue;
            const snap = next.snapshots[idx];
            if (fxRequestFingerprint(next, snap) !== requestFingerprint) continue;
            const existingRates = snap.fxRates || {};
            const existingPartial = snap.fxRatesPartial || null;
            const allPairsFetched =
              missingPairs.length === 0 && cashflowResult.missingCashflowIds.length === 0;
            const newPartial = allPairsFetched
              ? null
              : {
                  fetchedAt: stampedAt,
                  missingPairs,
                  missingCashflowIds: cashflowResult.missingCashflowIds,
                };
            const nextRates = { ...existingRates };
            for (const { base, target } of pairs) delete nextRates[`${base}/${target}`];
            Object.assign(nextRates, rates);
            const cashflowRatesChanged = (snap.cashflows || []).some((cashflow) => {
              const incomingRate = getRecordValue(cashflowResult.ratesById, cashflow.id, undefined);
              return (
                JSON.stringify(cashflow.fxRate || null) !== JSON.stringify(incomingRate || null)
              );
            });
            if (
              !cashflowRatesChanged &&
              !fxRefreshChangesState({
                existingRates,
                incomingRates: nextRates,
                existingPartial,
                newPartial,
              })
            ) {
              continue;
            }
            anyChanged = true;
            snap.fxRates = nextRates;
            for (const cashflow of snap.cashflows || []) {
              const incomingRate = getRecordValue(cashflowResult.ratesById, cashflow.id, undefined);
              if (incomingRate) cashflow.fxRate = incomingRate;
              else delete cashflow.fxRate;
            }
            if (allPairsFetched) {
              snap.fxRatesFetchedAt = stampedAt;
              delete snap.fxRatesPartial;
            } else {
              snap.fxRatesPartial = newPartial;
            }
            recomputeSnapshotTotalsInPlace(next, snap);
          }
          return anyChanged ? next : prev;
        });
        return perSnap.length;
      })();
      fxBulkPromiseRef.current = run;
      const finalize = () => {
        if (fxBulkGenerationRef.current !== operation) return;
        fxBulkPromiseRef.current = null;
        if (fxMountedRef.current) setFxRefreshProgress(null);
      };
      void run.then(finalize, finalize);
      return run;
    },
    [fetchCashflowRates, fetchFxPairsAsOf, fxRequestFingerprint, draftRef]
  );

  useEffect(() => {
    for (const request of creationFxRequests) {
      if (startedCreationFxRef.current.has(request)) continue;
      startedCreationFxRef.current.add(request);
      const finish = () => {
        startedCreationFxRef.current.delete(request);
        if (fxMountedRef.current) {
          setCreationFxRequests((requests) => requests.filter((entry) => entry !== request));
        }
      };
      const index = draft.snapshots.findIndex(
        (snapshot) => snapshot.id === request.id && snapshot.date === request.date
      );
      if (index < 0) {
        finish();
        continue;
      }
      void refreshFxRates(index).finally(finish);
    }
  }, [creationFxRequests, draft.snapshots, refreshFxRates]);

  const recomputeTotals = useCallback((snapIdx) => {
    setCfg((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const snap = next.snapshots[snapIdx];
      recomputeSnapshotTotalsInPlace(next, snap);
      return next;
    });
  }, []);

  const exportJSON = useCallback(() => {
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `meridian-networth-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [cfg]);

  const importJSON = useCallback(
    (json) => {
      try {
        if (typeof json === "string" && utf8ByteLength(json) > NETWORTH_MAX_JSON_BYTES)
          return false;
        let parsed = typeof json === "string" ? JSON.parse(json) : json;
        if (parsed && Array.isArray(parsed.snapshots)) {
          const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
          if (!netWorthConfigWithinLimits(parsed)) return false;
          if (hasOwn(parsed, "schemaVersion") && parsed.schemaVersion !== NETWORTH_SCHEMA_VERSION) {
            return false;
          }
          if (parsed.baseCurrency) parsed.baseCurrency = normalizeCurrencyCode(parsed.baseCurrency);
          if (Array.isArray(parsed.displayCurrencies)) {
            parsed.displayCurrencies = parsed.displayCurrencies.map(normalizeCurrencyCode);
          }
          const snapshotDates = new Set();
          for (const s of parsed.snapshots) {
            if (!isRecord(s)) return false;
            if (s.accounts !== undefined && !Array.isArray(s.accounts)) return false;
            if (s.cashflows !== undefined && !Array.isArray(s.cashflows)) return false;
            const parsedDate = parseSnapshotDateUTC(s);
            if (!parsedDate) return false;
            s.date = isoFromDateUTC(parsedDate);
            s.label = labelFromISODate(s.date);
            if (snapshotDates.has(s.date)) return false;
            snapshotDates.add(s.date);
            delete s.geography;
            if (!Array.isArray(s.cashflows)) s.cashflows = [];
            if (s.cashflows.some((cashflow) => !isRecord(cashflow))) return false;
            for (const cashflow of s.cashflows) {
              const normalizedCurrency = hasOwn(cashflow, "currency")
                ? normalizeCurrencyCode(cashflow.currency)
                : normalizeCurrencyCode(parsed.baseCurrency || "EUR");
              if (!isCanonicalCurrencyCode(normalizedCurrency)) return false;
              cashflow.currency = normalizedCurrency;
            }
            if (!Array.isArray(s.accounts)) s.accounts = [];
            for (const acct of s.accounts || []) {
              if (!isRecord(acct)) return false;
              if (acct.tags !== undefined && !Array.isArray(acct.tags)) return false;
              if (acct.assetClasses !== undefined && !Array.isArray(acct.assetClasses)) {
                return false;
              }
              if (!Array.isArray(acct.tags)) acct.tags = [];
              delete acct.region;
              const normalizedAccountCurrency = hasOwn(acct, "baseCurrency")
                ? normalizeCurrencyCode(acct.baseCurrency)
                : normalizeCurrencyCode(parsed.baseCurrency || "EUR");
              if (!isCanonicalCurrencyCode(normalizedAccountCurrency)) return false;
              acct.baseCurrency = normalizedAccountCurrency;
              if (acct.cashCurrency) acct.cashCurrency = normalizeCurrencyCode(acct.cashCurrency);
              for (const cls of acct.assetClasses || []) {
                if (!isRecord(cls)) return false;
                if (cls.holdings !== undefined && !Array.isArray(cls.holdings)) return false;
                for (const h of cls.holdings || []) {
                  if (!isRecord(h)) return false;
                  if (h.currency) h.currency = normalizeCurrencyCode(h.currency);
                }
              }
            }
          }
          if (!validateNetWorthPersistedConfig(parsed)) return false;
          migrateMissingIds(parsed);
          const knownSnapshotTombstones = copySafeRecord(
            draftRef.current?.snapshotTombstones,
            parsed.snapshotTombstones
          );
          const knownEntityTombstones = copySafeRecord(
            draftRef.current?._mergeMeta?.entityTombstones,
            parsed._mergeMeta?.entityTombstones
          );
          const deletedHoldingIds = collectDeletedHoldingIds(knownEntityTombstones, [
            draftRef.current?._mergeMeta?.holdingLocations,
            parsed._mergeMeta?.holdingLocations,
          ]);
          const hasEntityTombstone = (segments) =>
            hasRecordValue(knownEntityTombstones, entityIdentityPath(segments)) ||
            hasRecordValue(knownEntityTombstones, legacyEntityIdentityPath(segments));
          for (const snapshot of parsed.snapshots) {
            if (hasRecordValue(knownSnapshotTombstones, snapshot.id)) snapshot.id = uuid();
            const snapshotSegments = [["snapshot", String(snapshot.id)]];
            const rekeyedAccounts = new Map();
            for (const account of snapshot.accounts || []) {
              const accountSegments = entityChildSegments(snapshotSegments, "account", account.id);
              if (hasEntityTombstone(accountSegments)) {
                const priorId = account.id;
                account.id = uuid();
                rekeyedAccounts.set(priorId, account.id);
              }
              const finalAccountSegments = entityChildSegments(
                snapshotSegments,
                "account",
                account.id
              );
              const deletedAccountHoldingIds =
                deletedHoldingIds.get(JSON.stringify([String(snapshot.id), String(account.id)])) ||
                new Set();
              for (const assetClass of account.assetClasses || []) {
                const classSegments = entityChildSegments(
                  finalAccountSegments,
                  "assetClass",
                  assetClass.id
                );
                if (hasEntityTombstone(classSegments)) assetClass.id = uuid();
                const finalClassSegments = entityChildSegments(
                  finalAccountSegments,
                  "assetClass",
                  assetClass.id
                );
                for (const holding of assetClass.holdings || []) {
                  const deletedInAccount = deletedAccountHoldingIds.has(String(holding.id));
                  if (
                    deletedInAccount ||
                    hasEntityTombstone(
                      entityChildSegments(finalClassSegments, "holding", holding.id)
                    )
                  ) {
                    const priorId = holding.id;
                    holding.id = uuid();
                    if (deletedInAccount) {
                      markImportedHoldingIdentityDeleted(parsed, snapshot.id, account.id, priorId);
                    }
                  }
                }
              }
            }
            for (const cashflow of snapshot.cashflows || []) {
              if (
                hasEntityTombstone(entityChildSegments(snapshotSegments, "cashflow", cashflow.id))
              ) {
                cashflow.id = uuid();
              }
              if (rekeyedAccounts.has(cashflow.accountId)) {
                cashflow.accountId = rekeyedAccounts.get(cashflow.accountId);
              }
            }
          }
          parsed = migrateNetWorthConfig(parsed);
          if (!netWorthConfigWithinLimits(parsed)) return false;
          parsed.snapshotTombstones = parsed.snapshotTombstones || {};
          for (const s of parsed.snapshots || []) {
            if (s.id && hasRecordValue(parsed.snapshotTombstones, s.id)) {
              deleteRecordValue(parsed.snapshotTombstones, s.id);
            }
          }
          const entityTombstones = parsed._mergeMeta?.entityTombstones;
          if (entityTombstones) {
            const clearEntityTombstone = (segments) => {
              deleteRecordValue(entityTombstones, entityIdentityPath(segments));
              deleteRecordValue(entityTombstones, legacyEntityIdentityPath(segments));
            };
            for (const snapshot of parsed.snapshots || []) {
              const snapshotSegments = [["snapshot", String(snapshot.id)]];
              for (const cashflow of snapshot.cashflows || []) {
                clearEntityTombstone(
                  entityChildSegments(snapshotSegments, "cashflow", cashflow.id)
                );
              }
              for (const account of snapshot.accounts || []) {
                const accountSegments = entityChildSegments(
                  snapshotSegments,
                  "account",
                  account.id
                );
                clearEntityTombstone(accountSegments);
                for (const assetClass of account.assetClasses || []) {
                  const classSegments = entityChildSegments(
                    accountSegments,
                    "assetClass",
                    assetClass.id
                  );
                  clearEntityTombstone(classSegments);
                  for (const holding of assetClass.holdings || []) {
                    clearEntityTombstone(entityChildSegments(classSegments, "holding", holding.id));
                  }
                }
              }
            }
          }
          if (!validateNetWorthWriteConfig(parsed)) return false;
          advanceReplacementRevision();
          const nextDraft = JSON.parse(JSON.stringify(parsed));
          replaceDraft(nextDraft);
          skipResetRef.current = true;
          setPersisted(parsed);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    [advanceReplacementRevision, setPersisted, draftRef, replaceDraft]
  );

  const sortedSnapshots = useMemo(() => {
    const copy = [...cfg.snapshots];
    sortSnapshots(copy);
    return copy;
  }, [cfg.snapshots]);

  const latestSnapshot = useMemo(() => {
    return sortedSnapshots.length > 0 ? sortedSnapshots[sortedSnapshots.length - 1] : null;
  }, [sortedSnapshots]);

  const previousSnapshot = useMemo(() => {
    return sortedSnapshots.length > 1 ? sortedSnapshots[sortedSnapshots.length - 2] : null;
  }, [sortedSnapshots]);

  const variations = useMemo(() => {
    const result = [];
    for (let i = 1; i < sortedSnapshots.length; i++) {
      const prev = sortedSnapshots[i - 1];
      const curr = sortedSnapshots[i];
      const variation = { date: curr.date, label: curr.label };
      const currencies = cfg.displayCurrencies || [];
      const deltas = {};
      const pctChanges = {};
      for (const cur of currencies) {
        const prevVal = snapshotCurrencyTotal(prev, cur);
        const currVal = snapshotCurrencyTotal(curr, cur);
        deltas[cur] =
          prevVal === null || currVal === null ? null : finiteSubtract(currVal, prevVal);
        pctChanges[cur] = netWorthPercentChange(currVal, prevVal);
      }
      variation.deltas = deltas;
      variation.pctChanges = pctChanges;
      result.push(variation);
    }
    return result;
  }, [sortedSnapshots, cfg.displayCurrencies]);

  const annualSummaries = useMemo(() => {
    if (sortedSnapshots.length < 2) return {};
    const currencies = cfg.displayCurrencies || [];

    const byYear = {};
    for (const snap of sortedSnapshots) {
      const d = parseDDMMYYYY(snap.label);
      if (!d) continue;
      const year = d.getUTCFullYear().toString();
      if (!byYear[year]) byYear[year] = [];
      byYear[year].push(snap);
    }

    const years = Object.keys(byYear).sort();
    const result = {};

    for (let i = 0; i < years.length; i++) {
      const year = years[i];
      const snapsInYear = byYear[year];
      const lastOfYear = snapsInYear[snapsInYear.length - 1];

      let prevLast = null;
      if (i > 0) {
        const prevYear = years[i - 1];
        const prevSnaps = byYear[prevYear];
        prevLast = prevSnaps[prevSnaps.length - 1];
      }

      if (!prevLast) continue;

      const variation = {};
      const pctChange = {};
      for (const cur of currencies) {
        const currVal = snapshotCurrencyTotal(lastOfYear, cur);
        const prevVal = snapshotCurrencyTotal(prevLast, cur);
        variation[cur] =
          prevVal === null || currVal === null ? null : finiteSubtract(currVal, prevVal);
        pctChange[cur] = netWorthPercentChange(currVal, prevVal);
      }
      result[year] = { variation, pctChange };
    }

    return result;
  }, [sortedSnapshots, cfg.displayCurrencies]);

  const ytdChange = useMemo(() => {
    if (!latestSnapshot) return null;
    const currentYear = localCivilToday().year;
    const yearOf = (snap) => {
      const d = parseDDMMYYYY(snap.label);
      return d ? String(d.getUTCFullYear()) : snap.date?.slice(0, 4);
    };
    if (yearOf(latestSnapshot) !== currentYear) return null;
    const baselineCandidates = sortedSnapshots.filter((snapshot) => yearOf(snapshot) < currentYear);
    const baseline = baselineCandidates[baselineCandidates.length - 1];
    if (!baseline) return null;
    const result = {};
    for (const cur of cfg.displayCurrencies || []) {
      const baseVal = snapshotCurrencyTotal(baseline, cur);
      const currVal = snapshotCurrencyTotal(latestSnapshot, cur);
      result[cur] = {
        delta: baseVal === null || currVal === null ? null : finiteSubtract(currVal, baseVal),
        pct: netWorthPercentChange(currVal, baseVal),
      };
    }
    return result;
  }, [sortedSnapshots, latestSnapshot, cfg.displayCurrencies]);

  const momChange = useMemo(() => {
    if (!latestSnapshot || !previousSnapshot) return null;
    const result = {};
    const periodDays = snapshotDayGap(previousSnapshot, latestSnapshot);
    for (const cur of cfg.displayCurrencies || []) {
      const prevVal = snapshotCurrencyTotal(previousSnapshot, cur);
      const currVal = snapshotCurrencyTotal(latestSnapshot, cur);
      result[cur] = {
        delta: prevVal === null || currVal === null ? null : finiteSubtract(currVal, prevVal),
        pct: netWorthPercentChange(currVal, prevVal),
        periodDays,
      };
    }
    return result;
  }, [latestSnapshot, previousSnapshot, cfg.displayCurrencies]);

  const allTimeGrowth = useMemo(() => {
    if (sortedSnapshots.length < 2) return null;
    const first = sortedSnapshots[0];
    const result = {};
    for (const cur of cfg.displayCurrencies || []) {
      const baseVal = snapshotCurrencyTotal(first, cur);
      const currVal = snapshotCurrencyTotal(latestSnapshot, cur);
      result[cur] = {
        delta: baseVal === null || currVal === null ? null : finiteSubtract(currVal, baseVal),
        pct: netWorthPercentChange(currVal, baseVal),
      };
    }
    return result;
  }, [sortedSnapshots, latestSnapshot, cfg.displayCurrencies]);

  const returnsAnalytics = useMemo(() => {
    if (sortedSnapshots.length < 2) return null;
    const baseCur = normalizeCurrencyCode(cfg.baseCurrency || "EUR");
    const unavailable = (reason, invalidCashflows = []) => ({
      perPeriod: [],
      twrCum: null,
      twrAnn: null,
      xirr: null,
      simpleAllTimeReturn: null,
      totalDeposits: 0,
      totalWithdrawals: 0,
      netContributions: 0,
      reason,
      excludedCashflows: invalidCashflows,
      excludedCashflowCount: invalidCashflows.length,
    });

    const snaps = [];
    const seenSnapshotDates = new Set();
    for (const s of sortedSnapshots) {
      const d = parseSnapshotDateUTC(s);
      if (!d) continue;
      const dateKey = isoFromDateUTC(d);
      if (seenSnapshotDates.has(dateKey)) return unavailable("duplicate_snapshot_date");
      seenSnapshotDates.add(dateKey);
      const totalEquity = s.totals?.[baseCur];
      if (typeof totalEquity !== "number" || !Number.isFinite(totalEquity)) {
        return unavailable("missing_snapshot_total");
      }
      snaps.push({ date: d, totalEquity });
    }
    if (snaps.length < 2) return null;

    const cashflows = [];
    const excludedCashflows = [];
    for (let snapshotIndex = 0; snapshotIndex < sortedSnapshots.length; snapshotIndex++) {
      const snap = sortedSnapshots[snapshotIndex];
      const periodOpen = snapshotIndex > 0 ? sortedSnapshots[snapshotIndex - 1].date : null;
      const periodClose = snap.date;
      for (const cf of snap.cashflows || []) {
        const cashflowDay = parseISODateUTC(cf?.date);
        const openDay = parseISODateUTC(periodOpen);
        const closeDay = parseISODateUTC(periodClose);
        const inPeriod =
          cashflowDay && openDay && closeDay && cashflowDay > openDay && cashflowDay <= closeDay;
        if (!Number.isFinite(cf?.amount) || !inPeriod) {
          excludedCashflows.push({ id: cf?.id || "", reason: "invalid_or_out_of_period" });
          continue;
        }
        let amount = cf.amount;
        const cfCur = normalizeCurrencyCode(cf.currency || baseCur);
        if (cfCur !== baseCur) {
          const rate = cf.fxRate;
          if (
            rate?.pair !== `${cfCur}/${baseCur}` ||
            rate?.targetCurrency !== baseCur ||
            rate?.requestedDate !== cf.date ||
            !quoteProvenanceIsCanonical(`${cfCur}/${baseCur}`, rate, cf.date) ||
            !Number.isFinite(Number(rate?.rate)) ||
            Number(rate.rate) <= 0
          ) {
            excludedCashflows.push({
              id: cf.id || "",
              pair: `${cfCur}/${baseCur}`,
              reason: "missing_transaction_date_fx",
            });
            continue;
          }
          amount = finiteMultiply(amount, Number(rate.rate));
          if (amount === null) return unavailable("numeric_overflow");
        }
        cashflows.push({ date: cashflowDay, amount });
      }
    }
    if (excludedCashflows.length > 0) return unavailable("invalid_cashflows", excludedCashflows);
    cashflows.sort((a, b) => a.date - b.date);

    return {
      ...computeReturnsTimeline({ snapshots: snaps, cashflows }),
      excludedCashflows,
      excludedCashflowCount: excludedCashflows.length,
    };
  }, [sortedSnapshots, cfg.baseCurrency]);

  return {
    cfg,
    persistenceIssue: persistence.persistenceIssue,
    saveConflictCount,
    saveValidationError,
    setCfg,
    upd,
    isDirty,
    dirtyMap,
    saveDraft,
    resetDraft,
    draftResetVersion,
    replacementRevision,
    sortedSnapshots,
    latestSnapshot,
    previousSnapshot,
    variations,
    annualSummaries,
    ytdChange,
    momChange,
    allTimeGrowth,
    returnsAnalytics,
    duplicateSnapshot,
    updateSnapshot,
    deleteSnapshot,
    addCashflow,
    updateCashflow,
    removeCashflow,
    moveCashflowToPeriod,
    addAccount,
    updateAccount,
    removeAccount,
    removeGroup,
    removeCategory,
    reorderAccounts,
    moveAccount,
    moveCategory,
    updateAccountTags,
    renameGroup,
    renameCategory,
    updateGroupTags,
    updateCategoryTags,
    setAccounts,
    updateGroupTagWeight,
    removeAvailableTag,
    addAvailableAssetClass,
    renameAvailableAssetClass,
    removeAvailableAssetClass,
    mergeAvailableAssetClasses,
    updateAccountAssetClass,
    updateCategoryAssetClass,
    addAssetClass,
    updateAssetClass,
    alignAssetClassTargetToHoldings,
    removeAssetClass,
    addHolding,
    updateHolding,
    removeHolding,
    moveHolding,
    reorderAssetClass,
    applyIbkrImport,
    ibkrApplyOutcome,
    updateAccountCash,
    refreshFxRates,
    refreshAllFxRates,
    fxLoading: fxRefreshProgress !== null || creationFxRequests.length > 0,
    fxRefreshProgress,
    recomputeTotals,
    exportJSON,
    importJSON,
    reloadSavedConfigs,
  };
}
