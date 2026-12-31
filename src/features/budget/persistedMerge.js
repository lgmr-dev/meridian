import { isoTimestampMicroseconds } from "../../utils/isoTimestamp";
import { getRecordValue, hasRecordValue, setRecordValue } from "../../utils/safeRecord";
import {
  budgetCausalTimestamp,
  budgetIncomingWins,
  budgetYearSemanticLatestTs,
  compareBudgetConfigReplacements,
  compareBudgetYearIncarnations,
  isValidBudgetTimestamp,
  mergeBudgetAvailableTagState,
  mergeBudgetSchemaTrees,
  mergeBudgetStaticValues,
  reconcileBudgetFinancialIdentities,
  reconcileBudgetStructureTagIdentities,
  reconcileBudgetTransactionLocations,
  validateBudgetConfig,
} from "./schema";
import { retainBudgetImportSource, retainTransactionMoves } from "./importAdjustments";
import { isBudgetConfigKey } from "./datasetIdentity";
import {
  inheritBudgetDeletionBarriers,
  isolateBudgetDeletionTransactions,
  mergeBudgetDeletionEvents,
  observeBudgetDeletionRelations,
} from "./deletion";
import { mergeBudgetCatalogYearMetadata } from "./catalog";
import { budgetDeletionCausalityIssues } from "./deletionCausality";
import { mergeBudgetLibrary } from "./library";
import { mergeBudgetFxRatesByDate } from "./fxRates";
import { mergeImportRules } from "./importRules";
import {
  clone,
  deepMerge,
  isPlainObject,
  jsonEqual,
  pruneTombstones,
  stripConfigMeta,
} from "../../utils/persistedMerge";

const BUDGET_YEAR_META_KEY = "__year";

function budgetTimestampValue(value) {
  return isoTimestampMicroseconds(value);
}

function latestBudgetTimestamp(a, b) {
  return budgetTimestampValue(a) >= budgetTimestampValue(b) ? a : b;
}

function mergeBudgetTimestampMap(current = {}, incoming = {}) {
  const result = {};
  for (const key of new Set([...Object.keys(current || {}), ...Object.keys(incoming || {})])) {
    setRecordValue(
      result,
      key,
      latestBudgetTimestamp(getRecordValue(current, key), getRecordValue(incoming, key))
    );
  }
  return result;
}

function pruneBudgetTombstones(tombstones) {
  return pruneTombstones(tombstones, null);
}

function normalizeBudgetYearMeta(entry) {
  if (isPlainObject(entry)) {
    return {
      ...entry,
      months: { ...(entry.months || {}) },
    };
  }
  if (entry) return { [BUDGET_YEAR_META_KEY]: entry, months: {} };
  return { months: {} };
}

function budgetYearSchema(yearData) {
  if (!isPlainObject(yearData)) return yearData;
  const schema = { ...yearData };
  delete schema.months;
  return schema;
}

function budgetYearSchemaTs(meta, year) {
  return budgetTimestampValue(normalizeBudgetYearMeta(meta?.years?.[year])[BUDGET_YEAR_META_KEY]);
}

function budgetMonthTs(meta, year, month) {
  const yearMeta = normalizeBudgetYearMeta(meta?.years?.[year]);
  return (
    budgetTimestampValue(yearMeta.months?.[month]) ||
    budgetTimestampValue(yearMeta[BUDGET_YEAR_META_KEY])
  );
}

