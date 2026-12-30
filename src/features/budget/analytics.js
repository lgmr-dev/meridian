import {
  collectOrphanedImplicitBaseAmounts,
  computeBudgetYearStats,
  computeStats,
  getItemMonthValues,
  isBudgetTransactionCategorized,
} from "./useBudgetConfig";
import { safeBudgetAdd, safeBudgetDivide, safeBudgetMultiply, safeBudgetSum } from "./arithmetic";
import { collectBudgetFxIssues, normalizeBudgetCurrency, resolveBudgetFxRate } from "./fxRates";
import { validateBudgetConfig } from "./schema";
import { getBudgetFinancialItems } from "./catalog";
import { budgetMergeTieKey } from "./mergeOrder";

const TYPES = ["income", "expense", "discretionary"];
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const financialType = (type) => (type === "savings" ? "expense" : type);
const blankMetrics = () => ({ income: null, expenses: null, balance: null, savingsRate: null });

export function budgetAnnualShare(year, type, total) {
  if (year?.status !== "available") return null;
  const denominator = type === "income" ? year.income : safeBudgetMultiply(year.expenses, -1);
  const numerator = type === "income" ? total : safeBudgetMultiply(total, -1);
  return denominator > 0 ? safeBudgetDivide(numerator, denominator) : null;
}

export function buildBudgetYearComposition(year) {
  return TYPES.map((type) => {
    const total =
      year?.status === "available"
        ? year.orderedClassification
          ? year.orderedClassification[type].total
          : safeBudgetSum(
              year.breakdown.filter((group) => group.type === type).map((group) => group.total)
            )
        : null;
    return {
      type,
      total,
      amount: type === "income" ? total : safeBudgetMultiply(total, -1),
      share: budgetAnnualShare(year, type, total),
    };
  });
}

function summarize(values) {
  return {
    ...computeStats(values),
    count: values.filter((value) => Number.isFinite(value) && value !== 0).length,
  };
}

function sumMonths(rows) {
  return Array.from({ length: 12 }, (_, month) =>
    safeBudgetSum(rows.map((row) => row.monthlyValues[month]))
  );
}

function nodeSummary(node, id, monthlyValues) {
  return {
    id,
    name: node.name,
    localizedNames: node.localizedNames,
    catalogId: node.catalogId,
    catalogLabelMode: node.catalogLabelMode,
    planningGroup: node.planningGroup,
    archived: node.archived,
    monthlyValues,
    ...summarize(monthlyValues),
  };
}

function sourceHierarchy(data, orderedItems) {
  const sourceCategories = new Map();
  const sourceGroupByItem = new Map();
  const blocks = new Map();
  const sourceGroups = data.catalogLineage?.sourceGroups;
  const newLeaves = Symbol("post-baseline leaves");
  for (const group of sourceGroups || []) {
    for (const category of group.categories) {
      const key = JSON.stringify(["source", category.id]);
      blocks.set(key, []);
      for (const item of category.items) {
        sourceCategories.set(item.id, key);
        sourceGroupByItem.set(item.id, group.id);
      }
    }
  }
  for (const entry of orderedItems) {
    const key =
      sourceCategories.get(entry.item.id) ??
      (sourceGroups ? newLeaves : JSON.stringify(["live", entry.category.id]));
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push(entry);
  }
  const baseline = new Set(data.financialOrder);
  const groupIds = sourceGroups
    ? sourceGroups.map((group) => group.id)
    : [
        ...new Set(
          orderedItems.filter(({ item }) => baseline.has(item.id)).map(({ group }) => group.id)
        ),
      ];
  const groupRanks = new Map(groupIds.map((id, index) => [id, index]));
  if (sourceGroups) groupRanks.set(newLeaves, groupIds.length);
  const months = (predicate) =>
    sumMonths(
      [...blocks.values()].map((entries) => ({
        monthlyValues: sumMonths(entries.filter(predicate).map((entry) => entry.summary)),
      }))
    );
  const orderGroups = (groups) =>
    [...groups].sort((left, right) => {
      const a = groupRanks.get(left.id);
      const b = groupRanks.get(right.id);
      if (a !== undefined || b !== undefined) return (a ?? Infinity) - (b ?? Infinity);
      const ak = budgetMergeTieKey(left.id);
      const bk = budgetMergeTieKey(right.id);
      return ak < bk ? -1 : ak > bk ? 1 : 0;
    });
  const accountingGroupId = (entry) =>
    sourceGroupByItem.get(entry.item.id) ?? (sourceGroups ? newLeaves : entry.group.id);
  return {
    months,
    classificationGroups: (type) => {
      const entries = orderedItems.filter((entry) => financialType(entry.group.type) === type);
      const ids = [...new Set(entries.map(accountingGroupId))];
      return orderGroups(ids.map((id) => ({ id }))).map(({ id }) => {
        const monthlyValues = months(
          (entry) => financialType(entry.group.type) === type && accountingGroupId(entry) === id
        );
        return { monthlyValues, ...summarize(monthlyValues) };
      });
    },
  };
}

