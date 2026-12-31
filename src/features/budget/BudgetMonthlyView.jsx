import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { getRecordValue } from "../../utils/safeRecord";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import {
  computeMonthTransactionValues,
  computeMonthValues,
  getBudgetImportReviewCandidates,
  getBudgetItemIdsByName,
  isBudgetTransactionCategorized,
} from "./useBudgetConfig";
import { budgetYearIncarnationIdentity } from "./schema";
import { parseCSV } from "./csvParsers";
import {
  collectBudgetFxIssues,
  formatBudgetFxRate,
  normalizeBudgetCurrency,
  resolveBudgetFxRate,
} from "./fxRates";
import { buildTagIndex, suggestTag } from "./autoTag";
import ImportReviewModal from "./ImportReviewModal";
import InfoTip from "../../components/ui/InfoTip";
import {
  beginImportForHash,
  finishImportForHash,
  makeImportIdempotencyKey,
  makeImportMonthKey,
} from "./importHash";
import { findImportRuleMatch } from "./importRules";
import { useI18n } from "../../hooks/useI18n";
import { formatPlainNumber, parseLocaleNumber } from "../../utils/localeNumber";
import { formatBudgetDate, formatBudgetNumber } from "./format";
import { budgetCurrencyMinorDigits, budgetImportSourceSnapshots } from "./importAdjustments";
import ImportTransactionEditor from "./ImportTransactionEditor";
import { budgetFxIssueState } from "./fxRates";
import { safeBudgetMultiply } from "./arithmetic";
import useInlineConfirmationFocus from "./useInlineConfirmationFocus";
import { getBudgetCatalogLabel, getBudgetItemLabel, getBudgetFinancialItems } from "./catalog";
import { getBudgetLibraryTagOptions } from "./library";
import { sortTagOptions } from "./tagOptions";

function fmtAmt(v, lang = "en") {
  return formatBudgetNumber(v, lang, 2, { parentheses: true, zero: "—" });
}

function clampWidth(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function textWidth(text, min, max) {
  return clampWidth(String(text || "").length * 7.5 + 24, min, max);
}

function applyTemplate(template, values) {
  return String(template || "").replace(/\{(\w+)\}/g, (_, key) =>
    String(getRecordValue(values, key) ?? "")
  );
}

function DraftNumberInput({
  value,
  lang,
  onCommit,
  ariaLabel,
  style,
  allowEmpty = false,
  editContext,
  onEditStart,
  onEditEnd,
}) {
  const [draft, setDraft] = useState(() => formatPlainNumber(value, lang));
  const [editing, setEditing] = useState(false);
  const inputRef = useRef(null);
  const refocusRef = useRef(false);
  const cancelBlurRef = useRef(false);
  const editLangRef = useRef(lang);
  const editContextRef = useRef(editContext);
  const editValueRef = useRef(value);

  useEffect(() => {
    if (!editing) setDraft(formatPlainNumber(value, lang));
  }, [editing, lang, value]);

  useEffect(() => {
    if (editing || !refocusRef.current) return;
    refocusRef.current = false;
    inputRef.current?.focus();
  }, [editing]);

  const commit = () => {
    if (allowEmpty && !String(draft).trim()) {
      if (Number.isFinite(editValueRef.current) && editValueRef.current !== 0)
        onCommit(0, editContextRef.current);
      setEditing(false);
      onEditEnd?.(editContextRef.current);
      return;
    }
    const parsed = parseLocaleNumber(draft, editLangRef.current);
    if (parsed === null) {
      setDraft(formatPlainNumber(value, lang));
    } else if (parsed !== (Number.isFinite(editValueRef.current) ? editValueRef.current : null)) {
      onCommit(Object.is(parsed, -0) ? 0 : parsed, editContextRef.current);
    }
    setEditing(false);
    onEditEnd?.(editContextRef.current);
  };

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={draft}
      onFocus={() => {
        cancelBlurRef.current = false;
        editLangRef.current = lang;
        editContextRef.current = editContext;
        editValueRef.current = value;
        setEditing(true);
        onEditStart?.(editContext);
      }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (cancelBlurRef.current) {
          cancelBlurRef.current = false;
          setDraft(formatPlainNumber(value, lang));
          setEditing(false);
          onEditEnd?.(editContextRef.current);
          return;
        }
        commit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === "Escape") refocusRef.current = true;
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          cancelBlurRef.current = true;
          event.currentTarget.blur();
        }
      }}
      style={style}
    />
  );
}

export function applyImportSelection(
  pendingTransactions,
  resolvedRows,
  keptIndices = pendingTransactions.map((_, index) => index)
) {
  const resolved = new Map(resolvedRows.map((row) => [row.txId, row.tag]));
  const kept = new Set(keptIndices);
  return pendingTransactions
    .filter((_, index) => kept.has(index))
    .map((tx) => ({
      ...tx,
      tag: resolved.get(tx.id) || null,
    }));
}

const MONTHLY_COLUMNS = [
  ["date", 154],
  ["bank", 92],
  ["payee", 148],
  ["description", 128],
  ["amount", 108],
  ["currency", 60],
  ["tag", 188],
  ["note", 90],
  ["action", 30],
];

const EMPTY_ARRAY = [];
const EMPTY_OBJECT = {};