function mergeBudgetYearMetaMap(current = {}, incoming = {}, incarnationChoices = {}) {
  const result = {};
  for (const year of new Set([...Object.keys(current || {}), ...Object.keys(incoming || {})])) {
    const currentMeta = normalizeBudgetYearMeta(current?.[year]);
    const incomingMeta = normalizeBudgetYearMeta(incoming?.[year]);
    if (incarnationChoices[year] === "current") {
      result[year] = clone(currentMeta);
      continue;
    }
    if (incarnationChoices[year] === "incoming") {
      result[year] = clone(incomingMeta);
      continue;
    }
    const merged = {
      months: mergeBudgetTimestampMap(currentMeta.months, incomingMeta.months),
    };
    const schemaTs = latestBudgetTimestamp(
      currentMeta[BUDGET_YEAR_META_KEY],
      incomingMeta[BUDGET_YEAR_META_KEY]
    );
    if (schemaTs) merged[BUDGET_YEAR_META_KEY] = schemaTs;
    result[year] = merged;
  }
  return result;
}

function reconcileBudgetAppliedHashes(cfg) {
  const liveHashes = new Set();
  for (const yearData of Object.values(cfg?.years || {})) {
    if (!isPlainObject(yearData)) continue;
    for (const monthData of Object.values(yearData.months || {})) {
      for (const batch of monthData?.imports || []) {
        if (batch?.hash) liveHashes.add(batch.hash);
      }
    }
  }

  const result = [];
  const seen = new Set();
  for (const hash of cfg?.imports?.appliedHashes || []) {
    if (!hash || seen.has(hash) || !liveHashes.has(hash)) continue;
    seen.add(hash);
    result.push(hash);
  }
  return result;
}

function mergeImportBatchTombstones(current = {}, incoming = {}) {
  const result = { ...(current || {}) };
  for (const [id, ts] of Object.entries(incoming || {})) {
    setRecordValue(result, id, latestBudgetTimestamp(getRecordValue(result, id), ts));
  }
  return result;
}

function budgetTxTs(tx) {
  return budgetTimestampValue(
    tx?.updatedAt || tx?.updated_at || tx?.last_modified_at || tx?.created
  );
}

function budgetImportTs(batch) {
  return budgetTimestampValue(batch?.lastReviewedAt || batch?.importedAt);
}

function mergeBudgetItemsById(
  currentItems = [],
  incomingItems = [],
  currentMonthTs,
  incomingMonthTs,
  itemTs
) {
  const result = new Map();
  for (const item of currentItems || []) {
    if (item?.id) result.set(item.id, clone(item));
  }
  for (const item of incomingItems || []) {
    if (!item?.id) continue;
    const existing = result.get(item.id);
    if (!existing) {
      result.set(item.id, clone(item));
      continue;
    }
    const currentTs = itemTs(existing) || currentMonthTs;
    const incomingTs = itemTs(item) || incomingMonthTs;
    result.set(
      item.id,
      clone(budgetIncomingWins(existing, item, currentTs, incomingTs) ? item : existing)
    );
  }
  return [...result.values()];
}

function mergeBudgetTransactions(
  currentItems = [],
  incomingItems = [],
  currentMonthTs,
  incomingMonthTs,
  tombstones = {}
) {
  const candidates = new Map();
  for (const tx of currentItems || []) {
    if (!tx?.id) continue;
    candidates.set(tx.id, {
      tx: clone(tx),
      timestamp: budgetTxTs(tx),
    });
  }
  for (const tx of incomingItems || []) {
    if (!tx?.id) continue;
    const timestamp = budgetTxTs(tx);
    const existing = candidates.get(tx.id);
    if (
      !existing ||
      budgetIncomingWins(
        retainBudgetImportSource(existing.tx, tx),
        retainBudgetImportSource(tx, existing.tx),
        existing.timestamp,
        timestamp
      )
    ) {
      candidates.set(tx.id, { tx: clone(retainBudgetImportSource(tx, existing?.tx)), timestamp });
    } else {
      existing.tx = clone(retainBudgetImportSource(existing.tx, tx));
    }
  }

  const liveTombstones = { ...(tombstones || {}) };
  const transactions = [];
  for (const { tx, timestamp } of candidates.values()) {
    const tombstoneTs = budgetTimestampValue(getRecordValue(liveTombstones, tx.id));
    if (tombstoneTs && timestamp <= tombstoneTs) continue;
    if (tombstoneTs) delete liveTombstones[tx.id];
    transactions.push(tx);
  }
  return {
    transactions: retainTransactionMoves(transactions, currentItems, incomingItems),
    tombstones: liveTombstones,
  };
}

