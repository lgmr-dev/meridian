import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from "react";
import { getRecordValue } from "../../utils/safeRecord";
import { DragDropContext, Droppable, Draggable } from "@hello-pangea/dnd";
import { C, mono, sans, SCROLLBAR_SIZE } from "../../theme";
import { T } from "../../i18n";
import { getItemMonthValues, computeStats } from "./useBudgetConfig";
import InfoTip from "../../components/ui/InfoTip";
import { BUDGET_GROUP_TYPES, budgetYearIncarnationIdentity } from "./schema";
import { useI18n } from "../../hooks/useI18n";
import { formatPlainNumber, parseLocaleNumber } from "../../utils/localeNumber";
import { formatBudgetNumber, formatBudgetPercent } from "./format";
import { safeBudgetAdd, safeBudgetDivide, safeBudgetMultiply } from "./arithmetic";
import useInlineConfirmationFocus from "./useInlineConfirmationFocus";
import { getBudgetCatalogLabel, getBudgetItemLabel, getBudgetFinancialItems } from "./catalog";
import BudgetLibraryPicker from "./BudgetLibraryPicker";
import { budgetLibraryMessages, libraryText } from "./libraryMessages";
import { getBudgetLibraryPlacementImpact } from "./library";
import "./budget-yearly.css";
import { budgetMoveMessages, getBudgetDropIndicator } from "./tableMoves";
import usePersistedState from "../../hooks/usePersistedState";
import { useConfigSync } from "../../hooks/useConfigSync";
import {
  DEFAULT_TABLE_PREFERENCES,
  EMPTY_TABLE_DISCLOSURES,
  TABLE_PREFERENCE_OPTIONS,
} from "./tablePreferences";

const YEARLY_COLUMN_WIDTHS = {
  item: 210,
  month: 62,
  median: 80,
  average: 80,
  total: 90,
  action: 60,
};

const YEARLY_COLUMN_MAX_WIDTHS = {
  month: 116,
  median: 124,
  average: 124,
  total: 148,
};

const YEARLY_SCROLLBAR_GAP = 7;
const YEARLY_SCROLLBAR_CLEARANCE = SCROLLBAR_SIZE + YEARLY_SCROLLBAR_GAP;
const YEARLY_DISCLOSURE_WIDTH = 24;
const YEARLY_ROW_TIP_WIDTH = 30;
const YEARLY_CELL_INLINE_PADDING = 6;

const YEARLY_MONTHS = Array.from({ length: 12 }, (_, i) => i);
const NO_HIDDEN_CATEGORIES = new Set();

function hasGroup(yearData, groupId) {
  return (yearData?.groups || []).some((group) => group?.id === groupId);
}

function hasCategory(yearData, categoryId) {
  return (yearData?.groups || []).some((group) =>
    (group.categories || []).some((category) => category?.id === categoryId)
  );
}

function hasItem(yearData, itemId) {
  return (yearData?.groups || []).some((group) =>
    (group.categories || []).some((category) =>
      (category.items || []).some((item) => item?.id === itemId)
    )
  );
}

function intentTargetExists(yearData, intent) {
  if (!intent) return true;
  if (intent.library) return true;
  if (intent.type === "group" || intent.kind === "category") {
    return hasGroup(yearData, intent.groupId);
  }
  if (intent.type === "category" || intent.kind === "item") {
    return hasCategory(yearData, intent.categoryId);
  }
  if (intent.type === "item") return hasItem(yearData, intent.itemId);
  return true;
}

function editTargetId(editKey, prefix) {
  return editKey?.startsWith(prefix) ? editKey.slice(prefix.length) : null;
}

function staticEditItemId(editKey) {
  if (!editKey?.startsWith("v:")) return null;
  const monthSeparator = editKey.lastIndexOf(":");
  return monthSeparator > 1 ? editKey.slice(2, monthSeparator) : null;
}

function budgetStructureIdentity(yearData) {
  return JSON.stringify(
    (yearData?.groups || []).map((group) => [
      group?.id,
      (group.categories || []).map((category) => [
        category?.id,
        (category.items || []).map((item) => item?.id),
      ]),
    ])
  );
}

function fmtVal(v, decimals = 0, lang = "en") {
  return formatBudgetNumber(v, lang, decimals, { parentheses: true });
}

function fmtPct(v, lang = "en") {
  return formatBudgetPercent(v, lang);
}

function ratioToIncome(value, income, sign = 1) {
  const signedValue = sign === -1 ? safeBudgetMultiply(value, -1) : value;
  return safeBudgetDivide(signedValue, income);
}

function clampWidth(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function textWidth(text, min, max) {
  return clampWidth(String(text || "").length * 8.5 + 32, min, max);
}

function monthTextWidth(text) {
  return clampWidth(
    String(text || "").length * 7.5 + 24,
    YEARLY_COLUMN_WIDTHS.month,
    YEARLY_COLUMN_MAX_WIDTHS.month
  );
}

function InlineEditCell({
  value,
  display,
  cellKey,
  editingCell,
  setEditingCell,
  onCommit,
  style,
  ariaLabel,
  lang,
  decimals: dec = 0,
}) {
  const inputRef = useRef(null);
  const buttonRef = useRef(null);
  const returnFocusRef = useRef(false);
  const editLangRef = useRef(lang);
  const [draft, setDraft] = useState("");
  const isEditing = editingCell === cellKey;

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    } else if (!isEditing && returnFocusRef.current) {
      returnFocusRef.current = false;
      buttonRef.current?.focus();
    }
  }, [isEditing]);

  const startEdit = () => {
    editLangRef.current = lang;
    setDraft(value != null && value !== 0 ? formatPlainNumber(Math.abs(value), lang) : "");
    setEditingCell(cellKey);
  };

  const commit = () => {
    const parsed = parseLocaleNumber(draft, editLangRef.current);
    if (parsed === null && String(draft).trim()) {
      setEditingCell(null);
      return;
    }
    const next = parsed === null ? 0 : Math.abs(parsed);
    const current = Number.isFinite(value) ? Math.abs(value) : 0;
    if (next !== current) onCommit(next);
    setEditingCell(null);
  };

  if (isEditing) {
    return (
      <input
        ref={inputRef}
        aria-label={ariaLabel}
        inputMode="decimal"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") returnFocusRef.current = true;
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
          if (e.key === "Escape") setEditingCell(null);
        }}
        style={{
          background: C.inputBg,
          border: `1px solid ${C.accent}66`,
          borderRadius: 2,
          color: C.text,
          ...mono,
          fontSize: 12,
          padding: "2px 4px",
          width: "100%",
          minWidth: 0,
          boxSizing: "border-box",
          textAlign: "right",
        }}
      />
    );
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={startEdit}
      aria-label={ariaLabel}
      title={T.budget.doubleClickHint}
      style={{
        padding: 0,
        border: 0,
        background: "transparent",
        color: "inherit",
        font: "inherit",
        textAlign: "inherit",
        cursor: "text",
        minHeight: 24,
        display: "block",
        width: "100%",
        ...style,
      }}
    >
      {display != null ? display : fmtVal(value, dec, lang)}
    </button>
  );
}

function DragGrip() {
  return (
    <svg width="6" height="10" viewBox="0 0 6 10" fill="currentColor" style={{ display: "block" }}>
      <circle cx="1.5" cy="1.5" r="1" />
      <circle cx="4.5" cy="1.5" r="1" />
      <circle cx="1.5" cy="5" r="1" />
      <circle cx="4.5" cy="5" r="1" />
      <circle cx="1.5" cy="8.5" r="1" />
      <circle cx="4.5" cy="8.5" r="1" />
    </svg>
  );
}

function StructureTagEditor({ label, tags = [], availableTags = [], onChange }) {
  const remaining = availableTags.filter((tag) => !tags.includes(tag));
  if (tags.length === 0 && remaining.length === 0) return null;
  return (
    <details
      style={{ display: "inline-block", marginLeft: 6, maxWidth: "100%", verticalAlign: "middle" }}
    >
      <summary
        aria-label={(T.budget.tags.editFor || "Edit structure tags for {item}").replace(
          "{item}",
          label
        )}
        style={{
          cursor: "pointer",
          color: C.iris,
          fontSize: 11,
          minHeight: 24,
          lineHeight: "24px",
        }}
      >
        {T.budget.tags.title}
        {tags.length > 0 ? ` (${tags.length})` : ""}
      </summary>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 4,
          padding: "5px 0",
          minWidth: 0,
          maxWidth: "100%",
        }}
      >
        {tags.map((tag) => (
          <button
            key={tag}
            type="button"
            aria-label={(T.budget.tags.removeFrom || "Remove {tag} from {item}")
              .replace("{tag}", tag)
              .replace("{item}", label)}
            onClick={() => onChange(tags.filter((candidate) => candidate !== tag))}
            style={{
              minHeight: 28,
              border: `1px solid ${C.iris}44`,
              borderRadius: 999,
              background: C.iris + "12",
              color: C.iris,
              ...mono,
              fontSize: 10,
              cursor: "pointer",
              maxWidth: "100%",
              overflowWrap: "anywhere",
            }}
          >
            {tag} ×
          </button>
        ))}
        {remaining.length > 0 && (
          <select
            aria-label={(T.budget.tags.addTo || "Add tag to {item}").replace("{item}", label)}
            value=""
            onChange={(event) => {
              if (event.target.value) onChange([...tags, event.target.value]);
            }}
            style={{
              minHeight: 28,
              maxWidth: "100%",
              background: C.inputBg,
              color: C.text,
              border: `1px solid ${C.border}`,
            }}
          >
            <option value="">{T.budget.tags.addStructure || "Add tag…"}</option>
            {remaining.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        )}
        <InfoTip label={T.budget.tags.title} text={T.budget.tags.structureInfo} />
      </div>
    </details>
  );
}