export default function BudgetMonthlyView({
  config,
  year,
  yearData,
  selectedMonth,
  setSelectedMonth,
}) {
  const { lang } = useI18n();
  const valuationTime = config.valuationTime;
  const {
    cfg,
    addTransactions,
    applyImportSelection: applyReviewedImport,
    updateTransaction,
    removeTransaction,
    clearMonth,
    removeImportBatch,
    updateManualEntry,
    fxFetchFailures,
    retryMissingFxRates,
  } = config;

  const fileInputRef = useRef(null);
  const [uploadMsg, setUploadMsg] = useState(null);
  const [uploadMsgRole, setUploadMsgRole] = useState("status");
  const [bankFilter, setBankFilter] = useState(null);
  const [sortCol, setSortCol] = useState("date");
  const [sortDir, setSortDir] = useState(1);
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingTransactions, setPendingTransactions] = useState([]);
  const [pendingSuggestions, setPendingSuggestions] = useState(new Map());
  const [pendingImportRuleMatches, setPendingImportRuleMatches] = useState(new Map());
  const [pendingImportMeta, setPendingImportMeta] = useState(null);
  const [importsExpanded, setImportsExpanded] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(null);
  const [batchConfirm, setBatchConfirm] = useState(null);
  const [clearHover, setClearHover] = useState(false);
  const uploadMsgTimerRef = useRef(null);
  const activeImportHashRef = useRef(null);
  const uploadGenerationRef = useRef(0);
  const manualEditIntentRef = useRef(null);
  const importsToggleRef = useRef(null);
  const batchTriggerRefs = useRef(new Map());
  const closeClearConfirmation = useCallback(() => setClearConfirm(null), []);
  const closeBatchConfirmation = useCallback(() => setBatchConfirm(null), []);
  const clearConfirmation = useInlineConfirmationFocus(
    Boolean(clearConfirm),
    closeClearConfirmation
  );
  const closeClearAndFocus = clearConfirmation.closeAndFocus;
  const batchConfirmation = useInlineConfirmationFocus(
    batchConfirm !== null,
    closeBatchConfirmation
  );
  const closeBatchAndFocus = batchConfirmation.closeAndFocus;
  const getBatchTriggerRef = useCallback((batchId) => {
    if (!batchTriggerRefs.current.has(batchId)) {
      batchTriggerRefs.current.set(batchId, { current: null });
    }
    return batchTriggerRefs.current.get(batchId);
  }, []);

  const monthData = yearData?.months?.[String(selectedMonth)];
  const transactions = monthData?.transactions || EMPTY_ARRAY;
  const manualEntries = monthData?.manualEntries || EMPTY_OBJECT;
  const monthImports = monthData?.imports || EMPTY_ARRAY;
  const hiddenCategoryIds = useMemo(
    () => config.hiddenCategoryIds || new Set(),
    [config.hiddenCategoryIds]
  );
  const financialItems = useMemo(() => getBudgetFinancialItems(yearData), [yearData]);
  const tagOptions = useMemo(() => getBudgetLibraryTagOptions(cfg, year, lang), [cfg, year, lang]);
  const itemDisplayNames = useMemo(
    () => Object.fromEntries(tagOptions.map(({ value, label }) => [value, label])),
    [tagOptions]
  );
  const hiddenItemNames = useMemo(
    () =>
      new Set(
        financialItems
          .filter(
            ({ group, category, item }) =>
              hiddenCategoryIds.has(category.id) ||
              config.hiddenGroupIds?.has(group.id) ||
              config.hiddenItemIds?.has(item.id)
          )
          .map(({ item }) => item.name)
      ),
    [financialItems, hiddenCategoryIds, config.hiddenGroupIds, config.hiddenItemIds]
  );
  const allTags = useMemo(() => {
    return sortTagOptions(
      tagOptions.filter(({ archived }) => !archived).map(({ value }) => value),
      lang,
      itemDisplayNames
    );
  }, [lang, tagOptions, itemDisplayNames]);
  const tagItemIds = useMemo(() => getBudgetItemIdsByName(yearData), [yearData]);
  const yearIdentity = budgetYearIncarnationIdentity(yearData);
  const importCollisionCandidates = useMemo(
    () => getBudgetImportReviewCandidates(cfg, year, selectedMonth, lang),
    [cfg, selectedMonth, year, lang]
  );
  const tagIndex = useMemo(() => buildTagIndex(cfg), [cfg]);

  const banks = useMemo(() => {
    const set = new Set();
    for (const tx of transactions) if (tx.bank) set.add(tx.bank);
    return Array.from(set).sort();
  }, [transactions]);
  const effectiveBankFilter = bankFilter !== null && banks.includes(bankFilter) ? bankFilter : null;

  useEffect(() => {
    if (bankFilter !== effectiveBankFilter) setBankFilter(effectiveBankFilter);
  }, [bankFilter, effectiveBankFilter]);

  const visibleTxs = useMemo(() => {
    let txs = [...transactions];
    if (effectiveBankFilter !== null) {
      txs = txs.filter((t) => t.bank === effectiveBankFilter);
    }
    txs.sort((a, b) => {
      if (sortCol === "date") return (a.date || "").localeCompare(b.date || "") * sortDir;
      if (sortCol === "amount") return ((a.amount || 0) - (b.amount || 0)) * sortDir;
      if (sortCol === "payee") return (a.payee || "").localeCompare(b.payee || "") * sortDir;
      if (sortCol === "bank") return (a.bank || "").localeCompare(b.bank || "") * sortDir;
      if (sortCol === "tag") return (a.tag || "").localeCompare(b.tag || "") * sortDir;
      return 0;
    });
    return txs;
  }, [transactions, effectiveBankFilter, sortCol, sortDir]);

  const monthlyColumns = useMemo(() => {
    const displayBaseCurrency = normalizeBudgetCurrency(cfg.baseCurrency, "EUR");
    let amountWidth = textWidth(T.budget.monthly.amount, 108, 184);
    for (const tx of transactions) {
      amountWidth = Math.max(amountWidth, textWidth(fmtAmt(tx.amount, lang), 108, 184));
      const txCurrency = normalizeBudgetCurrency(tx.currency, displayBaseCurrency);
      if (txCurrency === displayBaseCurrency) continue;
      const fx = resolveBudgetFxRate(
        cfg.fxRates,
        cfg.fxRatesByDate,
        txCurrency,
        displayBaseCurrency,
        tx.date,
        {
          requireDated: true,
          today:
            valuationTime === undefined
              ? undefined
              : new Date(valuationTime).toISOString().slice(0, 10),
        }
      );
      if (fx?.rate) {
        const converted = safeBudgetMultiply(tx.amount, fx.rate);
        amountWidth = Math.max(
          amountWidth,
          textWidth(`${displayBaseCurrency} ${fmtAmt(converted, lang)}`, 108, 184)
        );
      }
    }
    return MONTHLY_COLUMNS.map(([key, width]) => [key, key === "amount" ? amountWidth : width]);
  }, [cfg.baseCurrency, cfg.fxRates, cfg.fxRatesByDate, lang, transactions, valuationTime]);

  const monthlyTableMinWidth = useMemo(
    () => monthlyColumns.reduce((sum, [, width]) => sum + width, 0),
    [monthlyColumns]
  );

  const untaggedCount = useMemo(
    () => transactions.filter((tx) => !isBudgetTransactionCategorized(yearData, tx)).length,
    [transactions, yearData]
  );

  const ghostSuggestions = useMemo(() => {
    const map = new Map();
    for (const tx of transactions) {
      if (isBudgetTransactionCategorized(yearData, tx)) continue;
      if (findImportRuleMatch(cfg.importRules, tx)) continue;
      const suggestion = suggestTag(tagIndex, tx, allTags);
      if (suggestion) map.set(tx.id, suggestion);
    }
    return map;
  }, [allTags, cfg.importRules, tagIndex, transactions, yearData]);

  const monthSummary = useMemo(
    () =>
      computeMonthValues(
        monthData,
        cfg.fxRates,
        cfg.baseCurrency,
        cfg.fxRatesByDate,
        yearData,
        valuationTime
      ),
    [monthData, cfg.fxRates, cfg.baseCurrency, cfg.fxRatesByDate, yearData, valuationTime]
  );
  const monthTransactionSummary = useMemo(
    () =>
      computeMonthTransactionValues(
        monthData,
        cfg.fxRates,
        cfg.baseCurrency,
        cfg.fxRatesByDate,
        yearData,
        valuationTime
      ),
    [monthData, cfg.fxRates, cfg.baseCurrency, cfg.fxRatesByDate, yearData, valuationTime]
  );

  const fxIssues = useMemo(
    () =>
      collectBudgetFxIssues(
        {
          baseCurrency: cfg.baseCurrency,
          fxRates: cfg.fxRates,
          fxRatesByDate: cfg.fxRatesByDate,
          years: {
            [String(year)]: {
              type: "dynamic",
              groups: yearData?.groups || [],
              months: { [String(selectedMonth)]: monthData },
            },
          },
        },
        valuationTime
      ),
    [
      cfg.baseCurrency,
      cfg.fxRates,
      cfg.fxRatesByDate,
      year,
      yearData?.groups,
      selectedMonth,
      monthData,
      valuationTime,
    ]
  );
  const fxState = budgetFxIssueState(fxIssues, fxFetchFailures);

  const itemsByGroup = useMemo(() => {
    const groups = [];
    for (const g of yearData?.groups || []) {
      if (config.hiddenGroupIds?.has(g.id)) continue;
      const items = [];
      for (const c of g.categories || []) {
        if (hiddenCategoryIds.has(c.id)) continue;
        for (const item of c.items || []) {
          if (config.hiddenItemIds?.has(item.id)) continue;
          const categoryLabel = getBudgetCatalogLabel(c, lang);
          const itemLabel = getBudgetItemLabel(c, item, lang);
          items.push({
            ...item,
            id: item.id || null,
            displayName:
              categoryLabel && categoryLabel !== itemLabel
                ? `${categoryLabel} / ${itemLabel}`
                : itemLabel,
          });
        }
      }
      if (items.length > 0) groups.push({ ...g, items });
    }
    return groups;
  }, [yearData, hiddenCategoryIds, config.hiddenGroupIds, config.hiddenItemIds, lang]);

  const showUploadMsg = useCallback((message, timeoutMs = 5000, role = "status") => {
    if (uploadMsgTimerRef.current) {
      clearTimeout(uploadMsgTimerRef.current);
      uploadMsgTimerRef.current = null;
    }
    setUploadMsg(message);
    setUploadMsgRole(role);
    if (message && timeoutMs > 0) {
      uploadMsgTimerRef.current = setTimeout(() => {
        setUploadMsg(null);
        uploadMsgTimerRef.current = null;
      }, timeoutMs);
    }
  }, []);

  const releasePendingImportLock = useCallback(() => {
    const contentHash = activeImportHashRef.current;
    if (!contentHash) return;
    activeImportHashRef.current = null;
    finishImportForHash(contentHash);
  }, []);

  useEffect(
    () => () => {
      uploadGenerationRef.current += 1;
      releasePendingImportLock();
      if (uploadMsgTimerRef.current) clearTimeout(uploadMsgTimerRef.current);
    },
    [releasePendingImportLock]
  );

  const resetPendingImport = useCallback(
    (message = null) => {
      uploadGenerationRef.current += 1;
      releasePendingImportLock();
      if (message) showUploadMsg(message);
      setModalOpen(false);
      setPendingTransactions([]);
      setPendingSuggestions(new Map());
      setPendingImportRuleMatches(new Map());
      setPendingImportMeta(null);
    },
    [releasePendingImportLock, showUploadMsg]
  );

  useEffect(() => {
    let canceled = false;
    if (
      clearConfirm &&
      (clearConfirm.year !== year ||
        clearConfirm.month !== selectedMonth ||
        clearConfirm.yearIdentity !== yearIdentity)
    ) {
      closeClearAndFocus();
      canceled = true;
    }
    if (
      batchConfirm &&
      (batchConfirm.year !== year ||
        batchConfirm.month !== selectedMonth ||
        batchConfirm.yearIdentity !== yearIdentity ||
        !monthImports.some((batch) => batch.id === batchConfirm.batchId))
    ) {
      closeBatchAndFocus(importsToggleRef);
      canceled = true;
    }
    const manualIntent = manualEditIntentRef.current;
    if (
      manualIntent &&
      (manualIntent.expectedYearIncarnation !== yearIdentity ||
        tagItemIds[manualIntent.itemName] !== manualIntent.expectedItemId)
    ) {
      manualEditIntentRef.current = null;
      canceled = true;
    }
    if (pendingImportMeta && pendingImportMeta.expectedYearIncarnation !== yearIdentity) {
      resetPendingImport(T.budget.table.remoteActionCanceled);
      return;
    }
    if (canceled) showUploadMsg(T.budget.table.remoteActionCanceled, 5000, "status");
  }, [
    batchConfirm,
    clearConfirm,
    closeBatchAndFocus,
    closeClearAndFocus,
    monthImports,
    pendingImportMeta,
    resetPendingImport,
    selectedMonth,
    showUploadMsg,
    tagItemIds,
    year,
    yearIdentity,
  ]);

  const handleReviewApply = useCallback(
    (resolvedRows, keptIndices = pendingTransactions.map((_, index) => index)) => {
      const meta = pendingImportMeta;
      if (!meta) return { applied: false, reason: "missing_review" };
      const result = applyReviewedImport(meta.year, meta.month, pendingTransactions, resolvedRows, {
        ...meta,
        hash: meta.importHash,
        bank: meta.detectedBank,
        keptIndices,
        rawTxCount: meta.rawTxCount,
      });
      if (!result?.applied) return result;
      const parts = [];
      if (result.updatedExistingCount) {
        parts.push(`${result.updatedExistingCount} ${T.budget.autoTag?.updates || "updates"}`);
      }
      if (result.txCount) {
        parts.push(`${result.txCount} ${T.budget.autoTag?.additions || "additions"}`);
      }
      let msg = `${meta.detectedBank}: ${
        parts.join(" + ") || T.budget.autoTag?.zeroChanges || "0 changes"
      }`;
      if (meta.other > 0 && meta.filteredToMonth) {
        msg += ` (${meta.other} ${T.budget.autoTag?.otherMonthsSkipped || "from other months skipped"})`;
      }
      if (meta.warnings.length > 0) msg += ` | ${meta.warnings.join("; ")}`;
      resetPendingImport(msg);
      return result;
    },
    [applyReviewedImport, pendingImportMeta, pendingTransactions, resetPendingImport]
  );

  const handleReviewClose = useCallback(() => resetPendingImport(), [resetPendingImport]);

  const handleUpload = useCallback(
    async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      e.target.value = "";
      if (activeImportHashRef.current) {
        showUploadMsg(T.budget.monthly.importAlreadyInProgress, 5000, "alert");
        return;
      }
      const generation = ++uploadGenerationRef.current;
      let contentHash = null;
      let acquiredImportLock = false;
      let finishLockInFinally = true;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        contentHash = await makeImportIdempotencyKey(bytes);
        if (generation !== uploadGenerationRef.current) return;
        if (!beginImportForHash(contentHash)) {
          showUploadMsg(T.budget.monthly.importAlreadyInProgress, 5000, "alert");
          return;
        }
        acquiredImportLock = true;
        let text;
        const decoderWarnings = [];
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          text = new TextDecoder("windows-1252").decode(bytes);
          decoderWarnings.push(T.budget.monthly.windows1252Warning);
        }
        const {
          transactions: parsed,
          warnings: parserWarnings,
          detectedBank,
          rawRowCount,
        } = parseCSV(text, T.budget.csvWarnings);
        const warnings = [...decoderWarnings, ...(parserWarnings || [])];
        if (parsed.length > 0) {
          const monthStr = String(selectedMonth).padStart(2, "0");
          const yearStr = String(year);
          const forMonth = parsed.filter((tx) => {
            if (!tx.date) return true;
            return tx.date.startsWith(`${yearStr}-${monthStr}`);
          });
          const other = parsed.length - forMonth.length;
          if (forMonth.length === 0) {
            showUploadMsg(
              (T.budget.monthly.noRowsForPeriod || "No rows match {month} {year}")
                .replace("{month}", T.budget.months[selectedMonth])
                .replace("{year}", String(year))
            );
            return;
          }
          const importHash = makeImportMonthKey(contentHash, year, selectedMonth);
          const toImport = forMonth;
          const priorBatch = (monthImports || []).find(
            (batch) => batch?.hash === importHash || batch?.contentHash === contentHash
          );
          const duplicateBatch = priorBatch || null;
          const suggestions = new Map();
          const ruleMatches = new Map();
          const availableTags = allTags;
          for (const tx of toImport) {
            const importRule = findImportRuleMatch(cfg.importRules, tx);
            if (importRule) {
              suggestions.set(tx.id, null);
              ruleMatches.set(tx.id, importRule);
            } else {
              suggestions.set(tx.id, suggestTag(tagIndex, tx, availableTags));
            }
          }
          setPendingTransactions(toImport.map((tx) => ({ ...tx, tag: null })));
          setPendingSuggestions(suggestions);
          setPendingImportRuleMatches(ruleMatches);
          setPendingImportMeta({
            year,
            month: selectedMonth,
            expectedYearIncarnation: yearIdentity,
            availableTags: allTags,
            availableTagItemIds: tagItemIds,
            existingTransactions: importCollisionCandidates,
            importHash,
            contentHash,
            detectedBank,
            fileName: file.name,
            warnings,
            other,
            filteredToMonth: true,
            rawTxCount: Number.isInteger(rawRowCount) ? rawRowCount : parsed.length,
            duplicateBatch,
            generation,
          });
          activeImportHashRef.current = contentHash;
          setModalOpen(true);
          showUploadMsg(null);
          finishLockInFinally = false;
        } else {
          showUploadMsg(warnings.join("; ") || T.budget.monthly.noTransactionsFound);
        }
      } catch {
        showUploadMsg(T.budget.monthly.importFailed, 5000, "alert");
      } finally {
        if (finishLockInFinally && acquiredImportLock && contentHash)
          finishImportForHash(contentHash);
      }
    },
    [
      allTags,
      cfg,
      importCollisionCandidates,
      monthImports,
      selectedMonth,
      showUploadMsg,
      tagIndex,
      tagItemIds,
      year,
      yearIdentity,
    ]
  );

  const handleSort = useCallback(
    (col) => {
      if (sortCol === col) setSortDir((d) => -d);
      else {
        setSortCol(col);
        setSortDir(1);
      }
    },
    [sortCol]
  );

  const sortArrow = (col) => (sortCol === col ? (sortDir === 1 ? " \u25B2" : " \u25BC") : "");

  const sortableHeader = (col, label, align = "left") => (
    <th
      scope="col"
      aria-sort={sortCol === col ? (sortDir === 1 ? "ascending" : "descending") : "none"}
      style={{ ...thStyle, textAlign: align }}
    >
      <button
        type="button"
        onClick={() => handleSort(col)}
        style={{
          width: "100%",
          padding: 0,
          border: 0,
          background: "transparent",
          color: "inherit",
          font: "inherit",
          textAlign: align,
          cursor: "pointer",
          minHeight: 24,
        }}
      >
        {label}
        {sortArrow(col)}
      </button>
    </th>
  );

  const btnStyle = {
    padding: "4px 10px",
    minHeight: 28,
    background: "transparent",
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.textDim,
    cursor: "pointer",
    fontSize: 12,
    ...mono,
  };

  const thStyle = {
    padding: "4px 8px",
    textAlign: "left",
    fontSize: 12,
    color: C.muted,
    ...mono,
    letterSpacing: "normal",
    borderBottom: `1px solid ${C.border}`,
    cursor: "pointer",
    userSelect: "none",
    whiteSpace: "nowrap",
  };

  const tdStyle = {
    padding: "4px 8px",
    fontSize: 13,
    ...mono,
    borderBottom: `1px solid ${C.border}22`,
    color: C.text,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  };

  const manualEntriesHeading = applyTemplate(T.budget.monthly.manualEntries, {
    currency: normalizeBudgetCurrency(cfg.baseCurrency, "EUR"),
  });

  const captionStyle = {
    captionSide: "top",
    textAlign: "left",
    padding: "0 0 6px",
    fontSize: 11,
    color: C.muted,
    ...mono,
  };

  return (
    <div>
      <div style={{ display: "flex", gap: 2, marginBottom: 12, flexWrap: "wrap" }}>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
          const candidateMonth = yearData?.months?.[String(m)];
          const hasData =
            (candidateMonth?.transactions || []).length > 0 ||
            Object.values(candidateMonth?.manualEntries || {}).some(
              (value) => Number.isFinite(value) && value !== 0
            ) ||
            (candidateMonth?.imports || []).length > 0 ||
            (cfg.tagHealthWarnings || []).some(
              (warning) => Number(warning?.year) === Number(year) && Number(warning?.month) === m
            );
          return (
            <button
              key={m}
              type="button"
              aria-pressed={selectedMonth === m}
              aria-label={
                hasData
                  ? `${T.budget.months[m]} — ${T.budget.monthly.hasActivity}`
                  : T.budget.months[m]
              }
              onClick={() => setSelectedMonth(m)}
              style={{
                padding: "5px 10px",
                background: selectedMonth === m ? C.accent + "22" : "transparent",
                border: `1px solid ${selectedMonth === m ? C.accent + "44" : C.border}`,
                borderRadius: 6,
                color: selectedMonth === m ? C.accent : hasData ? C.text : C.muted,
                cursor: "pointer",
                fontSize: 12,
                fontWeight: selectedMonth === m ? 600 : 400,
                ...mono,
                position: "relative",
              }}
            >
              {T.budget.monthsShort[m]}
              {hasData && (
                <span
                  style={{
                    position: "absolute",
                    top: 2,
                    right: 2,
                    width: 4,
                    height: 4,
                    borderRadius: "50%",
                    background: C.accent3,
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 12,
          flexWrap: "wrap",
        }}
      >
        <button
          onClick={() => fileInputRef.current?.click()}
          style={{
            ...btnStyle,
            background: C.accent + "15",
            border: `1px solid ${C.accent}33`,
            color: C.accent,
          }}
        >
          {T.budget.monthly.uploadCsv}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv"
          onChange={handleUpload}
          style={{ display: "none" }}
        />

        {banks.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
            <span style={{ fontSize: 12, color: C.muted, ...mono }}>
              {T.budget.monthly.bankFilter}:
            </span>
            <button
              type="button"
              aria-pressed={effectiveBankFilter === null}
              onClick={() => setBankFilter(null)}
              style={{
                ...btnStyle,
                padding: "2px 8px",
                fontSize: 11,
                background: effectiveBankFilter === null ? C.pine + "22" : "transparent",
                border: `1px solid ${effectiveBankFilter === null ? C.pine + "44" : C.border}`,
                color: effectiveBankFilter === null ? C.pine : C.textDim,
              }}
            >
              {T.budget.monthly.allBanks}
            </button>
            {banks.map((b) => (
              <button
                key={`bank:${b}`}
                type="button"
                aria-label={`${T.budget.monthly.bank}: ${b}`}
                aria-pressed={effectiveBankFilter === b}
                onClick={() => setBankFilter(b)}
                style={{
                  ...btnStyle,
                  padding: "2px 8px",
                  fontSize: 11,
                  background: effectiveBankFilter === b ? C.pine + "22" : "transparent",
                  border: `1px solid ${effectiveBankFilter === b ? C.pine + "44" : C.border}`,
                  color: effectiveBankFilter === b ? C.pine : C.textDim,
                }}
              >
                {b === T.budget.monthly.allBanks ? `${b} (${T.budget.monthly.bank})` : b}
              </button>
            ))}
          </div>
        )}

        <div style={{ flex: 1 }} />

        {clearConfirm ? (
          <div
            onKeyDown={clearConfirmation.onKeyDown}
            style={{ display: "flex", alignItems: "center", gap: 6, ...mono, fontSize: 12 }}
          >
            <span style={{ color: C.danger }}>
              {(T.budget.monthly.clearMonthConfirm || "Clear {month} {year}?")
                .replace("{month}", T.budget.months[clearConfirm.month])
                .replace("{year}", String(clearConfirm.year))}
            </span>
            <button
              type="button"
              onClick={() => {
                const outcome = clearMonth(clearConfirm.year, clearConfirm.month, {
                  expectedYearIncarnation: clearConfirm.yearIdentity,
                });
                if (outcome?.cleared === false) {
                  showUploadMsg(T.budget.table.remoteActionCanceled, 5000, "status");
                }
                clearConfirmation.closeAndFocus();
              }}
              style={{ ...btnStyle, padding: "2px 8px", color: C.danger }}
            >
              {T.budget.table.confirmYes}
            </button>
            <button
              type="button"
              ref={clearConfirmation.cancelRef}
              onClick={() => clearConfirmation.closeAndFocus()}
              style={{ ...btnStyle, padding: "2px 8px" }}
            >
              {T.budget.table.confirmNo}
            </button>
          </div>
        ) : (
          <button
            type="button"
            ref={clearConfirmation.triggerRef}
            onClick={() => setClearConfirm({ year, month: selectedMonth, yearIdentity })}
            onMouseEnter={() => setClearHover(true)}
            onMouseLeave={() => setClearHover(false)}
            style={{
              ...btnStyle,
              border: "1px solid transparent",
              color: clearHover ? C.danger : C.muted,
            }}
          >
            {T.budget.monthly.clearMonth}
          </button>
        )}

        <button
          onClick={() => {
            const tx = {
              id: crypto.randomUUID?.() || Math.random().toString(36).slice(2, 10),
              date: `${year}-${String(selectedMonth).padStart(2, "0")}-01`,
              bank: "",
              payee: "",
              description: "",
              amount: 0,
              currency: normalizeBudgetCurrency(cfg.baseCurrency, "EUR"),
              tag: null,
              note: "",
            };
            addTransactions(year, selectedMonth, [tx]);
          }}
          style={btnStyle}
        >
          {T.budget.monthly.addTransaction}
        </button>
      </div>

      {uploadMsg && (
        <div
          role={uploadMsgRole}
          aria-live={uploadMsgRole === "alert" ? "assertive" : "polite"}
          style={{
            fontSize: 12,
            color: C.accent3,
            ...mono,
            marginBottom: 8,
            padding: "4px 8px",
            background: C.accent3 + "12",
            borderRadius: 6,
          }}
        >
          {uploadMsg}
        </div>
      )}

      {untaggedCount > 0 && (
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          style={{
            fontSize: 12,
            color: C.accent2,
            ...mono,
            marginBottom: 8,
            padding: "6px 10px",
            background: C.accent2 + "12",
            border: `1px solid ${C.accent2}33`,
            borderRadius: 6,
          }}
        >
          {untaggedCount} {T.budget.monthly.untaggedWarning}
        </div>
      )}

      {fxIssues.length > 0 && (
        <div
          role={fxState.failedCount ? "alert" : "status"}
          aria-live={fxState.failedCount ? "assertive" : "polite"}
          aria-atomic="true"
          style={{
            fontSize: 12,
            color: fxState.failedCount ? C.accent2 : C.textDim,
            ...mono,
            marginBottom: 8,
            padding: "6px 10px",
            background: fxState.failedCount ? C.accent2 + "12" : "transparent",
            border: `1px solid ${fxState.failedCount ? C.accent2 + "33" : C.border}`,
            borderRadius: 6,
          }}
        >
          {applyTemplate(
            fxState.failedCount ? T.budget.monthly.fxMissingWarning : T.budget.fxLoadingBody,
            {
              count: fxIssues.length,
              pairs: fxIssues
                .map((issue) =>
                  issue.reason === "missing_date"
                    ? `${issue.pair} ${T.budget.monthly.fxMissingDate}`
                    : `${issue.pair} ${issue.date}`
                )
                .join(", "),
            }
          )}
          {fxState.failedCount > 0 && (
            <button
              type="button"
              onClick={retryMissingFxRates}
              style={{ ...btnStyle, marginLeft: 10, color: C.accent2 }}
            >
              {T.budget.monthly.retryFx}
            </button>
          )}
        </div>
      )}

      <div
        style={{
          marginBottom: 10,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          background: C.panel,
          overflow: "hidden",
        }}
      >
        <button
          type="button"
          ref={importsToggleRef}
          aria-expanded={importsExpanded}
          aria-controls="budget-import-history"
          onClick={() => setImportsExpanded((prev) => !prev)}
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "7px 10px",
            background: "transparent",
            border: "none",
            color: C.textDim,
            cursor: "pointer",
            ...mono,
            fontSize: 12,
            letterSpacing: "normal",
            outlineOffset: -2,
          }}
        >
          <span>{applyTemplate(T.budget.monthly.importsHeader, { n: monthImports.length })}</span>
          <span>{importsExpanded ? "▼" : "▶"}</span>
        </button>
        {importsExpanded && (
          <div
            id="budget-import-history"
            role="region"
            aria-label={T.budget.monthly.importHistory}
            style={{ borderTop: `1px solid ${C.border}`, padding: "4px 8px" }}
          >
            {monthImports.length === 0 ? (
              <div
                style={{
                  color: C.muted,
                  ...sans,
                  fontSize: 12,
                  padding: "6px 2px",
                }}
              >
                {T.budget.monthly.noImports}
              </div>
            ) : (
              monthImports.map((batch) => (
                <div
                  key={batch.id}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    columnGap: 8,
                    rowGap: 4,
                    padding: "4px 0",
                    color: C.textDim,
                    ...mono,
                    fontSize: 12,
                  }}
                >
                  <span
                    style={{
                      minWidth: 0,
                      flex: "1 1 130px",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {batch.fileName || "CSV"}
                  </span>
                  <span style={{ flex: "0 1 90px" }}>{batch.bank || "—"}</span>
                  <span style={{ flex: "0 0 92px" }}>
                    {formatBudgetDate(batch.importedAt, lang)}
                  </span>
                  <span style={{ flex: "0 0 70px" }}>
                    {applyTemplate(T.budget.monthly.importCounts, {
                      added: batch.addedCount ?? batch.txCount ?? 0,
                      updated: batch.updatedExistingCount ?? 0,
                    })}
                  </span>
                  <span style={{ flex: "0 1 auto", maxWidth: "100%", marginLeft: "auto" }}>
                    {batchConfirm?.batchId === batch.id ? (
                      <span
                        onKeyDown={(event) =>
                          batchConfirmation.onKeyDown(event, getBatchTriggerRef(batch.id))
                        }
                        style={{
                          display: "inline-flex",
                          flexWrap: "wrap",
                          justifyContent: "flex-end",
                          alignItems: "center",
                          gap: 6,
                          maxWidth: "100%",
                        }}
                      >
                        <span style={{ color: C.danger }}>
                          {T.budget.monthly.removeBatchConfirm}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const result = removeImportBatch(
                              batchConfirm.year,
                              batchConfirm.month,
                              batchConfirm.batchId,
                              { expectedYearIncarnation: batchConfirm.yearIdentity }
                            );
                            if (result.removed) batchTriggerRefs.current.delete(batch.id);
                            batchConfirmation.closeAndFocus(importsToggleRef);
                            showUploadMsg(
                              result.removed
                                ? T.budget.monthly.importBatchRemoved
                                : T.budget.table.remoteActionCanceled
                            );
                          }}
                          style={{ ...btnStyle, minWidth: 28, padding: "2px 7px", color: C.danger }}
                        >
                          {T.budget.table.confirmYes}
                        </button>
                        <button
                          type="button"
                          ref={batchConfirmation.cancelRef}
                          onClick={() =>
                            batchConfirmation.closeAndFocus(getBatchTriggerRef(batch.id))
                          }
                          style={{ ...btnStyle, minWidth: 28, padding: "2px 7px" }}
                        >
                          {T.budget.table.confirmNo}
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        ref={getBatchTriggerRef(batch.id)}
                        aria-label={applyTemplate(T.budget.monthly.removeBatchFor, {
                          fileName: batch.fileName || "CSV",
                        })}
                        onClick={() =>
                          setBatchConfirm({
                            year,
                            month: selectedMonth,
                            yearIdentity,
                            batchId: batch.id,
                          })
                        }
                        style={{
                          background: "transparent",
                          border: "none",
                          color: C.muted,
                          cursor: "pointer",
                          ...mono,
                          fontSize: 14,
                          lineHeight: 1,
                          padding: 0,
                          minWidth: 28,
                          minHeight: 28,
                        }}
                      >
                        {"×"}
                      </button>
                    )}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div
        className="budget-monthly-table-scroll"
        style={{ overflow: "auto", marginBottom: 24, containerType: "inline-size" }}
      >
        <table
          style={{
            width: "100%",
            borderCollapse: "collapse",
            tableLayout: "fixed",
            minWidth: monthlyTableMinWidth,
          }}
        >
          <caption style={captionStyle}>
            {applyTemplate(T.budget.monthly.transactionsCaption, {
              month: T.budget.months[selectedMonth],
              year,
              currency: normalizeBudgetCurrency(cfg.baseCurrency, "EUR"),
            })}
          </caption>
          <colgroup>
            {monthlyColumns.map(([key, width]) => (
              <col key={key} style={{ width }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {sortableHeader("date", T.budget.monthly.date)}
              {sortableHeader("bank", T.budget.monthly.bank)}
              {sortableHeader("payee", T.budget.monthly.payee)}
              <th scope="col" style={thStyle}>
                {T.budget.monthly.description}
              </th>
              {sortableHeader("amount", T.budget.monthly.amount, "right")}
              <th scope="col" style={thStyle}>
                <span style={{ display: "inline-flex", alignItems: "center" }}>
                  {T.budget.monthly.currency}
                  <InfoTip
                    text={applyTemplate(T.budget.monthly.currencyInfo, {
                      currency: normalizeBudgetCurrency(cfg.baseCurrency, "EUR"),
                    })}
                  />
                </span>
              </th>
              {sortableHeader("tag", T.budget.monthly.tag)}
              <th scope="col" style={thStyle}>
                {T.budget.monthly.note}
              </th>
              <th scope="col" style={thStyle} />
            </tr>
          </thead>
          <tbody>
            {visibleTxs.length === 0 && (
              <tr>
                <td
                  colSpan={9}
                  style={{
                    ...tdStyle,
                    textAlign: "center",
                    color: C.muted,
                    padding: 20,
                  }}
                >
                  {T.budget.monthly.uploadCsv}
                </td>
              </tr>
            )}
            {visibleTxs.map((tx) => (
              <TxRow
                key={tx.id}
                tx={tx}
                yearData={yearData}
                year={year}
                month={selectedMonth}
                allTags={allTags}
                tagDisplayNames={itemDisplayNames}
                baseCurrency={cfg.baseCurrency || "EUR"}
                fxRates={cfg.fxRates}
                fxRatesByDate={cfg.fxRatesByDate}
                fxFetchFailures={fxFetchFailures}
                lang={lang}
                updateTransaction={updateTransaction}
                removeTransaction={removeTransaction}
                onIssue={showUploadMsg}
                ghostSuggestion={ghostSuggestions.get(tx.id) || null}
                tdStyle={tdStyle}
              />
            ))}
          </tbody>
        </table>
      </div>

      {itemsByGroup.length > 0 && (
        <div style={{ marginBottom: 24 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              fontSize: 12,
              color: C.muted,
              ...mono,
              letterSpacing: "normal",
              marginBottom: 8,
            }}
          >
            {manualEntriesHeading}
            <InfoTip
              label={manualEntriesHeading}
              text={applyTemplate(T.budget.monthly.manualEntryInfo, {
                currency: normalizeBudgetCurrency(cfg.baseCurrency, "EUR"),
              })}
            />
          </div>
          {itemsByGroup.map((group) => (
            <div key={group.name} style={{ marginBottom: 8 }}>
              <div
                style={{
                  fontSize: 11,
                  color: group.type === "income" ? C.accent3 : C.accent,
                  ...mono,
                  letterSpacing: "normal",
                  padding: "4px 0 2px",
                  borderBottom: `1px solid ${C.border}22`,
                  marginBottom: 4,
                }}
              >
                {getBudgetCatalogLabel(group, lang)}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                {group.items.map((item, itemIndex) => {
                  const { id: itemId, name } = item;
                  const txSum = Object.prototype.hasOwnProperty.call(monthTransactionSummary, name)
                    ? getRecordValue(monthTransactionSummary, name)
                    : null;
                  const hasManual =
                    getRecordValue(manualEntries, name) != null &&
                    getRecordValue(manualEntries, name) !== 0;
                  const hasTx = transactions.some((t) => t.tag === name);
                  return (
                    <div
                      key={`${yearIdentity}:${itemId || name}`}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "5px 0",
                        borderBottom:
                          itemIndex < group.items.length - 1 ? `1px solid ${C.textDim}55` : "none",
                      }}
                    >
                      <span
                        style={{
                          fontSize: 13,
                          color: C.text,
                          ...mono,
                          minWidth: 0,
                          overflowWrap: "anywhere",
                          flex: 1,
                        }}
                      >
                        {item.displayName}
                        {hasTx && (
                          <span style={{ fontSize: 11, color: C.muted, marginLeft: 6 }}>
                            tx: {fmtAmt(txSum, lang)}
                          </span>
                        )}
                      </span>
                      <InfoTip
                        label={(
                          T.budget.monthly.manualEntryFor || "Manual amount for {item}"
                        ).replace("{item}", item.displayName)}
                        text={applyTemplate(T.budget.monthly.manualEntryInfo, {
                          currency: normalizeBudgetCurrency(cfg.baseCurrency, "EUR"),
                        })}
                      />
                      <DraftNumberInput
                        ariaLabel={(
                          T.budget.monthly.manualEntryFor || "Manual amount for {item}"
                        ).replace("{item}", item.displayName)}
                        value={hasManual ? getRecordValue(manualEntries, name) : ""}
                        lang={lang}
                        allowEmpty
                        editContext={{
                          year,
                          month: selectedMonth,
                          itemName: name,
                          expectedItemId: itemId,
                          expectedYearIncarnation: yearIdentity,
                        }}
                        onEditStart={(context) => {
                          manualEditIntentRef.current = context;
                        }}
                        onEditEnd={(context) => {
                          if (manualEditIntentRef.current === context) {
                            manualEditIntentRef.current = null;
                          }
                        }}
                        onCommit={(value, context) => {
                          const outcome = updateManualEntry(
                            context.year,
                            context.month,
                            context.itemName,
                            value,
                            context
                          );
                          if (outcome?.updated === false) {
                            showUploadMsg(T.budget.table.remoteActionCanceled, 5000, "status");
                          }
                        }}
                        style={{
                          width: 100,
                          flexShrink: 0,
                          background: C.inputBg,
                          border: `1px solid ${C.border}`,
                          borderRadius: 6,
                          color: group.type === "income" ? C.accent3 : C.text,
                          ...mono,
                          fontSize: 13,
                          padding: "3px 6px",
                          textAlign: "right",
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {Object.keys(monthSummary).length > 0 && (
        <div>
          <div
            style={{
              fontSize: 12,
              color: C.muted,
              ...mono,
              letterSpacing: "normal",
              marginBottom: 8,
            }}
          >
            {T.budget.monthly.monthSummary}
          </div>
          <table style={{ borderCollapse: "collapse", width: "100%", maxWidth: 400 }}>
            <caption style={captionStyle}>
              {applyTemplate(T.budget.monthly.summaryCaption, {
                month: T.budget.months[selectedMonth],
                year,
                currency: normalizeBudgetCurrency(cfg.baseCurrency, "EUR"),
              })}
            </caption>
            <tbody>
              {Object.entries(monthSummary)
                .filter(([tag]) => !hiddenItemNames.has(tag))
                .sort(([, a], [, b]) => a - b)
                .map(([tag, val]) => (
                  <tr key={tag}>
                    <th
                      scope="row"
                      style={{
                        ...tdStyle,
                        color: C.text,
                        textAlign: "left",
                        fontWeight: 400,
                        whiteSpace: "normal",
                        overflowWrap: "anywhere",
                        padding: "5px 12px 5px 0",
                      }}
                    >
                      {getRecordValue(itemDisplayNames, tag) || tag}
                    </th>
                    <td
                      style={{
                        ...tdStyle,
                        textAlign: "right",
                        color: val >= 0 ? C.accent3 : C.text,
                        padding: "5px 0",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {fmtAmt(val, lang)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}

      {modalOpen && (
        <ImportReviewModal
          open
          onClose={handleReviewClose}
          transactions={pendingTransactions}
          suggestions={pendingSuggestions}
          ruleMatches={pendingImportRuleMatches}
          availableTags={pendingImportMeta?.availableTags || allTags}
          availableTagItemIds={pendingImportMeta?.availableTagItemIds || tagItemIds}
          tagDisplayNames={itemDisplayNames}
          existingTransactions={
            pendingImportMeta?.existingTransactions || importCollisionCandidates
          }
          currentTransactions={importCollisionCandidates}
          duplicateBatch={pendingImportMeta?.duplicateBatch || null}
          warnings={pendingImportMeta?.warnings || []}
          onApply={handleReviewApply}
        />
      )}
    </div>
  );
}

function TxRow({
  tx,
  yearData,
  year,
  month,
  allTags,
  tagDisplayNames,
  baseCurrency,
  fxRates,
  fxRatesByDate,
  fxFetchFailures,
  lang,
  updateTransaction,
  removeTransaction,
  onIssue,
  ghostSuggestion,
  tdStyle,
}) {
  const [hover, setHover] = useState(false);
  const [editor, setEditor] = useState(null);
  const [review, setReview] = useState(null);
  const sourceCount = budgetImportSourceSnapshots(tx).length;

  const update = useCallback(
    (patch, editContext) => {
      const result = editContext
        ? updateTransaction(
            editContext.year,
            editContext.month,
            editContext.txId,
            patch,
            editContext
          )
        : updateTransaction(year, month, tx.id, patch);
      if (result?.reason === "stale_transaction_context") {
        onIssue?.(T.budget.table.remoteActionCanceled, 5000, "status");
      } else if (result?.reason === "missing_target_period") {
        onIssue?.(T.budget.monthly.createTargetYearFirst);
      } else if (result?.reason === "target_month_cleared") {
        onIssue?.(T.budget.monthly.targetMonthCleared.replace("{period}", patch.date.slice(0, 7)));
      } else if (result?.moved) {
        onIssue?.(
          (T.budget.monthly.transactionMoved || "Transaction moved to {period}").replace(
            "{period}",
            `${result.year}-${String(result.month).padStart(2, "0")}`
          )
        );
      }
      return result;
    },
    [year, month, tx.id, updateTransaction, onIssue]
  );

  const displayBaseCurrency = normalizeBudgetCurrency(baseCurrency, "EUR");
  const hasLiveTag = isBudgetTransactionCategorized(yearData, tx);
  const txCurrency = normalizeBudgetCurrency(tx.currency, displayBaseCurrency);
  const isFx = txCurrency !== displayBaseCurrency;
  const fx = isFx
    ? resolveBudgetFxRate(fxRates, fxRatesByDate, txCurrency, displayBaseCurrency, tx.date, {
        requireDated: true,
      })
    : null;
  const fxRate = fx?.rate || 0;
  const fxPending =
    isFx &&
    tx.amount !== 0 &&
    !fxRate &&
    budgetFxIssueState(
      [{ pair: `${txCurrency}/${displayBaseCurrency}`, date: tx.date, reason: "missing_rate" }],
      fxFetchFailures
    ).failedCount === 0;
  const baseAmount =
    isFx && tx.amount === 0 ? 0 : isFx && fxRate > 0 ? safeBudgetMultiply(tx.amount, fxRate) : null;
  const displayAmount = isFx ? baseAmount : tx.amount;
  const amountColor =
    displayAmount == null
      ? fxPending
        ? C.textDim
        : C.danger
      : displayAmount >= 0
        ? C.accent3
        : C.text;
  const amountInputValue = Number.isFinite(tx.amount) ? tx.amount : "";
  const formattedFxRate = formatBudgetFxRate(fxRate, lang);
  const fxDetail =
    tx.amount === 0
      ? `${displayBaseCurrency} ${fmtAmt(0, lang)}`
      : baseAmount != null
        ? `${displayBaseCurrency} ${fmtAmt(baseAmount, lang)} · × ${formattedFxRate}${fx.date ? ` · ${fx.date}` : ""}`
        : fxRate > 0
          ? `${displayBaseCurrency} — · ${T.budget.monthly.arithmeticUnavailable}`
          : `${txCurrency} ${fmtAmt(tx.amount, lang)} · ${fxPending ? T.budget.fxLoadingTitle : T.budget.monthly.fxNoRate}`;
  const fxTooltip =
    isFx && fxRate > 0
      ? baseAmount == null
        ? T.budget.monthly.arithmeticUnavailable
        : `${txCurrency} ${fmtAmt(tx.amount, lang)} \u00D7 ${formattedFxRate} = ${displayBaseCurrency} ${fmtAmt(baseAmount, lang)}${fx.date ? ` (${fx.date})` : ""}`
      : isFx
        ? `${txCurrency} ${fmtAmt(tx.amount, lang)} (${fxPending ? T.budget.fxLoadingTitle : T.budget.monthly.fxNoRate})`
        : null;

  const selectStyle = {
    width: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    backgroundColor: C.inputBg,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: hasLiveTag ? C.text : C.accent2,
    ...mono,
    fontSize: 12,
    padding: "2px 22px 2px 6px",
  };

  const ghostChipStyle = {
    width: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    background: "transparent",
    border: `1px dotted ${C.textDim}`,
    borderRadius: 6,
    color: C.textDim,
    ...mono,
    fontSize: 12,
    padding: "2px 6px",
    textDecorationLine: "underline",
    textDecorationStyle: "dotted",
    textUnderlineOffset: 3,
    cursor: "pointer",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  };

  const inputStyle = {
    width: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    background: "transparent",
    border: `1px solid transparent`,
    borderRadius: 4,
    color: C.text,
    ...mono,
    fontSize: 12,
    padding: "2px 4px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  };

  return (
    <>
      <tr
        className="budget-transaction-row"
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{
          background: !hasLiveTag ? C.accent2 + "08" : hover ? C.panel + "80" : "transparent",
        }}
      >
        <td style={{ ...tdStyle, fontSize: 12, color: C.textDim }}>
          <input
            type="date"
            value={/^\d{4}-\d{2}-\d{2}$/.test(tx.date || "") ? tx.date : ""}
            onChange={(e) => update({ date: e.target.value })}
            aria-label={T.budget.monthly.date}
            style={{ ...inputStyle, width: "auto", color: C.textDim }}
          />
        </td>
        <td style={{ ...tdStyle, fontSize: 12, color: C.muted }}>
          <input
            type="text"
            value={tx.bank || ""}
            onChange={(e) => update({ bank: e.target.value })}
            aria-label={T.budget.monthly.bank}
            title={tx.bank || ""}
            style={{ ...inputStyle, color: C.muted }}
          />
        </td>
        <td style={tdStyle}>
          <input
            type="text"
            value={tx.payee || ""}
            onChange={(e) => update({ payee: e.target.value })}
            aria-label={T.budget.monthly.payee}
            title={tx.payee || ""}
            style={inputStyle}
          />
        </td>
        <td style={tdStyle}>
          <input
            type="text"
            value={tx.description || ""}
            onChange={(e) => update({ description: e.target.value })}
            aria-label={T.budget.monthly.description}
            title={tx.description || ""}
            style={{ ...inputStyle, color: C.textDim }}
          />
        </td>
        <td
          style={{
            ...tdStyle,
            textAlign: "right",
            fontVariantNumeric: "tabular-nums",
            color: amountColor,
          }}
          title={fxTooltip}
        >
          <DraftNumberInput
            value={amountInputValue}
            lang={lang}
            editContext={{
              year,
              month,
              txId: tx.id,
              expectedYearIncarnation: budgetYearIncarnationIdentity(yearData),
              expectedCurrency: tx.currency,
            }}
            onCommit={(parsed, editContext) => update({ amount: parsed }, editContext)}
            ariaLabel={T.budget.monthly.amount}
            style={{
              ...inputStyle,
              textAlign: "right",
              color: amountColor,
            }}
          />
          <button
            type="button"
            className="budget-tx-review"
            aria-label={`${T.budget.importReview.monthlyEdit}: ${tx.payee || tx.date || tx.id}`}
            aria-expanded={!!editor}
            onClick={() => {
              if (editor) {
                setEditor(null);
                setReview(null);
                return;
              }
              setEditor({
                tx,
                year,
                month,
                txId: tx.id,
                expectedYearIncarnation: budgetYearIncarnationIdentity(yearData),
                expectedCurrency: tx.currency,
              });
            }}
            style={{
              color: C.textDim,
              background: "transparent",
              border: "none",
              cursor: "pointer",
              ...mono,
              fontSize: 10,
              padding: "2px 4px",
            }}
          >
            {T.budget.importReview.edit}
          </button>
          {isFx && (
            <span
              style={{
                display: "block",
                fontSize: 10,
                color: baseAmount != null || fxPending ? C.textDim : C.danger,
                lineHeight: 1.25,
                marginTop: 1,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {fxDetail}
            </span>
          )}
          {sourceCount > 1 && (
            <span
              style={{
                display: "block",
                color: C.accent2,
                fontSize: 10,
                lineHeight: 1.35,
                whiteSpace: "normal",
              }}
            >
              {T.budget.importReview.sourceConflict.replace("{count}", sourceCount)}
            </span>
          )}
          {sourceCount <= 1 &&
            tx.importSource &&
            (tx.importSource.amount !== tx.amount || tx.importSource.payee !== tx.payee) && (
              <span
                style={{
                  display: "block",
                  fontSize: 10,
                  lineHeight: 1.35,
                  color: C.textDim,
                  whiteSpace: "normal",
                  overflowWrap: "anywhere",
                }}
                title={`${T.budget.importReview.original}: ${tx.importSource.payee} · ${tx.importSource.currency} ${formatBudgetNumber(tx.importSource.amount, lang, budgetCurrencyMinorDigits(tx.importSource.currency))}`}
              >
                {T.budget.importReview.original}: {tx.importSource.currency}{" "}
                {formatBudgetNumber(
                  tx.importSource.amount,
                  lang,
                  budgetCurrencyMinorDigits(tx.importSource.currency)
                )}
              </span>
            )}
        </td>
        <td style={{ ...tdStyle, color: C.textDim, fontSize: 12 }} title={txCurrency}>
          {txCurrency}
        </td>
        <td style={tdStyle}>
          {!hasLiveTag && ghostSuggestion ? (
            <button
              type="button"
              aria-label={applyTemplate(T.budget.monthly.applySuggestedTagFor, {
                tag: getRecordValue(tagDisplayNames, ghostSuggestion.tag) || ghostSuggestion.tag,
                transaction: tx.payee || tx.description || tx.date || tx.id,
              })}
              onClick={() => update({ tag: ghostSuggestion.tag })}
              style={ghostChipStyle}
            >
              {getRecordValue(tagDisplayNames, ghostSuggestion.tag) || ghostSuggestion.tag}
              {T.budget.autoTag?.ghostChipSuffix || "?"}
            </button>
          ) : (
            <select
              className="budget-monthly-tag-select"
              aria-label={applyTemplate(T.budget.monthly.tagFor, {
                transaction: tx.payee || tx.description || tx.date || tx.id,
              })}
              value={hasLiveTag ? tx.tag : ""}
              onChange={(e) => update({ tag: e.target.value || null })}
              style={selectStyle}
            >
              <option value="">{T.budget.monthly.noTag}</option>
              {hasLiveTag && !allTags.includes(tx.tag) && (
                <option value={tx.tag} disabled>
                  {getRecordValue(tagDisplayNames, tx.tag) || tx.tag}
                </option>
              )}
              {allTags.map((t) => (
                <option key={t} value={t}>
                  {getRecordValue(tagDisplayNames, t) || t}
                </option>
              ))}
            </select>
          )}
        </td>
        <td style={tdStyle}>
          <input
            type="text"
            value={tx.note || ""}
            onChange={(e) => update({ note: e.target.value })}
            aria-label={T.budget.monthly.note}
            placeholder=""
            title={tx.note || ""}
            style={{
              ...inputStyle,
              background: "transparent",
              border: "none",
              color: C.textDim,
            }}
          />
        </td>
        <td style={{ ...tdStyle, textAlign: "center" }}>
          <button
            type="button"
            onClick={() => removeTransaction(year, month, tx.id)}
            style={{
              background: "transparent",
              border: "none",
              color: C.danger,
              cursor: "pointer",
              fontSize: 13,
              ...mono,
              padding: 0,
              lineHeight: 1,
              opacity: hover ? 1 : 0.7,
            }}
            title={T.budget.monthly.removeTransaction}
            aria-label={`${T.budget.monthly.removeTransaction}: ${tx.payee || tx.date || tx.id}`}
          >
            {"\u00D7"}
          </button>
        </td>
      </tr>
      {editor && (
        <tr className="budget-transaction-editor">
          <td colSpan={9} style={{ padding: "8px 12px 16px", background: C.panel }}>
            <ImportTransactionEditor
              tx={editor.tx}
              entry={
                tx.currency !== editor.expectedCurrency
                  ? { ...review, error: "changedRecord" }
                  : review
              }
              lang={lang}
              onChange={setReview}
              onUndo={() => {
                setReview(null);
                setEditor({
                  tx,
                  year,
                  month,
                  txId: tx.id,
                  expectedYearIncarnation: budgetYearIncarnationIdentity(yearData),
                  expectedCurrency: tx.currency,
                });
              }}
              onCancel={() => {
                setEditor(null);
                setReview(null);
              }}
              onApply={() => {
                if (review?.error || tx.currency !== editor.expectedCurrency) return;
                const result = update(review?.patch || {}, editor);
                if (result?.updated === false && result.reason !== "unchanged") {
                  setReview((previous) => ({ ...previous, error: "invalidReview" }));
                  return;
                }
                setEditor(null);
                setReview(null);
              }}
            />
          </td>
        </tr>
      )}
    </>
  );
}
