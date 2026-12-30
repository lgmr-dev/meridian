import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from "recharts";
import { C, mono, categoricalColors } from "../../theme";
import { T } from "../../i18n";
import StatCard from "../../components/ui/StatCard";
import PeriodNavigationButton from "../../components/ui/PeriodNavigationButton";
import {
  getItemMonthValues,
  getAllItemNames,
  isBudgetTransactionCategorized,
} from "./useBudgetConfig";
import BudgetYearlyTable from "./BudgetYearlyTable";
import BudgetMonthlyView from "./BudgetMonthlyView";
import BudgetOverview from "./BudgetOverview";
import BudgetGroupTypeRepair, { budgetGroupTypeRepairs } from "./BudgetGroupTypeRepair";
import { useI18n } from "../../hooks/useI18n";
import { formatBudgetCurrency, formatBudgetPercent } from "./format";
import { safeBudgetAdd, safeBudgetSum } from "./arithmetic";
import useInlineConfirmationFocus from "./useInlineConfirmationFocus";
import { budgetYearIncarnationIdentity } from "./schema";
import { budgetFxIssueState } from "./fxRates";
import { getBudgetCatalogLabel, getBudgetFinancialItems, getBudgetItemLabel } from "./catalog";
import { budgetDatasetMessages } from "./datasetMessages";
import { budgetLibraryMessages } from "./libraryMessages";

export { formatBudgetCurrency } from "./format";

function formatTagHealthWarning(warning, lang, baseCurrency) {
  const labels = T.budget.tagHealth || {};
  const values = {
    legacyTag: warning.legacyTag || "",
    targetItem: warning.targetItem || "",
    currency: warning.currency || warning.unavailableCurrency || "",
    transactionAmount: formatBudgetCurrency(warning.transactionAmount, baseCurrency, 2, lang),
    manualAmount: formatBudgetCurrency(warning.manualAmount, baseCurrency, 2, lang),
  };
  const template = labels[warning.code];
  return template
    ? String(template).replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""))
    : warning.message;
}