function GroupTypeEditor({ value, label, onChange }) {
  const [editing, setEditing] = useState(false);
  const triggerRef = useRef(null);
  const selectRef = useRef(null);
  const returnFocusRef = useRef(false);
  const initialTypeRef = useRef(value);
  const isEditing = editing && initialTypeRef.current === value;
  const valid = BUDGET_GROUP_TYPES.has(value);
  const labels = {
    income: T.budget.table.groupTypeIncome,
    expense: T.budget.table.groupTypeExpense,
    discretionary: T.budget.table.groupTypeDiscretionary,
    savings: T.budget.table.groupTypeSavingsLegacy,
  };

  useLayoutEffect(() => {
    if (isEditing) selectRef.current?.focus();
    else {
      if (returnFocusRef.current) triggerRef.current?.focus();
      returnFocusRef.current = false;
      if (editing) setEditing(false);
    }
  }, [editing, isEditing]);

  const start = () => {
    initialTypeRef.current = value;
    setEditing(true);
  };
  const close = (restoreFocus = false) => {
    returnFocusRef.current = restoreFocus;
    setEditing(false);
  };
  const style = {
    ...sans,
    fontSize: 11,
    fontWeight: 400,
    minHeight: 24,
    maxWidth: "100%",
    boxSizing: "border-box",
    borderRadius: 4,
    padding: "2px 4px",
  };

  const typeDescription = `${valid ? labels[value] : T.budget.table.chooseGroupType}. ${T.budget.table.editGroupTypeHint}`;
  return (
    <span
      style={{
        display: "inline-flex",
        position: "relative",
        width: 24,
        height: 24,
        verticalAlign: "middle",
        zIndex: isEditing ? 3 : undefined,
      }}
    >
      {isEditing ? (
        <select
          ref={selectRef}
          aria-label={label}
          value={valid ? value : ""}
          onChange={(event) => {
            const next = event.target.value;
            if (BUDGET_GROUP_TYPES.has(next) && next !== value) onChange(next);
            close(true);
          }}
          onBlur={() => close()}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              close(true);
            }
          }}
          style={{
            ...style,
            position: "absolute",
            right: 0,
            top: 0,
            width: 140,
            maxWidth: "none",
            background: C.inputBg,
            border: `1px solid ${C.border}`,
            color: C.text,
          }}
        >
          <option value="" disabled>
            {T.budget.table.chooseGroupType}
          </option>
          <option value="income">{labels.income}</option>
          <option value="expense">{labels.expense}</option>
          <option value="discretionary">{labels.discretionary}</option>
          {value === "savings" && <option value="savings">{labels.savings}</option>}
        </select>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          className="budget-yearly-type-trigger"
          aria-label={label}
          aria-haspopup="listbox"
          aria-invalid={!valid || undefined}
          aria-description={typeDescription}
          title={`${label}. ${typeDescription}`}
          onDoubleClick={start}
          onClick={start}
          onKeyDown={(event) => {
            if (event.key === "F2") {
              event.preventDefault();
              start();
            }
          }}
          style={{
            ...style,
            background: "transparent",
            border: `1px solid ${valid ? "transparent" : C.danger}`,
            color: valid ? C.textDim : C.danger,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 24,
            padding: 0,
          }}
        >
          <svg
            aria-hidden="true"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 6h6m4 0h8M3 18h12m4 0h2M9 3v6m6 6v6" />
          </svg>
        </button>
      )}
    </span>
  );
}

export default function BudgetYearlyTable(props) {
  const { namespaceId } = useConfigSync();
  const datasetId = props.config.datasetId || props.config.cfg._budgetDataset?.id;
  const preferencesKey = `meridian:budget:layout:table:${namespaceId ?? "local"}:${datasetId ?? "unbound"}`;
  return (
    <BudgetYearlyTableContent key={preferencesKey} {...props} preferencesKey={preferencesKey} />
  );
}