function budgetEntrySurvivesClear(entry, clearTs, field) {
  if (!clearTs) return true;
  return budgetTimestampValue(entry?.[field]) > clearTs;
}

function mergeBudgetManualEntries(
  currentMonth,
  incomingMonth,
  currentMonthTs,
  incomingMonthTs,
  clearedAt
) {
  const clearTs = budgetTimestampValue(clearedAt);
  const values = {};
  const meta = {};
  const identities = {};
  const keys = new Set([
    ...Object.keys(currentMonth.manualEntries || {}),
    ...Object.keys(incomingMonth.manualEntries || {}),
    ...Object.keys(currentMonth.manualEntryMeta || {}),
    ...Object.keys(incomingMonth.manualEntryMeta || {}),
  ]);
  for (const key of keys) {
    const currentMeta = getRecordValue(currentMonth.manualEntryMeta, key) || {};
    const incomingMeta = getRecordValue(incomingMonth.manualEntryMeta, key) || {};
    const currentHas = Object.prototype.hasOwnProperty.call(currentMonth.manualEntries || {}, key);
    const incomingHas = Object.prototype.hasOwnProperty.call(
      incomingMonth.manualEntries || {},
      key
    );
    const currentPresent =
      currentHas || Object.prototype.hasOwnProperty.call(currentMonth.manualEntryMeta || {}, key);
    const incomingPresent =
      incomingHas || Object.prototype.hasOwnProperty.call(incomingMonth.manualEntryMeta || {}, key);
    const currentTs = budgetTimestampValue(currentMeta.updatedAt || currentMeta.deletedAt);
    const incomingTs = budgetTimestampValue(incomingMeta.updatedAt || incomingMeta.deletedAt);
    const currentCandidate = {
      present: currentPresent,
      deleted: Boolean(currentMeta.deletedAt),
      hasValue: currentHas,
      value: getRecordValue(currentMonth.manualEntries, key),
      meta: currentMeta,
      itemId: getRecordValue(currentMonth.manualEntryItemIds, key) ?? null,
    };
    const incomingCandidate = {
      present: incomingPresent,
      deleted: Boolean(incomingMeta.deletedAt),
      hasValue: incomingHas,
      value: getRecordValue(incomingMonth.manualEntries, key),
      meta: incomingMeta,
      itemId: getRecordValue(incomingMonth.manualEntryItemIds, key) ?? null,
    };
    const useIncoming =
      !currentPresent ||
      (incomingPresent &&
        budgetIncomingWins(currentCandidate, incomingCandidate, currentTs, incomingTs));
    const chosenMeta = useIncoming ? incomingMeta : currentMeta;
    const chosenHas = useIncoming ? incomingHas : currentHas;
    const chosenValue = useIncoming
      ? getRecordValue(incomingMonth.manualEntries, key)
      : getRecordValue(currentMonth.manualEntries, key);
    const chosenTs = currentTs > incomingTs ? currentTs : incomingTs;
    if (Object.keys(chosenMeta).length > 0) setRecordValue(meta, key, clone(chosenMeta));
    const chosenIdentities = useIncoming
      ? incomingMonth.manualEntryItemIds
      : currentMonth.manualEntryItemIds;
    const otherIdentities = useIncoming
      ? currentMonth.manualEntryItemIds
      : incomingMonth.manualEntryItemIds;
    if (Object.prototype.hasOwnProperty.call(chosenIdentities || {}, key)) {
      setRecordValue(identities, key, getRecordValue(chosenIdentities, key));
    } else if (Object.prototype.hasOwnProperty.call(otherIdentities || {}, key)) {
      setRecordValue(identities, key, getRecordValue(otherIdentities, key));
    }
    if (clearTs && chosenTs <= clearTs) {
      if (!Object.prototype.hasOwnProperty.call(identities, key))
        setRecordValue(identities, key, null);
      setRecordValue(meta, key, { deletedAt: clearedAt });
      continue;
    }
    if (chosenMeta.deletedAt) continue;
    if (chosenHas) setRecordValue(values, key, chosenValue);
  }
  return { values, meta, identities };
}