export default function BudgetContent({
  config,
  selectedYear,
  setSelectedYear,
  view,
  setView,
  selectedMonth,
  setSelectedMonth,
}) {
  const { lang } = useI18n();
  const [confirmDeleteYear, setConfirmDeleteYear] = useState(null);
  const [confirmClearRetained, setConfirmClearRetained] = useState(null);
  const [intentNotice, setIntentNotice] = useState("");
  const [periodNotice, setPeriodNotice] = useState(null);
  const newYearRef = useRef(null);
  const saveButtonRef = useRef(null);
  const closeDeleteConfirmation = useCallback(() => setConfirmDeleteYear(null), []);
  const deleteConfirmation = useInlineConfirmationFocus(
    Boolean(confirmDeleteYear),
    closeDeleteConfirmation
  );
  const closeClearConfirmation = useCallback(() => setConfirmClearRetained(null), []);
  const clearConfirmation = useInlineConfirmationFocus(
    Boolean(confirmClearRetained),
    closeClearConfirmation
  );
  const {
    cfg,
    isDirty,
    saveDraft,
    resetDraft,
    sortedYears,
    addYear,
    deleteYear,
    getYearStats,
    getYearFxIssues,
    getOrphanedImplicitBaseAmounts,
    clearOrphanedImplicitBaseAmounts,
  } = config;
  const decimals = cfg.decimals ?? 0;
  const baseCurrency = cfg.baseCurrency || "EUR";
  const maximumYear = sortedYears[sortedYears.length - 1] || new Date().getFullYear() - 1;
  const canAddYear = maximumYear < 9999;

  useEffect(() => {
    if (sortedYears.length > 0 && (selectedYear == null || !sortedYears.includes(selectedYear))) {
      const fallback = sortedYears[sortedYears.length - 1];
      if (selectedYear != null) setPeriodNotice({ requested: selectedYear, fallback });
      setSelectedYear(fallback);
    }
  }, [selectedYear, sortedYears, setSelectedYear]);

  const yearData = cfg.years?.[String(selectedYear)];
  const activeView = view === "monthly" && yearData?.type === "static" ? "yearly" : view;
  const yearIdentity = budgetYearIncarnationIdentity(yearData);
  const retainedImplicitAmounts = useMemo(
    () =>
      selectedYear && getOrphanedImplicitBaseAmounts
        ? getOrphanedImplicitBaseAmounts(selectedYear)
        : [],
    [getOrphanedImplicitBaseAmounts, selectedYear]
  );

  useEffect(() => {
    if (!confirmDeleteYear) return;
    if (
      confirmDeleteYear.year === selectedYear &&
      confirmDeleteYear.yearIdentity === yearIdentity &&
      sortedYears.length > 1
    ) {
      return;
    }
    setConfirmDeleteYear(null);
    setIntentNotice(T.budget.table.remoteActionCanceled);
    newYearRef.current?.focus();
  }, [confirmDeleteYear, selectedYear, yearIdentity, sortedYears.length]);
  useEffect(() => {
    if (!confirmClearRetained) return;
    if (
      confirmClearRetained.year === selectedYear &&
      confirmClearRetained.yearIdentity === yearIdentity
    ) {
      return;
    }
    setConfirmClearRetained(null);
    setIntentNotice(T.budget.table.remoteActionCanceled);
  }, [confirmClearRetained, selectedYear, yearIdentity]);
  const yearValidationIssues = (config.validationIssues || []).filter((entry) =>
    entry.path.startsWith(`years.${selectedYear}.`)
  );
  const yearFxIssues = useMemo(
    () => (selectedYear && getYearFxIssues ? getYearFxIssues(selectedYear) : []),
    [getYearFxIssues, selectedYear]
  );
  const financialsValid = yearValidationIssues.length === 0 && yearFxIssues.length === 0;
  const fxState = budgetFxIssueState(yearFxIssues, config.fxFetchFailures);
  const groupTypeRepairs = budgetGroupTypeRepairs(cfg, config.validationIssues);
  const otherYearValidationIssues = yearValidationIssues.filter(
    (entry) => entry.code !== "group_type"
  );
  const stats = useMemo(
    () => (selectedYear && financialsValid ? getYearStats(selectedYear) : null),
    [selectedYear, financialsValid, getYearStats]
  );

  const tagCharts = useMemo(() => {
    if (!yearData?.groups || !stats) return [];
    const fxRates = cfg.fxRates;
    const fxRatesByDate = cfg.fxRatesByDate;
    const baseCurrency = cfg.baseCurrency || "EUR";
    const tags = cfg.availableTags || [];
    const financialItems = getBudgetFinancialItems(yearData);
    if (tags.length === 0) return [];

    const itemTotal = (item) => {
      const vals = getItemMonthValues(yearData, item, fxRates, baseCurrency, fxRatesByDate);
      return safeBudgetSum(vals);
    };

    const result = [];
    for (const tag of tags) {
      const slices = [];
      let unavailable = false;
      for (const group of yearData.groups) {
        if ((group.tags || []).includes(tag)) {
          let total = 0;
          for (const row of financialItems.filter((entry) => entry.group.id === group.id))
            total = safeBudgetAdd(total, itemTotal(row.item));
          if (!Number.isFinite(total)) {
            unavailable = true;
            break;
          }
          const abs = Math.abs(total);
          if (abs > 0) slices.push({ name: getBudgetCatalogLabel(group, lang) || "?", value: abs });
        } else {
          for (const cat of group.categories || []) {
            if ((cat.tags || []).includes(tag)) {
              let total = 0;
              for (const row of financialItems.filter((entry) => entry.category.id === cat.id))
                total = safeBudgetAdd(total, itemTotal(row.item));
              if (!Number.isFinite(total)) {
                unavailable = true;
                break;
              }
              const abs = Math.abs(total);
              if (abs > 0)
                slices.push({ name: getBudgetCatalogLabel(cat, lang) || "?", value: abs });
            } else {
              for (const item of cat.items || []) {
                if ((item.tags || []).includes(tag)) {
                  const total = itemTotal(item);
                  if (!Number.isFinite(total)) {
                    unavailable = true;
                    break;
                  }
                  const abs = Math.abs(total);
                  if (abs > 0)
                    slices.push({ name: getBudgetItemLabel(cat, item, lang) || "?", value: abs });
                }
              }
            }
            if (unavailable) break;
          }
        }
        if (unavailable) break;
      }
      if (
        !unavailable &&
        slices.length >= 2 &&
        Number.isFinite(safeBudgetSum(slices.map((slice) => slice.value)))
      ) {
        slices.sort((a, b) => b.value - a.value);
        result.push({ tag, slices });
      }
    }
    return result;
  }, [yearData, stats, cfg.fxRates, cfg.fxRatesByDate, cfg.baseCurrency, cfg.availableTags, lang]);

  const orphanedTags = useMemo(() => {
    if (!yearData || yearData.type !== "dynamic") return [];
    const validNames = new Set(getAllItemNames(yearData));
    const orphans = new Set();
    for (let m = 1; m <= 12; m++) {
      const monthData = yearData.months?.[String(m)];
      for (const tx of monthData?.transactions || []) {
        if (tx.tag && !validNames.has(tx.tag)) orphans.add(tx.tag);
      }
      for (const key of Object.keys(monthData?.manualEntries || {})) {
        if (!validNames.has(key)) orphans.add(key);
      }
    }
    return [...orphans].sort();
  }, [yearData]);

  const tagHealthWarnings = useMemo(
    () =>
      (cfg.tagHealthWarnings || []).filter(
        (warning) => !selectedYear || String(warning.year) === String(selectedYear)
      ),
    [cfg.tagHealthWarnings, selectedYear]
  );
  const annualUntagged = useMemo(() => {
    if (yearData?.type !== "dynamic") return { count: 0, months: [] };
    let count = 0;
    const months = [];
    for (let month = 1; month <= 12; month++) {
      const monthCount = (yearData.months?.[String(month)]?.transactions || []).filter(
        (tx) => !isBudgetTransactionCategorized(yearData, tx)
      ).length;
      if (monthCount === 0) continue;
      count += monthCount;
      months.push(month);
    }
    return { count, months };
  }, [yearData]);

  const saveResetBar = isDirty && (
    <div
      role={
        config.saveBlocker ||
        config.persistenceIssue === "conflict" ||
        config.persistenceIssue === "storage" ||
        config.persistenceIssue === "size"
          ? "alert"
          : undefined
      }
      aria-atomic={
        config.saveBlocker ||
        config.persistenceIssue === "conflict" ||
        config.persistenceIssue === "storage" ||
        config.persistenceIssue === "size"
          ? "true"
          : undefined
      }
      style={{
        position: "sticky",
        top: 0,
        zIndex: 20,
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 14px",
        marginBottom: 12,
        background: C.accent3 + "18",
        border: `1px solid ${C.accent3}44`,
        borderRadius: 6,
      }}
    >
      <span style={{ fontSize: 13, color: C.text, ...mono, flex: 1 }}>
        {config.saveBlocker?.kind === "deletion"
          ? T.budget.saveBlockedDeletion
          : config.saveBlocker?.kind === "currency" || config.persistenceIssue === "conflict"
            ? T.budget.saveBlockedCurrency
            : config.saveBlocker?.kind === "validation"
              ? groupTypeRepairs.length > 0
                ? T.budget.groupTypeRepair.saveBlocked
                : (T.budget.saveBlockedValidation || "Save is blocked by {path}.").replace(
                    "{path}",
                    config.saveBlocker.path
                  )
              : config.persistenceIssue === "size"
                ? T.budget.persistenceTooLarge
                : config.persistenceIssue === "storage"
                  ? T.budget.persistenceFailed
                  : T.budget.unsavedChanges}
      </span>
      <button
        onClick={resetDraft}
        style={{
          padding: "4px 12px",
          minHeight: 32,
          background: "transparent",
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          color: C.textDim,
          cursor: "pointer",
          fontSize: 12,
          ...mono,
        }}
      >
        {T.common.reset}
      </button>
      <button
        ref={saveButtonRef}
        onClick={() => saveDraft()}
        style={{
          padding: "4px 12px",
          minHeight: 32,
          background: C.accent3 + "33",
          border: `1px solid ${C.accent3}66`,
          borderRadius: 6,
          color: C.accent3,
          cursor: "pointer",
          fontSize: 12,
          ...mono,
          fontWeight: 510,
        }}
      >
        {T.common.save}
      </button>
    </div>
  );

  if (sortedYears.length === 0) {
    return (
      <div>
        {saveResetBar}
        <div style={{ textAlign: "center", padding: 60, color: C.textDim, ...mono, fontSize: 14 }}>
          <div style={{ marginBottom: 16 }}>{T.budget.noData}</div>
          <button
            onClick={() => {
              const y = new Date().getFullYear();
              addYear(y);
              setSelectedYear(y);
            }}
            style={{
              padding: "8px 16px",
              background: C.accent + "22",
              border: `1px solid ${C.accent}44`,
              borderRadius: 6,
              color: C.accent,
              cursor: "pointer",
              fontSize: 13,
              ...mono,
            }}
          >
            {T.budget.yearNav.newYear}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {otherYearValidationIssues.length > 0 && (
        <div
          role="alert"
          style={{
            marginBottom: 12,
            padding: "10px 12px",
            border: `1px solid ${C.danger}`,
            borderRadius: 6,
            background: C.danger + "10",
            color: C.text,
            ...mono,
            fontSize: 12,
            lineHeight: 1.55,
          }}
        >
          <strong style={{ color: C.danger }}>{T.budget.validation.title}</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 20 }}>
            {otherYearValidationIssues.map((entry) => (
              <li key={`${entry.code}:${entry.path}`}>{entry.message}</li>
            ))}
          </ul>
        </div>
      )}
      {view !== "overview" && yearFxIssues.length > 0 && (
        <div
          role={fxState.failedCount ? "alert" : "status"}
          aria-live={fxState.failedCount ? "assertive" : "polite"}
          style={{
            marginBottom: 12,
            padding: "10px 12px",
            border: `1px solid ${fxState.failedCount ? C.danger : C.border}`,
            borderRadius: 6,
            background: fxState.failedCount ? C.danger + "10" : "transparent",
            color: C.text,
            ...mono,
            fontSize: 12,
            lineHeight: 1.55,
          }}
        >
          <strong style={{ color: fxState.failedCount ? C.danger : C.textDim }}>
            {fxState.failedCount ? T.budget.yearFxUnavailableTitle : T.budget.fxLoadingTitle}
          </strong>
          <div style={{ marginTop: 4 }}>
            {(fxState.failedCount ? T.budget.yearFxUnavailableBody : T.budget.fxLoadingBody)
              .replace("{count}", String(yearFxIssues.length))
              .replace("{pairs}", [...new Set(yearFxIssues.map((issue) => issue.pair))].join(", "))}
          </div>
          {fxState.failedCount > 0 && (
            <button
              type="button"
              onClick={config.retryMissingFxRates}
              style={{
                marginTop: 8,
                minHeight: 36,
                padding: "6px 10px",
                border: `1px solid ${C.danger}`,
                borderRadius: 4,
                background: "transparent",
                color: C.danger,
                cursor: "pointer",
                ...mono,
              }}
            >
              {T.budget.monthly.retryFx}
            </button>
          )}
        </div>
      )}
      {view === "yearly" && annualUntagged.count > 0 && (
        <div
          role="alert"
          style={{
            marginBottom: 12,
            padding: "10px 12px",
            border: `1px solid ${C.accent2}`,
            borderRadius: 6,
            background: C.accent2 + "14",
            color: C.text,
            ...mono,
            fontSize: 12,
            lineHeight: 1.55,
          }}
        >
          <strong style={{ color: C.accent2 }}>{T.budget.annualUntaggedTitle}</strong>
          <div>{T.budget.annualUntaggedBody.replace("{count}", String(annualUntagged.count))}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            {annualUntagged.months.map((month) => (
              <button
                key={month}
                type="button"
                onClick={() => {
                  setSelectedMonth(month);
                  setView("monthly");
                }}
                style={{
                  minHeight: 36,
                  padding: "5px 9px",
                  border: `1px solid ${C.accent2}66`,
                  borderRadius: 4,
                  background: "transparent",
                  color: C.accent2,
                  cursor: "pointer",
                  ...mono,
                }}
              >
                {T.budget.months[month]}
              </button>
            ))}
          </div>
        </div>
      )}
      {saveResetBar}
      <BudgetGroupTypeRepair
        repairs={groupTypeRepairs}
        onChange={config.setGroupType}
        onComplete={() => saveButtonRef.current?.focus()}
      />

      {view !== "overview" && (
        <>
          {stats && (
            <div
              className="budget-summary"
              style={{ containerType: "inline-size", marginBottom: 16 }}
            >
              <div
                className={`budget-summary-cards${stats.projectionAvailable ? " has-projection" : ""}`}
              >
                <StatCard
                  className="budget-summary-card"
                  minWidth={0}
                  label={T.budget.stats.monthlyAvg}
                  value={formatBudgetCurrency(
                    stats.monthlyAvgExpenses == null ? null : -stats.monthlyAvgExpenses,
                    baseCurrency,
                    decimals,
                    lang
                  )}
                  color={C.accent}
                  info={T.budget.stats.monthlyAvgInfo}
                />
                <StatCard
                  className="budget-summary-card"
                  minWidth={0}
                  label={T.budget.stats.savingsRate}
                  value={formatBudgetPercent(stats.savingsRate, lang)}
                  color={stats.savingsRate == null || stats.savingsRate >= 0 ? C.accent3 : C.danger}
                  info={T.budget.stats.savingsRateInfo}
                />
                <StatCard
                  className="budget-summary-card"
                  minWidth={0}
                  label={
                    stats.periodKind === "current"
                      ? T.budget.stats.ytdBalance
                      : stats.periodKind === "historical"
                        ? T.budget.stats.historicalBalance
                        : T.budget.stats.plannedBalance
                  }
                  value={formatBudgetCurrency(stats.ytdSaldo, baseCurrency, decimals, lang)}
                  color={
                    stats.ytdSaldo == null ? C.muted : stats.ytdSaldo >= 0 ? C.accent3 : C.danger
                  }
                  info={
                    stats.periodKind === "current"
                      ? T.budget.stats.ytdBalanceInfo
                      : stats.periodKind === "historical"
                        ? T.budget.stats.historicalBalanceInfo
                        : T.budget.stats.plannedBalanceInfo
                  }
                />
                {stats.projectionAvailable && (
                  <StatCard
                    className="budget-summary-card"
                    minWidth={0}
                    label={
                      T.budget.stats.projectedYearEnd ||
                      `Projected Year-End (\u00D7${(12 / stats.populatedMonths).toFixed(1)})`
                    }
                    value={formatBudgetCurrency(stats.projectedSaldo, baseCurrency, decimals, lang)}
                    color={
                      stats.projectedSaldo == null
                        ? C.muted
                        : stats.projectedSaldo >= 0
                          ? C.accent3
                          : C.danger
                    }
                    info={
                      T.budget.stats.projectedYearEndInfo ||
                      "Year-end projection extrapolates the per-month average across the populated months in this year to all 12. Naive but standard budgeting practice — assumes the rest of the year resembles months observed so far."
                    }
                  />
                )}
                {!stats.projectionAvailable && (
                  <div className="budget-summary-reserved" aria-hidden="true" />
                )}
              </div>
            </div>
          )}

          {tagHealthWarnings.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 8,
                padding: "6px 12px",
                marginBottom: 12,
                background: C.accent2 + "14",
                border: `1px solid ${C.accent2}33`,
                borderRadius: 6,
                fontSize: 12,
                ...mono,
                color: C.accent2,
              }}
            >
              <span style={{ fontWeight: 510 }}>{"\u26A0"}</span>
              <span>
                {tagHealthWarnings.map((warning, i) => (
                  <span key={warning.id || `${warning.year}:${warning.month}:${i}`}>
                    {i > 0 && " "}
                    {formatTagHealthWarning(warning, lang, baseCurrency)}
                  </span>
                ))}
              </span>
            </div>
          )}

          {orphanedTags.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: 8,
                padding: "6px 12px",
                marginBottom: 12,
                background: C.accent2 + "14",
                border: `1px solid ${C.accent2}33`,
                borderRadius: 6,
                fontSize: 12,
                ...mono,
                color: C.accent2,
              }}
            >
              <span style={{ fontWeight: 510 }}>{"\u26A0"}</span>
              <span>
                {T.budget.orphanedTagsWarning ||
                  "Monthly transactions reference items not in yearly structure"}
                :{" "}
                {orphanedTags.map((t, i) => (
                  <span key={t}>
                    {i > 0 && ", "}
                    <span style={{ fontWeight: 510 }}>{t}</span>
                  </span>
                ))}
              </span>
            </div>
          )}

          {retainedImplicitAmounts.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 12px",
                marginBottom: 12,
                background: C.danger + "12",
                border: `1px solid ${C.danger}33`,
                borderRadius: 6,
                fontSize: 12,
                ...mono,
                color: C.danger,
              }}
            >
              <span style={{ flex: 1 }}>
                {T.budget.retainedValuesWarning.replace(
                  "{items}",
                  [...new Set(retainedImplicitAmounts.map((entry) => entry.label))].join(", ")
                )}
              </span>
              {!confirmClearRetained ? (
                <button
                  ref={clearConfirmation.triggerRef}
                  type="button"
                  onClick={() => setConfirmClearRetained({ year: selectedYear, yearIdentity })}
                  style={{
                    padding: "4px 10px",
                    minHeight: 32,
                    background: "transparent",
                    border: `1px solid ${C.danger}55`,
                    borderRadius: 6,
                    color: C.danger,
                    cursor: "pointer",
                    ...mono,
                  }}
                >
                  {T.budget.clearRetainedValues}
                </button>
              ) : (
                <span onKeyDown={clearConfirmation.onKeyDown} style={{ display: "flex", gap: 4 }}>
                  <span style={{ color: C.textDim }}>{T.budget.clearRetainedConfirm}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const target = confirmClearRetained;
                      const outcome = clearOrphanedImplicitBaseAmounts(target.year, {
                        expectedYearIncarnation: target.yearIdentity,
                      });
                      setIntentNotice(
                        outcome?.cleared
                          ? T.budget.retainedValuesCleared
                          : T.budget.table.remoteActionCanceled
                      );
                      clearConfirmation.closeAndFocus();
                    }}
                    style={{
                      padding: "4px 8px",
                      minHeight: 28,
                      background: "transparent",
                      border: 0,
                      color: C.danger,
                      cursor: "pointer",
                      ...mono,
                    }}
                  >
                    {T.budget.table.confirmYes}
                  </button>
                  <button
                    ref={clearConfirmation.cancelRef}
                    type="button"
                    onClick={() => clearConfirmation.closeAndFocus()}
                    style={{
                      padding: "4px 8px",
                      minHeight: 28,
                      background: "transparent",
                      border: 0,
                      color: C.textDim,
                      cursor: "pointer",
                      ...mono,
                    }}
                  >
                    {T.budget.table.confirmNo}
                  </button>
                </span>
              )}
            </div>
          )}

          {stats && tagCharts.length > 0 && (
            <div style={{ display: "flex", gap: 16, marginBottom: 16, flexWrap: "wrap" }}>
              {tagCharts.map(({ tag, slices }) => (
                <div
                  key={tag}
                  role="img"
                  aria-label={(T.budget.chartSummary || "{tag} breakdown: {details}")
                    .replace("{tag}", tag)
                    .replace(
                      "{details}",
                      slices
                        .map(
                          (slice) =>
                            `${slice.name} ${formatBudgetCurrency(slice.value, baseCurrency, decimals, lang)}`
                        )
                        .join(", ")
                    )}
                  style={{ flex: 1, minWidth: 200 }}
                >
                  <div
                    style={{
                      fontSize: 12,
                      color: C.textDim,
                      letterSpacing: "normal",
                      ...mono,
                      marginBottom: 4,
                      textAlign: "center",
                    }}
                  >
                    {tag.toUpperCase()}
                  </div>
                  <ResponsiveContainer width="100%" height={200}>
                    <PieChart accessibilityLayer={false}>
                      <Pie
                        rootTabIndex={-1}
                        data={slices}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={40}
                        outerRadius={65}
                        isAnimationActive={false}
                        label={({ name, percent }) =>
                          `${name} ${formatBudgetPercent(percent, lang, 0)}`
                        }
                        labelLine={false}
                        stroke={C.bg}
                        strokeWidth={2}
                        style={{ fontSize: 11, ...mono }}
                      >
                        {slices.map((_, i) => (
                          <Cell key={i} fill={categoricalColors(slices.length)[i]} />
                        ))}
                      </Pie>
                      <Tooltip
                        isAnimationActive={false}
                        itemSorter={null}
                        contentStyle={{
                          background: C.panel,
                          border: `1px solid ${C.border}`,
                          borderRadius: 6,
                          ...mono,
                          fontSize: 13,
                        }}
                        itemStyle={{ color: C.text }}
                        formatter={(v) => formatBudgetCurrency(v, baseCurrency, decimals, lang)}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 16,
          flexWrap: "wrap",
        }}
      >
        {view !== "overview" && (
          <>
            <PeriodNavigationButton
              direction="previous"
              label={T.budget.yearNav.previousYear}
              onClick={() => {
                const idx = sortedYears.indexOf(selectedYear);
                if (idx > 0) setSelectedYear(sortedYears[idx - 1]);
              }}
              disabled={sortedYears.indexOf(selectedYear) <= 0}
            />

            <span
              style={{
                fontSize: 14,
                fontWeight: 510,
                color: C.accent,
                ...mono,
                minWidth: 50,
                textAlign: "center",
              }}
            >
              {selectedYear}
            </span>

            <PeriodNavigationButton
              direction="next"
              label={T.budget.yearNav.nextYear}
              onClick={() => {
                const idx = sortedYears.indexOf(selectedYear);
                if (idx < sortedYears.length - 1) setSelectedYear(sortedYears[idx + 1]);
              }}
              disabled={sortedYears.indexOf(selectedYear) >= sortedYears.length - 1}
            />

            <button
              type="button"
              ref={newYearRef}
              disabled={!canAddYear}
              aria-describedby={!canAddYear ? "budget-add-year-limit" : undefined}
              onClick={() => {
                if (!canAddYear) return;
                const newYear = maximumYear + 1;
                addYear(newYear);
                setSelectedYear(newYear);
              }}
              style={{
                padding: "4px 10px",
                background: C.accent + "15",
                border: `1px solid ${C.accent}33`,
                borderRadius: 6,
                color: C.accent,
                cursor: canAddYear ? "pointer" : "not-allowed",
                fontSize: 12,
                ...mono,
                opacity: canAddYear ? 1 : 0.55,
              }}
            >
              {T.budget.yearNav.newYear}
            </button>
            {!canAddYear && (
              <span id="budget-add-year-limit" style={{ fontSize: 11, color: C.textDim, ...mono }}>
                {T.budget.yearNav.maximumYear}
              </span>
            )}

            {intentNotice && (
              <span role="status" style={{ fontSize: 11, color: C.textDim, ...mono }}>
                {intentNotice}
              </span>
            )}

            {sortedYears.length > 1 && !confirmDeleteYear && (
              <button
                ref={deleteConfirmation.triggerRef}
                onClick={() => {
                  setIntentNotice("");
                  setConfirmDeleteYear({ year: selectedYear, yearIdentity });
                }}
                style={{
                  padding: "4px 10px",
                  background: "transparent",
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  color: C.danger,
                  cursor: "pointer",
                  fontSize: 12,
                  ...mono,
                }}
              >
                {T.budget.yearNav.deleteYear}
              </button>
            )}
            {confirmDeleteYear && (
              <span
                onKeyDown={deleteConfirmation.onKeyDown}
                style={{
                  fontSize: 11,
                  ...mono,
                  whiteSpace: "nowrap",
                  display: "flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <span style={{ color: C.textDim }}>
                  {(T.budget.yearNav.deleteConfirm || "Delete {year}?").replace(
                    "{year}",
                    String(confirmDeleteYear.year)
                  )}
                </span>
                <button
                  onClick={() => {
                    const target = confirmDeleteYear;
                    const outcome = deleteYear(target.year, {
                      expectedYearIncarnation: target.yearIdentity,
                      preserveLastYear: true,
                    });
                    if (outcome?.deleted === false) {
                      setIntentNotice(T.budget.table.remoteActionCanceled);
                      deleteConfirmation.closeAndFocus(newYearRef);
                      return;
                    }
                    const idx = sortedYears.indexOf(target.year);
                    const remaining = sortedYears.filter((y) => y !== target.year);
                    if (remaining.length > 0) {
                      setSelectedYear(remaining[Math.min(idx, remaining.length - 1)]);
                    }
                    deleteConfirmation.closeAndFocus(newYearRef);
                  }}
                  style={{
                    background: "none",
                    border: "none",
                    color: C.danger,
                    cursor: "pointer",
                    fontSize: 12,
                    ...mono,
                    padding: "4px 8px",
                    minHeight: 28,
                    fontWeight: 510,
                  }}
                >
                  {T.budget.table.confirmYes}
                </button>
                <button
                  ref={deleteConfirmation.cancelRef}
                  onClick={() => deleteConfirmation.closeAndFocus()}
                  style={{
                    background: "none",
                    border: "none",
                    color: C.textDim,
                    cursor: "pointer",
                    fontSize: 12,
                    ...mono,
                    padding: "4px 8px",
                    minHeight: 28,
                  }}
                >
                  {T.budget.table.confirmNo}
                </button>
              </span>
            )}
          </>
        )}
        <div style={{ flex: 1 }} />

        {
          <div style={{ display: "flex", gap: 0 }}>
            {["yearly", "monthly", "overview"].map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={activeView === v}
                disabled={v === "monthly" && yearData?.type === "static"}
                onClick={() => setView(v)}
                style={{
                  padding: "4px 12px",
                  background: activeView === v ? C.accent + "22" : "transparent",
                  border: `1px solid ${activeView === v ? C.accent + "44" : C.border}`,
                  borderRadius:
                    v === "yearly" ? "3px 0 0 3px" : v === "overview" ? "0 3px 3px 0" : 0,
                  color: activeView === v ? C.accent : C.textDim,
                  cursor: "pointer",
                  fontSize: 12,
                  ...mono,
                  letterSpacing: "normal",
                  opacity: v === "monthly" && yearData?.type === "static" ? 0.45 : 1,
                }}
              >
                {T.budget.views[v]}
              </button>
            ))}
          </div>
        }
      </div>

      {config.libraryView?.placements.some((entry) => entry.hidden) && (
        <p role="status" style={{ color: C.textDim, fontSize: 12, margin: "0 0 12px" }}>
          {budgetLibraryMessages(lang).totalsNotice}
        </p>
      )}

      {periodNotice && selectedYear === periodNotice.fallback && (
        <p role="status" style={{ color: C.textDim, fontSize: 12, margin: "0 0 16px" }}>
          {budgetDatasetMessages(lang)
            .yearUnavailable.replace("{requested}", periodNotice.requested)
            .replace("{shown}", periodNotice.fallback)}
        </p>
      )}

      {view === "overview" ? (
        <BudgetOverview
          cfg={cfg}
          hiddenCategoryIds={config.hiddenCategoryIds}
          libraryHiddenByYear={config.libraryHiddenByYear}
          selectedYear={selectedYear}
          onSelectYear={setSelectedYear}
          fxFetchFailures={config.fxFetchFailures}
          valuationTime={config.valuationTime}
          retryMissingFxRates={config.retryMissingFxRates}
        />
      ) : (view === "yearly" || yearData?.type === "static") && yearFxIssues.length > 0 ? (
        <div
          role="status"
          style={{ padding: "28px 12px", textAlign: "center", color: C.textDim, ...mono }}
        >
          {T.budget.yearFxTotalsHidden}
        </div>
      ) : view === "yearly" || yearData?.type === "static" ? (
        <BudgetYearlyTable
          config={config}
          year={selectedYear}
          yearData={yearData}
          stats={stats}
          onMonthClick={(m) => {
            if (yearData?.type === "dynamic") {
              setSelectedMonth(m);
              setView("monthly");
            }
          }}
        />
      ) : (
        <BudgetMonthlyView
          config={config}
          year={selectedYear}
          yearData={yearData}
          selectedMonth={selectedMonth}
          setSelectedMonth={setSelectedMonth}
        />
      )}
    </div>
  );
}