function BudgetYearlyTableContent({ config, year, yearData, stats, onMonthClick, preferencesKey }) {
  const { lang } = useI18n();
  const libraryLabels = budgetLibraryMessages(lang);
  const {
    updateStaticValue,
    setGroupType,
    renameGroup,
    renameCategory,
    renameItem,
    reorderGroups,
    reorderCategories,
    reorderItems,
    moveCategory,
    moveItem,
    setGroupTags,
    setCategoryTags,
    setItemTags,
    cfg,
  } = config;
  const yearIdentity = `${year}:${budgetYearIncarnationIdentity(yearData)}`;
  const [preferences, setPreferences, { persistenceIssue, retryPersistence }] = usePersistedState(
    preferencesKey,
    DEFAULT_TABLE_PREFERENCES,
    TABLE_PREFERENCE_OPTIONS
  );
  const yearPreferences = getRecordValue(preferences, yearIdentity) || EMPTY_TABLE_DISCLOSURES;
  const collapsedGroups = yearPreferences.groups || EMPTY_TABLE_DISCLOSURES.groups;
  const collapsedCats = yearPreferences.categories || EMPTY_TABLE_DISCLOSURES.categories;
  const updateDisclosures = useCallback(
    (kind, updater) => {
      setPreferences((previous) => {
        const current = getRecordValue(previous, yearIdentity) || EMPTY_TABLE_DISCLOSURES;
        const entries = current[kind] || EMPTY_TABLE_DISCLOSURES[kind];
        const next = typeof updater === "function" ? updater(entries) : updater;
        return { ...previous, [yearIdentity]: { ...current, [kind]: next } };
      });
    },
    [setPreferences, yearIdentity]
  );
  const setCollapsedGroups = useCallback(
    (updater) => updateDisclosures("groups", updater),
    [updateDisclosures]
  );
  const setCollapsedCats = useCallback(
    (updater) => updateDisclosures("categories", updater),
    [updateDisclosures]
  );
  const categoryIsCollapsed = useCallback(
    (category) =>
      Object.prototype.hasOwnProperty.call(collapsedCats, category.id)
        ? getRecordValue(collapsedCats, category.id)
        : Boolean(category.catalogId && category.items?.length > 1),
    [collapsedCats]
  );
  const [editingCell, setEditingCell] = useState(null);
  const [editingName, setEditingName] = useState(null);
  const [draftName, setDraftName] = useState("");
  const nameEditSessionRef = useRef(null);
  const nameFocusReturnRef = useRef(null);
  const [pendingCreation, setPendingCreation] = useState(null);
  const [confirmingDelete, setConfirmingDelete] = useState(null);
  const [draggingType, setDraggingType] = useState(null);
  const [intentNotice, setIntentNotice] = useState("");
  const [dropTarget, setDropTarget] = useState(null);
  const rowNodesRef = useRef(new Map());
  const focusedRevealRef = useRef(null);
  const moveLabels = budgetMoveMessages(lang);
  const addGroupFocusRef = useRef(null);
  const addCategoryFocusRef = useRef(null);
  const addItemFocusRef = useRef(null);
  const dragStructureIdentityRef = useRef(null);
  const structureIdentity = budgetStructureIdentity(yearData);
  const reveal = config.tableReveal;
  const consumeTableReveal = config.consumeTableReveal;
  useEffect(() => {
    if (
      !reveal ||
      focusedRevealRef.current === reveal.request ||
      String(reveal.year) !== String(year) ||
      reveal.identity !== budgetYearIncarnationIdentity(yearData)
    )
      return;
    const group = yearData?.groups.find((entry) =>
      reveal.kind === "group"
        ? entry.id === reveal.id
        : entry.categories.some((category) =>
            reveal.kind === "category"
              ? category.id === reveal.id
              : category.items.some((item) => item.id === reveal.id)
          )
    );
    if (!group) return;
    setCollapsedGroups((previous) => ({ ...previous, [group.id]: false }));
    const category = group.categories.find((entry) =>
      reveal.kind === "category"
        ? entry.id === reveal.id
        : entry.items.some((item) => item.id === reveal.id)
    );
    if (category) setCollapsedCats((previous) => ({ ...previous, [category.id]: false }));
  }, [reveal, year, yearData, setCollapsedGroups, setCollapsedCats]);
  const currentDeleteImpact = useMemo(
    () =>
      confirmingDelete
        ? getBudgetLibraryPlacementImpact(cfg, {
            year,
            kind: confirmingDelete.type,
            id: confirmingDelete[`${confirmingDelete.type}Id`],
          })
        : null,
    [cfg, year, confirmingDelete]
  );
  const currentStructureIdentityRef = useRef(structureIdentity);
  currentStructureIdentityRef.current = structureIdentity;
  const previousYearIdentityRef = useRef(yearIdentity);
  const closeDeleteConfirmation = useCallback(() => setConfirmingDelete(null), []);
  const {
    triggerRef: deleteTriggerRef,
    cancelRef: deleteCancelRef,
    closeAndFocus: closeDeleteAndFocus,
    onKeyDown: onDeleteConfirmationKeyDown,
  } = useInlineConfirmationFocus(Boolean(confirmingDelete), closeDeleteConfirmation);

  useEffect(() => {
    if (!confirmingDelete) return;
    const onKey = (e) => {
      onDeleteConfirmationKeyDown(e);
    };
    const onClick = (e) => {
      if (!e.target.closest("[data-confirm-delete]")) closeDeleteAndFocus();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [closeDeleteAndFocus, confirmingDelete, onDeleteConfirmationKeyDown]);

  useEffect(() => {
    const incarnationChanged = previousYearIdentityRef.current !== yearIdentity;
    previousYearIdentityRef.current = yearIdentity;
    const editingGroupId = editTargetId(editingName, "g:");
    const editingCategoryId = editTargetId(editingName, "c:");
    const editingItemId = editTargetId(editingName, "i:");
    const staticItemId = staticEditItemId(editingCell);
    const invalidEditingName =
      editingGroupId !== null
        ? !hasGroup(yearData, editingGroupId)
        : editingCategoryId !== null
          ? !hasCategory(yearData, editingCategoryId)
          : editingItemId !== null
            ? !hasItem(yearData, editingItemId)
            : false;
    const invalidEditingCell = staticItemId !== null && !hasItem(yearData, staticItemId);
    const invalidDelete =
      !intentTargetExists(yearData, confirmingDelete) ||
      (confirmingDelete && currentDeleteImpact?.signature !== confirmingDelete.impact?.signature);
    const invalidCreation = !intentTargetExists(yearData, pendingCreation);
    const invalidDrag = Boolean(
      draggingType && dragStructureIdentityRef.current !== structureIdentity
    );
    if (
      !incarnationChanged &&
      !invalidEditingName &&
      !invalidEditingCell &&
      !invalidDelete &&
      !invalidCreation &&
      !invalidDrag
    ) {
      return;
    }
    const hadPendingIntent = Boolean(
      editingName || editingCell || confirmingDelete || pendingCreation || draggingType
    );
    const pendingTargetType =
      confirmingDelete?.type ||
      pendingCreation?.kind ||
      (editingGroupId !== null
        ? "group"
        : editingCategoryId !== null
          ? "category"
          : editingItemId !== null || staticItemId !== null
            ? "item"
            : draggingType);
    const fallbackFocusRef =
      pendingTargetType === "group"
        ? addGroupFocusRef
        : pendingTargetType === "category"
          ? addCategoryFocusRef
          : pendingTargetType === "item"
            ? addItemFocusRef
            : null;
    setEditingName(null);
    nameEditSessionRef.current = null;
    setEditingCell(null);
    setConfirmingDelete(null);
    setPendingCreation(null);
    setDraggingType(null);
    dragStructureIdentityRef.current = null;
    setDraftName("");
    if (hadPendingIntent) {
      setIntentNotice(T.budget.table.remoteActionCanceled);
      fallbackFocusRef?.current?.focus();
    }
  }, [
    confirmingDelete,
    currentDeleteImpact,
    draggingType,
    editingCell,
    editingName,
    pendingCreation,
    structureIdentity,
    yearData,
    yearIdentity,
  ]);

  const startRowDeletion = (event, kind, id, node, parent) => {
    event.stopPropagation();
    deleteTriggerRef.current = event.currentTarget;
    setIntentNotice("");
    const impact = getBudgetLibraryPlacementImpact(cfg, { year, kind, id });
    if (!impact) {
      setIntentNotice(T.budget.table.remoteActionCanceled);
      return;
    }
    setConfirmingDelete({
      type: kind,
      names: Object.fromEntries(
        ["en", "pt-BR"].map((locale) => [
          locale,
          parent ? getBudgetItemLabel(parent, node, locale) : getBudgetCatalogLabel(node, locale),
        ])
      ),
      [`${kind}Id`]: id,
      impact,
      yearIncarnation: budgetYearIncarnationIdentity(yearData),
    });
  };

  const deleteRow = (kind, id) => {
    const result = config.libraryDeletePlacement(year, kind, id, {
      expectedImpact: confirmingDelete?.impact?.signature,
      expectedYearIncarnation: confirmingDelete?.yearIncarnation,
    });
    setIntentNotice(
      result?.deleted ? libraryLabels.deleteDone : T.budget.table.remoteActionCanceled
    );
  };

  const fxRates = cfg.fxRates;
  const fxRatesByDate = cfg.fxRatesByDate;
  const valuationTime = config.valuationTime;
  const baseCurrency = cfg.baseCurrency || "EUR";
  const decimals = cfg.decimals ?? 0;
  const fv = (v) => fmtVal(v, decimals, lang);
  const months = YEARLY_MONTHS;
  const hiddenCategoryIds = config.hiddenCategoryIds || NO_HIDDEN_CATEGORIES;
  const hiddenGroupIds = config.hiddenGroupIds || NO_HIDDEN_CATEGORIES;
  const hiddenItemIds = config.hiddenItemIds || NO_HIDDEN_CATEGORIES;
  const financialRows = useMemo(
    () =>
      getBudgetFinancialItems(yearData).map((entry) => ({
        ...entry,
        values: getItemMonthValues(
          yearData,
          entry.item,
          fxRates,
          baseCurrency,
          fxRatesByDate,
          valuationTime
        ),
      })),
    [yearData, fxRates, baseCurrency, fxRatesByDate, valuationTime]
  );
  const hierarchyValues = useMemo(() => {
    const groups = new Map();
    const categories = new Map();
    for (const { group, category, values } of financialRows) {
      for (const [map, node] of [
        [groups, group],
        [categories, category],
      ]) {
        const totals = map.get(node) || new Array(12).fill(0);
        for (let month = 0; month < 12; month++)
          totals[month] = safeBudgetAdd(totals[month], values[month]);
        map.set(node, totals);
      }
    }
    return { groups, categories };
  }, [financialRows]);
  const savingsRateSummaryInfo =
    T.budget.table.savingsRateMonthlyInfo ||
    "Median and average summarize the monthly savings-rate series: month balance divided by month income, excluding months with no income but keeping real 0% savings months. These can differ from the annual Total because averaging monthly ratios is not the same as total saved divided by total income.";
  const labelWithInfo = (label, info) => (
    <span style={{ display: "inline-flex", alignItems: "center", verticalAlign: "top" }}>
      <span>{label}</span>
      <InfoTip label={label} text={info} />
    </span>
  );

  const totalIncomePerMonth = useMemo(() => {
    const totals = new Array(12).fill(0);
    for (const { group, values } of financialRows) {
      if (group.type !== "income") continue;
      for (let m = 0; m < 12; m++) totals[m] = safeBudgetAdd(totals[m], values[m]);
    }
    return totals;
  }, [financialRows]);

  const yearlyColumnWidths = useMemo(() => {
    const formatValue = (value) => fmtVal(value, decimals, lang);
    const monthWidths = months.map((m) => monthTextWidth(T.budget.monthsShort[m + 1]));
    let medianWidth = textWidth(
      T.budget.table.median,
      YEARLY_COLUMN_WIDTHS.median,
      YEARLY_COLUMN_MAX_WIDTHS.median
    );
    let averageWidth = textWidth(
      T.budget.table.average,
      YEARLY_COLUMN_WIDTHS.average,
      YEARLY_COLUMN_MAX_WIDTHS.average
    );
    let totalWidth = textWidth(
      T.budget.table.total,
      YEARLY_COLUMN_WIDTHS.total,
      YEARLY_COLUMN_MAX_WIDTHS.total
    );

    const noteMonth = (month, display) => {
      monthWidths[month] = Math.max(monthWidths[month], monthTextWidth(display));
    };
    const noteSummary = (key, display) => {
      if (key === "median") {
        medianWidth = Math.max(
          medianWidth,
          textWidth(display, YEARLY_COLUMN_WIDTHS.median, YEARLY_COLUMN_MAX_WIDTHS.median)
        );
      } else if (key === "average") {
        averageWidth = Math.max(
          averageWidth,
          textWidth(display, YEARLY_COLUMN_WIDTHS.average, YEARLY_COLUMN_MAX_WIDTHS.average)
        );
      } else if (key === "total") {
        totalWidth = Math.max(
          totalWidth,
          textWidth(display, YEARLY_COLUMN_WIDTHS.total, YEARLY_COLUMN_MAX_WIDTHS.total)
        );
      }
    };
    const noteStats = (values) => {
      const s = computeStats(values);
      noteSummary("median", formatValue(s.median));
      noteSummary("average", formatValue(s.average));
      noteSummary("total", formatValue(s.total));
    };

    for (const group of yearData?.groups || []) {
      const groupTotals = hierarchyValues.groups.get(group) || new Array(12).fill(0);
      for (const cat of group.categories || []) {
        const catTotals = hierarchyValues.categories.get(cat) || new Array(12).fill(0);
        for (const item of cat.items || []) {
          const vals = getItemMonthValues(
            yearData,
            item,
            fxRates,
            baseCurrency,
            fxRatesByDate,
            valuationTime
          );
          for (let m = 0; m < 12; m++) {
            noteMonth(m, formatValue(vals[m]));
          }
          noteStats(vals);
        }
        for (let m = 0; m < 12; m++) noteMonth(m, formatValue(catTotals[m]));
        noteStats(catTotals);
      }
      for (let m = 0; m < 12; m++) {
        noteMonth(m, formatValue(groupTotals[m]));
        if (group.type !== "income") {
          noteMonth(
            m,
            totalIncomePerMonth[m] > 0
              ? fmtPct(ratioToIncome(groupTotals[m], totalIncomePerMonth[m], -1), lang)
              : ""
          );
        }
      }
      noteStats(groupTotals);
    }

    if (stats) {
      for (let m = 0; m < 12; m++) {
        noteMonth(m, formatValue(stats.totalIncome[m]));
        noteMonth(m, formatValue(stats.totalExpenses[m]));
        noteMonth(m, formatValue(stats.saldo[m]));
        noteMonth(
          m,
          totalIncomePerMonth[m] > 0
            ? fmtPct(ratioToIncome(stats.saldo[m], totalIncomePerMonth[m]), lang)
            : ""
        );
      }
      const noteSignedStats = (values, sign = 1) => {
        const s = computeStats(values);
        noteSummary("median", formatValue(Number.isFinite(s.median) ? sign * s.median : null));
        noteSummary("average", formatValue(Number.isFinite(s.average) ? sign * s.average : null));
        noteSummary("total", formatValue(Number.isFinite(s.total) ? sign * s.total : null));
      };
      noteSignedStats(stats.totalIncome);
      noteSignedStats(stats.totalExpenses.map(Math.abs), -1);
      noteSignedStats(stats.saldo);
      noteSummary("median", fmtPct(stats.savingsRateStats?.median, lang));
      noteSummary("average", fmtPct(stats.savingsRateStats?.average, lang));
      noteSummary("total", fmtPct(stats.annualSavingsRate, lang));
    }

    return {
      item: YEARLY_COLUMN_WIDTHS.item + (yearData?.type === "static" ? YEARLY_ROW_TIP_WIDTH : 0),
      months: monthWidths,
      median: medianWidth,
      average: averageWidth,
      total: totalWidth,
      action: YEARLY_COLUMN_WIDTHS.action,
    };
  }, [
    baseCurrency,
    decimals,
    fxRates,
    fxRatesByDate,
    valuationTime,
    lang,
    months,
    stats,
    totalIncomePerMonth,
    yearData,
    hierarchyValues,
  ]);

  const yearlyTableMinWidth = useMemo(
    () =>
      yearlyColumnWidths.item +
      yearlyColumnWidths.months.reduce((sum, width) => sum + width, 0) +
      yearlyColumnWidths.median +
      yearlyColumnWidths.average +
      yearlyColumnWidths.total +
      yearlyColumnWidths.action,
    [yearlyColumnWidths]
  );

  const flatRows = useMemo(() => {
    if (!yearData?.groups) return [];
    const rows = [];
    const groups = yearData.groups;
    for (let gi = 0; gi < groups.length; gi++) {
      const group = groups[gi];
      if (hiddenGroupIds.has(group.id)) continue;
      const isCollapsed = getRecordValue(collapsedGroups, group.id);
      const isIncome = group.type === "income";
      rows.push({ type: "group", gi, groupId: group.id });
      if (!isIncome) {
        rows.push({ type: "pct-income", gi, groupId: group.id });
      }
      if (!isCollapsed) {
        for (let ci = 0; ci < (group.categories || []).length; ci++) {
          const cat = group.categories[ci];
          if (hiddenCategoryIds.has(cat.id)) continue;
          const catCollapsed = categoryIsCollapsed(cat);
          const showCatRow =
            cat.items?.length !== 1 ||
            hiddenItemIds.has(cat.items?.[0]?.id) ||
            getBudgetCatalogLabel(cat, lang) !== getBudgetItemLabel(cat, cat.items?.[0], lang);
          if (showCatRow) {
            rows.push({ type: "category", gi, ci, groupId: group.id, categoryId: cat.id });
          }
          if (!showCatRow || !catCollapsed) {
            for (let ii = 0; ii < (cat.items || []).length; ii++) {
              if (hiddenItemIds.has(cat.items[ii].id)) continue;
              rows.push({
                type: "item",
                moveKind: !showCatRow ? "category" : "item",
                gi,
                ci,
                ii,
                groupId: group.id,
                categoryId: cat.id,
                itemId: cat.items[ii].id,
              });
            }
          }
        }
      }
    }
    return rows;
  }, [
    yearData,
    collapsedGroups,
    categoryIsCollapsed,
    hiddenCategoryIds,
    hiddenGroupIds,
    hiddenItemIds,
    lang,
  ]);

  useLayoutEffect(() => {
    if (
      !reveal ||
      focusedRevealRef.current === reveal.request ||
      String(reveal.year) !== String(year) ||
      reveal.identity !== budgetYearIncarnationIdentity(yearData)
    )
      return;
    const node = rowNodesRef.current.get(`${reveal.kind}:${reveal.id}`);
    if (node) {
      node.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      node.querySelector(".budget-yearly-drag-handle")?.focus();
      focusedRevealRef.current = reveal.request;
      consumeTableReveal?.(reveal.request);
    }
  }, [reveal, flatRows, year, yearData, consumeTableReveal]);

  if (!yearData?.groups) {
    return (
      <div style={{ color: C.textDim, fontSize: 13, ...mono, padding: 20 }}>{T.budget.noData}</div>
    );
  }

  const isStatic = yearData.type === "static";

  const toggleGroup = (groupId) =>
    setCollapsedGroups((previous) => ({
      ...previous,
      [groupId]: !getRecordValue(previous, groupId),
    }));
  const toggleCat = (category) =>
    setCollapsedCats((previous) => ({
      ...previous,
      [category.id]: !categoryIsCollapsed(category),
    }));
  const visibleGroups = yearData.groups.filter((group) => !hiddenGroupIds.has(group.id));
  const visibleCategories = visibleGroups.flatMap((group) =>
    group.categories.filter((category) => !hiddenCategoryIds.has(category.id))
  );
  const allExpanded =
    visibleGroups.every((group) => !getRecordValue(collapsedGroups, group.id)) &&
    visibleCategories.every((category) => !categoryIsCollapsed(category));
  const toggleAll = () => {
    setCollapsedGroups(Object.fromEntries(visibleGroups.map((group) => [group.id, allExpanded])));
    setCollapsedCats(
      Object.fromEntries(visibleCategories.map((category) => [category.id, allExpanded]))
    );
  };

  const handleAddGroup = () => {
    setIntentNotice("");
    setPendingCreation({ kind: "group", library: true });
  };

  const handleAddCategory = () => {
    setIntentNotice("");
    setPendingCreation({ kind: "category", library: true });
  };

  const handleAddItem = () => {
    setIntentNotice("");
    setPendingCreation({ kind: "item", library: true });
  };

  const cancelCreation = (restoreFocus = true) => {
    const opener =
      pendingCreation?.kind === "group"
        ? addGroupFocusRef
        : pendingCreation?.kind === "category"
          ? addCategoryFocusRef
          : addItemFocusRef;
    setPendingCreation(null);
    setDraftName("");
    if (restoreFocus) opener.current?.focus();
  };

  const onDragStart = (start) => {
    setIntentNotice("");
    dragStructureIdentityRef.current = currentStructureIdentityRef.current;
    setEditingName(null);
    setConfirmingDelete(null);
    setDropTarget(null);
    const id = start.draggableId;
    if (id.startsWith("group::")) setDraggingType("group");
    else if (id.startsWith("cat::")) setDraggingType("category");
    else if (id.startsWith("item::")) setDraggingType("item");
    else setDraggingType(null);
  };

  const onDragEnd = (result) => {
    setDraggingType(null);
    setDropTarget(null);
    if (dragStructureIdentityRef.current !== currentStructureIdentityRef.current) {
      dragStructureIdentityRef.current = null;
      setIntentNotice(T.budget.table.remoteActionCanceled);
      return;
    }
    dragStructureIdentityRef.current = null;
    const { source, destination } = result;
    if (!destination || source.index === destination.index) return;

    const srcRow = flatRows.find((row) => {
      if (row.type === "group") return `group::${row.groupId}` === result.draggableId;
      if (row.type === "category") return `cat::${row.categoryId}` === result.draggableId;
      if (row.type === "item")
        return (
          (row.moveKind === "category" ? `cat::${row.categoryId}` : `item::${row.itemId}`) ===
          result.draggableId
        );
      return false;
    });
    const destRow = flatRows[destination.index];
    if (!srcRow || !destRow) return;

    const sourceKind = srcRow.moveKind || srcRow.type;
    if (
      sourceKind !== "group" &&
      (yearData.groups[srcRow.gi].type === "income") !==
        (yearData.groups[destRow.gi].type === "income")
    ) {
      setIntentNotice(moveLabels.blocked);
      return;
    }

    if (sourceKind === "group") {
      if (destRow.groupId && srcRow.groupId !== destRow.groupId) {
        reorderGroups(year, srcRow.groupId, destRow.groupId);
      }
    } else if (sourceKind === "category") {
      if (srcRow.groupId === destRow.groupId && destRow.categoryId) {
        reorderCategories(year, srcRow.categoryId, destRow.categoryId);
      } else if (destRow.groupId && srcRow.groupId !== destRow.groupId) {
        setCollapsedGroups((previous) => ({ ...previous, [destRow.groupId]: false }));
        moveCategory(year, srcRow.categoryId, destRow.groupId, {
          beforeId: destRow.categoryId || null,
        });
      }
    } else if (srcRow.type === "item") {
      if (srcRow.categoryId === destRow.categoryId && destRow.itemId) {
        reorderItems(year, srcRow.itemId, destRow.itemId);
      } else if (destRow.categoryId && srcRow.categoryId !== destRow.categoryId) {
        setCollapsedGroups((previous) => ({ ...previous, [destRow.groupId]: false }));
        setCollapsedCats((previous) => ({ ...previous, [destRow.categoryId]: false }));
        moveItem(year, srcRow.itemId, destRow.categoryId, { beforeId: destRow.itemId || null });
      }
    }
  };

  const registerRow = (provided, kind, id, node, alias) => {
    provided.innerRef(node);
    for (const key of [`${kind}:${id}`, ...(alias ? [alias] : [])]) {
      if (node) rowNodesRef.current.set(key, node);
      else rowNodesRef.current.delete(key);
    }
  };
  const insertionStyle = (index) =>
    dropTarget?.index === index
      ? { boxShadow: `inset 0 ${dropTarget.edge === "after" ? "-2px" : "2px"} ${C.accent}` }
      : {};

  const thStyle = {
    textAlign: "right",
    padding: "4px 6px",
    fontSize: 11,
    color: C.muted,
    borderBottom: `1px solid ${C.border}`,
    ...mono,
    fontWeight: 400,
    whiteSpace: "nowrap",
  };

  const tdStyle = {
    textAlign: "right",
    padding: `0 ${YEARLY_CELL_INLINE_PADDING}px`,
    height: 24,
    fontSize: 12,
    color: C.text,
    borderBottom: `1px solid ${C.border}22`,
    ...mono,
    fontVariantNumeric: "tabular-nums",
  };

  const dragHandleStyle = {
    cursor: "grab",
    minWidth: 24,
    minHeight: 24,
    marginLeft: 6,
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    color: C.textDim,
    userSelect: "none",
    lineHeight: 1,
  };

  const startRenameName = (key, currentName) => {
    setIntentNotice("");
    nameEditSessionRef.current = { key, initialName: currentName.trim() };
    setEditingName(key);
    setDraftName(currentName);
  };

  const commitRenameName = (key, callback) => {
    const session = nameEditSessionRef.current;
    if (session?.key !== key) return;
    nameEditSessionRef.current = null;
    setEditingName(null);
    const name = draftName.trim();
    if (name && name !== session.initialName) callback(name, session.initialName);
  };

  const renderNameCell = (key, name, renameCallback, style, displayName = name) => {
    if (editingName === key) {
      return (
        <input
          autoFocus
          aria-label={(T.budget.table.renameFor || "Rename {item}").replace(
            "{item}",
            displayName || T.budget.table.item
          )}
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={() => commitRenameName(key, renameCallback)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "Escape") nameFocusReturnRef.current = key;
            if (e.key === "Enter") {
              e.preventDefault();
              commitRenameName(key, renameCallback);
            }
            if (e.key === "Escape") {
              nameEditSessionRef.current = null;
              setEditingName(null);
            }
          }}
          style={{
            background: C.inputBg,
            border: `1px solid ${C.accent}66`,
            borderRadius: 2,
            color: C.text,
            ...mono,
            fontSize: 12,
            padding: "2px 4px",
            width: "90%",
            minHeight: 24,
            boxSizing: "border-box",
          }}
        />
      );
    }
    return (
      <button
        ref={(node) => {
          if (node && nameFocusReturnRef.current === key) {
            nameFocusReturnRef.current = null;
            node.focus();
          }
        }}
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          startRenameName(key, displayName);
        }}
        title={T.budget.doubleClickHint}
        style={{
          padding: 0,
          border: 0,
          background: "transparent",
          color: "inherit",
          font: "inherit",
          textAlign: "left",
          cursor: "text",
          verticalAlign: "middle",
          minWidth: 24,
          minHeight: 24,
          ...style,
        }}
      >
        {displayName || (
          <span style={{ fontStyle: "italic", color: C.muted, fontSize: 12 }}>{"\u2026"}</span>
        )}
      </button>
    );
  };

  const renderDeleteButton = (_type, onClick, titleKey, marginLeft, fontSize, defaultOpacity) => {
    return (
      <button
        type="button"
        className="budget-yearly-delete"
        aria-label={titleKey}
        onClick={onClick}
        title={titleKey}
        style={{
          marginLeft,
          background: "none",
          border: "none",
          color: C.danger,
          cursor: "pointer",
          fontSize,
          padding: 0,
          minWidth: 24,
          minHeight: 24,
          verticalAlign: "middle",
          lineHeight: 1,
          opacity: defaultOpacity,
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.opacity = 1;
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.opacity = defaultOpacity;
        }}
      >
        {"\u2715"}
      </button>
    );
  };

  const renderConfirmDelete = (onConfirm, fallbackRef) => (
    <div
      data-confirm-delete
      role="group"
      aria-label={libraryText(libraryLabels.deleteRow, {
        name: confirmingDelete?.names?.[lang === "pt-BR" ? "pt-BR" : "en"],
      })}
      onKeyDown={onDeleteConfirmationKeyDown}
      style={{
        position: "relative",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        whiteSpace: "normal",
        minWidth: 0,
        overflowWrap: "anywhere",
        marginBottom: 8,
        background: C.panel,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        padding: 12,
        boxShadow: `0 2px 8px ${C.bg}88`,
        zIndex: 10,
        fontSize: 11,
        ...mono,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <span style={{ color: C.textDim, flexBasis: "100%", minWidth: 0 }}>
        <span style={{ display: "block", color: C.text, fontWeight: 590, marginBottom: 6 }}>
          {libraryText(libraryLabels.deleteRow, {
            name: confirmingDelete?.names?.[lang === "pt-BR" ? "pt-BR" : "en"],
          })}
        </span>
        {
          libraryLabels[
            confirmingDelete?.type === "group"
              ? "deleteGroupConfirm"
              : confirmingDelete?.type === "category"
                ? "deleteCategoryConfirm"
                : "deleteConfirm"
          ]
        }
        {confirmingDelete?.impact && (
          <span style={{ display: "block", fontSize: 10, marginTop: 3 }}>
            {libraryText(libraryLabels.deleteImpact, {
              rows: new Intl.NumberFormat(lang).format(confirmingDelete.impact.rowCount),
              entries: new Intl.NumberFormat(lang).format(
                confirmingDelete.impact.transactionCount +
                  confirmingDelete.impact.manualEntryCount +
                  confirmingDelete.impact.staticCellCount
              ),
              year,
            })}
          </span>
        )}
      </span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onConfirm();
          closeDeleteAndFocus(fallbackRef);
        }}
        style={{
          background: "none",
          border: "none",
          color: C.danger,
          cursor: "pointer",
          fontSize: 11,
          ...mono,
          padding: "0 3px",
          minWidth: 28,
          minHeight: 28,
          flexShrink: 0,
          fontWeight: 510,
        }}
      >
        {libraryLabels.confirmDelete}
      </button>
      <button
        ref={deleteCancelRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          closeDeleteAndFocus();
        }}
        style={{
          background: "none",
          border: "none",
          color: C.textDim,
          cursor: "pointer",
          fontSize: 11,
          ...mono,
          padding: "0 3px",
          minWidth: 28,
          minHeight: 28,
          flexShrink: 0,
        }}
      >
        {libraryLabels.cancel}
      </button>
    </div>
  );

  const dragRowStyle = (dragSnapshot, isDimmed) => {
    const base = {
      opacity: isDimmed ? 0.12 : 1,
      transition: isDimmed ? "none" : "opacity 150ms ease",
      pointerEvents: isDimmed ? "none" : "auto",
    };
    if (dragSnapshot.isDragging) {
      Object.assign(base, {
        background: C.panel,
        boxShadow: `0 4px 16px ${C.bg}cc, 0 1px 4px ${C.bg}88`,
        border: `1px solid ${C.accent}44`,
        borderRadius: 6,
        display: "table",
        tableLayout: "fixed",
        width: "100%",
      });
    }
    return base;
  };

  const renderGroupRow = (row, flatIdx) => {
    const gi = row.gi;
    const group = yearData.groups[gi];
    const isCollapsed = getRecordValue(collapsedGroups, group.id);
    const isIncome = group.type === "income";

    const groupTotals = hierarchyValues.groups.get(group) || new Array(12).fill(0);
    const groupStats = computeStats(groupTotals);
    const bgColor = isIncome ? C.accent3 + "0A" : C.accent + "08";

    return (
      <Draggable key={`group::${group.id}`} draggableId={`group::${group.id}`} index={flatIdx}>
        {(dragProvided, dragSnapshot) => {
          const isDimmed = draggingType && draggingType !== "group";
          const libStyle = dragProvided.draggableProps.style || {};
          const effectiveStyle =
            isDimmed && !dragSnapshot.isDragging
              ? { ...libStyle, transform: "none", transition: "none" }
              : libStyle;
          return (
            <tr
              className="budget-yearly-group"
              ref={(node) => registerRow(dragProvided, "group", group.id, node)}
              {...dragProvided.draggableProps}
              style={{
                background: dragSnapshot.isDragging ? undefined : bgColor,
                ...dragRowStyle(dragSnapshot, isDimmed),
                ...effectiveStyle,
                ...insertionStyle(flatIdx),
              }}
            >
              <td
                role="rowheader"
                style={{
                  ...tdStyle,
                  textAlign: "left",
                  fontWeight: 590,
                  fontSize: 13,
                  color: isIncome ? C.accent3 : C.accent,
                  position: "sticky",
                  left: 0,
                  background: dragSnapshot.isDragging ? C.panel : C.bg,
                  zIndex: 1,
                  borderBottom: `1px solid ${C.border}44`,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", minWidth: 0 }}>
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.id)}
                    aria-expanded={!isCollapsed}
                    aria-label={`${isCollapsed ? T.budget.table.expand : T.budget.table.collapse} ${getBudgetCatalogLabel(group, lang)}`}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: YEARLY_DISCLOSURE_WIDTH,
                      minHeight: 24,
                      padding: 0,
                      border: 0,
                      background: "transparent",
                      color: "inherit",
                      fontSize: 11,
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    {isCollapsed ? "\u25B6" : "\u25BC"}
                  </button>
                  <div
                    style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", lineHeight: "20px" }}
                  >
                    {renderNameCell(
                      `g:${group.id}`,
                      group.name,
                      (newName, initialName) => renameGroup(year, group.id, newName, initialName),
                      { maxWidth: "100%" },
                      getBudgetCatalogLabel(group, lang)
                    )}
                    <StructureTagEditor
                      label={getBudgetCatalogLabel(group, lang)}
                      tags={group.tags || []}
                      availableTags={cfg.availableTags || []}
                      onChange={(tags) => setGroupTags(year, group.id, tags)}
                    />
                  </div>
                  <span
                    {...dragProvided.dragHandleProps}
                    aria-label={(T.budget.table.moveGroup || "Move group {item}").replace(
                      "{item}",
                      getBudgetCatalogLabel(group, lang)
                    )}
                    style={dragHandleStyle}
                    className="budget-yearly-drag-handle"
                  >
                    <DragGrip />
                  </span>
                </div>
              </td>
              {months.map((m) => (
                <td
                  key={m}
                  style={{
                    ...tdStyle,
                    fontWeight: 510,
                    fontSize: 12,
                    color: isIncome ? C.accent3 : C.text,
                    borderBottom: `1px solid ${C.border}44`,
                  }}
                >
                  {fv(groupTotals[m])}
                </td>
              ))}
              <td
                style={{
                  ...tdStyle,
                  fontWeight: 510,
                  color: C.iris,
                  borderBottom: `1px solid ${C.border}44`,
                }}
              >
                {fv(groupStats.median)}
              </td>
              <td
                style={{
                  ...tdStyle,
                  fontWeight: 510,
                  color: C.iris,
                  borderBottom: `1px solid ${C.border}44`,
                }}
              >
                {fv(groupStats.average)}
              </td>
              <td
                style={{
                  ...tdStyle,
                  fontWeight: 590,
                  color: C.accent,
                  borderBottom: `1px solid ${C.border}44`,
                }}
              >
                {fv(groupStats.total)}
              </td>
              <td
                style={{
                  ...tdStyle,
                  textAlign: "right",
                  borderBottom: `1px solid ${C.border}44`,
                  position: "relative",
                }}
              >
                <GroupTypeEditor
                  key={yearIdentity}
                  value={group.type}
                  label={`${T.budget.table.groupType}: ${getBudgetCatalogLabel(group, lang) || gi + 1}`}
                  onChange={(type) => setGroupType(year, group.id, type)}
                />
                {renderDeleteButton(
                  "group",
                  (e) => startRowDeletion(e, "group", group.id, group),
                  libraryLabels.deleteRow.replace("{name}", getBudgetCatalogLabel(group, lang)),
                  0,
                  9,
                  0.3
                )}
              </td>
            </tr>
          );
        }}
      </Draggable>
    );
  };

  const renderPctIncomeRow = (row, flatIdx) => {
    const gi = row.gi;
    const group = yearData.groups[gi];
    const groupTotals = hierarchyValues.groups.get(group) || new Array(12).fill(0);

    return (
      <Draggable
        key={`pct::${group.id}`}
        draggableId={`pct::${group.id}`}
        index={flatIdx}
        isDragDisabled
      >
        {(dragProvided) => (
          <tr
            ref={dragProvided.innerRef}
            {...dragProvided.draggableProps}
            {...dragProvided.dragHandleProps}
            style={{
              opacity: draggingType ? 0.12 : 1,
              pointerEvents: draggingType ? "none" : "auto",
              background: C.iris + "0A",
              ...(dragProvided.draggableProps.style || {}),
            }}
          >
            <td
              role="rowheader"
              aria-label={T.budget.table.pctIncome}
              style={{
                ...tdStyle,
                textAlign: "left",
                paddingLeft: YEARLY_CELL_INLINE_PADDING + YEARLY_DISCLOSURE_WIDTH,
                color: C.iris,
                fontSize: 12,
                fontWeight: 510,
                position: "sticky",
                left: 0,
                background: C.bg,
                zIndex: 1,
              }}
            >
              {labelWithInfo(T.budget.table.pctIncome, T.budget.table.pctIncomeInfo)}
            </td>
            {months.map((m) => (
              <td key={m} style={{ ...tdStyle, color: C.iris, fontSize: 12, fontWeight: 510 }}>
                {totalIncomePerMonth[m] > 0
                  ? fmtPct(ratioToIncome(groupTotals[m], totalIncomePerMonth[m], -1), lang)
                  : ""}
              </td>
            ))}
            <td colSpan={4} style={tdStyle} />
          </tr>
        )}
      </Draggable>
    );
  };

  const renderCategoryRow = (row, flatIdx) => {
    const { gi, ci } = row;
    const cat = yearData.groups[gi].categories[ci];
    const catCollapsed = categoryIsCollapsed(cat);

    const catTotals = hierarchyValues.categories.get(cat) || new Array(12).fill(0);
    const catStats = computeStats(catTotals);

    return (
      <Draggable key={`cat::${cat.id}`} draggableId={`cat::${cat.id}`} index={flatIdx}>
        {(dragProvided, dragSnapshot) => {
          const isDimmed = draggingType && draggingType !== "category";
          const libStyle = dragProvided.draggableProps.style || {};
          const effectiveStyle =
            isDimmed && !dragSnapshot.isDragging
              ? { ...libStyle, transform: "none", transition: "none" }
              : libStyle;
          return (
            <tr
              ref={(node) => registerRow(dragProvided, "category", cat.id, node)}
              {...dragProvided.draggableProps}
              style={{
                ...dragRowStyle(dragSnapshot, isDimmed),
                ...effectiveStyle,
                ...insertionStyle(flatIdx),
              }}
            >
              <td
                role="rowheader"
                style={{
                  ...tdStyle,
                  textAlign: "left",
                  padding: "0 6px 0 18px",
                  color: C.textDim,
                  fontWeight: 510,
                  fontSize: 12,
                  cursor: "pointer",
                  position: "sticky",
                  left: 0,
                  background: dragSnapshot.isDragging ? C.panel : C.bg,
                  zIndex: 1,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", minWidth: 0 }}>
                  <button
                    type="button"
                    onClick={() => toggleCat(cat)}
                    aria-expanded={!catCollapsed}
                    aria-label={`${catCollapsed ? T.budget.table.expand : T.budget.table.collapse} ${getBudgetCatalogLabel(cat, lang)}`}
                    style={{
                      width: YEARLY_DISCLOSURE_WIDTH,
                      minHeight: 24,
                      flexShrink: 0,
                      padding: 0,
                      border: 0,
                      background: "transparent",
                      color: "inherit",
                      fontSize: 8,
                      cursor: "pointer",
                    }}
                  >
                    {catCollapsed ? "\u25B6" : "\u25BC"}
                  </button>
                  <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                    {renderNameCell(
                      `c:${cat.id}`,
                      cat.name,
                      (newName, initialName) => renameCategory(year, cat.id, newName, initialName),
                      { maxWidth: "100%", fontWeight: 590 },
                      getBudgetCatalogLabel(cat, lang)
                    )}
                    <StructureTagEditor
                      label={getBudgetCatalogLabel(cat, lang)}
                      tags={cat.tags || []}
                      availableTags={cfg.availableTags || []}
                      onChange={(tags) => setCategoryTags(year, cat.id, tags)}
                    />
                  </div>
                  <span
                    {...dragProvided.dragHandleProps}
                    aria-label={(T.budget.table.moveCategory || "Move category {item}").replace(
                      "{item}",
                      getBudgetCatalogLabel(cat, lang)
                    )}
                    style={dragHandleStyle}
                    className="budget-yearly-drag-handle"
                  >
                    <DragGrip />
                  </span>
                </div>
              </td>
              {months.map((m) => (
                <td key={m} style={{ ...tdStyle, color: C.textDim, fontSize: 11 }}>
                  {fv(catTotals[m])}
                </td>
              ))}
              <td style={{ ...tdStyle, color: C.iris }}>{fv(catStats.median)}</td>
              <td style={{ ...tdStyle, color: C.iris }}>{fv(catStats.average)}</td>
              <td style={{ ...tdStyle, fontWeight: 510 }}>{fv(catStats.total)}</td>
              <td style={{ ...tdStyle, textAlign: "right", position: "relative" }}>
                {renderDeleteButton(
                  "category",
                  (e) => startRowDeletion(e, "category", cat.id, cat),
                  libraryLabels.deleteRow.replace("{name}", getBudgetCatalogLabel(cat, lang)),
                  0,
                  9,
                  0.3
                )}
              </td>
            </tr>
          );
        }}
      </Draggable>
    );
  };

  const renderItemRow = (row, flatIdx) => {
    const { gi, ci, ii } = row;
    const group = yearData.groups[gi];
    const cat = group.categories[ci];
    const item = cat.items[ii];
    const vals = getItemMonthValues(
      yearData,
      item,
      fxRates,
      baseCurrency,
      fxRatesByDate,
      valuationTime
    );
    const itemStats = computeStats(vals);
    const singleItemCat =
      cat.items?.length === 1 &&
      getBudgetCatalogLabel(cat, lang) === getBudgetItemLabel(cat, item, lang);
    const deleteKind = singleItemCat ? "category" : "item";
    const deleteId = deleteKind === "category" ? cat.id : item.id;
    const draggableId = deleteKind === "category" ? `cat::${cat.id}` : `item::${item.id}`;

    return (
      <Draggable key={draggableId} draggableId={draggableId} index={flatIdx}>
        {(dragProvided, dragSnapshot) => {
          const isDimmed = draggingType && draggingType !== deleteKind;
          const libStyle = dragProvided.draggableProps.style || {};
          const effectiveStyle =
            isDimmed && !dragSnapshot.isDragging
              ? { ...libStyle, transform: "none", transition: "none" }
              : libStyle;
          return (
            <tr
              ref={(node) =>
                registerRow(
                  dragProvided,
                  "item",
                  item.id,
                  node,
                  singleItemCat ? `category:${cat.id}` : null
                )
              }
              {...dragProvided.draggableProps}
              style={{
                ...dragRowStyle(dragSnapshot, isDimmed),
                ...effectiveStyle,
                ...insertionStyle(flatIdx),
              }}
            >
              <td
                role="rowheader"
                style={{
                  ...tdStyle,
                  textAlign: "left",
                  padding: `0 6px 0 ${(singleItemCat ? 6 : 18) + YEARLY_DISCLOSURE_WIDTH}px`,
                  fontSize: 12,
                  position: "sticky",
                  left: 0,
                  background: dragSnapshot.isDragging ? C.panel : C.bg,
                  zIndex: 1,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", minWidth: 0 }}>
                  <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                    {renderNameCell(
                      `i:${item.id}`,
                      item.name,
                      (newName, initialName) => renameItem(year, item.id, newName, initialName),
                      { maxWidth: "100%" },
                      getBudgetItemLabel(cat, item, lang)
                    )}
                    <StructureTagEditor
                      label={getBudgetItemLabel(cat, item, lang)}
                      tags={item.tags || []}
                      availableTags={cfg.availableTags || []}
                      onChange={(tags) => setItemTags(year, item.id, tags)}
                    />
                  </div>
                  {isStatic && (
                    <InfoTip
                      label={getBudgetItemLabel(cat, item, lang)}
                      text={T.budget.table.itemValuesInfo.replace("{currency}", baseCurrency)}
                    />
                  )}
                  <span
                    {...dragProvided.dragHandleProps}
                    aria-label={(T.budget.table.moveItem || "Move item {item}").replace(
                      "{item}",
                      getBudgetItemLabel(cat, item, lang)
                    )}
                    style={dragHandleStyle}
                    className="budget-yearly-drag-handle"
                  >
                    <DragGrip />
                  </span>
                </div>
              </td>
              {months.map((m) => (
                <td
                  key={m}
                  style={{
                    ...tdStyle,
                    color: vals[m] < 0 ? C.text : vals[m] > 0 ? C.accent3 : C.muted,
                  }}
                >
                  {isStatic ? (
                    <InlineEditCell
                      value={vals[m]}
                      cellKey={`v:${item.id}:${m}`}
                      editingCell={editingCell}
                      setEditingCell={setEditingCell}
                      onCommit={(v) => {
                        const signedVal = v === 0 ? 0 : group.type === "income" ? v : -v;
                        updateStaticValue(year, item.id, m, signedVal);
                      }}
                      ariaLabel={(T.budget.table.editValueFor || "Edit {item}, {month}")
                        .replace("{item}", getBudgetItemLabel(cat, item, lang))
                        .replace("{month}", T.budget.months[m + 1])}
                      lang={lang}
                      decimals={decimals}
                    />
                  ) : (
                    fv(vals[m])
                  )}
                </td>
              ))}
              <td style={{ ...tdStyle, color: C.iris }}>{fv(itemStats.median)}</td>
              <td style={{ ...tdStyle, color: C.iris }}>{fv(itemStats.average)}</td>
              <td style={{ ...tdStyle, fontWeight: 510 }}>{fv(itemStats.total)}</td>
              <td style={{ ...tdStyle, textAlign: "right", position: "relative" }}>
                {renderDeleteButton(
                  deleteKind,
                  (e) => startRowDeletion(e, deleteKind, deleteId, item, cat),
                  libraryLabels.deleteRow.replace("{name}", getBudgetItemLabel(cat, item, lang)),
                  0,
                  9,
                  0.5
                )}
              </td>
            </tr>
          );
        }}
      </Draggable>
    );
  };

  return (
    <div className="budget-yearly-table">
      {persistenceIssue && (
        <div role="alert" style={{ color: C.textDim, fontSize: 12, marginBottom: 8 }}>
          <p>{libraryLabels.tablePreferencesUnavailable}</p>
          <button type="button" onClick={retryPersistence}>
            {libraryLabels.retryPreferences}
          </button>
        </div>
      )}
      <div
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 8 }}
      >
        <span style={{ color: C.textDim, fontSize: 11, flex: "1 1 240px" }}>{moveLabels.hint}</span>
        {visibleGroups.length > 0 && (
          <button
            type="button"
            onClick={toggleAll}
            style={{
              background: "transparent",
              border: 0,
              color: C.textDim,
              cursor: "pointer",
              minHeight: 28,
              marginLeft: "auto",
              ...sans,
              fontSize: 11,
            }}
          >
            {allExpanded ? libraryLabels.collapseAll : libraryLabels.expandAll}
          </button>
        )}
      </div>
      {confirmingDelete &&
        renderConfirmDelete(() => {
          deleteRow(confirmingDelete.type, confirmingDelete[`${confirmingDelete.type}Id`]);
        }, { group: addGroupFocusRef, category: addCategoryFocusRef, item: addItemFocusRef }[confirmingDelete.type])}
      {intentNotice && (
        <div
          role="status"
          aria-live="polite"
          style={{ color: C.textDim, fontSize: 12, marginBottom: 8, ...mono }}
        >
          {intentNotice}
        </div>
      )}
      <div
        data-testid="budget-yearly-table-scroll"
        style={{
          overflowX: "auto",
          paddingBottom: YEARLY_SCROLLBAR_CLEARANCE,
        }}
      >
        <table
          style={{
            width: "100%",
            minWidth: yearlyTableMinWidth,
            tableLayout: "fixed",
            borderCollapse: "collapse",
            ...mono,
            fontSize: 12,
          }}
        >
          <caption
            style={{
              captionSide: "top",
              textAlign: "left",
              padding: "0 0 6px",
              fontSize: 11,
              color: C.muted,
            }}
          >
            {(T.budget.table.caption || "Budget for {year}, amounts in {currency}")
              .replace("{year}", String(year))
              .replace("{currency}", baseCurrency)}
          </caption>
          <colgroup>
            <col style={{ width: yearlyColumnWidths.item }} />
            {months.map((m) => (
              <col key={m} style={{ width: yearlyColumnWidths.months[m] }} />
            ))}
            <col style={{ width: yearlyColumnWidths.median }} />
            <col style={{ width: yearlyColumnWidths.average }} />
            <col style={{ width: yearlyColumnWidths.total }} />
            <col style={{ width: yearlyColumnWidths.action }} />
          </colgroup>
          <thead>
            <tr>
              <th
                scope="col"
                style={{
                  ...thStyle,
                  textAlign: "left",
                  position: "sticky",
                  left: 0,
                  background: C.bg,
                  zIndex: 2,
                }}
              >
                {T.budget.table.item}
              </th>
              {months.map((m) => (
                <th
                  scope="col"
                  key={m}
                  style={{
                    ...thStyle,
                    cursor: yearData.type === "dynamic" ? "pointer" : "default",
                  }}
                >
                  {yearData.type === "dynamic" ? (
                    <button
                      type="button"
                      onClick={() => onMonthClick?.(m + 1)}
                      aria-label={(T.budget.table.openMonth || "Open {month}").replace(
                        "{month}",
                        T.budget.months[m + 1]
                      )}
                      style={{
                        padding: 0,
                        border: 0,
                        background: "transparent",
                        color: "inherit",
                        font: "inherit",
                        cursor: "pointer",
                        minWidth: 24,
                        minHeight: 24,
                      }}
                    >
                      {T.budget.monthsShort[m + 1]}
                    </button>
                  ) : (
                    T.budget.monthsShort[m + 1]
                  )}
                </th>
              ))}
              <th
                scope="col"
                aria-label={T.budget.table.median}
                style={{ ...thStyle, color: C.iris }}
              >
                {labelWithInfo(T.budget.table.median, T.budget.table.medianInfo)}
              </th>
              <th
                scope="col"
                aria-label={T.budget.table.average}
                style={{ ...thStyle, color: C.iris }}
              >
                {labelWithInfo(T.budget.table.average, T.budget.table.averageInfo)}
              </th>
              <th
                scope="col"
                aria-label={T.budget.table.total}
                style={{ ...thStyle, color: C.accent, fontWeight: 510 }}
              >
                {labelWithInfo(T.budget.table.total, T.budget.table.totalInfo)}
              </th>
              <th scope="col" aria-label={T.budget.table.actions || "Actions"} style={thStyle} />
            </tr>
          </thead>
          <DragDropContext
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onDragUpdate={(update) =>
              setDropTarget(
                update.destination
                  ? getBudgetDropIndicator(flatRows, update.source.index, update.destination.index)
                  : null
              )
            }
          >
            <Droppable droppableId="budget-tree" type="ROW">
              {(dropProvided) => (
                <tbody ref={dropProvided.innerRef} {...dropProvided.droppableProps}>
                  {flatRows.map((row, flatIdx) => {
                    if (row.type === "group") return renderGroupRow(row, flatIdx);
                    if (row.type === "pct-income") return renderPctIncomeRow(row, flatIdx);
                    if (row.type === "category") return renderCategoryRow(row, flatIdx);
                    return renderItemRow(row, flatIdx);
                  })}
                  {dropProvided.placeholder}

                  {stats && (
                    <>
                      <tr style={{ borderTop: `2px solid ${C.border}` }}>
                        <td colSpan={17} style={{ padding: 4 }} />
                      </tr>

                      <tr style={{ background: C.accent3 + "08" }}>
                        <td
                          role="rowheader"
                          aria-label={T.budget.table.totalIncome}
                          style={{
                            ...tdStyle,
                            textAlign: "left",
                            fontWeight: 590,
                            color: C.accent3,
                            position: "sticky",
                            left: 0,
                            background: C.bg,
                            zIndex: 1,
                          }}
                        >
                          {labelWithInfo(
                            T.budget.table.totalIncome,
                            T.budget.table.totalIncomeInfo
                          )}
                        </td>
                        {months.map((m) => (
                          <td key={m} style={{ ...tdStyle, fontWeight: 510, color: C.accent3 }}>
                            {fv(stats.totalIncome[m])}
                          </td>
                        ))}
                        {(() => {
                          const s = computeStats(stats.totalIncome);
                          return (
                            <>
                              <td style={{ ...tdStyle, color: C.iris, fontWeight: 510 }}>
                                {fv(s.median)}
                              </td>
                              <td style={{ ...tdStyle, color: C.iris, fontWeight: 510 }}>
                                {fv(s.average)}
                              </td>
                              <td style={{ ...tdStyle, color: C.accent, fontWeight: 590 }}>
                                {fv(s.total)}
                              </td>
                              <td style={tdStyle} />
                            </>
                          );
                        })()}
                      </tr>

                      <tr>
                        <td
                          role="rowheader"
                          aria-label={T.budget.table.totalExpenses}
                          style={{
                            ...tdStyle,
                            textAlign: "left",
                            fontWeight: 590,
                            color: C.text,
                            position: "sticky",
                            left: 0,
                            background: C.bg,
                            zIndex: 1,
                          }}
                        >
                          {labelWithInfo(
                            T.budget.table.totalExpenses,
                            T.budget.table.totalExpensesInfo
                          )}
                        </td>
                        {months.map((m) => (
                          <td key={m} style={{ ...tdStyle, fontWeight: 510 }}>
                            {fv(stats.totalExpenses[m])}
                          </td>
                        ))}
                        {(() => {
                          const s = computeStats(stats.totalExpenses);
                          return (
                            <>
                              <td style={{ ...tdStyle, color: C.iris, fontWeight: 510 }}>
                                {fv(s.median)}
                              </td>
                              <td style={{ ...tdStyle, color: C.iris, fontWeight: 510 }}>
                                {fv(s.average)}
                              </td>
                              <td style={{ ...tdStyle, color: C.accent, fontWeight: 590 }}>
                                {fv(s.total)}
                              </td>
                              <td style={tdStyle} />
                            </>
                          );
                        })()}
                      </tr>

                      <tr
                        style={{
                          background:
                            stats.ytdSaldo == null
                              ? "transparent"
                              : stats.ytdSaldo >= 0
                                ? C.accent3 + "0A"
                                : C.danger + "0A",
                        }}
                      >
                        <td
                          role="rowheader"
                          aria-label={T.budget.table.saldo}
                          style={{
                            ...tdStyle,
                            textAlign: "left",
                            fontWeight: 590,
                            color:
                              stats.ytdSaldo == null
                                ? C.muted
                                : stats.ytdSaldo >= 0
                                  ? C.accent3
                                  : C.danger,
                            position: "sticky",
                            left: 0,
                            background: C.bg,
                            zIndex: 1,
                          }}
                        >
                          {labelWithInfo(T.budget.table.saldo, T.budget.table.saldoInfo)}
                        </td>
                        {months.map((m) => (
                          <td
                            key={m}
                            style={{
                              ...tdStyle,
                              fontWeight: 590,
                              color:
                                stats.saldo[m] == null
                                  ? C.muted
                                  : stats.saldo[m] >= 0
                                    ? C.accent3
                                    : C.danger,
                            }}
                          >
                            {fv(stats.saldo[m])}
                          </td>
                        ))}
                        {(() => {
                          const s = computeStats(stats.saldo);
                          return (
                            <>
                              <td style={{ ...tdStyle, color: C.iris, fontWeight: 510 }}>
                                {fv(s.median)}
                              </td>
                              <td style={{ ...tdStyle, color: C.iris, fontWeight: 510 }}>
                                {fv(s.average)}
                              </td>
                              <td
                                style={{
                                  ...tdStyle,
                                  fontWeight: 590,
                                  color:
                                    s.total == null ? C.muted : s.total >= 0 ? C.accent3 : C.danger,
                                }}
                              >
                                {fv(s.total)}
                              </td>
                              <td style={tdStyle} />
                            </>
                          );
                        })()}
                      </tr>

                      <tr>
                        <td
                          role="rowheader"
                          style={{
                            ...tdStyle,
                            textAlign: "left",
                            fontWeight: 510,
                            color: C.textDim,
                            position: "sticky",
                            left: 0,
                            background: C.bg,
                            zIndex: 1,
                          }}
                        >
                          {T.budget.table.savingsRate}
                        </td>
                        {months.map((m) => (
                          <td key={m} style={{ ...tdStyle, color: C.textDim, fontSize: 11 }}>
                            {totalIncomePerMonth[m] > 0
                              ? fmtPct(ratioToIncome(stats.saldo[m], totalIncomePerMonth[m]), lang)
                              : ""}
                          </td>
                        ))}
                        <td style={{ ...tdStyle, color: C.iris }}>
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "flex-end",
                              width: "100%",
                            }}
                          >
                            {fmtPct(stats.savingsRateStats?.median, lang)}
                            <InfoTip text={savingsRateSummaryInfo} />
                          </span>
                        </td>
                        <td style={{ ...tdStyle, color: C.iris }}>
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "flex-end",
                              width: "100%",
                            }}
                          >
                            {fmtPct(stats.savingsRateStats?.average, lang)}
                            <InfoTip text={savingsRateSummaryInfo} />
                          </span>
                        </td>
                        <td style={{ ...tdStyle, fontWeight: 510, color: C.accent }}>
                          {fmtPct(stats.annualSavingsRate, lang)}
                        </td>
                        <td style={tdStyle} />
                      </tr>
                    </>
                  )}
                </tbody>
              )}
            </Droppable>
          </DragDropContext>
        </table>
      </div>

      <div
        style={{ marginTop: 8, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}
      >
        <button
          ref={addGroupFocusRef}
          type="button"
          onClick={handleAddGroup}
          style={{
            background: C.accent + "11",
            border: `1px solid ${C.accent}33`,
            borderRadius: 6,
            color: C.accent,
            cursor: "pointer",
            fontSize: 11,
            padding: "3px 8px",
            minHeight: 24,
            ...mono,
          }}
        >
          {T.budget.table.addGroup}
        </button>
        <button
          ref={addCategoryFocusRef}
          type="button"
          onClick={handleAddCategory}
          style={{
            background: C.accent + "11",
            border: `1px solid ${C.accent}33`,
            borderRadius: 6,
            color: C.accent,
            cursor: "pointer",
            fontSize: 11,
            padding: "3px 8px",
            minHeight: 24,
            ...mono,
          }}
        >
          {T.budget.table.addCategory}
        </button>
        <button
          ref={addItemFocusRef}
          type="button"
          onClick={handleAddItem}
          style={{
            background: C.accent + "11",
            border: `1px solid ${C.accent}33`,
            borderRadius: 6,
            color: C.accent,
            cursor: "pointer",
            fontSize: 11,
            padding: "3px 8px",
            minHeight: 24,
            ...mono,
          }}
        >
          {T.budget.table.addItem}
        </button>
        {pendingCreation && (
          <BudgetLibraryPicker
            key={pendingCreation.kind}
            config={config}
            year={year}
            kind={pendingCreation.kind}
            onClose={() => cancelCreation()}
          />
        )}
      </div>

      <style>{`
        tr:hover .drag-handle { opacity: 0.6 !important; }
        .drag-handle:hover { opacity: 1 !important; cursor: grab; }
        .drag-handle:focus-visible { opacity: 1 !important; outline: 2px solid ${C.accent}; outline-offset: 2px; }
        .budget-yearly-delete:focus-visible { opacity: 1 !important; }
      `}</style>
    </div>
  );
}