function mergeBudgetMonth(currentMonth, incomingMonth, currentMonthTs, incomingMonthTs) {
  if (!currentMonth) return clone(incomingMonth);
  if (!incomingMonth) return clone(currentMonth);

  const base = budgetIncomingWins(currentMonth, incomingMonth, currentMonthTs, incomingMonthTs)
    ? incomingMonth
    : currentMonth;
  const merged = clone(base) || {};
  const tombstones = mergeImportBatchTombstones(
    currentMonth.importBatchTombstones,
    incomingMonth.importBatchTombstones
  );
  const transactionTombstones = mergeImportBatchTombstones(
    currentMonth.transactionTombstones,
    incomingMonth.transactionTombstones
  );
  const clearedAt = latestBudgetTimestamp(currentMonth.clearedAt, incomingMonth.clearedAt);
  const clearTs = budgetTimestampValue(clearedAt);
  const deletedBatchIds = new Set(Object.keys(tombstones || {}));
  const transactions = mergeBudgetTransactions(
    currentMonth.transactions,
    incomingMonth.transactions,
    currentMonthTs,
    incomingMonthTs,
    transactionTombstones
  );

  merged.importBatchTombstones = tombstones;
  merged.transactionTombstones = transactions.tombstones;
  if (clearedAt) merged.clearedAt = clearedAt;
  merged.imports = mergeBudgetItemsById(
    currentMonth.imports,
    incomingMonth.imports,
    currentMonthTs,
    incomingMonthTs,
    budgetImportTs
  )
    .filter((batch) => !getRecordValue(tombstones, batch.id))
    .filter((batch) => budgetEntrySurvivesClear(batch, clearTs, "importedAt"));
  merged.transactions = transactions.transactions
    .filter((tx) => !tx.importBatchId || !deletedBatchIds.has(tx.importBatchId))
    .filter((tx) => tx.movedFromPeriod || budgetEntrySurvivesClear(tx, clearTs, "created"));
  const manual = mergeBudgetManualEntries(
    currentMonth,
    incomingMonth,
    currentMonthTs,
    incomingMonthTs,
    clearedAt
  );
  merged.manualEntries = manual.values;
  merged.manualEntryMeta = manual.meta;
  merged.manualEntryItemIds = manual.identities;
  return merged;
}

export function hydratePersistedValue(key, defaults, raw) {
  const saved = stripConfigMeta(raw);
  const hydrated = deepMerge(defaults, saved);
  if (
    isBudgetConfigKey(key) &&
    isPlainObject(saved) &&
    !Object.prototype.hasOwnProperty.call(saved, "schemaVersion")
  ) {
    delete hydrated.schemaVersion;
  }
  return hydrated;
}

