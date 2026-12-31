import { isValidBudgetDate } from "../../utils/isoDate";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import usePersistedState from "../../hooks/usePersistedState";
import useLatestState from "../../hooks/useLatestState";
import { mergeBudget } from "./persistedMerge";
import { useConfigSync } from "../../hooks/useConfigSync.jsx";
import { fetchFxRate } from "../../utils/fetchFxRate";
import { isoTimestampMicroseconds } from "../../utils/isoTimestamp";
import { getRecordValue, setRecordValue } from "../../utils/safeRecord";
import {
  budgetFxRequestKey,
  collectBudgetFxIssues,
  collectMissingBudgetFxRates,
  makeBudgetFxRateEntry,
  mergeBudgetFxRatesByDate,
  nextBudgetFxMaturityAt,
  normalizeBudgetCurrency,
  resolveBudgetFxRate,
} from "./fxRates";
import { safeBudgetAdd, safeBudgetDivide, safeBudgetMultiply, safeBudgetSum } from "./arithmetic";
import {
  makeImportMonthKey,
  matchImportedTransactionsDetailed,
  transactionImportFingerprint,
} from "./importHash";
import { makeSuppressAutoTagRule, mergeImportRules, normalizeImportRules } from "./importRules";
import { retainImportSourceEvidence } from "./importSourceEvidence";
import {
  getBudgetFinancialItems,
  getBudgetCatalogChoices,
  makeBudgetCatalogCategory,
  makeBudgetCatalogGroup,
  setBudgetCatalogArchived,
  mergeBudgetCatalogYearMetadata,
  captureBudgetFinancialBaselines,
} from "./catalog";
import { assertBudgetDatasetKey, PREVIEW_BUDGET_KEY, sameBudgetDataset } from "./datasetIdentity";
import { rebindBudgetDeletionEvents, BudgetDeletionConflict } from "./deletionCausality";
import {
  inheritBudgetDeletionBarriers,
  observeBudgetDeletionRelations,
  mergeBudgetDeletionEvents,
  isolateBudgetDeletionTransactions,
} from "./deletion";
import {
  addBudgetLibraryPlacement,
  getBudgetLibraryView,
  getBudgetLibraryUsageSignature,
  getBudgetLibraryTagOptions,
  renameBudgetLibraryPlacement,
  reclassifyBudgetLibraryNode,
  mergeBudgetLibrary,
  setBudgetLibraryPlacementVisible,
  setBudgetLibraryDefinitionRetired,
  deleteBudgetLibraryPlacement,
  deleteBudgetLibraryDefinitionUses,
  deleteBudgetLibraryDefinition,
} from "./library";
import {
  applyBudgetTransactionReview,
  budgetImportSource,
  isValidBudgetTransactionReview,
  retainBudgetImportSource,
} from "./importAdjustments";
import {
  BUDGET_GROUP_TYPES,
  BUDGET_SCHEMA_VERSION,
  canonicalizeBudgetSavingsGroups,
  budgetCausalTimestamp,
  budgetLibraryMetadataIssues,
  budgetIncomingWins,
  budgetYearIncarnationIdentity,
  budgetYearSemanticLatestTs,
  compareBudgetYearIncarnations,
  compareBudgetConfigReplacements,
  mergeBudgetAvailableTagState,
  mergeBudgetSchemaTrees,
  mergeBudgetStaticValues,
  migrateBudgetStructureTagIdentities,
  migrateBudgetSchema,
  isBudgetItemNameReserved,
  isLexicallyValidBudgetTimestamp,
  reconcileBudgetFinancialIdentities,
  reconcileBudgetStructureTagIdentities,
  reconcileBudgetTransactionLocations,
  validateBudgetConfig,
} from "./schema";

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2, 10);
}

export const DEFAULT_BUDGET_CFG = {
  schemaVersion: BUDGET_SCHEMA_VERSION,
  baseCurrency: "EUR",
  fxRates: {},
  fxRatesByDate: {},
  decimals: 0,
  availableTags: [],
  availableTagIds: {},
  tagHealthWarnings: [],
  imports: { appliedHashes: [] },
  importRules: [],
  yearTombstones: {},
  years: {},
};

const DIVIDEND_TAG_MIGRATION = [
  ["Renda Passiva Alex", "Dividendos Alex"],
  ["Renda Passiva Sam", "Dividendos Sam"],
  ["Renda Passiva Conjunta", "Dividendos Joint"],
];

const CENT_TOLERANCE = 0.005;
const FX_FETCH_BATCH_SIZE = 25;

export function getAllItemNames(yearData) {
  if (!yearData?.groups) return [];
  const names = [];
  for (const g of yearData.groups) {
    for (const c of g.categories || []) {
      for (const item of c.items || []) {
        names.push(item.name);
      }
    }
  }
  return names;
}

export function getBudgetItemIdsByName(yearData) {
  const result = {};
  for (const group of yearData?.groups || []) {
    for (const category of group.categories || []) {
      for (const item of category.items || []) {
        if (item?.name && item?.id) setRecordValue(result, item.name, item.id);
      }
    }
  }
  return result;
}

function getBudgetTransactionPeriods(config, preferredYear, preferredMonth) {
  const preferredKey = `${preferredYear}-${preferredMonth}`;
  const periods = [];
  for (const [year, yearData] of Object.entries(config?.years || {})) {
    if (yearData?.type !== "dynamic") continue;
    for (const [month, monthData] of Object.entries(yearData.months || {})) {
      periods.push({
        key: `${year}-${month}`,
        year,
        month,
        tags: getAllItemNames(yearData),
        transactions: monthData?.transactions || [],
      });
    }
  }
  periods.sort((left, right) => {
    if (left.key === preferredKey) return -1;
    if (right.key === preferredKey) return 1;
    return left.key.localeCompare(right.key);
  });
  return periods;
}

export function getAllBudgetTransactions(config, preferredYear, preferredMonth) {
  const result = [];
  const periods = getBudgetTransactionPeriods(config, preferredYear, preferredMonth);
  for (const period of periods) result.push(...period.transactions);
  return result;
}

export function getBudgetImportCollisionCandidates(config, preferredYear, preferredMonth) {
  const result = [];
  const periods = getBudgetTransactionPeriods(config, preferredYear, preferredMonth);
  for (const period of periods) {
    const tagItemIds = getBudgetItemIdsByName(config?.years?.[String(period.year)]);
    for (const transaction of period.transactions) {
      result.push({
        ...transaction,
        __budgetPeriod: `${period.year}-${String(period.month).padStart(2, "0")}`,
        __budgetAvailableTags: period.tags,
        __budgetTagItemIds: tagItemIds,
      });
    }
  }
  return result;
}

export function getBudgetImportReviewCandidates(config, year, month, lang) {
  const choicesByYear = new Map();
  return getBudgetImportCollisionCandidates(config, year, month).map((transaction) => {
    const transactionYear = transaction.__budgetPeriod.split("-")[0];
    if (!choicesByYear.has(transactionYear)) {
      const options = getBudgetLibraryTagOptions(config, transactionYear, lang);
      choicesByYear.set(transactionYear, {
        __budgetAvailableTags: options
          .filter(({ archived }) => !archived)
          .map(({ value }) => value),
        __budgetTagDisplayNames: Object.fromEntries(
          options.map(({ value, label }) => [value, label])
        ),
      });
    }
    return { ...transaction, ...choicesByYear.get(transactionYear) };
  });
}

function findBudgetTransactionLocation(config, transactionId) {
  for (const [year, yearData] of Object.entries(config?.years || {})) {
    if (yearData?.type !== "dynamic") continue;
    for (const [month, monthData] of Object.entries(yearData.months || {})) {
      const transaction = (monthData?.transactions || []).find(
        (candidate) => candidate?.id === transactionId
      );
      if (transaction) return { year, month, yearData, monthData, transaction };
    }
  }
  return null;
}

function getBudgetItemByName(yearData, name) {
  for (const group of yearData?.groups || []) {
    for (const category of group.categories || []) {
      const item = (category.items || []).find((candidate) => candidate?.name === name);
      if (item) return item;
    }
  }
  return null;
}

function budgetIntentMatches(config, year, options = {}) {
  const yearData = config?.years?.[String(year)];
  if (!yearData) return false;
  if (
    options.expectedYearIncarnation &&
    budgetYearIncarnationIdentity(yearData) !== options.expectedYearIncarnation
  ) {
    return false;
  }
  if (options.expectedItemId) {
    const item = getBudgetItemByName(yearData, options.expectedItemName);
    if (item?.id !== options.expectedItemId) return false;
  }
  return true;
}

function getBudgetItemById(yearData, itemId) {
  if (!itemId) return null;
  for (const group of yearData?.groups || []) {
    for (const category of group.categories || []) {
      const item = (category.items || []).find((candidate) => candidate?.id === itemId);
      if (item) return item;
    }
  }
  return null;
}

function getBudgetGroupLocation(yearData, groupId) {
  const groupIndex = (yearData?.groups || []).findIndex((group) => group?.id === groupId);
  if (groupIndex < 0) return null;
  return { groupIndex, group: yearData.groups[groupIndex] };
}

function getBudgetCategoryLocation(yearData, categoryId) {
  for (let groupIndex = 0; groupIndex < (yearData?.groups || []).length; groupIndex += 1) {
    const group = yearData.groups[groupIndex];
    const categoryIndex = (group.categories || []).findIndex(
      (category) => category?.id === categoryId
    );
    if (categoryIndex >= 0) {
      return {
        groupIndex,
        categoryIndex,
        group,
        category: group.categories[categoryIndex],
      };
    }
  }
  return null;
}

function getBudgetItemLocation(yearData, itemId) {
  for (let groupIndex = 0; groupIndex < (yearData?.groups || []).length; groupIndex += 1) {
    const group = yearData.groups[groupIndex];
    for (
      let categoryIndex = 0;
      categoryIndex < (group.categories || []).length;
      categoryIndex += 1
    ) {
      const category = group.categories[categoryIndex];
      const itemIndex = (category.items || []).findIndex((item) => item?.id === itemId);
      if (itemIndex >= 0) {
        return {
          groupIndex,
          categoryIndex,
          itemIndex,
          group,
          category,
          item: category.items[itemIndex],
        };
      }
    }
  }
  return null;
}

export function isBudgetTransactionCategorized(yearData, transaction) {
  if (!transaction?.tag) return false;
  if (Object.prototype.hasOwnProperty.call(transaction, "tagItemId")) {
    return Boolean(getBudgetItemById(yearData, transaction.tagItemId));
  }
  return Boolean(getBudgetItemByName(yearData, transaction.tag));
}