function getExcluded(data, cfg, now) {
  const result = { transactionCount: 0, manualEntryCount: 0, staticValueCount: 0, amount: 0 };
  for (const orphan of collectOrphanedImplicitBaseAmounts(data)) {
    if (orphan.kind === "static") {
      result.staticValueCount += 1;
      result.amount = safeBudgetAdd(result.amount, safeBudgetSum(data.values[orphan.label]));
    } else {
      result.manualEntryCount += 1;
      result.amount = safeBudgetAdd(
        result.amount,
        data.months[orphan.month].manualEntries[orphan.label]
      );
    }
  }
  for (const entry of Object.values(data.type === "dynamic" ? data.months : {})) {
    for (const tx of entry.transactions) {
      if (isBudgetTransactionCategorized(data, tx)) continue;
      result.transactionCount += 1;
      const currency = normalizeBudgetCurrency(tx.currency, cfg.baseCurrency);
      const quote = resolveBudgetFxRate(
        cfg.fxRates,
        cfg.fxRatesByDate,
        currency,
        cfg.baseCurrency,
        tx.date,
        {
          requireDated: true,
          today: now.toISOString().slice(0, 10),
        }
      );
      const amount = tx.amount === 0 ? 0 : safeBudgetMultiply(tx.amount, quote?.rate);
      result.amount = safeBudgetAdd(result.amount, amount);
    }
  }
  return result;
}

function buildYear(year, data, cfg, now, issues) {
  const periodKind =
    Number(year) < now.getFullYear()
      ? "historical"
      : Number(year) > now.getFullYear()
        ? "future"
        : "current";
  const row = {
    year: Number(year),
    type: data?.type,
    periodKind,
    status: "unavailable",
    reasons: [],
    ...blankMetrics(),
    monthly: null,
    breakdown: [],
    excluded: null,
    comparison: null,
    coverage: {
      recordedMonths: [],
      activeMonths: [],
      monthCount: 0,
      completeness: "unknown",
      hasFutureEntries: false,
    },
  };
  if (issues.length) {
    row.reasons.push("invalid_data");
    row.validationIssues = issues;
    return row;
  }
  const allRecorded = new Set();
  if (data.type === "dynamic") {
    for (const [month, entry] of Object.entries(data.months)) {
      if (entry.transactions.length || Object.keys(entry.manualEntries).length)
        allRecorded.add(Number(month));
    }
  } else {
    for (const values of Object.values(data.values)) {
      values.forEach((value, index) => {
        if (value !== 0) allRecorded.add(index + 1);
      });
    }
  }
  const recordedMonths = [...allRecorded].sort((a, b) => a - b);
  row.coverage = {
    recordedMonths,
    activeMonths: [],
    monthCount: recordedMonths.length,
    completeness:
      data.type === "static" ? "unknown" : recordedMonths.length === 12 ? "full" : "partial",
    hasFutureEntries: [...allRecorded].some(
      (month) => periodKind === "future" || (periodKind === "current" && month > now.getMonth() + 1)
    ),
  };
  row.excluded = getExcluded(data, cfg, now);
  const fxIssues = collectBudgetFxIssues({ ...cfg, years: { [year]: data } }, now.getTime());
  if (fxIssues.length) {
    row.reasons.push("missing_fx");
    return row;
  }
  const stats = computeBudgetYearStats(
    data,
    cfg.fxRates,
    cfg.baseCurrency,
    cfg.fxRatesByDate,
    year,
    now,
    now.getTime()
  );
  const income = stats.totalIncome;
  const expenses = stats.totalExpenses;
  const balance = income.map((value, index) => safeBudgetAdd(value, expenses[index]));
  row.coverage.activeMonths = income.flatMap((value, index) =>
    value !== 0 || expenses[index] !== 0 ? [index + 1] : []
  );
  row.monthly = {
    income: summarize(income),
    expenses: summarize(expenses),
    balance: summarize(balance),
  };
  row.income = row.monthly.income.total;
  row.expenses = row.monthly.expenses.total;
  row.balance = safeBudgetAdd(row.income, row.expenses);
  row.savingsRate = row.income > 0 ? safeBudgetDivide(row.balance, row.income) : null;
  const orderedItems = Array.isArray(data.financialOrder)
    ? getBudgetFinancialItems(data).map((entry) => ({
        ...entry,
        summary: nodeSummary(
          entry.item,
          entry.item.id,
          getItemMonthValues(
            data,
            entry.item,
            cfg.fxRates,
            cfg.baseCurrency,
            cfg.fxRatesByDate,
            now.getTime()
          )
        ),
      }))
    : null;
  const hierarchy = orderedItems ? sourceHierarchy(data, orderedItems) : null;
  row.breakdown = data.groups.map((group, gi) => {
    const categories = group.categories.map((category, ci) => {
      const items = category.items.map((item, ii) =>
        nodeSummary(
          item,
          item.id || `${year}:item:${gi}:${ci}:${ii}`,
          getItemMonthValues(
            data,
            item,
            cfg.fxRates,
            cfg.baseCurrency,
            cfg.fxRatesByDate,
            now.getTime()
          )
        )
      );
      return {
        ...nodeSummary(
          category,
          category.id || `${year}:category:${gi}:${ci}`,
          hierarchy
            ? hierarchy.months((entry) => entry.category.id === category.id)
            : sumMonths(items)
        ),
        items,
      };
    });
    return {
      ...nodeSummary(
        group,
        group.id || `${year}:group:${gi}`,
        hierarchy ? hierarchy.months((entry) => entry.group.id === group.id) : sumMonths(categories)
      ),
      type: financialType(group.type),
      categories,
    };
  });
  if (hierarchy) {
    row.orderedClassification = Object.fromEntries(
      TYPES.map((type) => {
        const groups = hierarchy.classificationGroups(type);
        const monthlyValues = sumMonths(groups);
        const groupTotals = groups.map((group) => group.total);
        return [
          type,
          {
            monthlyValues,
            ...summarize(monthlyValues),
            total: safeBudgetSum(groupTotals),
            groupTotals,
          },
        ];
      })
    );
  }
  if ([row.income, row.expenses, row.balance].some((value) => value === null)) {
    Object.assign(row, blankMetrics());
    row.reasons.push("overflow");
    return row;
  }
  row.status = recordedMonths.length ? "available" : "empty";
  if (row.status === "empty") Object.assign(row, blankMetrics());
  return row;
}