export function stampBudget(prevValue, nextValue) {
  if (!isPlainObject(nextValue)) return nextValue;

  const prev = isPlainObject(prevValue) ? prevValue : {};
  const next = clone(nextValue);
  const now = budgetCausalTimestamp([prev, next]);
  const meta = clone(prev._mergeMeta || {});
  meta.topLevel = meta.topLevel || {};
  meta.years = meta.years || {};

  const topLevelKeys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const field of topLevelKeys) {
    if (
      field === "years" ||
      field === "imports" ||
      field === "yearTombstones" ||
      field === "_mergeMeta" ||
      field === "_meta"
    ) {
      continue;
    }
    if (!jsonEqual(prev[field], next[field])) meta.topLevel[field] = now;
  }

  next.yearTombstones = pruneBudgetTombstones(next.yearTombstones || {});
  const prevYears = prev.years || {};
  const nextYears = next.years || {};
  for (const year of Object.keys(prevYears)) {
    if (!(year in nextYears)) next.yearTombstones[year] = now;
  }
  for (const year of new Set([...Object.keys(prevYears), ...Object.keys(nextYears)])) {
    const yearMeta = normalizeBudgetYearMeta(meta.years[year]);
    if (!jsonEqual(budgetYearSchema(prevYears[year]), budgetYearSchema(nextYears[year]))) {
      yearMeta[BUDGET_YEAR_META_KEY] = now;
    }
    const prevMonths = prevYears[year]?.months || {};
    const nextMonths = nextYears[year]?.months || {};
    for (const month of new Set([...Object.keys(prevMonths), ...Object.keys(nextMonths)])) {
      if (!jsonEqual(prevMonths[month], nextMonths[month])) {
        yearMeta.months[month] = now;
      }
    }
    if (yearMeta[BUDGET_YEAR_META_KEY] || Object.keys(yearMeta.months || {}).length > 0) {
      meta.years[year] = yearMeta;
    }
  }

  if (!isPlainObject(next.imports)) next.imports = { appliedHashes: [] };
  if (!Array.isArray(next.imports.appliedHashes)) next.imports.appliedHashes = [];
  next.imports.appliedHashes = reconcileBudgetAppliedHashes(next);
  next._mergeMeta = meta;
  return next;
}

function mergeBudgetTopLevel(current, incoming, currentMeta, incomingMeta, skip = []) {
  const merged = { ...current };
  const skipped = new Set(skip);
  for (const field of Object.keys(incoming || {})) {
    if (skipped.has(field)) continue;
    const currentTs = budgetTimestampValue(getRecordValue(currentMeta?.topLevel, field));
    const incomingTs = budgetTimestampValue(getRecordValue(incomingMeta?.topLevel, field));
    if (
      !hasRecordValue(current, field) ||
      budgetIncomingWins(current[field], incoming[field], currentTs, incomingTs)
    ) {
      setRecordValue(merged, field, clone(incoming[field]));
    }
  }
  return merged;
}

function mergeBudgetYear(currentYear, incomingYear, currentMeta, incomingMeta, year) {
  if (!currentYear) return clone(incomingYear);
  if (!incomingYear) return clone(currentYear);

  const incarnationOrder = compareBudgetYearIncarnations(currentYear, incomingYear);
  if (incarnationOrder > 0) return clone(currentYear);
  if (incarnationOrder < 0) return clone(incomingYear);

  const currentSchemaTs = budgetYearSchemaTs(currentMeta, year);
  const incomingSchemaTs = budgetYearSchemaTs(incomingMeta, year);
  const schemaSource = budgetIncomingWins(
    currentYear,
    incomingYear,
    currentSchemaTs,
    incomingSchemaTs
  )
    ? incomingYear
    : currentYear;
  const result = clone(budgetYearSchema(schemaSource)) || {};
  const schema = mergeBudgetSchemaTrees(
    currentYear,
    incomingYear,
    year,
    currentSchemaTs,
    incomingSchemaTs
  );
  result.groups = schema.groups;
  result.schemaTombstones = schema.schemaTombstones;
  if (schema.rowDeletionTombstones) result.rowDeletionTombstones = schema.rowDeletionTombstones;

  if (currentYear.type !== incomingYear.type) {
    isolateBudgetDeletionTransactions(result, currentYear, incomingYear);
    if (result.type === "dynamic") {
      result.months = clone(schemaSource.months || {});
    } else if (result.type === "static") {
      result.values = clone(schemaSource.values || {});
      result.staticValueMeta = clone(schemaSource.staticValueMeta || {});
      result.valueItemIds = clone(schemaSource.valueItemIds || {});
    }
    return result;
  }

  Object.assign(result, mergeBudgetCatalogYearMetadata(result, currentYear, incomingYear));
  if (currentYear.type !== "dynamic" || incomingYear.type !== "dynamic") {
    if (currentYear.type === "static" && incomingYear.type === "static") {
      Object.assign(result, mergeBudgetStaticValues(currentYear, incomingYear, result.groups));
    }
    return result;
  }
  result.months = {};

  const currentMonths = currentYear.months || {};
  const incomingMonths = incomingYear.months || {};
  for (const month of new Set([...Object.keys(currentMonths), ...Object.keys(incomingMonths)])) {
    const currentHas = Object.prototype.hasOwnProperty.call(currentMonths, month);
    const incomingHas = Object.prototype.hasOwnProperty.call(incomingMonths, month);
    const currentTs = budgetMonthTs(currentMeta, year, month);
    const incomingTs = budgetMonthTs(incomingMeta, year, month);
    if (currentHas && incomingHas) {
      result.months[month] = mergeBudgetMonth(
        currentMonths[month],
        incomingMonths[month],
        currentTs,
        incomingTs
      );
    } else if (incomingHas) {
      result.months[month] = clone(incomingMonths[month]);
    } else if (currentHas) {
      result.months[month] = clone(currentMonths[month]);
    }
  }

  return result;
}