export function hasImplicitBaseAmounts(cfg) {
  for (const yearData of Object.values(cfg?.years || {})) {
    if (yearData?.type === "static") {
      if (
        Object.values(yearData.values || {}).some(
          (values) =>
            Array.isArray(values) && values.some((value) => Number.isFinite(value) && value !== 0)
        )
      ) {
        return true;
      }
      continue;
    }
    for (const monthData of Object.values(yearData?.months || {})) {
      if (
        Object.values(monthData?.manualEntries || {}).some(
          (value) => Number.isFinite(value) && value !== 0
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

export function collectOrphanedImplicitBaseAmounts(yearData) {
  if (!yearData || typeof yearData !== "object") return [];
  const result = [];
  if (yearData.type === "static") {
    for (const [label, values] of Object.entries(yearData.values || {})) {
      if (
        !Array.isArray(values) ||
        !values.some((value) => Number.isFinite(value) && value !== 0)
      ) {
        continue;
      }
      const hasIdentity = Object.prototype.hasOwnProperty.call(yearData.valueItemIds || {}, label);
      const itemId = getRecordValue(yearData.valueItemIds, label) ?? null;
      const live = hasIdentity
        ? getBudgetItemById(yearData, itemId)
        : getBudgetItemByName(yearData, label);
      if (!live) result.push({ kind: "static", label, itemId });
    }
    return result.sort((left, right) => left.label.localeCompare(right.label));
  }
  for (const [month, monthData] of Object.entries(yearData.months || {})) {
    for (const [label, value] of Object.entries(monthData?.manualEntries || {})) {
      if (!Number.isFinite(value) || value === 0) continue;
      const hasIdentity = Object.prototype.hasOwnProperty.call(
        monthData?.manualEntryItemIds || {},
        label
      );
      const itemId = getRecordValue(monthData?.manualEntryItemIds, label) ?? null;
      const live = hasIdentity
        ? getBudgetItemById(yearData, itemId)
        : getBudgetItemByName(yearData, label);
      if (!live) result.push({ kind: "manual", label, itemId, month: Number(month) });
    }
  }
  return result.sort(
    (left, right) => left.month - right.month || left.label.localeCompare(right.label)
  );
}

export function hasBudgetBaseCurrencyMergeConflict(left, right) {
  const leftBase = normalizeBudgetCurrency(left?.baseCurrency, "EUR");
  const rightBase = normalizeBudgetCurrency(right?.baseCurrency, "EUR");
  return leftBase !== rightBase && (hasImplicitBaseAmounts(left) || hasImplicitBaseAmounts(right));
}

export function computeMonthTransactionValues(
  monthData,
  fxRates,
  baseCurrency = "EUR",
  fxRatesByDate = {},
  yearData = null,
  valuationTime = Date.now()
) {
  const values = {};
  if (!monthData) return values;
  const base = normalizeBudgetCurrency(baseCurrency, "EUR");

  for (const tx of monthData.transactions || []) {
    if (!tx.tag) continue;
    const hasIdentity = Object.prototype.hasOwnProperty.call(tx, "tagItemId");
    const item = hasIdentity ? getBudgetItemById(yearData, tx.tagItemId) : null;
    if (yearData && hasIdentity && !item) continue;
    const targetName = item?.name || tx.tag;
    if (yearData && !hasIdentity && !getBudgetItemByName(yearData, targetName)) continue;
    let amt = tx.amount || 0;
    const currency = normalizeBudgetCurrency(tx.currency, base);
    if (currency !== base) {
      const fx = resolveBudgetFxRate(fxRates, fxRatesByDate, currency, base, tx.date, {
        requireDated: true,
        today: new Date(valuationTime).toISOString().slice(0, 10),
      });
      if (!fx?.rate) continue;
      amt = safeBudgetMultiply(amt, fx.rate);
    }
    setRecordValue(
      values,
      targetName,
      safeBudgetAdd(
        Object.prototype.hasOwnProperty.call(values, targetName)
          ? getRecordValue(values, targetName)
          : 0,
        amt
      )
    );
  }

  return values;
}

export function computeMonthValues(
  monthData,
  fxRates,
  baseCurrency = "EUR",
  fxRatesByDate = {},
  yearData = null,
  valuationTime = Date.now()
) {
  const values = computeMonthTransactionValues(
    monthData,
    fxRates,
    baseCurrency,
    fxRatesByDate,
    yearData,
    valuationTime
  );
  if (!monthData) return values;

  for (const [name, amt] of Object.entries(monthData.manualEntries || {})) {
    const identities = monthData.manualEntryItemIds || {};
    const hasIdentity = Object.prototype.hasOwnProperty.call(identities, name);
    const item = hasIdentity ? getBudgetItemById(yearData, getRecordValue(identities, name)) : null;
    if (yearData && hasIdentity && !item) continue;
    const targetName = item?.name || name;
    if (yearData && !hasIdentity && !getBudgetItemByName(yearData, targetName)) continue;
    setRecordValue(
      values,
      targetName,
      safeBudgetAdd(
        Object.prototype.hasOwnProperty.call(values, targetName)
          ? getRecordValue(values, targetName)
          : 0,
        amt || 0
      )
    );
  }

  return values;
}

export function getItemMonthValues(
  yearData,
  itemReference,
  fxRates,
  baseCurrency = "EUR",
  fxRatesByDate = {},
  valuationTime = Date.now()
) {
  if (!yearData) return new Array(12).fill(0);
  const itemName = typeof itemReference === "object" ? itemReference?.name : itemReference;
  const itemId = typeof itemReference === "object" ? itemReference?.id : null;

  if (yearData.type === "static") {
    const identities = yearData.valueItemIds || {};
    if (itemId) {
      const label = Object.keys(yearData.values || {}).find(
        (candidate) => identities[candidate] === itemId
      );
      return (label && getRecordValue(yearData.values, label)) || new Array(12).fill(0);
    }
    if (
      Object.prototype.hasOwnProperty.call(identities, itemName) &&
      getRecordValue(identities, itemName) !== getBudgetItemByName(yearData, itemName)?.id
    ) {
      return new Array(12).fill(0);
    }
    return getRecordValue(yearData.values, itemName) || new Array(12).fill(0);
  }

  const vals = [];
  for (let m = 1; m <= 12; m++) {
    const monthData = yearData.months?.[String(m)];
    const computed = computeMonthValues(
      monthData,
      fxRates,
      baseCurrency,
      fxRatesByDate,
      yearData,
      valuationTime
    );
    vals.push(
      Object.prototype.hasOwnProperty.call(computed, itemName)
        ? getRecordValue(computed, itemName)
        : 0
    );
  }
  return vals;
}

export function computeStats(values) {
  if (values.some((value) => value == null || !Number.isFinite(value))) {
    return { median: null, average: null, total: null };
  }
  const populated = values.filter((v) => v !== 0 && v != null);
  if (populated.length === 0) return { median: 0, average: 0, total: 0 };

  const sorted = [...populated].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 !== 0
      ? sorted[mid]
      : safeBudgetDivide(safeBudgetAdd(sorted[mid - 1], sorted[mid]), 2);
  const total = safeBudgetSum(populated);
  const average = safeBudgetDivide(total, populated.length);

  return { median, average, total };
}

export function computeMonthlySavingsRateStats(totalIncome, totalExpenses) {
  const monthlyRates = [];
  for (let m = 0; m < 12; m++) {
    const income = totalIncome[m] || 0;
    if (!Number.isFinite(totalIncome[m]) || !Number.isFinite(totalExpenses[m])) {
      return { median: null, average: null, count: 0 };
    }
    if (income <= 0) continue;
    const saldo = safeBudgetAdd(income, totalExpenses[m]);
    const rate = safeBudgetDivide(saldo, income);
    if (rate === null) return { median: null, average: null, count: 0 };
    monthlyRates.push(rate);
  }
  if (monthlyRates.length === 0) return { median: null, average: null, count: 0 };

  const sorted = [...monthlyRates].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 !== 0
      ? sorted[mid]
      : safeBudgetDivide(safeBudgetAdd(sorted[mid - 1], sorted[mid]), 2);
  const average = safeBudgetDivide(safeBudgetSum(monthlyRates), monthlyRates.length);
  return { median, average, count: monthlyRates.length };
}

export function computeBudgetYearStats(
  yearData,
  fxRates,
  baseCurrency = "EUR",
  fxRatesByDate = {},
  selectedYear = null,
  asOfDate = new Date(),
  valuationTime = Date.now()
) {
  if (!yearData) return null;

  const totalIncome = new Array(12).fill(0);
  const totalExpenses = new Array(12).fill(0);
  const totalDiscretionary = new Array(12).fill(0);

  for (const { group: g, item } of getBudgetFinancialItems(yearData)) {
    const vals = getItemMonthValues(
      yearData,
      item,
      fxRates,
      baseCurrency,
      fxRatesByDate,
      valuationTime
    );
    for (let m = 0; m < 12; m++) {
      if (g.type === "income") {
        totalIncome[m] = safeBudgetAdd(totalIncome[m], vals[m]);
      } else if (g.type === "expense" || g.type === "discretionary" || g.type === "savings") {
        totalExpenses[m] = safeBudgetAdd(totalExpenses[m], vals[m]);
        if (g.type === "discretionary") {
          totalDiscretionary[m] = safeBudgetAdd(totalDiscretionary[m], vals[m]);
        }
      }
    }
  }

  const saldo = totalIncome.map((inc, i) => safeBudgetAdd(inc, totalExpenses[i]));
  const incomeStats = computeStats(totalIncome);
  const expenseStats = computeStats(
    totalExpenses.map((value) => (Number.isFinite(value) ? -value : null))
  );
  const discretionaryStats = computeStats(
    totalDiscretionary.map((value) => (Number.isFinite(value) ? -value : null))
  );
  const savingsRateStats = computeMonthlySavingsRateStats(totalIncome, totalExpenses);

  const currentYear = asOfDate.getFullYear();
  const yearNumber = Number(selectedYear);
  const periodKind =
    Number.isFinite(yearNumber) && yearNumber < currentYear
      ? "historical"
      : Number.isFinite(yearNumber) && yearNumber > currentYear
        ? "future"
        : "current";
  const reportingMonthCount = periodKind === "current" ? asOfDate.getMonth() + 1 : 12;
  const reportingIncome = totalIncome.slice(0, reportingMonthCount);
  const reportingExpenses = totalExpenses.slice(0, reportingMonthCount);

  const ytdIncome = safeBudgetSum(reportingIncome);
  const ytdExpenses = safeBudgetSum(reportingExpenses);
  const ytdSaldo = safeBudgetAdd(ytdIncome, ytdExpenses);
  const savingsRate = ytdIncome > 0 ? safeBudgetDivide(ytdSaldo, ytdIncome) : null;
  const annualIncome = safeBudgetSum(totalIncome);
  const annualExpenses = safeBudgetSum(totalExpenses);
  const annualSavingsRate =
    annualIncome > 0
      ? safeBudgetDivide(safeBudgetAdd(annualIncome, annualExpenses), annualIncome)
      : null;

  const populatedExpenseMonths = reportingExpenses.filter((v) => Number.isFinite(v) && v !== 0);
  const averageExpense = safeBudgetDivide(
    safeBudgetSum(populatedExpenseMonths),
    populatedExpenseMonths.length
  );
  const monthlyAvgExpenses = reportingExpenses.some((value) => !Number.isFinite(value))
    ? null
    : populatedExpenseMonths.length > 0
      ? Number.isFinite(averageExpense)
        ? averageExpense === 0
          ? 0
          : -averageExpense
        : null
      : 0;

  const nonDiscretionary = totalExpenses.map((expense, index) =>
    safeBudgetAdd(
      expense,
      Number.isFinite(totalDiscretionary[index]) ? -totalDiscretionary[index] : null
    )
  );
  const ndStats = computeStats(
    nonDiscretionary.map((value) => (Number.isFinite(value) ? Math.max(0, -value) : null))
  );
  const reserve =
    Number.isFinite(ndStats.median) && Number.isFinite(ndStats.average)
      ? Math.max(ndStats.median, ndStats.average)
      : null;

  let populatedMonths = 0;
  for (let m = 0; m < reportingMonthCount; m++) {
    if (totalIncome[m] !== 0 || totalExpenses[m] !== 0) {
      populatedMonths++;
    }
  }

  let projectedIncome = ytdIncome;
  let projectedExpenses = ytdExpenses;
  const projectionAvailable =
    periodKind === "current" && populatedMonths > 0 && populatedMonths < 12;
  if (projectionAvailable) {
    const scale = 12 / populatedMonths;
    projectedIncome = safeBudgetMultiply(ytdIncome, scale);
    projectedExpenses = safeBudgetMultiply(ytdExpenses, scale);
  }
  const projectedSaldo = safeBudgetAdd(projectedIncome, projectedExpenses);
  const projectedSavingsRate =
    projectedIncome > 0 ? safeBudgetDivide(projectedSaldo, projectedIncome) : null;

  return {
    totalIncome,
    totalExpenses,
    totalDiscretionary,
    saldo,
    incomeStats,
    expenseStats,
    discretionaryStats,
    savingsRateStats,
    ytdIncome,
    ytdExpenses,
    ytdSaldo,
    savingsRate,
    annualSavingsRate,
    monthlyAvgExpenses,
    reserve,
    populatedMonths,
    projectedIncome,
    projectedExpenses,
    projectedSaldo,
    projectedSavingsRate,
    projectionAvailable,
    periodKind,
    reportingMonthCount,
  };
}

function migrationWarningId(year, month, legacyTag, targetItem) {
  return `dividend-tag-mismatch:${year}:${month}:${legacyTag}->${targetItem}`;
}

function pushTagHealthWarning(next, warning) {
  if (!Array.isArray(next.tagHealthWarnings)) next.tagHealthWarnings = [];
  if (next.tagHealthWarnings.some((existing) => existing?.id === warning.id)) return;
  next.tagHealthWarnings.push(warning);
}

function normalizeLegacyTagWarningPeriods(value) {
  if (!Array.isArray(value?.tagHealthWarnings)) return value;
  for (const warning of value.tagHealthWarnings) {
    if (!warning || typeof warning !== "object") continue;
    if (typeof warning.year === "string" && /^\d{4}$/.test(warning.year)) {
      warning.year = Number(warning.year);
    }
    if (typeof warning.month === "string" && /^(?:[1-9]|1[0-2])$/.test(warning.month)) {
      warning.month = Number(warning.month);
    }
  }
  return value;
}

function nowIso(config) {
  return budgetCausalTimestamp(config);
}

export function makeAcquiredBudgetFxRateEntry(result, requestedDate, observed, nowMs = Date.now()) {
  const fetchedAt = new Date(nowMs).toISOString();
  const updatedAt = budgetCausalTimestamp(observed, nowMs);
  return makeBudgetFxRateEntry(result, fetchedAt, requestedDate, updatedAt);
}

function dividendMigrationClock(cfg) {
  return budgetCausalTimestamp(cfg, 0);
}

function ensureMonthShape(monthData) {
  if (!monthData || typeof monthData !== "object") {
    return {
      transactions: [],
      manualEntries: {},
      manualEntryItemIds: {},
      manualEntryMeta: {},
      imports: [],
      importBatchTombstones: {},
      transactionTombstones: {},
    };
  }
  if (!Array.isArray(monthData.transactions)) monthData.transactions = [];
  if (!monthData.manualEntries || typeof monthData.manualEntries !== "object") {
    monthData.manualEntries = {};
  }
  if (!monthData.manualEntryMeta || typeof monthData.manualEntryMeta !== "object") {
    monthData.manualEntryMeta = {};
  }
  if (!monthData.manualEntryItemIds || typeof monthData.manualEntryItemIds !== "object") {
    monthData.manualEntryItemIds = {};
  }
  if (!Array.isArray(monthData.imports)) monthData.imports = [];
  if (
    !monthData.importBatchTombstones ||
    typeof monthData.importBatchTombstones !== "object" ||
    Array.isArray(monthData.importBatchTombstones)
  ) {
    monthData.importBatchTombstones = {};
  }
  if (
    !monthData.transactionTombstones ||
    typeof monthData.transactionTombstones !== "object" ||
    Array.isArray(monthData.transactionTombstones)
  ) {
    monthData.transactionTombstones = {};
  }
  return monthData;
}

function ensureDynamicMonth(cfg, year, month) {
  const y = cfg.years?.[String(year)];
  if (!y || y.type !== "dynamic") return null;
  if (!y.months) y.months = {};
  if (!y.months[String(month)]) {
    y.months[String(month)] = { transactions: [], manualEntries: {} };
  }
  y.months[String(month)] = ensureMonthShape(y.months[String(month)]);
  return y.months[String(month)];
}

function ensureBudgetImportShapes(next) {
  if (!next || typeof next !== "object") return next;
  for (const yearData of Object.values(next.years || {})) {
    if (yearData?.type !== "dynamic") continue;
    if (!yearData.months || typeof yearData.months !== "object") yearData.months = {};
    for (const [month, monthData] of Object.entries(yearData.months || {})) {
      yearData.months[month] = ensureMonthShape(monthData);
    }
  }
  return next;
}

function prepareTransactionForWrite(tx, now, patch = {}) {
  return retainImportSourceEvidence({
    ...tx,
    ...patch,
    id: tx.id || uuid(),
    created: tx.created || now,
    updatedAt: now,
  });
}

function uniquePush(list, value) {
  if (!value) return;
  if (!list.includes(value)) list.push(value);
}

function stampNodeOrder(nodes, now) {
  for (const [index, node] of (nodes || []).entries()) {
    if (node.order !== index) node.updatedAt = now;
    node.order = index;
  }
}

function staticSignForType(type) {
  return type === "income" ? 1 : -1;
}

function reinterpretStaticItems(yearData, items, targetType, now) {
  if (yearData?.type !== "static") return;
  const targetSign = staticSignForType(targetType);
  if (!yearData.staticValueMeta || typeof yearData.staticValueMeta !== "object") {
    yearData.staticValueMeta = {};
  }
  for (const item of items || []) {
    const name = item?.name;
    const values = name && getRecordValue(yearData.values, name);
    if (!Array.isArray(values)) continue;
    if (!Array.isArray(getRecordValue(yearData.staticValueMeta, name))) {
      setRecordValue(yearData.staticValueMeta, name, new Array(12).fill(null));
    }
    for (let month = 0; month < 12; month++) {
      const value = values[month];
      if (!Number.isFinite(value)) continue;
      const normalized = value === 0 ? 0 : Math.abs(value) * targetSign;
      if (Object.is(normalized, value)) continue;
      values[month] = normalized;
      getRecordValue(yearData.staticValueMeta, name)[month] = now;
    }
  }
}

function groupItems(group) {
  return (group?.categories || []).flatMap((category) => category?.items || []);
}

function assignStructureNodeTags(config, node, tags, now) {
  migrateBudgetStructureTagIdentities(config);
  const liveTags = new Set(config.availableTags || []);
  const normalizedTags = [...new Set((tags || []).filter((tag) => liveTags.has(tag)))];
  node.tags = normalizedTags;
  node.tagRefs = Object.fromEntries(
    normalizedTags.map((tag) => [tag, getRecordValue(config.availableTagIds, tag)])
  );
  node.updatedAt = now;
}

function yearHasItemName(yearData, name, exceptId = null) {
  const target = String(name || "").trim();
  if (!target) return false;
  return (yearData?.groups || []).some((group) =>
    (group.categories || []).some((category) =>
      (category.items || []).some((item) => item.id !== exceptId && item.name === target)
    )
  );
}

export function reconcileBudgetAppliedHashes(cfg) {
  const liveHashes = new Set();
  for (const yearData of Object.values(cfg?.years || {})) {
    if (!yearData || typeof yearData !== "object") continue;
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

function reconcileBudgetConfigAppliedHashes(cfg) {
  if (!cfg || typeof cfg !== "object") return cfg;
  if (!cfg.imports || typeof cfg.imports !== "object" || Array.isArray(cfg.imports)) {
    cfg.imports = { appliedHashes: [] };
  }
  if (!Array.isArray(cfg.imports.appliedHashes)) cfg.imports.appliedHashes = [];
  cfg.imports.appliedHashes = reconcileBudgetAppliedHashes(cfg);
  return cfg;
}

export function applyBudgetMountMigration(prev) {
  const legacySchema = prev?.schemaVersion !== BUDGET_SCHEMA_VERSION;
  let next = JSON.parse(JSON.stringify(prev || DEFAULT_BUDGET_CFG));
  if (!Array.isArray(next.tagHealthWarnings)) next.tagHealthWarnings = [];
  normalizeLegacyTagWarningPeriods(next);
  if (!next.fxRatesByDate || typeof next.fxRatesByDate !== "object") next.fxRatesByDate = {};
  next.importRules = normalizeImportRules(next.importRules);
  ensureBudgetImportShapes(next);
  next = reconcileBudgetFinancialIdentities(
    migrateBudgetSchema(reconcileBudgetConfigAppliedHashes(next))
  );

  for (const [year, yearData] of Object.entries(next.years || {})) {
    if (yearData?.type !== "dynamic") continue;
    for (const [month, monthData] of Object.entries(yearData.months || {})) {
      const transactions = monthData?.transactions || [];
      if (transactions.length === 0) continue;

      for (const [legacyTag, targetItem] of DIVIDEND_TAG_MIGRATION) {
        const candidates = transactions.filter((tx) => tx?.tag === legacyTag);
        if (candidates.length === 0) continue;
        const target = getBudgetItemByName(yearData, targetItem);
        const warningId = migrationWarningId(year, month, legacyTag, targetItem);
        next.tagHealthWarnings = next.tagHealthWarnings.filter(
          (warning) => warning?.id !== warningId
        );
        if (!target?.id) {
          pushTagHealthWarning(next, {
            id: warningId,
            code: "dividend-tag-migration-target-missing",
            year: Number(year),
            month: Number(month),
            legacyTag,
            targetItem,
            message:
              `${legacyTag} could not be safely retagged because the live ${targetItem} ` +
              "Budget item is unavailable. The transaction was kept unchanged.",
          });
          continue;
        }
        const manualAmount = getRecordValue(monthData.manualEntries, targetItem);
        let sumRetagged = 0;
        const rateEvidence = [];
        let unavailableCurrency = null;
        let arithmeticUnavailable = false;
        if (manualAmount !== undefined) {
          const baseCurrency = normalizeBudgetCurrency(next.baseCurrency, "EUR");
          for (const tx of candidates) {
            const currency = normalizeBudgetCurrency(tx.currency, baseCurrency);
            const fx = resolveBudgetFxRate(
              next.fxRates,
              next.fxRatesByDate,
              currency,
              baseCurrency,
              tx.date,
              { requireDated: true }
            );
            if (!Number.isFinite(Number(fx?.rate))) {
              unavailableCurrency = currency;
              break;
            }
            const converted = safeBudgetMultiply(Number(tx.amount), Number(fx.rate));
            const nextTotal = safeBudgetAdd(sumRetagged, converted);
            if (converted === null || nextTotal === null) {
              arithmeticUnavailable = true;
              break;
            }
            sumRetagged = nextTotal;
            if (currency !== baseCurrency) {
              rateEvidence.push(
                `${currency}/${baseCurrency} ${fx.rate} for ${tx.date}` +
                  (fx.date ? ` (observed ${fx.date})` : "")
              );
            }
          }
          if (unavailableCurrency) {
            pushTagHealthWarning(next, {
              id: warningId,
              code: "dividend-tag-migration-fx-unavailable",
              year: Number(year),
              month: Number(month),
              legacyTag,
              targetItem,
              currency: unavailableCurrency,
              manualAmount,
              message:
                `${legacyTag} could not be safely retagged to ${targetItem}: ` +
                `${unavailableCurrency}/${baseCurrency} dated FX is unavailable. ` +
                `The transaction and ${baseCurrency} manual value were kept unchanged.`,
            });
            continue;
          }
          if (arithmeticUnavailable) {
            pushTagHealthWarning(next, {
              id: warningId,
              code: "dividend-tag-migration-arithmetic-unavailable",
              year: Number(year),
              month: Number(month),
              legacyTag,
              targetItem,
              message:
                `${legacyTag} could not be safely retagged to ${targetItem}: ` +
                "the converted transaction total exceeds the supported numeric range. " +
                "The transaction and manual value were kept unchanged.",
            });
            continue;
          }
        }

        const migrationClock = dividendMigrationClock(next);
        for (const tx of candidates) {
          tx.tag = targetItem;
          tx.tagItemId = target.id;
          tx.updatedAt = migrationClock;
        }
        if (
          manualAmount !== undefined &&
          Math.abs((manualAmount || 0) - sumRetagged) < CENT_TOLERANCE
        ) {
          delete monthData.manualEntries[targetItem];
          setRecordValue(monthData.manualEntryItemIds, targetItem, target.id);
          setRecordValue(monthData.manualEntryMeta, targetItem, { deletedAt: migrationClock });
        } else if (manualAmount !== undefined) {
          pushTagHealthWarning(next, {
            id: warningId,
            code: "dividend-tag-migration-manual-mismatch",
            year: Number(year),
            month: Number(month),
            legacyTag,
            targetItem,
            transactionAmount: sumRetagged,
            manualAmount,
            message:
              `${legacyTag} was retagged to ${targetItem}, but its transaction total ` +
              `${next.baseCurrency} ${sumRetagged.toFixed(2)} did not match the manual entry ` +
              `${next.baseCurrency} ${Number(manualAmount || 0).toFixed(2)}. Both values were kept.` +
              (rateEvidence.length > 0 ? ` FX provenance: ${rateEvidence.join("; ")}.` : ""),
          });
        }
      }
    }
  }

  next = reconcileBudgetFinancialIdentities(reconcileBudgetConfigAppliedHashes(next));
  if (legacySchema) {
    const issues = validateBudgetConfig(next, { allowLegacy: false });
    if (issues.length > 0 && issues.every((entry) => entry.repairable)) {
      next.schemaVersion = 1;
    }
  }
  return next;
}

function assertBudgetDeletionInput(rawCandidate) {
  if (budgetLibraryMetadataIssues(rawCandidate).length)
    throw new TypeError("Budget persisted library or deletion metadata is invalid");
  const hasDeletionAuthority =
    Boolean(rawCandidate.deletionEvents?.length) ||
    (rawCandidate.catalogLibrary?.definitions || []).some((entry) => entry.deletedAt) ||
    Object.values(rawCandidate.years || {}).some((year) => year?.rowDeletionTombstones);
  if (hasDeletionAuthority && validateBudgetConfig(rawCandidate).some((issue) => !issue.repairable))
    throw new TypeError("Budget deletion metadata cannot conceal invalid financial input");
}

export function prepareBudgetPersistedBoundary(raw, hydrated) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("Budget persisted value must be an object");
  }
  const rawCandidate = normalizeLegacyTagWarningPeriods(JSON.parse(JSON.stringify(raw ?? null)));
  assertBudgetDeletionInput(rawCandidate);
  if (
    Object.prototype.hasOwnProperty.call(rawCandidate, "schemaVersion") &&
    rawCandidate.schemaVersion !== 1 &&
    rawCandidate.schemaVersion !== BUDGET_SCHEMA_VERSION
  ) {
    throw new TypeError("Budget persisted schema version is unsupported");
  }
  if (rawCandidate?.schemaVersion === BUDGET_SCHEMA_VERSION) {
    if (validateBudgetConfig(rawCandidate, { allowLegacy: false }).length > 0) {
      throw new TypeError("Budget persisted value failed exact validation");
    }
    return canonicalizeBudgetSavingsGroups(rawCandidate);
  }
  const migratedLegacy = applyBudgetMountMigration(
    normalizeLegacyTagWarningPeriods(JSON.parse(JSON.stringify(hydrated ?? DEFAULT_BUDGET_CFG)))
  );
  const migratedIssues = validateBudgetConfig(migratedLegacy, {
    allowLegacy: migratedLegacy.schemaVersion !== BUDGET_SCHEMA_VERSION,
  });
  if (migratedIssues.some((entry) => !entry.repairable)) {
    throw new TypeError("Budget legacy persisted value failed migration validation");
  }
  return migratedLegacy;
}

function importHashYear(hash) {
  const match = String(hash || "").match(/:(\d{4})-\d{2}$/);
  return match ? match[1] : null;
}

function pruneImportHashesForTombstones(appliedHashes = [], tombstones = {}) {
  const result = [];
  const seen = new Set();
  for (const hash of appliedHashes || []) {
    if (!hash || seen.has(hash)) continue;
    const year = importHashYear(hash);
    if (year && tombstones?.[year]) continue;
    seen.add(hash);
    result.push(hash);
  }
  return result;
}

function activeTombstones(tombstones = {}, years = {}) {
  const active = {};
  for (const [year, ts] of Object.entries(tombstones || {})) {
    if (!(year in (years || {}))) active[year] = ts;
  }
  return active;
}

export function stripBudgetMergeHousekeeping(state) {
  if (!state || typeof state !== "object") return state;
  const cloneState = JSON.parse(JSON.stringify(state));
  delete cloneState._mergeMeta;
  delete cloneState.replacementId;
  delete cloneState.replacementCreatedAt;
  delete cloneState.yearTombstones;
  if (cloneState.imports?.appliedHashes) {
    cloneState.imports.appliedHashes = [];
  }
  if (cloneState.fxRatesByDate) {
    cloneState.fxRatesByDate = {};
  }
  return cloneState;
}

function isBudgetDraftSemanticallyDirty(draftState, persistedState) {
  return (
    JSON.stringify(stripBudgetMergeHousekeeping(draftState)) !==
    JSON.stringify(stripBudgetMergeHousekeeping(persistedState))
  );
}

function clearCopiedTags(value) {
  if (Array.isArray(value)) {
    for (const entry of value) clearCopiedTags(entry);
    return value;
  }
  if (!value || typeof value !== "object") return value;
  delete value.tags;
  delete value.tagRefs;
  for (const entry of Object.values(value)) clearCopiedTags(entry);
  return value;
}

function normalizeBudgetConfig(data) {
  const source = data || {};
  const merged = { ...DEFAULT_BUDGET_CFG, ...source };
  merged.fxRatesByDate = mergeBudgetFxRatesByDate({}, source.fxRatesByDate || {});
  merged.imports = {
    ...DEFAULT_BUDGET_CFG.imports,
    ...(source.imports || {}),
  };
  merged.importRules = normalizeImportRules(source.importRules);
  merged.yearTombstones = { ...(source.yearTombstones || {}) };
  merged.tagHealthWarnings = Array.isArray(source.tagHealthWarnings)
    ? source.tagHealthWarnings
    : [];
  normalizeLegacyTagWarningPeriods(merged);
  merged.years = source.years || {};
  ensureBudgetImportShapes(merged);
  merged.imports.appliedHashes = pruneImportHashesForTombstones(
    merged.imports.appliedHashes || [],
    activeTombstones(merged.yearTombstones, merged.years)
  );
  return reconcileBudgetConfigAppliedHashes(merged);
}

function timestampMs(value) {
  return isLexicallyValidBudgetTimestamp(value) ? isoTimestampMicroseconds(value) : 0n;
}

function latestIso(a, b) {
  return timestampMs(a) >= timestampMs(b) ? a : b;
}

function normalizeDraftYearMeta(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return {
      ...(value.__year ? { __year: value.__year } : {}),
      months: { ...(value.months || {}) },
    };
  }
  return value ? { __year: value, months: {} } : { months: {} };
}

function mergeDraftYearMeta(localMeta, incomingMeta) {
  const local = normalizeDraftYearMeta(localMeta);
  const incoming = normalizeDraftYearMeta(incomingMeta);
  const merged = { months: mergeImportBatchTombstones(local.months, incoming.months) };
  const schemaClock = latestIso(local.__year, incoming.__year);
  if (schemaClock) merged.__year = schemaClock;
  return merged;
}

function mergeImportBatchTombstones(a = {}, b = {}) {
  const result = { ...(a || {}) };
  for (const [id, ts] of Object.entries(b || {})) {
    setRecordValue(result, id, latestIso(getRecordValue(result, id), ts));
  }
  return result;
}

function txWriteTs(tx) {
  return timestampMs(tx?.updatedAt || tx?.updated_at || tx?.last_modified_at || tx?.created);
}

function importWriteTs(batch) {
  return timestampMs(batch?.lastReviewedAt || batch?.importedAt);
}

function mergeByIdPreferLocal(localItems = [], incomingItems = [], writeTs) {
  const byId = new Map();
  for (const item of incomingItems || []) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of localItems || []) {
    if (!item?.id) continue;
    const existing = byId.get(item.id);
    if (!existing || budgetIncomingWins(existing, item, writeTs(existing), writeTs(item))) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()];
}

function mergeDraftTransactions(localItems = [], incomingItems = [], tombstones = {}) {
  const candidates = new Map();
  for (const tx of incomingItems || []) {
    if (tx?.id) candidates.set(tx.id, tx);
  }
  for (const tx of localItems || []) {
    if (!tx?.id) continue;
    const existing = candidates.get(tx.id);
    if (
      !existing ||
      budgetIncomingWins(
        retainBudgetImportSource(existing, tx),
        retainBudgetImportSource(tx, existing),
        txWriteTs(existing),
        txWriteTs(tx)
      )
    ) {
      candidates.set(tx.id, retainBudgetImportSource(tx, existing));
    } else {
      candidates.set(tx.id, retainBudgetImportSource(existing, tx));
    }
  }

  const liveTombstones = { ...(tombstones || {}) };
  const transactions = [];
  for (const tx of candidates.values()) {
    const tombstoneTs = timestampMs(getRecordValue(liveTombstones, tx.id));
    const transactionTs = txWriteTs(tx);
    if (tombstoneTs && transactionTs <= tombstoneTs) continue;
    if (tombstoneTs) delete liveTombstones[tx.id];
    transactions.push(tx);
  }
  return { transactions, tombstones: liveTombstones };
}

function keepAfterMonthClear(entry, clearTs, dateField = "created") {
  if (!clearTs) return true;
  return timestampMs(entry?.[dateField]) > clearTs;
}

function mergeManualEntries(localMonth = {}, incomingMonth = {}, clearAt = null) {
  const clearTs = timestampMs(clearAt);
  const values = {};
  const meta = {};
  const identities = {};
  const keys = new Set([
    ...Object.keys(localMonth.manualEntries || {}),
    ...Object.keys(incomingMonth.manualEntries || {}),
    ...Object.keys(localMonth.manualEntryMeta || {}),
    ...Object.keys(incomingMonth.manualEntryMeta || {}),
  ]);
  for (const key of keys) {
    const localMeta = getRecordValue(localMonth.manualEntryMeta, key) || {};
    const incomingMeta = getRecordValue(incomingMonth.manualEntryMeta, key) || {};
    const localTs = timestampMs(localMeta.updatedAt || localMeta.deletedAt);
    const incomingTs = timestampMs(incomingMeta.updatedAt || incomingMeta.deletedAt);
    const localCandidate = {
      present:
        Object.prototype.hasOwnProperty.call(localMonth.manualEntries || {}, key) ||
        Object.prototype.hasOwnProperty.call(localMonth.manualEntryMeta || {}, key),
      deleted: Boolean(localMeta.deletedAt),
      hasValue: Object.prototype.hasOwnProperty.call(localMonth.manualEntries || {}, key),
      value: getRecordValue(localMonth.manualEntries, key),
      meta: localMeta,
      itemId: getRecordValue(localMonth.manualEntryItemIds, key) ?? null,
    };
    const incomingCandidate = {
      present:
        Object.prototype.hasOwnProperty.call(incomingMonth.manualEntries || {}, key) ||
        Object.prototype.hasOwnProperty.call(incomingMonth.manualEntryMeta || {}, key),
      deleted: Boolean(incomingMeta.deletedAt),
      hasValue: Object.prototype.hasOwnProperty.call(incomingMonth.manualEntries || {}, key),
      value: getRecordValue(incomingMonth.manualEntries, key),
      meta: incomingMeta,
      itemId: getRecordValue(incomingMonth.manualEntryItemIds, key) ?? null,
    };
    const useLocal = !budgetIncomingWins(localCandidate, incomingCandidate, localTs, incomingTs);
    const chosenMeta = useLocal ? localMeta : incomingMeta;
    const chosenTs = localTs > incomingTs ? localTs : incomingTs;
    const chosenValues = useLocal ? localMonth.manualEntries : incomingMonth.manualEntries;
    if (Object.keys(chosenMeta).length > 0) setRecordValue(meta, key, chosenMeta);
    const chosenIdentities = useLocal
      ? localMonth.manualEntryItemIds
      : incomingMonth.manualEntryItemIds;
    const otherIdentities = useLocal
      ? incomingMonth.manualEntryItemIds
      : localMonth.manualEntryItemIds;
    if (Object.prototype.hasOwnProperty.call(chosenIdentities || {}, key)) {
      setRecordValue(identities, key, getRecordValue(chosenIdentities, key));
    } else if (Object.prototype.hasOwnProperty.call(otherIdentities || {}, key)) {
      setRecordValue(identities, key, getRecordValue(otherIdentities, key));
    }
    if (clearTs && chosenTs <= clearTs) {
      if (!Object.prototype.hasOwnProperty.call(identities, key))
        setRecordValue(identities, key, null);
      setRecordValue(meta, key, { deletedAt: clearAt });
      continue;
    }
    if (chosenMeta.deletedAt) continue;
    if (Object.prototype.hasOwnProperty.call(chosenValues || {}, key)) {
      setRecordValue(values, key, getRecordValue(chosenValues, key));
      continue;
    }
    const otherValues = useLocal ? incomingMonth.manualEntries : localMonth.manualEntries;
    if (chosenTs === 0n && Object.prototype.hasOwnProperty.call(otherValues || {}, key)) {
      setRecordValue(values, key, getRecordValue(otherValues, key));
    }
  }
  return { values, meta, identities };
}

function mergeBudgetMonthDraft(localMonth, incomingMonth) {
  const base = JSON.parse(JSON.stringify(incomingMonth || localMonth || {}));
  const result = { ...base, ...(localMonth || {}) };
  const tombstones = mergeImportBatchTombstones(
    incomingMonth?.importBatchTombstones,
    localMonth?.importBatchTombstones
  );
  const transactionTombstones = mergeImportBatchTombstones(
    incomingMonth?.transactionTombstones,
    localMonth?.transactionTombstones
  );
  const clearAt = latestIso(incomingMonth?.clearedAt, localMonth?.clearedAt);
  const clearTs = timestampMs(clearAt);
  result.importBatchTombstones = tombstones;
  const transactions = mergeDraftTransactions(
    localMonth?.transactions,
    incomingMonth?.transactions,
    transactionTombstones
  );
  result.transactionTombstones = transactions.tombstones;
  if (clearAt) result.clearedAt = clearAt;

  const imports = mergeByIdPreferLocal(localMonth?.imports, incomingMonth?.imports, importWriteTs)
    .filter((batch) => !getRecordValue(tombstones, batch.id))
    .filter((batch) => keepAfterMonthClear(batch, clearTs, "importedAt"));
  const deletedBatchIds = new Set(Object.keys(tombstones || {}));
  result.imports = imports;
  result.transactions = transactions.transactions
    .filter((tx) => !tx.importBatchId || !deletedBatchIds.has(tx.importBatchId))
    .filter((tx) => keepAfterMonthClear(tx, clearTs));
  const manual = mergeManualEntries(localMonth, incomingMonth, clearAt);
  result.manualEntries = manual.values;
  result.manualEntryMeta = manual.meta;
  result.manualEntryItemIds = manual.identities;
  return ensureMonthShape(result);
}

export function mergeBudgetDraftWithIncoming(localDraft, incoming) {
  assertBudgetDeletionInput(localDraft);
  assertBudgetDeletionInput(incoming);
  const replacementOrder = compareBudgetConfigReplacements(localDraft, incoming);
  if (replacementOrder !== 0)
    return JSON.parse(JSON.stringify(replacementOrder > 0 ? localDraft : incoming));
  const deletionEvents = mergeBudgetDeletionEvents(
    localDraft.deletionEvents,
    incoming.deletionEvents
  );
  if (deletionEvents.length) {
    localDraft = { ...localDraft, deletionEvents };
    incoming = { ...incoming, deletionEvents };
  }
  const library = mergeBudgetLibrary(localDraft.catalogLibrary, incoming.catalogLibrary);
  localDraft = inheritBudgetDeletionBarriers(localDraft, library);
  incoming = inheritBudgetDeletionBarriers(incoming, library);
  const result = JSON.parse(JSON.stringify(localDraft));
  if (library !== undefined) result.catalogLibrary = library;
  result._mergeMeta = result._mergeMeta || {};
  result._mergeMeta.topLevel = mergeImportBatchTombstones(
    localDraft?._mergeMeta?.topLevel,
    incoming?._mergeMeta?.topLevel
  );
  result.years = result.years || {};
  result.yearTombstones = mergeImportBatchTombstones(
    incoming.yearTombstones,
    result.yearTombstones
  );
  for (const [year, deletedAt] of Object.entries(result.yearTombstones || {})) {
    const tombstoneTs = timestampMs(deletedAt);
    const localTs = budgetYearSemanticLatestTs(localDraft, year);
    const incomingTs = budgetYearSemanticLatestTs(incoming, year);
    const latestYearTs = localTs > incomingTs ? localTs : incomingTs;
    if (tombstoneTs >= latestYearTs) {
      delete result.years[year];
    } else {
      delete result.yearTombstones[year];
    }
  }

  result.imports = {
    ...(result.imports || {}),
    appliedHashes: pruneImportHashesForTombstones(
      [
        ...((result.imports && result.imports.appliedHashes) || []),
        ...((incoming.imports && incoming.imports.appliedHashes) || []),
      ],
      result.yearTombstones
    ),
  };
  result.importRules = mergeImportRules(incoming.importRules, result.importRules);
  for (const [year, yearData] of Object.entries(incoming.years || {})) {
    if (result.yearTombstones?.[year]) continue;
    if (!result.years?.[year]) {
      result.years[year] = JSON.parse(JSON.stringify(yearData));
      result._mergeMeta = result._mergeMeta || {};
      result._mergeMeta.years = result._mergeMeta.years || {};
      if (incoming._mergeMeta?.years?.[year] !== undefined) {
        result._mergeMeta.years[year] = JSON.parse(JSON.stringify(incoming._mergeMeta.years[year]));
      } else {
        delete result._mergeMeta.years[year];
      }
      continue;
    }
    const incarnationOrder = compareBudgetYearIncarnations(result.years[year], yearData);
    if (incarnationOrder !== 0) {
      if (incarnationOrder < 0) {
        result.years[year] = JSON.parse(JSON.stringify(yearData));
        result._mergeMeta = result._mergeMeta || {};
        result._mergeMeta.years = result._mergeMeta.years || {};
        if (incoming._mergeMeta?.years?.[year] !== undefined) {
          result._mergeMeta.years[year] = JSON.parse(
            JSON.stringify(incoming._mergeMeta.years[year])
          );
        } else {
          delete result._mergeMeta.years[year];
        }
      }
      continue;
    }
    const localYear = JSON.parse(JSON.stringify(result.years[year]));
    const localYearMeta = result._mergeMeta?.years?.[year];
    const incomingYearMeta = incoming._mergeMeta?.years?.[year];
    const localSchemaTs = timestampMs(normalizeDraftYearMeta(localYearMeta).__year);
    const incomingSchemaTs = timestampMs(normalizeDraftYearMeta(incomingYearMeta).__year);
    const schema = mergeBudgetSchemaTrees(result.years[year], yearData, year);
    if (localYearMeta !== undefined || incomingYearMeta !== undefined) {
      result._mergeMeta = result._mergeMeta || {};
      result._mergeMeta.years = result._mergeMeta.years || {};
      result._mergeMeta.years[year] = mergeDraftYearMeta(localYearMeta, incomingYearMeta);
    }
    const localType = result.years[year]?.type;
    const incomingType = yearData?.type;
    if (localType !== incomingType) {
      const schemaSource = budgetIncomingWins(
        result.years[year],
        yearData,
        localSchemaTs,
        incomingSchemaTs
      )
        ? yearData
        : result.years[year];
      result.years[year] = JSON.parse(JSON.stringify(schemaSource));
      result.years[year].groups = schema.groups;
      result.years[year].schemaTombstones = schema.schemaTombstones;
      if (schema.rowDeletionTombstones)
        result.years[year].rowDeletionTombstones = schema.rowDeletionTombstones;
      isolateBudgetDeletionTransactions(result.years[year], localYear, yearData);
      continue;
    }
    result.years[year] = mergeBudgetCatalogYearMetadata(result.years[year], localYear, yearData);
    result.years[year].groups = schema.groups;
    result.years[year].schemaTombstones = schema.schemaTombstones;
    if (schema.rowDeletionTombstones)
      result.years[year].rowDeletionTombstones = schema.rowDeletionTombstones;
    if (result.years[year]?.type === "dynamic" && yearData?.type === "dynamic") {
      result.years[year].months = result.years[year].months || {};
      for (const month of new Set([
        ...Object.keys(yearData.months || {}),
        ...Object.keys(result.years[year].months || {}),
      ])) {
        result.years[year].months[month] = mergeBudgetMonthDraft(
          result.years[year].months?.[month],
          yearData.months?.[month]
        );
      }
    } else if (result.years[year]?.type === "static" && yearData?.type === "static") {
      Object.assign(
        result.years[year],
        mergeBudgetStaticValues(localYear, yearData, result.years[year].groups)
      );
    }
  }
  for (const key of ["baseCurrency", "fxRates", "decimals", "tagHealthWarnings"]) {
    const localClock = timestampMs(getRecordValue(localDraft?._mergeMeta?.topLevel, key));
    const incomingClock = timestampMs(getRecordValue(incoming?._mergeMeta?.topLevel, key));
    if (
      getRecordValue(incoming, key) !== undefined &&
      (getRecordValue(result, key) === undefined ||
        budgetIncomingWins(
          getRecordValue(result, key),
          getRecordValue(incoming, key),
          localClock,
          incomingClock
        ))
    ) {
      setRecordValue(result, key, JSON.parse(JSON.stringify(getRecordValue(incoming, key))));
    }
  }
  Object.assign(
    result,
    mergeBudgetAvailableTagState(
      localDraft,
      incoming,
      timestampMs(localDraft?._mergeMeta?.topLevel?.availableTags),
      timestampMs(incoming?._mergeMeta?.topLevel?.availableTags)
    )
  );
  result.fxRatesByDate = mergeBudgetFxRatesByDate(incoming.fxRatesByDate, result.fxRatesByDate);
  Object.assign(result, observeBudgetDeletionRelations(result, localDraft, incoming));
  return reconcileBudgetConfigAppliedHashes(
    reconcileBudgetStructureTagIdentities(
      reconcileBudgetFinancialIdentities(
        reconcileBudgetTransactionLocations(result, localDraft, incoming)
      )
    )
  );
}

function reconcileBudgetLocalSave(value, stored, queued) {
  let reconciled = value;
  for (const candidate of [stored, queued]) {
    if (candidate == null) continue;
    const prepared = prepareBudgetPersistedBoundary(candidate, candidate);
    if (hasBudgetBaseCurrencyMergeConflict(reconciled, prepared)) {
      const error = new TypeError("concurrent Budget currencies require explicit resolution");
      error.persistenceIssue = "conflict";
      throw error;
    }
    reconciled = mergeBudget(prepared, reconciled);
  }
  if (validateBudgetConfig(reconciled, { allowLegacy: false }).length > 0) {
    throw new TypeError("concurrent Budget save produced invalid financial state");
  }
  return reconciled;
}

function acceptBudgetPlacementRename(previous, next) {
  if (!next) return previous;
  const issues = validateBudgetConfig(next);
  if (issues.length === 0) return next;
  const priorIssues = validateBudgetConfig(previous);
  return issues.length < priorIssues.length &&
    issues.every(
      (issue) =>
        issue.repairable &&
        priorIssues.some(
          (prior) => prior.repairable && prior.code === issue.code && prior.path === issue.path
        )
    )
    ? next
    : previous;
}

export function useBudgetConfig(configKey, datasetId) {
  if (
    configKey !== PREVIEW_BUDGET_KEY ||
    typeof datasetId !== "string" ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(datasetId)
  ) {
    throw new TypeError("Budget requires the canonical dataset authority");
  }
  const { reloadSavedConfigs } = useConfigSync();
  const prepareRemoteValue = useCallback(
    (value, hydrated) => {
      const prepared = prepareBudgetPersistedBoundary(value, hydrated);
      assertBudgetDatasetKey(configKey, prepared);
      if (prepared?._budgetDataset?.id !== datasetId) {
        throw new TypeError("Budget dataset identity does not match this session");
      }
      return prepared;
    },
    [configKey, datasetId]
  );
  const [persisted, setPersisted, { persistenceIssue, replacementVersion }] = usePersistedState(
    configKey,
    DEFAULT_BUDGET_CFG,
    {
      prepareRemoteValue,
      reconcileLocalValue: reconcileBudgetLocalSave,
    }
  );

  const [draft, draftRef, replaceDraft] = useLatestState(() =>
    JSON.parse(JSON.stringify(persisted))
  );
  const setDraft = useCallback(
    (value) => {
      const previous = draftRef.current;
      const next = typeof value === "function" ? value(previous) : value;
      if (next === previous) return;
      const observed = observeBudgetDeletionRelations(next, previous);
      for (const [year, data] of Object.entries(next.years || {}))
        if (JSON.stringify(data) === JSON.stringify(previous.years?.[year]))
          observed.years[year] = data;
      replaceDraft(observed);
    },
    [replaceDraft, draftRef]
  );
  const skipResetRef = useRef(false);
  const persistedRef = useRef(persisted);
  const replacementVersionRef = useRef(replacementVersion);
  const mountedRef = useRef(false);
  const fxFetchInFlightRef = useRef(new Set());
  const [fxFetchFailures, setFxFetchFailures] = useState({});
  const [fxRetryNonce, setFxRetryNonce] = useState(0);
  const [fxMaturityClock, setFxMaturityClock] = useState(() => Date.now());
  const [saveBlocker, setSaveBlocker] = useState(null);

  useEffect(() => {
    setSaveBlocker(null);
  }, [draft]);

  const justSavedRef = useRef(false);

  useEffect(() => {
    const wasAuthoritativeReplacement = replacementVersionRef.current !== replacementVersion;
    replacementVersionRef.current = replacementVersion;
    const wasDirty = isBudgetDraftSemanticallyDirty(draftRef.current, persistedRef.current);
    persistedRef.current = JSON.parse(JSON.stringify(persisted));
    if (wasAuthoritativeReplacement) {
      skipResetRef.current = false;
      justSavedRef.current = false;
      const replaced = JSON.parse(JSON.stringify(persisted));
      replaceDraft(replaced);
      return;
    }
    if (skipResetRef.current) {
      skipResetRef.current = false;
      if (justSavedRef.current) {
        justSavedRef.current = false;
        const stamped = JSON.parse(JSON.stringify(persisted));
        replaceDraft(stamped);
      }
      return;
    }
    if (wasDirty) return;
    const nextDraft = JSON.parse(JSON.stringify(persisted));
    replaceDraft(nextDraft);
  }, [persisted, replacementVersion, draftRef, replaceDraft]);

  useEffect(() => {
    const persistedForValidation = normalizeLegacyTagWarningPeriods(
      JSON.parse(JSON.stringify(persistedRef.current))
    );
    const draftForValidation = normalizeLegacyTagWarningPeriods(
      JSON.parse(JSON.stringify(draftRef.current))
    );
    const persistedStructuralIssues = validateBudgetConfig(persistedForValidation).filter(
      (entry) => !entry.repairable
    );
    const draftStructuralIssues = validateBudgetConfig(draftForValidation).filter(
      (entry) => !entry.repairable
    );
    if (persistedStructuralIssues.length > 0 || draftStructuralIssues.length > 0) return;
    const migratedPersisted = applyBudgetMountMigration(persistedForValidation);
    const migratedDraft = applyBudgetMountMigration(draftForValidation);
    const persistedNeedsMigration =
      JSON.stringify(migratedPersisted) !== JSON.stringify(persistedRef.current);
    const draftNeedsMigration = JSON.stringify(migratedDraft) !== JSON.stringify(draftRef.current);

    if (persistedNeedsMigration) {
      skipResetRef.current = true;
      setPersisted((prev) => applyBudgetMountMigration(prev));
    }
    if (draftNeedsMigration) {
      replaceDraft(migratedDraft);
    }
  }, [setPersisted, draftRef, replaceDraft]);

  const isDirty = useMemo(
    () =>
      isBudgetDraftSemanticallyDirty(draft, persisted) ||
      persistenceIssue === "storage" ||
      persistenceIssue === "size" ||
      persistenceIssue === "conflict",
    [draft, persisted, persistenceIssue]
  );

  const saveDraft = useCallback(() => {
    try {
      const metadataIssue = budgetLibraryMetadataIssues(draft)[0];
      if (metadataIssue) {
        setSaveBlocker({ kind: "validation", path: metadataIssue.path });
        return false;
      }
      const preparedDraft = applyBudgetMountMigration(draft);
      const firstIssue = validateBudgetConfig(preparedDraft)[0];
      if (firstIssue) {
        setSaveBlocker({ kind: "validation", path: firstIssue.path });
        return false;
      }
      if (
        persistenceIssue === "conflict" ||
        hasBudgetBaseCurrencyMergeConflict(preparedDraft, persistedRef.current)
      ) {
        setSaveBlocker({ kind: "currency" });
        return false;
      }
      setSaveBlocker(null);
      const merged = mergeBudgetDraftWithIncoming(preparedDraft, persistedRef.current ?? {});
      const mergedIssue = validateBudgetConfig(merged, { allowLegacy: false })[0];
      if (mergedIssue) {
        justSavedRef.current = false;
        skipResetRef.current = false;
        setSaveBlocker({ kind: "validation", path: mergedIssue.path });
        return false;
      }
      skipResetRef.current = true;
      justSavedRef.current = true;
      setPersisted(merged);
      return true;
    } catch (error) {
      if (!(error instanceof BudgetDeletionConflict)) throw error;
      skipResetRef.current = false;
      justSavedRef.current = false;
      setSaveBlocker({ kind: "deletion" });
      return false;
    }
  }, [draft, persistenceIssue, setPersisted]);

  const resetDraft = useCallback(() => {
    setSaveBlocker(null);
    const reset = JSON.parse(JSON.stringify(persisted));
    replaceDraft(reset);
  }, [persisted, replaceDraft]);

  const cfg = draft;
  const setCfg = setDraft;
  const validationIssues = useMemo(() => validateBudgetConfig(cfg), [cfg]);
  const baseCurrencyLocked = useMemo(() => hasImplicitBaseAmounts(cfg), [cfg]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const missingFxRequests = useMemo(
    () => collectMissingBudgetFxRates(cfg, fxMaturityClock),
    [cfg, fxMaturityClock]
  );

  useEffect(() => {
    const maturityAt = nextBudgetFxMaturityAt(cfg.fxRatesByDate, fxMaturityClock);
    const localMidnight = new Date(fxMaturityClock);
    localMidnight.setHours(24, 0, 0, 0);
    const nextBoundary = Math.min(maturityAt ?? Infinity, localMidnight.getTime());
    const maxTimerDelay = 2_147_000_000;
    const delay = Math.min(Math.max(0, nextBoundary - Date.now() + 1), maxTimerDelay);
    const timer = setTimeout(() => setFxMaturityClock(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [cfg.fxRatesByDate, fxMaturityClock]);

  useEffect(() => {
    const inFlight = fxFetchInFlightRef.current;
    const now = Date.now();
    const requests = missingFxRequests
      .filter((req) => !inFlight.has(budgetFxRequestKey(req)))
      .filter((req) => {
        const failure = fxFetchFailures[budgetFxRequestKey(req)];
        return !failure || (failure.attempts < 3 && failure.nextRetryAt <= now);
      })
      .slice(0, FX_FETCH_BATCH_SIZE);
    if (requests.length === 0) {
      const nextRetryAt = Math.min(
        ...Object.values(fxFetchFailures)
          .filter((failure) => failure.attempts < 3 && failure.nextRetryAt > now)
          .map((failure) => failure.nextRetryAt)
      );
      if (Number.isFinite(nextRetryAt)) {
        const timer = setTimeout(() => setFxRetryNonce((value) => value + 1), nextRetryAt - now);
        return () => clearTimeout(timer);
      }
      return undefined;
    }

    for (const req of requests) inFlight.add(budgetFxRequestKey(req));
    const controller = new AbortController();

    (async () => {
      try {
        const results = await Promise.all(
          requests.map(async (req) => {
            const result = await fetchFxRate(req.from, req.target, {
              date: req.date,
              signal: controller.signal,
            });
            return { req, result };
          })
        );

        if (mountedRef.current && !controller.signal.aborted) {
          const acquiredAt = Date.now();
          setCfg((prev) => {
            const next = JSON.parse(JSON.stringify(prev));
            if (!next.fxRatesByDate || typeof next.fxRatesByDate !== "object") {
              next.fxRatesByDate = {};
            }
            let changed = false;
            for (const { req, result } of results) {
              const entry = makeAcquiredBudgetFxRateEntry(result, req.date, prev, acquiredAt);
              if (!entry) continue;
              if (!next.fxRatesByDate[req.pair]) next.fxRatesByDate[req.pair] = {};
              const existing = next.fxRatesByDate[req.pair][req.date];
              if (JSON.stringify(existing) !== JSON.stringify(entry)) {
                next.fxRatesByDate[req.pair][req.date] = entry;
                changed = true;
              }
            }
            return changed ? applyBudgetMountMigration(next) : prev;
          });
          setFxFetchFailures((current) => {
            const next = { ...current };
            for (const { req, result } of results) {
              const key = budgetFxRequestKey(req);
              if (result?.rate) {
                delete next[key];
                continue;
              }
              const attempts = Number(getRecordValue(current, key)?.attempts || 0) + 1;
              setRecordValue(next, key, {
                attempts,
                nextRetryAt: Date.now() + Math.min(1000 * 2 ** (attempts - 1), 30_000),
              });
            }
            return next;
          });
        }
      } finally {
        for (const req of requests) inFlight.delete(budgetFxRequestKey(req));
      }
    })();

    return () => {
      controller.abort();
      for (const req of requests) inFlight.delete(budgetFxRequestKey(req));
    };
  }, [fxFetchFailures, fxRetryNonce, missingFxRequests, setCfg]);

  const retryMissingFxRates = useCallback(() => {
    setFxFetchFailures({});
    setFxRetryNonce((value) => value + 1);
  }, []);

  const upd = useCallback(
    (path, val) => {
      setCfg((prev) => {
        if (path === "baseCurrency" && val !== prev.baseCurrency && hasImplicitBaseAmounts(prev)) {
          return prev;
        }
        const parts = path.split(".");
        let priorValue = prev;
        for (const part of parts) priorValue = priorValue?.[part];
        if (JSON.stringify(priorValue) === JSON.stringify(val)) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        let obj = next;
        for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
        obj[parts[parts.length - 1]] = val;
        next._mergeMeta = next._mergeMeta || {};
        next._mergeMeta.topLevel = next._mergeMeta.topLevel || {};
        next._mergeMeta.topLevel[parts[0]] = nowIso(prev);
        return next;
      });
    },
    [setCfg]
  );

  const sortedYears = useMemo(() => {
    return Object.keys(cfg.years || {})
      .map(Number)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
  }, [cfg.years]);

  const addYear = useCallback(
    (year) => {
      setCfg((prev) => {
        if (!Number.isInteger(year) || year < 1000 || year > 9999) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        const yearKey = String(year);
        if (next.years[yearKey]) return next;

        const prevYears = Object.keys(next.years)
          .map(Number)
          .filter(Number.isFinite)
          .sort((a, b) => b - a);
        const template = prevYears.length > 0 ? next.years[String(prevYears[0])] : null;
        const templateGroups = template
          ? clearCopiedTags(JSON.parse(JSON.stringify(template.groups)))
          : [];

        const previousYearMeta = next._mergeMeta?.years?.[yearKey] || {};
        const authoredAt = nowIso(prev);
        const newYear = {
          type: "dynamic",
          incarnationId: uuid(),
          incarnationCreatedAt: authoredAt,
          groups: templateGroups,
          months: {},
        };
        next.years[yearKey] = captureBudgetFinancialBaselines(
          { ...next, years: { [yearKey]: newYear } },
          { mappingId: `year:${newYear.incarnationId}` }
        ).years[yearKey];
        next._mergeMeta = next._mergeMeta || {};
        next._mergeMeta.topLevel = next._mergeMeta.topLevel || {};
        next._mergeMeta.years = next._mergeMeta.years || {};
        next._mergeMeta.years[yearKey] = {
          ...previousYearMeta,
          __year: authoredAt,
          months: {},
        };
        if (next.yearTombstones) delete next.yearTombstones[yearKey];
        return next;
      });
    },
    [setCfg]
  );

  const deleteYear = useCallback(
    (year, options = {}) => {
      const current = draftRef.current || {};
      if (!budgetIntentMatches(current, year, options)) {
        return { deleted: false, reason: "stale_intent" };
      }
      if (options.preserveLastYear && Object.keys(current.years || {}).length <= 1) {
        return { deleted: false, reason: "last_year" };
      }
      const next = JSON.parse(JSON.stringify(current));
      delete next.years[String(year)];
      if (!next.yearTombstones) next.yearTombstones = {};
      next.yearTombstones[String(year)] = nowIso(current);
      if (next.imports?.appliedHashes) {
        next.imports.appliedHashes = next.imports.appliedHashes.filter((hash) => {
          const hashYear = importHashYear(hash);
          return hashYear !== String(year);
        });
      }
      reconcileBudgetConfigAppliedHashes(next);
      setDraft(next);
      return { deleted: true };
    },
    [setDraft, draftRef]
  );

  const libraryAddPlacement = useCallback(
    (year, request, options = {}) => {
      const current = draftRef.current;
      if (!budgetIntentMatches(current, year, options)) return false;
      const result = addBudgetLibraryPlacement(
        current,
        { ...request, year },
        {
          timestamp: nowIso(current),
          createId: uuid,
          isReserved: isBudgetItemNameReserved,
        }
      );
      if (!result || validateBudgetConfig(result.config).length) return false;
      setDraft(result.config);
      return result.id;
    },
    [setDraft, draftRef]
  );

  const applyLibraryDeletion = useCallback(
    (operation, year, options) => {
      const current = draftRef.current;
      if (year !== null && !budgetIntentMatches(current, year, options))
        return { deleted: false, reason: "stale_intent" };
      if (validateBudgetConfig(current).length) return { deleted: false, reason: "invalid_config" };
      const result = operation(current, { ...options, timestamp: nowIso(current) });
      if (!result) return { deleted: false, reason: "stale_intent" };
      if (validateBudgetConfig(result.config).length)
        return { deleted: false, reason: "invalid_config" };
      setDraft(result.config);
      return { deleted: true, rowCount: result.rowCount };
    },
    [setDraft, draftRef]
  );

  const libraryDeletePlacement = useCallback(
    (year, kind, id, options = {}) =>
      applyLibraryDeletion(
        (current, args) => deleteBudgetLibraryPlacement(current, { year, kind, id }, args),
        year,
        options
      ),
    [applyLibraryDeletion]
  );
  const libraryDeleteDefinitionUses = useCallback(
    (year, id, options = {}) =>
      applyLibraryDeletion(
        (current, args) => deleteBudgetLibraryDefinitionUses(current, year, id, args),
        year,
        options
      ),
    [applyLibraryDeletion]
  );
  const libraryDeleteDefinition = useCallback(
    (id, options = {}) =>
      applyLibraryDeletion(
        (current, args) => deleteBudgetLibraryDefinition(current, id, args),
        null,
        options
      ),
    [applyLibraryDeletion]
  );

  const librarySetPlacementVisible = useCallback(
    (year, kind, id, visible, options = {}) => {
      const current = draftRef.current;
      if (!budgetIntentMatches(current, year, options)) return false;
      const next = setBudgetLibraryPlacementVisible(
        current,
        { year, kind, id, visible },
        nowIso(current)
      );
      if (!next || validateBudgetConfig(next).length) return false;
      setDraft(next);
      return true;
    },
    [setDraft, draftRef]
  );

  const librarySetDefinitionVisible = useCallback(
    (year, definitionId, visible, options = {}) => {
      const current = draftRef.current;
      if (!budgetIntentMatches(current, year, options)) return false;
      const placements = getBudgetLibraryView(current).placements.filter(
        (entry) => entry.year === String(year) && entry.definitionId === definitionId
      );
      if (!placements.length) return false;
      const timestamp = nowIso(current);
      let next = current;
      for (const { kind, id } of placements) {
        next = setBudgetLibraryPlacementVisible(next, { year, kind, id, visible }, timestamp);
        if (!next) return false;
      }
      if (validateBudgetConfig(next).length) return false;
      setDraft(next);
      return true;
    },
    [setDraft, draftRef]
  );

  const libraryRetireDefinition = useCallback(
    (id, retired, options = {}) => {
      const current = draftRef.current;
      if (
        !Object.hasOwn(options, "expectedUsage") ||
        options.expectedUsage !== getBudgetLibraryUsageSignature(current, id)
      )
        return false;
      const next = setBudgetLibraryDefinitionRetired(current, id, retired, nowIso(current));
      if (!next || validateBudgetConfig(next).length) return false;
      setDraft(next);
      return true;
    },
    [setDraft, draftRef]
  );

  const addCatalogGroup = useCallback(
    (year, planningGroup, options = {}) => {
      const current = draftRef.current;
      if (!budgetIntentMatches(current, year, options)) return false;
      const yearData = current.years?.[String(year)];
      if (!yearData || yearData.groups.some((group) => group.planningGroup === planningGroup))
        return false;
      let group;
      try {
        group = makeBudgetCatalogGroup(planningGroup, { id: uuid(), timestamp: nowIso(current) });
      } catch (error) {
        if (error instanceof TypeError) return false;
        throw error;
      }
      const next = JSON.parse(JSON.stringify(current));
      group.order = yearData.groups.length;
      next.years[String(year)].groups.push(group);
      setDraft(next);
      return group.id;
    },
    [setDraft, draftRef]
  );

  const addCatalogCategories = useCallback(
    (year, groupId, catalogIds, options = {}) => {
      const current = draftRef.current;
      if (
        !budgetIntentMatches(current, year, options) ||
        !Array.isArray(catalogIds) ||
        !catalogIds.length ||
        new Set(catalogIds).size !== catalogIds.length
      )
        return false;
      const yearData = current.years?.[String(year)];
      const group = getBudgetGroupLocation(yearData, groupId)?.group;
      if (!group || group.archived) return false;
      const allowed = new Set(
        getBudgetCatalogChoices("en", { type: group.type }).map((entry) => entry.id)
      );
      if (
        catalogIds.some(
          (id) => !allowed.has(id) || group.categories.some((category) => category.catalogId === id)
        )
      )
        return false;
      const next = JSON.parse(JSON.stringify(current));
      const destination = getBudgetGroupLocation(next.years[String(year)], groupId).group;
      const now = nowIso(current);
      for (const catalogId of catalogIds) {
        const category = makeBudgetCatalogCategory(catalogId, {
          id: uuid(),
          itemId: uuid(),
          timestamp: now,
        });
        const baseName = category.items[0].name;
        let alias = baseName;
        let suffix = 2;
        while (
          yearHasItemName(next.years[String(year)], alias) ||
          isBudgetItemNameReserved(next.years[String(year)], alias)
        ) {
          alias = `${baseName} (${suffix++})`;
        }
        category.items[0].name = alias;
        category.order = destination.categories.length;
        destination.categories.push(category);
      }
      setDraft(next);
      return true;
    },
    [setDraft, draftRef]
  );

  const archiveCatalogCategory = useCallback(
    (year, categoryId, archived, options = {}) => {
      const current = draftRef.current;
      if (!budgetIntentMatches(current, year, options)) return false;
      const next = JSON.parse(JSON.stringify(current));
      const location = getBudgetCategoryLocation(next.years?.[String(year)], categoryId);
      if (!location) return false;
      const replacement = setBudgetCatalogArchived(location.category, archived, nowIso(current));
      if (replacement === location.category) return true;
      location.group.categories[location.categoryIndex] = replacement;
      setDraft(next);
      return true;
    },
    [setDraft, draftRef]
  );

  const setGroupType = useCallback(
    (year, groupId, type, options = {}) => {
      setCfg((prev) => {
        if (!BUDGET_GROUP_TYPES.has(type) || !budgetIntentMatches(prev, year, options)) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        const yearData = next.years[String(year)];
        const location = getBudgetGroupLocation(yearData, groupId);
        let group = location?.group;
        if (!group || group.type === type) return prev;
        if (Object.hasOwn(options, "expectedGroupType") && group.type !== options.expectedGroupType)
          return prev;
        const now = nowIso(prev);
        reinterpretStaticItems(yearData, groupItems(group), type, now);
        group.type = type;
        delete group.libraryDefinitionId;
        group.updatedAt = now;
        group = reclassifyBudgetLibraryNode(next, group, type, now);
        group.categories = group.categories.map((category) => {
          const adjusted = reclassifyBudgetLibraryNode(next, category, type, now);
          return {
            ...adjusted,
            items: adjusted.items.map((item) => reclassifyBudgetLibraryNode(next, item, type, now)),
          };
        });
        yearData.groups[location.groupIndex] = group;
        return next;
      });
    },
    [setCfg]
  );

  const renameGroup = useCallback(
    (year, groupId, newName, initialName) => {
      setCfg((prev) => {
        const next = renameBudgetLibraryPlacement(
          prev,
          { year, kind: "group", id: groupId, name: newName },
          { timestamp: nowIso(prev), createId: uuid, initialName }
        );
        return acceptBudgetPlacementRename(prev, next);
      });
    },
    [setCfg]
  );

  const renameCategory = useCallback(
    (year, categoryId, newName, initialName) => {
      setCfg((prev) => {
        const next = renameBudgetLibraryPlacement(
          prev,
          { year, kind: "category", id: categoryId, name: newName },
          { timestamp: nowIso(prev), createId: uuid, initialName }
        );
        return acceptBudgetPlacementRename(prev, next);
      });
    },
    [setCfg]
  );

  const renameItem = useCallback(
    (year, itemId, newName, initialName) => {
      setCfg((prev) => {
        const next = renameBudgetLibraryPlacement(
          prev,
          { year, kind: "item", id: itemId, name: newName },
          { timestamp: nowIso(prev), createId: uuid, initialName }
        );
        return acceptBudgetPlacementRename(prev, next);
      });
    },
    [setCfg]
  );

  const reorderGroups = useCallback(
    (year, groupId, destinationGroupId) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const y = next.years[String(year)];
        if (!y) return prev;
        const from = getBudgetGroupLocation(y, groupId);
        const destination = getBudgetGroupLocation(y, destinationGroupId);
        if (!from || !destination || from.groupIndex === destination.groupIndex) return prev;
        const [moved] = y.groups.splice(from.groupIndex, 1);
        if (!moved) return prev;
        y.groups.splice(destination.groupIndex, 0, moved);
        stampNodeOrder(y.groups, nowIso(prev));
        return next;
      });
    },
    [setCfg]
  );

  const reorderCategories = useCallback(
    (year, categoryId, destinationCategoryId) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const y = next.years[String(year)];
        const from = getBudgetCategoryLocation(y, categoryId);
        const destination = getBudgetCategoryLocation(y, destinationCategoryId);
        if (
          !from ||
          !destination ||
          from.group.id !== destination.group.id ||
          from.categoryIndex === destination.categoryIndex
        ) {
          return prev;
        }
        const [moved] = from.group.categories.splice(from.categoryIndex, 1);
        if (!moved) return prev;
        from.group.categories.splice(destination.categoryIndex, 0, moved);
        stampNodeOrder(from.group.categories, nowIso(prev));
        return next;
      });
    },
    [setCfg]
  );

  const reorderItems = useCallback(
    (year, itemId, destinationItemId) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const y = next.years[String(year)];
        const from = getBudgetItemLocation(y, itemId);
        const destination = getBudgetItemLocation(y, destinationItemId);
        if (
          !from ||
          !destination ||
          from.category.id !== destination.category.id ||
          from.itemIndex === destination.itemIndex
        ) {
          return prev;
        }
        const [moved] = from.category.items.splice(from.itemIndex, 1);
        if (!moved) return prev;
        from.category.items.splice(destination.itemIndex, 0, moved);
        stampNodeOrder(from.category.items, nowIso(prev));
        return next;
      });
    },
    [setCfg]
  );

  const moveCategory = useCallback(
    (year, categoryId, destinationGroupId, options = {}) => {
      setCfg((prev) => {
        if (!budgetIntentMatches(prev, year, options)) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        const y = next.years[String(year)];
        const from = getBudgetCategoryLocation(y, categoryId);
        const destination = getBudgetGroupLocation(y, destinationGroupId);
        if (!from || !destination) return prev;
        const sameParent = from.group.id === destination.group.id;
        if (sameParent && !Object.hasOwn(options, "beforeId")) return prev;
        if ((from.group.type === "income") !== (destination.group.type === "income")) return prev;
        let destinationIndex =
          options.beforeId == null
            ? destination.group.categories.length
            : destination.group.categories.findIndex((entry) => entry.id === options.beforeId);
        if (destinationIndex < 0) return prev;
        if (sameParent) {
          if (options.beforeId === categoryId) return prev;
          if (from.categoryIndex < destinationIndex) destinationIndex--;
          if (from.categoryIndex === destinationIndex) return prev;
        }
        let [moved] = from.group.categories.splice(from.categoryIndex, 1);
        if (!moved) return prev;
        const now = nowIso(prev);
        if (from.group.type !== destination.group.type) {
          reinterpretStaticItems(y, moved.items, destination.group.type, now);
          moved = reclassifyBudgetLibraryNode(next, moved, destination.group.type, now);
          moved.items = moved.items.map((item) =>
            reclassifyBudgetLibraryNode(next, item, destination.group.type, now)
          );
        }
        moved.updatedAt = now;
        destination.group.categories.splice(destinationIndex, 0, moved);
        stampNodeOrder(from.group.categories, now);
        stampNodeOrder(destination.group.categories, now);
        return next;
      });
    },
    [setCfg]
  );

  const moveItem = useCallback(
    (year, itemId, destinationCategoryId, options = {}) => {
      setCfg((prev) => {
        if (!budgetIntentMatches(prev, year, options)) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        const y = next.years[String(year)];
        const from = getBudgetItemLocation(y, itemId);
        const destination = getBudgetCategoryLocation(y, destinationCategoryId);
        if (!from || !destination) return prev;
        const sameParent = from.category.id === destination.category.id;
        if (sameParent && !Object.hasOwn(options, "beforeId")) return prev;
        if ((from.group.type === "income") !== (destination.group.type === "income")) return prev;
        let destinationIndex =
          options.beforeId == null
            ? destination.category.items.length
            : destination.category.items.findIndex((entry) => entry.id === options.beforeId);
        if (destinationIndex < 0) return prev;
        if (sameParent) {
          if (options.beforeId === itemId) return prev;
          if (from.itemIndex < destinationIndex) destinationIndex--;
          if (from.itemIndex === destinationIndex) return prev;
        }
        let [moved] = from.category.items.splice(from.itemIndex, 1);
        if (!moved) return prev;
        const now = nowIso(prev);
        if (from.group.type !== destination.group.type) {
          reinterpretStaticItems(y, [moved], destination.group.type, now);
          moved = reclassifyBudgetLibraryNode(next, moved, destination.group.type, now);
        }
        moved.updatedAt = now;
        destination.category.items.splice(destinationIndex, 0, moved);
        stampNodeOrder(from.category.items, now);
        stampNodeOrder(destination.category.items, now);
        return next;
      });
    },
    [setCfg]
  );

  const addAvailableTag = useCallback(
    (tagName) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        if (!next.availableTags) next.availableTags = [];
        if (next.availableTags.includes(tagName)) return next;
        migrateBudgetStructureTagIdentities(next);
        if (next.availableTagIds === undefined) next.availableTagIds = {};
        next.availableTags.push(tagName);
        setRecordValue(next.availableTagIds, tagName, uuid());
        next._mergeMeta = next._mergeMeta || {};
        next._mergeMeta.topLevel = next._mergeMeta.topLevel || {};
        next._mergeMeta.topLevel.availableTags = nowIso(prev);
        return reconcileBudgetStructureTagIdentities(next);
      });
    },
    [setCfg]
  );

  const removeAvailableTag = useCallback(
    (tagName) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        if (!(next.availableTags || []).includes(tagName)) return prev;
        const now = nowIso(prev);
        migrateBudgetStructureTagIdentities(next);
        next.availableTags = (next.availableTags || []).filter((t) => t !== tagName);
        delete next.availableTagIds[tagName];
        next._mergeMeta = next._mergeMeta || {};
        next._mergeMeta.topLevel = next._mergeMeta.topLevel || {};
        next._mergeMeta.topLevel.availableTags = now;
        for (const yearData of Object.values(next.years || {})) {
          for (const group of yearData.groups || []) {
            if (group.tags?.includes(tagName)) {
              group.tags = group.tags.filter((t) => t !== tagName);
              delete group.tagRefs?.[tagName];
              group.updatedAt = now;
            }
            for (const cat of group.categories || []) {
              if (cat.tags?.includes(tagName)) {
                cat.tags = cat.tags.filter((t) => t !== tagName);
                delete cat.tagRefs?.[tagName];
                cat.updatedAt = now;
              }
              for (const item of cat.items || []) {
                if (item.tags?.includes(tagName)) {
                  item.tags = item.tags.filter((t) => t !== tagName);
                  delete item.tagRefs?.[tagName];
                  item.updatedAt = now;
                }
              }
            }
          }
        }
        return next;
      });
    },
    [setCfg]
  );

  const setGroupTags = useCallback(
    (year, groupId, tags) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const g = getBudgetGroupLocation(next.years[String(year)], groupId)?.group;
        if (!g || JSON.stringify(g.tags || []) === JSON.stringify(tags || [])) return prev;
        assignStructureNodeTags(next, g, tags, nowIso(prev));
        return next;
      });
    },
    [setCfg]
  );

  const setCategoryTags = useCallback(
    (year, categoryId, tags) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const c = getBudgetCategoryLocation(next.years[String(year)], categoryId)?.category;
        if (!c || JSON.stringify(c.tags || []) === JSON.stringify(tags || [])) return prev;
        assignStructureNodeTags(next, c, tags, nowIso(prev));
        return next;
      });
    },
    [setCfg]
  );

  const setItemTags = useCallback(
    (year, itemId, tags) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const item = getBudgetItemLocation(next.years[String(year)], itemId)?.item;
        if (!item || JSON.stringify(item.tags || []) === JSON.stringify(tags || [])) return prev;
        assignStructureNodeTags(next, item, tags, nowIso(prev));
        return next;
      });
    },
    [setCfg]
  );

  const updateStaticValue = useCallback(
    (year, itemId, monthIdx, value) => {
      setCfg((prev) => {
        const currentYear = prev.years[String(year)];
        if (!currentYear || currentYear.type !== "static") return prev;
        const currentItem = getBudgetItemLocation(currentYear, itemId)?.item;
        if (!currentItem) return prev;
        const itemName = currentItem.name;
        const normalizedValue = Object.is(value, -0) ? 0 : value;
        const currentValue = getRecordValue(currentYear.values, itemName)?.[monthIdx] ?? 0;
        if ((Object.is(currentValue, -0) ? 0 : currentValue) === normalizedValue) return prev;
        const next = JSON.parse(JSON.stringify(prev));
        const y = next.years[String(year)];
        if (!y.values) y.values = {};
        if (!getRecordValue(y.values, itemName))
          setRecordValue(y.values, itemName, new Array(12).fill(0));
        getRecordValue(y.values, itemName)[monthIdx] = normalizedValue;
        if (!y.valueItemIds) y.valueItemIds = {};
        setRecordValue(y.valueItemIds, itemName, getBudgetItemByName(y, itemName)?.id || null);
        if (!y.staticValueMeta) y.staticValueMeta = {};
        if (!Array.isArray(getRecordValue(y.staticValueMeta, itemName))) {
          setRecordValue(y.staticValueMeta, itemName, new Array(12).fill(null));
        }
        getRecordValue(y.staticValueMeta, itemName)[monthIdx] = nowIso(prev);
        return next;
      });
    },
    [setCfg]
  );

  const addTransactions = useCallback(
    (year, month, transactions, importMeta = null) => {
      const hash = importMeta?.hash || null;
      const current = draftRef.current || {};
      const appliedHashes = current.imports?.appliedHashes;
      const duplicate = !!(hash && Array.isArray(appliedHashes) && appliedHashes.includes(hash));
      const y = current.years?.[String(year)];
      if (!y || y.type !== "dynamic") {
        return { applied: false, duplicate, hash };
      }

      const now = nowIso(current);
      const next = JSON.parse(JSON.stringify(current));
      if (!next.imports) next.imports = { appliedHashes: [] };
      if (!Array.isArray(next.imports.appliedHashes)) next.imports.appliedHashes = [];
      const monthData = ensureDynamicMonth(next, year, month);
      if (!monthData || !Array.isArray(transactions) || transactions.length === 0) {
        return { applied: false, duplicate, hash };
      }
      const activeTags = new Set(
        getBudgetLibraryTagOptions(current, year)
          .filter((entry) => !entry.archived)
          .map((entry) => entry.value)
      );
      if (transactions.some((tx) => tx?.tag && !activeTags.has(tx.tag))) {
        return { applied: false, duplicate, hash, reason: "invalid_tag_target" };
      }
      monthData.transactions.push(
        ...transactions.map((tx) =>
          prepareTransactionForWrite(tx, now, {
            tagItemId: tx.tag ? getBudgetItemByName(y, tx.tag)?.id || null : null,
          })
        )
      );
      uniquePush(next.imports.appliedHashes, hash);
      setDraft(next);
      return { applied: true, duplicate, hash };
    },
    [setDraft, draftRef]
  );

  const applyImportSelection = useCallback(
    (year, month, transactions, resolvedRows, importMeta) => {
      const current = draftRef.current || {};
      const y = current.years?.[String(year)];
      const hash = importMeta?.hash || makeImportMonthKey(importMeta?.contentHash, year, month);
      if (
        !budgetIntentMatches(current, year, {
          expectedYearIncarnation: importMeta?.expectedYearIncarnation,
        })
      ) {
        return {
          applied: false,
          duplicate: false,
          hash,
          txCount: 0,
          updatedExistingCount: 0,
          reason: "stale_intent",
        };
      }
      if (!y || y.type !== "dynamic") {
        return { applied: false, duplicate: false, hash, txCount: 0, updatedExistingCount: 0 };
      }

      const now = nowIso(current);
      const next = JSON.parse(JSON.stringify(current));
      if (!next.imports) next.imports = { appliedHashes: [] };
      if (!Array.isArray(next.imports.appliedHashes)) next.imports.appliedHashes = [];
      const monthData = ensureDynamicMonth(next, year, month);
      if (!monthData) {
        return { applied: false, duplicate: false, hash, txCount: 0, updatedExistingCount: 0 };
      }

      const keptIndices = importMeta?.keptIndices || transactions.map((_, index) => index);
      const kept = new Set(keptIndices);
      const resolvedByTxId = new Map((resolvedRows || []).map((row) => [row.txId, row]));
      const matchDetails = matchImportedTransactionsDetailed(
        transactions,
        getAllBudgetTransactions(next, year, month)
      );
      const batchId = importMeta?.batchId || uuid();
      const additions = [];
      const skippedRules = [];
      const reviewedBatchIds = new Set();
      const claimedExistingIds = new Set();
      const archivedByYear = new Map();
      const archivedTags = (targetYear) => {
        const key = String(targetYear);
        if (!archivedByYear.has(key))
          archivedByYear.set(
            key,
            new Set(
              getBudgetLibraryTagOptions(next, key)
                .filter((entry) => entry.archived)
                .map((entry) => entry.value)
            )
          );
        return archivedByYear.get(key);
      };
      let updatedExistingCount = 0;

      for (const [index, parsedTx] of (transactions || []).entries()) {
        if (!kept.has(index)) {
          const rule = makeSuppressAutoTagRule(parsedTx, now);
          if (rule) skippedRules.push(rule);
          continue;
        }
        const resolution = resolvedByTxId.get(parsedTx.id) || {};
        const selectedTag = resolution.tag || null;
        const matchDetail = matchDetails[index] || {
          match: null,
          candidates: [],
          ambiguous: false,
        };
        const selectedExistingId =
          resolution.matchAction === "existing"
            ? matchDetail.match?.id || null
            : typeof resolution.matchAction === "string" &&
                resolution.matchAction.startsWith("existing:")
              ? resolution.matchAction.slice("existing:".length)
              : null;
        const matchedCandidate = (matchDetail.candidates || []).find(
          (candidate) => candidate?.id === selectedExistingId
        );
        const selectedExistingLocation = selectedExistingId
          ? findBudgetTransactionLocation(next, selectedExistingId)
          : null;
        const invalidExistingResolution =
          resolution.matchAction !== "new" &&
          ((matchDetail.ambiguous && !selectedExistingId) ||
            (selectedExistingId && !selectedExistingLocation));
        const duplicateExistingClaim =
          selectedExistingId && claimedExistingIds.has(selectedExistingId);
        if (invalidExistingResolution || duplicateExistingClaim) {
          return {
            applied: false,
            duplicate: false,
            hash,
            txCount: 0,
            updatedExistingCount: 0,
            reason: "ambiguous_identity",
          };
        }
        const matched =
          resolution.matchAction === "new"
            ? null
            : selectedExistingLocation?.transaction || matchedCandidate || matchDetail.match;
        if (
          resolution.reviewPatch &&
          Object.keys(resolution.reviewPatch).length > 0 &&
          resolution.reviewCurrency !== undefined &&
          resolution.reviewCurrency !== (matched || parsedTx).currency
        ) {
          return {
            applied: false,
            duplicate: false,
            hash,
            txCount: 0,
            updatedExistingCount: 0,
            reason: "stale_intent",
          };
        }
        if (matched?.id) claimedExistingIds.add(matched.id);
        if (matched?.id) {
          const location =
            selectedExistingLocation || findBudgetTransactionLocation(next, matched.id);
          const existing = location?.transaction || null;
          if (existing) {
            let reviewed;
            try {
              reviewed = applyBudgetTransactionReview(existing, resolution.reviewPatch, now);
            } catch {
              return {
                applied: false,
                duplicate: false,
                hash,
                txCount: 0,
                updatedExistingCount: 0,
                reason: "invalid_transaction_review",
              };
            }
            const tagAction = resolution.tagAction || "set";
            const selectedTagItemId = selectedTag
              ? getBudgetItemByName(location.yearData, selectedTag)?.id || null
              : null;
            if (selectedTag && resolution.tagItemId && selectedTagItemId !== resolution.tagItemId) {
              return {
                applied: false,
                duplicate: false,
                hash,
                txCount: 0,
                updatedExistingCount: 0,
                reason: "stale_intent",
              };
            }
            const targetArchived = archivedTags(location.year).has(selectedTag);
            if (
              tagAction !== "keep" &&
              selectedTag &&
              (!selectedTagItemId ||
                (targetArchived &&
                  (existing.tag !== selectedTag || existing.tagItemId !== selectedTagItemId)))
            ) {
              return {
                applied: false,
                duplicate: false,
                hash,
                txCount: 0,
                updatedExistingCount: 0,
                reason: "invalid_tag_target",
              };
            }
            const tagChanged =
              tagAction !== "keep" &&
              (existing.tag !== selectedTag || existing.tagItemId !== selectedTagItemId);
            if (tagChanged || reviewed !== existing) {
              Object.assign(existing, reviewed);
              if (tagChanged) {
                existing.tag = selectedTag;
                existing.tagItemId = selectedTagItemId;
              }
              existing.updatedAt = now;
              updatedExistingCount++;
            }
            const reviewedBatchId = existing.importBatchId || existing.sourceImportBatchId;
            if (reviewedBatchId) reviewedBatchIds.add(reviewedBatchId);
          }
          continue;
        }
        const selectedTagItemId = selectedTag
          ? getBudgetItemByName(y, selectedTag)?.id || null
          : null;
        if (selectedTag && resolution.tagItemId && selectedTagItemId !== resolution.tagItemId) {
          return {
            applied: false,
            duplicate: false,
            hash,
            txCount: 0,
            updatedExistingCount: 0,
            reason: "stale_intent",
          };
        }
        if (selectedTag && (!selectedTagItemId || archivedTags(year).has(selectedTag))) {
          return {
            applied: false,
            duplicate: false,
            hash,
            txCount: 0,
            updatedExistingCount: 0,
            reason: "invalid_tag_target",
          };
        }
        let reviewed;
        try {
          reviewed = applyBudgetTransactionReview(parsedTx, resolution.reviewPatch, now);
        } catch {
          return {
            applied: false,
            duplicate: false,
            hash,
            txCount: 0,
            updatedExistingCount: 0,
            reason: "invalid_transaction_review",
          };
        }
        additions.push(
          prepareTransactionForWrite(reviewed, now, {
            importSource: { ...budgetImportSource(parsedTx) },
            tag: selectedTag,
            tagItemId: selectedTagItemId,
            importBatchId: batchId,
            importFingerprint: transactionImportFingerprint(parsedTx),
          })
        );
      }

      monthData.transactions.push(...additions);
      next.importRules = mergeImportRules(next.importRules, skippedRules);

      for (const yearData of Object.values(next.years || {})) {
        if (yearData?.type !== "dynamic") continue;
        for (const candidateMonth of Object.values(yearData.months || {})) {
          for (const batch of candidateMonth?.imports || []) {
            if (!batch?.id || !reviewedBatchIds.has(batch.id)) continue;
            batch.lastReviewedAt = now;
            batch.reviewCount = Number(batch.reviewCount || 0) + 1;
          }
        }
      }

      const batch = {
        id: batchId,
        fileName: importMeta?.fileName || "CSV import",
        importedAt: now,
        lastReviewedAt: now,
        reviewCount: 1,
        hash,
        contentHash: importMeta?.contentHash || null,
        bank: importMeta?.bank || importMeta?.detectedBank || "",
        txCount: additions.length,
        rawTxCount: Number(importMeta?.rawTxCount ?? transactions.length),
        skippedDuplicateCount: Number(importMeta?.skippedDuplicateCount || 0),
        updatedExistingCount,
      };
      monthData.imports.push(batch);
      uniquePush(next.imports.appliedHashes, hash);

      setDraft(next);
      return {
        applied: true,
        duplicate: !!importMeta?.duplicateBatch,
        hash,
        batchId,
        txCount: additions.length,
        updatedExistingCount,
      };
    },
    [setDraft, draftRef]
  );

  const updateTransaction = useCallback(
    (year, month, txId, patch, editContext = {}) => {
      const currentYearData = draftRef.current?.years?.[String(year)];
      const currentTransaction = currentYearData?.months?.[String(month)]?.transactions?.find(
        (transaction) => transaction.id === txId
      );
      if (
        (Object.hasOwn(editContext, "expectedYearIncarnation") &&
          editContext.expectedYearIncarnation !== budgetYearIncarnationIdentity(currentYearData)) ||
        (Object.hasOwn(editContext, "expectedCurrency") &&
          editContext.expectedCurrency !== currentTransaction?.currency)
      ) {
        return { updated: false, reason: "stale_transaction_context" };
      }
      if (!currentTransaction) return { updated: false, reason: "missing_transaction" };
      const targetYear = typeof patch.date === "string" ? patch.date.slice(0, 4) : String(year);
      const targetTag = Object.hasOwn(patch, "tag") ? patch.tag : currentTransaction.tag;
      const archivedTarget = getBudgetLibraryTagOptions(draftRef.current, targetYear).find(
        (entry) => entry.value === targetTag && entry.archived
      );
      if (
        archivedTarget &&
        (targetYear !== String(year) ||
          targetTag !== currentTransaction.tag ||
          archivedTarget.itemId !== currentTransaction.tagItemId)
      )
        return { updated: false, reason: "invalid_tag_target" };
      if (
        ["importSource", "importSourceEvidence", "importFingerprint", "householdShareIntent"].some(
          (key) =>
            Object.hasOwn(patch, key) &&
            JSON.stringify(patch[key]) !== JSON.stringify(currentTransaction[key])
        )
      ) {
        return { updated: false, reason: "invalid_transaction_review" };
      }
      let reviewed;
      try {
        reviewed = applyBudgetTransactionReview(
          currentTransaction,
          patch,
          nowIso(draftRef.current)
        );
      } catch {
        return { updated: false, reason: "invalid_transaction_review" };
      }
      if (
        reviewed === currentTransaction &&
        Object.keys(patch)
          .filter((key) => !["payee", "amount", "note"].includes(key))
          .every((key) => patch[key] === currentTransaction[key])
      ) {
        return { updated: false, reason: "unchanged" };
      }
      patch = {
        ...patch,
        ...Object.fromEntries(
          Object.entries(reviewed).filter(([key, value]) => value !== currentTransaction[key])
        ),
      };
      if (
        !currentTransaction.importSource &&
        ["date", "currency", "description", "bank"].some(
          (key) => Object.hasOwn(patch, key) && patch[key] !== currentTransaction[key]
        )
      ) {
        patch.importSource = { ...budgetImportSource(currentTransaction) };
        patch.importFingerprint = transactionImportFingerprint(currentTransaction);
        patch.importSourceEvidence = retainImportSourceEvidence({
          ...currentTransaction,
          ...patch,
        }).importSourceEvidence;
      }
      if (!isValidBudgetTransactionReview({ ...currentTransaction, ...patch })) {
        return { updated: false, reason: "invalid_transaction_review" };
      }
      if (Object.prototype.hasOwnProperty.call(patch, "date")) {
        if (!isValidBudgetDate(patch.date)) return { updated: false, reason: "invalid_date" };
        const targetYear = patch.date.slice(0, 4);
        const targetMonth = String(Number(patch.date.slice(5, 7)));
        if (targetYear !== String(year) || targetMonth !== String(month)) {
          const current = draftRef.current || {};
          const targetYearData = current.years?.[targetYear];
          if (!targetYearData || targetYearData.type !== "dynamic") {
            return { updated: false, reason: "missing_target_period" };
          }
          const clearedAt = latestIso(
            targetYearData.months?.[targetMonth]?.clearedAt,
            persistedRef.current?.years?.[targetYear]?.months?.[targetMonth]?.clearedAt
          );
          if (!keepAfterMonthClear(currentTransaction, timestampMs(clearedAt))) {
            return { updated: false, reason: "target_month_cleared" };
          }
          if (
            Object.prototype.hasOwnProperty.call(patch, "tag") &&
            patch.tag &&
            !getBudgetItemByName(targetYearData, patch.tag)
          ) {
            return { updated: false, reason: "invalid_tag_target" };
          }
          const next = JSON.parse(JSON.stringify(current));
          const source = ensureDynamicMonth(next, year, month);
          const target = ensureDynamicMonth(next, targetYear, targetMonth);
          const index = source?.transactions?.findIndex((tx) => tx.id === txId) ?? -1;
          if (index < 0 || !target) return { updated: false, reason: "missing_transaction" };
          const now = nowIso(current);
          const [transaction] = source.transactions.splice(index, 1);
          setRecordValue(source.transactionTombstones, txId, now);
          target.transactions.push({
            ...transaction,
            ...patch,
            tagItemId: Object.prototype.hasOwnProperty.call(patch, "tag")
              ? patch.tag
                ? getBudgetItemByName(targetYearData, patch.tag)?.id || null
                : null
              : transaction.tag
                ? getBudgetItemByName(targetYearData, transaction.tag)?.id || null
                : null,
            sourceImportBatchId:
              transaction.sourceImportBatchId || transaction.importBatchId || null,
            importBatchId: null,
            movedFromPeriod: `${year}-${String(month).padStart(2, "0")}`,
            updatedAt: now,
          });
          setDraft(next);
          return {
            updated: true,
            moved: true,
            year: Number(targetYear),
            month: Number(targetMonth),
          };
        }
      }
      if (
        Object.prototype.hasOwnProperty.call(patch, "tag") &&
        patch.tag &&
        !getBudgetItemByName(currentYearData, patch.tag)
      ) {
        return { updated: false, reason: "invalid_tag_target" };
      }
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const txs = next.years[String(year)]?.months?.[String(month)]?.transactions;
        if (!txs) return next;
        const idx = txs.findIndex((t) => t.id === txId);
        if (idx < 0) return next;
        if (Object.prototype.hasOwnProperty.call(patch, "tag")) {
          patch = {
            ...patch,
            tagItemId: patch.tag
              ? getBudgetItemByName(next.years[String(year)], patch.tag)?.id || null
              : null,
          };
        }
        Object.assign(txs[idx], patch, { updatedAt: nowIso(prev) });
        return next;
      });
      return { updated: true, moved: false };
    },
    [setCfg, setDraft, draftRef]
  );

  const removeTransaction = useCallback(
    (year, month, txId) => {
      setCfg((prev) => {
        const next = JSON.parse(JSON.stringify(prev));
        const m = ensureDynamicMonth(next, year, month);
        if (!m) return next;
        const now = nowIso(prev);
        if (!m.transactionTombstones) m.transactionTombstones = {};
        setRecordValue(m.transactionTombstones, txId, now);
        m.transactions = (m.transactions || []).filter((t) => t.id !== txId);
        return next;
      });
    },
    [setCfg]
  );

  const clearMonth = useCallback(
    (year, month, options = {}) => {
      const current = draftRef.current || {};
      if (!budgetIntentMatches(current, year, options)) {
        return { cleared: false, reason: "stale_intent" };
      }
      const next = JSON.parse(JSON.stringify(current));
      const monthData = ensureDynamicMonth(next, year, month);
      if (!monthData) return { cleared: false, reason: "missing_period" };
      const now = nowIso(current);
      const existingImports = Array.isArray(monthData.imports) ? monthData.imports : [];
      if (!monthData.importBatchTombstones) monthData.importBatchTombstones = {};
      for (const batch of existingImports) {
        if (batch?.id) setRecordValue(monthData.importBatchTombstones, batch.id, now);
      }
      const manualLabels = new Set([
        ...Object.keys(monthData.manualEntries || {}),
        ...Object.keys(monthData.manualEntryMeta || {}),
        ...Object.keys(monthData.manualEntryItemIds || {}),
      ]);
      const manualEntryItemIds = {};
      const manualEntryMeta = {};
      for (const label of manualLabels) {
        setRecordValue(
          manualEntryItemIds,
          label,
          getRecordValue(monthData.manualEntryItemIds, label) ?? null
        );
        setRecordValue(manualEntryMeta, label, { deletedAt: now });
      }
      monthData.transactions = [];
      monthData.manualEntries = {};
      monthData.manualEntryItemIds = manualEntryItemIds;
      monthData.manualEntryMeta = manualEntryMeta;
      monthData.imports = [];
      monthData.clearedAt = now;
      reconcileBudgetConfigAppliedHashes(next);
      setDraft(next);
      return { cleared: true };
    },
    [setDraft, draftRef]
  );

  const getOrphanedImplicitBaseAmounts = useCallback(
    (year) => collectOrphanedImplicitBaseAmounts(cfg.years?.[String(year)]),
    [cfg]
  );

  const clearOrphanedImplicitBaseAmounts = useCallback(
    (year, options = {}) => {
      const current = draftRef.current || {};
      if (!budgetIntentMatches(current, year, options)) {
        return { cleared: false, reason: "stale_intent", count: 0 };
      }
      const yearData = current.years?.[String(year)];
      const orphans = collectOrphanedImplicitBaseAmounts(yearData);
      if (orphans.length === 0) return { cleared: false, reason: "nothing_to_clear", count: 0 };

      const next = JSON.parse(JSON.stringify(current));
      const nextYear = next.years[String(year)];
      const now = nowIso(current);
      for (const orphan of orphans) {
        if (orphan.kind === "static") {
          setRecordValue(nextYear.values, orphan.label, new Array(12).fill(0));
          if (!nextYear.staticValueMeta) nextYear.staticValueMeta = {};
          setRecordValue(nextYear.staticValueMeta, orphan.label, new Array(12).fill(now));
          continue;
        }
        const monthData = ensureMonthShape(nextYear.months?.[String(orphan.month)]);
        nextYear.months[String(orphan.month)] = monthData;
        delete monthData.manualEntries[orphan.label];
        setRecordValue(monthData.manualEntryMeta, orphan.label, { deletedAt: now });
      }
      setDraft(next);
      return { cleared: true, count: orphans.length };
    },
    [setDraft, draftRef]
  );

  const removeImportBatch = useCallback(
    (year, month, batchId, options = {}) => {
      const current = draftRef.current || {};
      if (!budgetIntentMatches(current, year, options)) {
        return { removed: false, reason: "stale_intent" };
      }
      const next = JSON.parse(JSON.stringify(current));
      const monthData = ensureDynamicMonth(next, year, month);
      if (!monthData) return { removed: false, reason: "missing_period" };
      const batch = (monthData.imports || []).find((entry) => entry?.id === batchId);
      if (!batch) return { removed: false, reason: "missing_batch" };
      const now = nowIso(current);
      monthData.transactions = (monthData.transactions || []).filter(
        (tx) => tx.importBatchId !== batchId
      );
      monthData.imports = (monthData.imports || []).filter((entry) => entry?.id !== batchId);
      if (!monthData.importBatchTombstones) monthData.importBatchTombstones = {};
      setRecordValue(monthData.importBatchTombstones, batchId, now);

      reconcileBudgetConfigAppliedHashes(next);
      setDraft(next);
      return { removed: true };
    },
    [setDraft, draftRef]
  );

  const updateManualEntry = useCallback(
    (year, month, itemName, value, options = {}) => {
      const current = draftRef.current || {};
      const guardedOptions = { ...options, expectedItemName: itemName };
      if (!budgetIntentMatches(current, year, guardedOptions)) {
        return { updated: false, reason: "stale_intent" };
      }
      const next = JSON.parse(JSON.stringify(current));
      const monthData = ensureDynamicMonth(next, year, month);
      if (!monthData) return { updated: false, reason: "missing_period" };
      const now = nowIso(current);
      const itemId = getBudgetItemByName(next.years[String(year)], itemName)?.id || null;
      setRecordValue(monthData.manualEntryItemIds, itemName, itemId);
      if (value === 0 || value === null || value === undefined) {
        delete monthData.manualEntries[itemName];
        setRecordValue(monthData.manualEntryMeta, itemName, { deletedAt: now });
      } else {
        setRecordValue(monthData.manualEntries, itemName, value);
        setRecordValue(monthData.manualEntryMeta, itemName, { updatedAt: now });
      }
      setDraft(next);
      return { updated: true };
    },
    [setDraft, draftRef]
  );

  const exportJSON = useCallback(() => {
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const d = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `meridian-budget-${d}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [cfg]);

  const importJSON = useCallback(
    (json, options = {}) => {
      try {
        const parsed = typeof json === "string" ? JSON.parse(json) : json;
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
        const data = normalizeLegacyTagWarningPeriods(JSON.parse(JSON.stringify(parsed)));
        assertBudgetDeletionInput(data);
        if (data._budgetDataset && !sameBudgetDataset(data, draftRef.current)) return false;
        data._budgetDataset = JSON.parse(JSON.stringify(draftRef.current._budgetDataset));
        assertBudgetDatasetKey(configKey, data, draftRef.current);
        if (
          data?.schemaVersion !== undefined &&
          data.schemaVersion !== 1 &&
          data.schemaVersion !== BUDGET_SCHEMA_VERSION
        ) {
          return false;
        }
        if (
          data?.schemaVersion === BUDGET_SCHEMA_VERSION &&
          validateBudgetConfig(data, { allowLegacy: false }).length > 0
        ) {
          return false;
        }
        const normalized = normalizeBudgetConfig(data);
        if (data?.schemaVersion === undefined) delete normalized.schemaVersion;
        const merged = applyBudgetMountMigration(normalized);
        const migratedIssues = validateBudgetConfig(merged, {
          allowLegacy: merged.schemaVersion !== BUDGET_SCHEMA_VERSION,
        });
        if (migratedIssues.length > 0) return false;
        if (options.mergeDirty && hasBudgetBaseCurrencyMergeConflict(draftRef.current, merged)) {
          return false;
        }
        const mergeIntoDirtyDraft =
          options.mergeDirty &&
          isBudgetDraftSemanticallyDirty(draftRef.current, persistedRef.current);
        const sourceYears = JSON.parse(JSON.stringify(merged.years));
        if (!mergeIntoDirtyDraft) {
          const authoredAt = nowIso([persistedRef.current, draftRef.current, merged]);
          merged.replacementId = uuid();
          merged.replacementCreatedAt = authoredAt;
          for (const yearData of Object.values(merged.years)) {
            yearData.incarnationId = uuid();
            yearData.incarnationCreatedAt = authoredAt;
          }
        } else {
          for (const field of ["replacementId", "replacementCreatedAt"]) {
            if (Object.hasOwn(draftRef.current, field)) merged[field] = draftRef.current[field];
            else delete merged[field];
          }
          for (const [year, yearData] of Object.entries(merged.years)) {
            const currentYear = draftRef.current.years?.[year];
            if (!currentYear) continue;
            for (const field of ["incarnationId", "incarnationCreatedAt"]) {
              if (Object.hasOwn(currentYear, field)) yearData[field] = currentYear[field];
              else delete yearData[field];
            }
          }
        }
        rebindBudgetDeletionEvents(merged, sourceYears, uuid);
        const baselineOptions = { mappingId: `import:${uuid()}` };
        const nextDraft = captureBudgetFinancialBaselines(
          mergeIntoDirtyDraft ? mergeBudgetDraftWithIncoming(draftRef.current, merged) : merged,
          baselineOptions
        );
        if (validateBudgetConfig(nextDraft, { allowLegacy: false }).length > 0) return false;
        for (const [year, importedYear] of Object.entries(merged.years)) {
          const selectedYear = nextDraft.years[year];
          if (
            selectedYear?.type === importedYear.type &&
            compareBudgetYearIncarnations(selectedYear, importedYear) === 0
          ) {
            merged.years[year] = mergeBudgetCatalogYearMetadata(
              importedYear,
              selectedYear,
              importedYear
            );
          }
        }
        const nextPersisted = captureBudgetFinancialBaselines(merged, baselineOptions);
        if (validateBudgetConfig(nextPersisted, { allowLegacy: false }).length > 0) return false;
        skipResetRef.current = true;
        setPersisted(nextPersisted);
        replaceDraft(nextDraft);
        return true;
      } catch {
        return false;
      }
    },
    [configKey, setPersisted, draftRef, replaceDraft]
  );

  const getYearStats = useCallback(
    (year) => {
      const yearData = cfg.years?.[String(year)];
      return computeBudgetYearStats(
        yearData,
        cfg.fxRates,
        cfg.baseCurrency,
        cfg.fxRatesByDate,
        year,
        undefined,
        Math.max(fxMaturityClock, Date.now())
      );
    },
    [cfg, fxMaturityClock]
  );

  const getYearFxIssues = useCallback(
    (year) => {
      const yearData = cfg.years?.[String(year)];
      if (!yearData) return [];
      return collectBudgetFxIssues(
        {
          baseCurrency: cfg.baseCurrency,
          fxRates: cfg.fxRates,
          fxRatesByDate: cfg.fxRatesByDate,
          years: { [String(year)]: yearData },
        },
        Math.max(fxMaturityClock, Date.now())
      );
    },
    [cfg, fxMaturityClock]
  );

  return {
    cfg,
    configKey,
    datasetId,
    valuationTime: fxMaturityClock,
    baseCurrencyLocked,
    persistenceIssue,
    saveBlocker,
    validationIssues,
    fxFetchFailureCount: Object.keys(fxFetchFailures).length,
    fxFetchFailures,
    retryMissingFxRates,
    setCfg,
    upd,
    isDirty,
    saveDraft,
    resetDraft,
    sortedYears,
    addYear,
    deleteYear,
    addCatalogGroup,
    libraryAddPlacement,
    libraryDeletePlacement,
    libraryDeleteDefinitionUses,
    libraryDeleteDefinition,
    librarySetPlacementVisible,
    librarySetDefinitionVisible,
    libraryRetireDefinition,
    addCatalogCategories,
    archiveCatalogCategory,
    setGroupType,
    renameGroup,
    renameCategory,
    renameItem,
    reorderGroups,
    reorderCategories,
    reorderItems,
    moveCategory,
    moveItem,
    addAvailableTag,
    removeAvailableTag,
    setGroupTags,
    setCategoryTags,
    setItemTags,
    updateStaticValue,
    addTransactions,
    applyImportSelection,
    updateTransaction,
    removeTransaction,
    clearMonth,
    getOrphanedImplicitBaseAmounts,
    clearOrphanedImplicitBaseAmounts,
    removeImportBatch,
    updateManualEntry,
    exportJSON,
    importJSON,
    reloadSavedConfigs,
    getYearStats,
    getYearFxIssues,
    getItemMonthValues: useCallback(
      (yearData, itemName) =>
        getItemMonthValues(yearData, itemName, cfg.fxRates, cfg.baseCurrency, cfg.fxRatesByDate),
      [cfg.fxRates, cfg.baseCurrency, cfg.fxRatesByDate]
    ),
    getAllItemNames,
    computeMonthValues: useCallback(
      (monthData) =>
        computeMonthValues(monthData, cfg.fxRates, cfg.baseCurrency, cfg.fxRatesByDate),
      [cfg.fxRates, cfg.baseCurrency, cfg.fxRatesByDate]
    ),
  };
}