export function buildBudgetAnalytics(cfg, { asOfDate = new Date() } = {}) {
  if (!(asOfDate instanceof Date) || !Number.isFinite(asOfDate.getTime()))
    throw new Error("Invalid Budget analytics date");
  const config = cfg;
  const issues = validateBudgetConfig(config);
  const years = Object.entries(object(config?.years) ? config.years : {})
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([year, data]) =>
      buildYear(
        year,
        data,
        config,
        asOfDate,
        issues.filter(
          (issue) =>
            !issue.path.startsWith("years.") ||
            issue.path === `years.${year}` ||
            issue.path.startsWith(`years.${year}.`)
        )
      )
    );
  for (let index = 1; index < years.length; index += 1) {
    const current = years[index];
    const previous = years[index - 1];
    if (
      current.year !== previous.year + 1 ||
      [current, previous].some((row) => row.status !== "available")
    )
      continue;
    const coverageComparable = [current, previous].every(
      (row) => row.periodKind === "historical" && row.coverage.completeness === "full"
    );
    const comparison = {
      previousYear: previous.year,
      comparisonBasis: "recorded totals",
      coverageComparable,
      reasons: coverageComparable ? [] : ["not_coverage_adjusted"],
    };
    for (const key of ["income", "expenses", "balance"]) {
      const difference = safeBudgetAdd(current[key], safeBudgetMultiply(previous[key], -1));
      comparison[key] = {
        difference,
        percent: safeBudgetDivide(difference, Math.abs(previous[key])),
      };
    }
    comparison.savingsRateDifference = safeBudgetAdd(
      current.savingsRate,
      safeBudgetMultiply(previous.savingsRate, -1)
    );
    current.comparison = comparison;
  }
  const included = years.filter((year) => year.status !== "empty");
  const totals = blankMetrics();
  if (included.length && included.every((year) => year.status === "available")) {
    totals.income = safeBudgetSum(included.map((year) => year.income));
    totals.expenses = safeBudgetSum(included.map((year) => year.expenses));
    totals.balance = safeBudgetAdd(totals.income, totals.expenses);
    totals.savingsRate = totals.income > 0 ? safeBudgetDivide(totals.balance, totals.income) : null;
  }
  const classification = TYPES.map((type) => ({
    type,
    total:
      included.length && included.every((year) => year.status === "available")
        ? safeBudgetSum(
            included.flatMap((year) =>
              year.orderedClassification
                ? year.orderedClassification[type].groupTotals
                : year.breakdown.filter((group) => group.type === type).map((group) => group.total)
            )
          )
        : null,
  }));
  const excluded = {
    transactionCount: safeBudgetSum(years.map((year) => year.excluded?.transactionCount ?? 0)),
    manualEntryCount: safeBudgetSum(years.map((year) => year.excluded?.manualEntryCount ?? 0)),
    staticValueCount: safeBudgetSum(years.map((year) => year.excluded?.staticValueCount ?? 0)),
    amount: safeBudgetSum(years.map((year) => year.excluded?.amount ?? null)),
    unavailableYears: years.filter((year) => !year.excluded).map((year) => year.year),
  };
  return {
    baseCurrency: config?.baseCurrency,
    period: "recorded",
    years,
    totals,
    classification,
    excluded,
    includedYears: included.map((year) => year.year),
    validationIssues: issues,
  };
}