export function mergeBudget(currentValue, incomingValue) {
  let current = isPlainObject(currentValue) ? currentValue : {};
  let incoming = isPlainObject(incomingValue) ? incomingValue : {};
  if (
    [current, incoming].some(
      (value) => budgetDeletionCausalityIssues(value, isValidBudgetTimestamp).length
    )
  )
    throw new TypeError("Budget deletion evidence is invalid");
  const replacementOrder = compareBudgetConfigReplacements(current, incoming);
  if (replacementOrder !== 0) return clone(replacementOrder > 0 ? current : incoming);
  const deletionEvents = mergeBudgetDeletionEvents(current.deletionEvents, incoming.deletionEvents);
  if (deletionEvents.length) {
    current = { ...current, deletionEvents };
    incoming = { ...incoming, deletionEvents };
  }
  const sharedLibrary = mergeBudgetLibrary(current.catalogLibrary, incoming.catalogLibrary);
  current = inheritBudgetDeletionBarriers(current, sharedLibrary);
  incoming = inheritBudgetDeletionBarriers(incoming, sharedLibrary);
  const currentMeta = current._mergeMeta || {};
  const incomingMeta = incoming._mergeMeta || {};
  const tombstones = pruneBudgetTombstones({
    ...(current.yearTombstones || {}),
    ...(incoming.yearTombstones || {}),
  });
  for (const [year, ts] of Object.entries(current.yearTombstones || {})) {
    tombstones[year] = latestBudgetTimestamp(tombstones[year], ts);
  }
  for (const [year, ts] of Object.entries(incoming.yearTombstones || {})) {
    tombstones[year] = latestBudgetTimestamp(tombstones[year], ts);
  }

  const merged = mergeBudgetTopLevel(current, incoming, currentMeta, incomingMeta, [
    "availableTagIds",
    "availableTags",
    "years",
    "yearTombstones",
    "imports",
    "importRules",
    "catalogLibrary",
    "deletionEvents",
    "_mergeMeta",
  ]);
  Object.assign(
    merged,
    mergeBudgetAvailableTagState(
      current,
      incoming,
      budgetTimestampValue(currentMeta.topLevel?.availableTags),
      budgetTimestampValue(incomingMeta.topLevel?.availableTags)
    )
  );

  const years = {};
  const incarnationChoices = {};
  for (const year of new Set([
    ...Object.keys(current.years || {}),
    ...Object.keys(incoming.years || {}),
  ])) {
    const currentTs = budgetYearSemanticLatestTs(current, year);
    const incomingTs = budgetYearSemanticLatestTs(incoming, year);
    const tombstoneTs = budgetTimestampValue(tombstones[year]);
    const latestYearTs = currentTs > incomingTs ? currentTs : incomingTs;
    if (tombstoneTs && tombstoneTs >= latestYearTs) continue;
    if (tombstoneTs) delete tombstones[year];
    if (current.years?.[year] && !incoming.years?.[year]) {
      incarnationChoices[year] = "current";
    } else if (!current.years?.[year] && incoming.years?.[year]) {
      incarnationChoices[year] = "incoming";
    } else if (current.years?.[year] && incoming.years?.[year]) {
      const incarnationOrder = compareBudgetYearIncarnations(
        current.years[year],
        incoming.years[year]
      );
      if (incarnationOrder > 0) incarnationChoices[year] = "current";
      if (incarnationOrder < 0) incarnationChoices[year] = "incoming";
    }
    years[year] = mergeBudgetYear(
      current.years?.[year],
      incoming.years?.[year],
      currentMeta,
      incomingMeta,
      year
    );
  }

  const appliedHashes = [
    ...((current.imports && current.imports.appliedHashes) || []),
    ...((incoming.imports && incoming.imports.appliedHashes) || []),
  ];
  merged.years = years;
  Object.assign(merged, observeBudgetDeletionRelations(merged, current, incoming));
  if (current.catalogLibrary !== undefined || incoming.catalogLibrary !== undefined) {
    merged.catalogLibrary = sharedLibrary;
  }
  merged.yearTombstones = tombstones;
  merged.fxRatesByDate = mergeBudgetFxRatesByDate(current.fxRatesByDate, incoming.fxRatesByDate);
  merged.importRules = mergeImportRules(current.importRules, incoming.importRules);
  merged.imports = { ...(current.imports || {}), ...(incoming.imports || {}) };
  merged.imports.appliedHashes = appliedHashes;
  Object.assign(
    merged,
    reconcileBudgetFinancialIdentities(
      reconcileBudgetTransactionLocations(merged, current, incoming)
    )
  );
  Object.assign(merged, reconcileBudgetStructureTagIdentities(merged));
  merged.imports.appliedHashes = reconcileBudgetAppliedHashes(merged);
  merged._mergeMeta = {
    topLevel: mergeBudgetTimestampMap(currentMeta.topLevel, incomingMeta.topLevel),
    years: mergeBudgetYearMetaMap(currentMeta.years, incomingMeta.years, incarnationChoices),
  };
  const exactInputsWereValid =
    current.schemaVersion === 2 &&
    incoming.schemaVersion === 2 &&
    validateBudgetConfig(current, { allowLegacy: false }).length === 0 &&
    validateBudgetConfig(incoming, { allowLegacy: false }).length === 0;
  if (exactInputsWereValid && validateBudgetConfig(merged, { allowLegacy: false }).length > 0) {
    throw new TypeError("Budget semantic merge produced invalid exact-v2 state");
  }
  return merged;
}

function budgetHasImplicitBaseAmounts(value) {
  for (const yearData of Object.values(value?.years || {})) {
    if (yearData?.type === "static") {
      if (
        Object.values(yearData.values || {}).some(
          (values) =>
            Array.isArray(values) &&
            values.some((amount) => Number.isFinite(amount) && amount !== 0)
        )
      ) {
        return true;
      }
      continue;
    }
    for (const monthData of Object.values(yearData?.months || {})) {
      if (
        Object.values(monthData?.manualEntries || {}).some(
          (amount) => Number.isFinite(amount) && amount !== 0
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

export function hasBudgetRemoteBaseCurrencyConflict(currentValue, incomingValue) {
  const currentBase = String(currentValue?.baseCurrency || "EUR").toUpperCase();
  const incomingBase = String(incomingValue?.baseCurrency || "EUR").toUpperCase();
  return (
    currentBase !== incomingBase &&
    (budgetHasImplicitBaseAmounts(currentValue) || budgetHasImplicitBaseAmounts(incomingValue))
  );
}
