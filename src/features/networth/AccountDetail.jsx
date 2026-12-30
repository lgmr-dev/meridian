import { useState, useMemo, useCallback, useRef, useEffect, useId } from "react";
import { Droppable, Draggable } from "@hello-pangea/dnd";
import { C, mono } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import { formatPercent } from "./formatPercent";
import InfoTip from "../../components/ui/InfoTip";
import CashFxNote from "./CashFxNote";
import HoldingsTableLayout from "./HoldingsTableLayout";
import formatCashAmount from "./formatCashAmount";
import usePersistedState from "../../hooks/usePersistedState";
import {
  investOnly,
  fullRebalance,
  computeImbalance,
  holdingRebalance,
  investOnlyCash,
  fullRebalanceCash,
  computeImbalanceCash,
  holdingRebalanceCash,
  convertTargetModeTargets,
  validateCashTargets,
  validateHoldingTargets,
  validatePercentageExecution,
  validatePercentageTargets,
} from "./rebalance";
import ImportModal from "./ibkr/ImportModal";
import { cashTargetRebalance } from "./cashTarget";
import { computeImportDiff } from "./ibkr/diff";
import parseIBKRStatement, {
  IBKR_CSV_INVALID_QUOTE,
  IBKR_STATEMENT_FX_INVALID,
  IBKR_CSV_UNTERMINATED_QUOTE,
  IBKR_POSITION_IDENTITY_DUPLICATE,
  IBKR_POSITION_LIMIT_EXCEEDED,
  IBKR_POSITION_SYMBOL_MISSING,
  IBKR_STATEMENT_IDENTITY_CONFLICT,
} from "./ibkr/parseStatement";
import { ibkrPositionFingerprint } from "./ibkr/planIdentity";
import { copySafeRecord, createSafeRecord, getRecordValue, setRecordValue } from "./safeRecord";
import {
  assetClassKey,
  accountSourceMode,
  canonicalAssetClassName,
  isCanonicalCurrencyCode,
  normalizeCurrencyCode,
} from "./useNetWorthConfig";
import {
  convertAmount,
  hasAccountCashSource,
  holdingHasCostBasisGap,
  holdingHasKnownCostBasis,
  holdingMetrics,
  isSpecifiedHolding,
} from "./aggregateHoldings";
import {
  INVALID_OPTIONAL_NUMBER,
  isInvalidOptionalNumber,
  parseOptionalNumber,
  parseRequiredNumber,
} from "./parseOptionalNumber";
import { formatPlainValue } from "../../utils/localeNumber";
import { IBKR_MAX_STATEMENT_BYTES, NETWORTH_MAX_HOLDINGS_PER_ACCOUNT } from "./limits";
import {
  finiteAdd,
  finiteDivide,
  finiteMultiply,
  finiteSubtract,
  finiteSum,
} from "../../utils/finiteMath";

function fmtCur(v, currency) {
  if (v == null || !Number.isFinite(Number(v))) return "\u2014";
  const compact = Math.abs(Number(v)) >= 1000;
  return new Intl.NumberFormat(getActiveLocale(), {
    style: "currency",
    currency,
    notation: compact ? "compact" : "standard",
    minimumFractionDigits: compact ? 1 : 0,
    maximumFractionDigits: compact ? 1 : 0,
  }).format(Number(v));
}

async function statementDigest(text) {
  if (!globalThis.crypto?.subtle || !globalThis.TextEncoder) {
    throw new Error("Secure statement identity is unavailable in this runtime");
  }
  const bytes = new globalThis.TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const thStyle = () => ({
  fontSize: 11,
  color: C.muted,
  textAlign: "left",
  padding: "4px 6px",
  borderBottom: `1px solid ${C.border}`,
  ...mono,
  fontWeight: 400,
  letterSpacing: "normal",
});
const tdStyle = () => ({
  padding: "4px 6px",
  borderBottom: `1px solid ${C.border}`,
  fontSize: 13,
  whiteSpace: "nowrap",
  ...mono,
});
const toolbarControlStyle = {
  boxSizing: "border-box",
  minHeight: 24,
  lineHeight: 1.2,
};
const DIRTY_ROW_STYLE = () => ({
  boxShadow: `inset 3px 0 0 ${C.accent2}`,
  background: `${C.accent2}10`,
});
const cellInput = () => ({
  background: C.inputBg,
  border: `1px solid ${C.border}`,
  borderRadius: 2,
  color: C.text,
  ...mono,
  fontSize: 12,
  padding: "2px 4px",
  outline: "none",
  width: 60,
  textAlign: "right",
});
const nameInput = () => ({
  ...cellInput(),
  textAlign: "left",
  width: 80,
});

const editableCellErrorStyle = () => ({
  color: C.danger,
  fontSize: 10,
  lineHeight: 1.1,
  maxWidth: 150,
  textAlign: "right",
  whiteSpace: "normal",
  ...mono,
});

function editableCellErrorId(cellKey) {
  return `editable-cell-${String(cellKey).replace(/[^A-Za-z0-9_-]/g, "-")}-error`;
}

const holdingDragHandleStyle = () => ({
  cursor: "grab",
  opacity: 0,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minWidth: 24,
  minHeight: 24,
  color: C.textDim,
  userSelect: "none",
  lineHeight: 1,
});

const HOLDINGS_TREE_INDENT = 48;

function parseTargetDraft(rawValue, targetMode) {
  const parsed = parseRequiredNumber(rawValue);
  if (isInvalidOptionalNumber(parsed)) return parsed;
  if (parsed < 0 || (targetMode !== "cash" && parsed > 100)) {
    return INVALID_OPTIONAL_NUMBER;
  }
  return parsed;
}

function targetDraftErrorMessage(rawValue, targetMode) {
  return isInvalidOptionalNumber(parseRequiredNumber(rawValue))
    ? T.netWorth.invalidNumberShort || T.netWorth.invalidNumber
    : targetMode === "cash"
      ? T.netWorth.rebalance.targetCashRange
      : T.netWorth.rebalance.targetPercentRange;
}

function formatTargetSum(value) {
  return new Intl.NumberFormat(getActiveLocale(), { maximumFractionDigits: 6 }).format(value);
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

function EditableCell({
  value,
  display,
  cellKey,
  editingCell,
  setEditingCell,
  onCommit,
  style,
  inputStyle,
  type,
  editing,
  title,
  parseValue,
  invalidMessage,
  ariaLabel,
  resetVersion = 0,
  disabled = false,
}) {
  const inputRef = useRef(null);
  const [draft, setDraft] = useState(formatPlainValue(value));
  const [invalidDraft, setInvalidDraft] = useState(false);
  const prev = useRef(value);
  const prevResetVersion = useRef(resetVersion);
  const isEditing = !disabled && editingCell === cellKey;

  if (value !== prev.current || resetVersion !== prevResetVersion.current) {
    prev.current = value;
    prevResetVersion.current = resetVersion;
    setDraft(formatPlainValue(value));
    setInvalidDraft(false);
  }

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  const startEdit = () => {
    if (disabled) return;
    setDraft(formatPlainValue(value));
    setInvalidDraft(false);
    setEditingCell(cellKey);
  };

  const parseDraft = () =>
    parseValue ? parseValue(draft) : type === "number" ? parseRequiredNumber(draft) : draft;

  const commit = () => {
    if (disabled) {
      setInvalidDraft(false);
      setEditingCell(null);
      return false;
    }
    const parsed = parseDraft();
    if (isInvalidOptionalNumber(parsed)) {
      setInvalidDraft(true);
      inputRef.current?.focus();
      return false;
    }
    if (parsed !== value) onCommit(parsed);
    setInvalidDraft(false);
    setEditingCell(null);
    return true;
  };

  const cancel = () => {
    setInvalidDraft(false);
    setEditingCell(null);
  };

  const onDraftChange = (nextValue) => {
    setDraft(nextValue);
    if (invalidDraft) setInvalidDraft(false);
  };

  const resolvedInputStyle = invalidDraft
    ? {
        ...(inputStyle || cellInput()),
        border: `1px solid ${C.danger}`,
        color: C.danger,
      }
    : inputStyle || cellInput();
  const errorId = editableCellErrorId(cellKey);
  const resolvedInvalidMessage =
    typeof invalidMessage === "function" ? invalidMessage(draft) : invalidMessage;

  if (editing && !disabled) {
    return (
      <span style={{ display: "inline-grid", justifyItems: "end", gap: 2 }}>
        <input
          aria-label={ariaLabel}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onBlur={() => {
            const parsed = parseDraft();
            if (isInvalidOptionalNumber(parsed)) {
              setInvalidDraft(true);
              return;
            }
            if (parsed !== value) onCommit(parsed);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.target.blur();
          }}
          aria-invalid={invalidDraft || undefined}
          aria-describedby={invalidDraft ? errorId : undefined}
          title={invalidDraft ? resolvedInvalidMessage || T.netWorth.invalidNumber : undefined}
          style={resolvedInputStyle}
        />
        {invalidDraft ? (
          <span id={errorId} role="alert" style={editableCellErrorStyle()}>
            {resolvedInvalidMessage || T.netWorth.invalidNumberShort || T.netWorth.invalidNumber}
          </span>
        ) : null}
      </span>
    );
  }

  if (isEditing) {
    return (
      <span style={{ display: "inline-grid", justifyItems: "end", gap: 2 }}>
        <input
          ref={inputRef}
          aria-label={ariaLabel}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") cancel();
          }}
          aria-invalid={invalidDraft || undefined}
          aria-describedby={invalidDraft ? errorId : undefined}
          title={invalidDraft ? resolvedInvalidMessage || T.netWorth.invalidNumber : undefined}
          style={resolvedInputStyle}
        />
        {invalidDraft ? (
          <span id={errorId} role="alert" style={editableCellErrorStyle()}>
            {resolvedInvalidMessage || T.netWorth.invalidNumberShort || T.netWorth.invalidNumber}
          </span>
        ) : null}
      </span>
    );
  }

  return (
    <span
      role={disabled ? undefined : "button"}
      aria-label={disabled ? undefined : ariaLabel}
      tabIndex={disabled ? undefined : 0}
      onClick={disabled ? undefined : startEdit}
      onDoubleClick={disabled ? undefined : startEdit}
      onKeyDown={(event) => {
        if (!disabled && (event.key === "Enter" || event.key === " " || event.key === "F2")) {
          event.preventDefault();
          startEdit();
        }
      }}
      style={{ cursor: "default", ...style }}
      title={
        disabled ? title : title || `${T.netWorth.doubleClickHint}; ${T.netWorth.keyboardEditHint}`
      }
    >
      {display != null ? display : value}
    </span>
  );
}

const CREATE_CLASS_OPTION = "control:create-asset-class";

export function AssetClassNameCell({
  value,
  availableClasses,
  onCommit,
  onCreateNew,
  editing,
  style,
  cellKey,
  editingCell,
  setEditingCell,
}) {
  const [draft, setDraft] = useState(value || "");
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const inputRef = useRef(null);
  const isEditing = editingCell === cellKey;
  const prev = useRef(value);

  if (value !== prev.current) {
    prev.current = value;
    setDraft(value || "");
  }

  const active = editing || isEditing;

  useEffect(() => {
    if (!active) {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [active]);

  useEffect(() => {
    if (creating && inputRef.current) inputRef.current.focus();
  }, [creating]);

  const setCreatingMode = (on) => {
    creatingRef.current = on;
    setCreating(on);
  };

  const close = () => {
    setCreatingMode(false);
    setEditingCell(null);
  };

  const commitCreate = () => {
    const raw = (draft || "").trim();
    if (raw) {
      const canonical = canonicalAssetClassName(raw, availableClasses);
      if (canonical && canonical !== value) {
        onCommit(canonical);
        const exists = (availableClasses || []).some(
          (c) => assetClassKey(c) === assetClassKey(canonical)
        );
        if (onCreateNew && !exists) onCreateNew(canonical);
      }
    }
    close();
  };

  const poolOptions = (availableClasses || []).map((name, index) => ({
    token: `asset-class-option-${index}`,
    name,
  }));

  const pick = (token) => {
    if (token === CREATE_CLASS_OPTION) {
      setDraft("");
      setCreatingMode(true);
      return;
    }
    const selected = poolOptions.find((option) => option.token === token)?.name;
    if (selected && selected !== value) onCommit(selected);
    close();
  };

  const startEdit = () => {
    setDraft(value || "");
    setEditingCell(cellKey);
  };

  if (active) {
    if (creating) {
      return (
        <input
          ref={inputRef}
          type="text"
          aria-label={T.netWorth.holdingsTable.assetClass}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitCreate}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitCreate();
            if (e.key === "Escape") {
              setDraft(value || "");
              close();
            }
          }}
          placeholder={T.netWorth.assetClassBreakdown.selectAssetClass}
          style={{ ...nameInput(), width: "100%", ...(style || {}) }}
        />
      );
    }
    const selectedOption = poolOptions.find(
      (option) => assetClassKey(option.name) === assetClassKey(value)
    );
    return (
      <select
        aria-label={T.netWorth.holdingsTable.assetClass}
        value={selectedOption?.token || ""}
        onChange={(e) => pick(e.target.value)}
        onBlur={() => {
          if (!editing) {
            setTimeout(() => {
              if (!creatingRef.current) setEditingCell(null);
            }, 120);
          }
        }}
        style={{ ...nameInput(), width: "100%", ...(style || {}) }}
      >
        <option value="">{T.netWorth.assetClassBreakdown.selectAssetClass}</option>
        {poolOptions.map((option) => (
          <option key={option.token} value={option.token}>
            {option.name}
          </option>
        ))}
        <option value={CREATE_CLASS_OPTION}>{T.netWorth.holdingsTable.createNewClass}</option>
      </select>
    );
  }

  return (
    <span
      role="button"
      tabIndex={0}
      onClick={startEdit}
      onDoubleClick={startEdit}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " " || event.key === "F2") {
          event.preventDefault();
          startEdit();
        }
      }}
      style={{ cursor: "default", ...style }}
      title={`${T.netWorth.doubleClickHint}; ${T.netWorth.keyboardEditHint}`}
    >
      {value || "\u2014"}
    </span>
  );
}

export function holdingPnl(h) {
  if (!holdingHasKnownCostBasis(h)) return null;
  if (h?.currentValue === null || h?.currentValue === undefined || h?.currentValue === "") {
    return null;
  }
  const cb = Number(h?.costBasis);
  const cv = Number(h.currentValue);
  if (!Number.isFinite(cb) || !Number.isFinite(cv)) return null;
  return cv - cb;
}

export function holdingPnlPct(h) {
  if (!holdingHasKnownCostBasis(h)) return null;
  const cb = Number(h?.costBasis);
  const pl = holdingPnl(h);
  if (pl == null || cb === 0) return null;
  return pl / Math.abs(cb);
}

export default function AccountDetail({
  account,
  snapIdx,
  accountIdx,
  config,
  fxRates,
  privacy,
  dirtyMap,
  aggregateCols,
}) {
  const fmt = (v, cur) => (privacy ? "\u2022\u2022\u2022" : fmtCur(v, cur));
  const ibkrErrorId = useId();
  const [editing, setEditing] = useState(false);
  const [collapsedClasses, setCollapsedClasses] = usePersistedState(
    "meridian:networth:layout:collapsedClasses",
    {}
  );
  const [editingCell, setEditingCell] = useState(null);
  const [cashSettingsOpen, setCashSettingsOpen] = useState(false);
  const cashSettingsRef = useRef(null);
  const cashTargetToggleRef = useRef(null);
  const disabledCashTargetRef = useRef(null);
  const setCashEditingCell = (key) => {
    setEditingCell(key);
    if (key) setCashSettingsOpen(true);
  };
  const openCashSettings = () => {
    if (privacy) return;
    setCashSettingsOpen(true);
    window.requestAnimationFrame(() => cashTargetToggleRef.current?.focus());
  };
  const cashCurrencyRef = useRef(null);
  const cashTargetCurrencyRef = useRef(null);
  const classHeaderRefs = useRef(new Map());
  useEffect(() => {
    if (!privacy && editingCell === "cash-currency") cashCurrencyRef.current?.focus();
    if (!privacy && editingCell === "cash-target-currency") cashTargetCurrencyRef.current?.focus();
  }, [editingCell, privacy]);
  const ibkrFileInputRef = useRef(null);
  const ibkrSelectionGenerationRef = useRef(0);
  const ibkrTargetIdentityRef = useRef("");
  const ibkrMountedRef = useRef(false);
  const [ibkrError, setIbkrError] = useState("");
  const [ibkrImport, setIbkrImport] = useState(null);
  const [holdingSort, setHoldingSort] = usePersistedState(
    "meridian:networth:layout:holdingSort",
    {}
  );
  const cycleHoldingSort = useCallback((classId) => {
    setHoldingSort((prev) => {
      const cur = getRecordValue(prev, classId, "original");
      const next = cur === "original" ? "asc" : cur === "asc" ? "desc" : "original";
      const result = copySafeRecord(prev);
      setRecordValue(result, classId, next);
      return result;
    });
  }, []);

  const {
    addAssetClass,
    updateAssetClass,
    alignAssetClassTargetToHoldings,
    removeAssetClass,
    addHolding,
    updateHolding,
    removeHolding,
    moveHolding,
    reorderAssetClass,
    updateAccountCash,
    recomputeTotals,
    updateAccount,
    upd,
    cfg,
    addAvailableAssetClass,
    applyIbkrImport,
    ibkrApplyOutcome,
    draftResetVersion = 0,
  } = config;
  const availableAssetClasses = cfg.availableAssetClasses || [];
  const ibkrSnapshot = cfg.snapshots?.[snapIdx];
  const ibkrTargetIdentity = JSON.stringify([
    ibkrSnapshot?.id || null,
    ibkrSnapshot?.date || null,
    account?.id || null,
  ]);
  ibkrTargetIdentityRef.current = ibkrTargetIdentity;
  const effectiveEditing = editing && !privacy;
  const cashSettingsEditing = !privacy && (effectiveEditing || cashSettingsOpen);
  useEffect(() => {
    setCashSettingsOpen(false);
    disabledCashTargetRef.current = null;
  }, [draftResetVersion, privacy]);
  const activeIbkrImport =
    ibkrImport?.selectionGeneration === ibkrSelectionGenerationRef.current &&
    ibkrImport?.targetIdentity === ibkrTargetIdentity
      ? ibkrImport
      : null;

  useEffect(() => {
    ibkrMountedRef.current = true;
    return () => {
      ibkrMountedRef.current = false;
      ibkrSelectionGenerationRef.current += 1;
    };
  }, []);

  useEffect(() => {
    ibkrSelectionGenerationRef.current += 1;
    setIbkrImport(null);
    setIbkrError("");
  }, [ibkrTargetIdentity]);

  useEffect(() => {
    if (!privacy) return;
    setEditing(false);
    setEditingCell(null);
  }, [privacy]);

  const rebalanceMode = account.rebalanceMode || "invest";
  const rebalanceThreshold = cfg.rebalanceThreshold ?? 5;
  const snapFx = fxRates || {};
  const base = account.baseCurrency || cfg.baseCurrency || "EUR";
  const sourceMode = accountSourceMode(account);
  const storedClasses = account.assetClasses || [];
  const storedHasSpecifiedHoldings = storedClasses.some((assetClass) =>
    (assetClass.holdings || []).some(isSpecifiedHolding)
  );
  const storedHasCashSource = hasAccountCashSource(account);
  const hasInactiveStructuredData =
    sourceMode === "manual" && (storedHasSpecifiedHoldings || storedHasCashSource);
  const hasStoredManualBalance = Object.values(account.manualBalances || {}).some(
    (value) => typeof value === "number" && Number.isFinite(value)
  );
  const classes = sourceMode === "structured" ? storedClasses : [];
  const visibleAggregateCols = {
    showCostBasis: aggregateCols?.showCostBasis ?? true,
    showValue: aggregateCols?.showValue ?? true,
    showPl: aggregateCols?.showPl ?? true,
  };
  const storedHoldings = useMemo(
    () =>
      (account.assetClasses || []).flatMap((cls) =>
        (cls.holdings || []).map((holding) => ({
          ...holding,
          classId: cls.id,
          className: cls.name,
        }))
      ),
    [account.assetClasses]
  );
  const allHoldings = useMemo(
    () => (sourceMode === "structured" ? storedHoldings : []),
    [sourceMode, storedHoldings]
  );
  const hasSpecifiedHoldings = useMemo(
    () => allHoldings.some((holding) => isSpecifiedHolding(holding)),
    [allHoldings]
  );
  const missingCostBasisCount = useMemo(
    () =>
      classes.reduce(
        (count, cls) =>
          count +
          (cls.holdings || []).filter((holding) => holdingHasCostBasisGap(holding, cls.name))
            .length,
        0
      ),
    [classes]
  );
  const hasCashSource = sourceMode === "structured" && storedHasCashSource;
  const cashOnly =
    hasCashSource &&
    !classes.some((cls) => (cls.holdings || []).length > 0 || (cls.target ?? 0) !== 0);
  const compactCashView = cashOnly;
  const parsedCash =
    account.cash === null || account.cash === undefined || account.cash === ""
      ? null
      : Number(account.cash);
  const cash =
    sourceMode === "structured"
      ? Number.isFinite(parsedCash)
        ? parsedCash
        : hasCashSource
          ? null
          : 0
      : 0;
  const cashCurrency = account.cashCurrency || base;
  const cashCurrencyOptions = useMemo(
    () =>
      [...new Set([cashCurrency, base, ...(cfg.displayCurrencies || [])])]
        .map((code) =>
          String(code || "")
            .trim()
            .toUpperCase()
        )
        .filter((code) => /^[A-Z]{3}$/.test(code)),
    [base, cashCurrency, cfg.displayCurrencies]
  );
  const targetMode = account.targetMode || "pct";
  const selectedLocale = getActiveLocale();
  const cashTargetLabel = useMemo(() => {
    try {
      return new Intl.NumberFormat(selectedLocale, {
        style: "currency",
        currency: base,
        currencyDisplay: "narrowSymbol",
        maximumFractionDigits: 0,
      })
        .formatToParts(0)
        .find((part) => part.type === "currency")?.value;
    } catch {
      return base;
    }
  }, [base, selectedLocale]);
  const allExpanded =
    classes.length > 0 && classes.every((cls) => !getRecordValue(collapsedClasses, cls.id, false));
  const missingCostBasisLabel = (
    T.netWorth.holdingsTable.missingCostBasisWarning ||
    "{count} holdings missing cost basis \u2014 P/L partial"
  ).replace("{count}", String(missingCostBasisCount));

  const convertToBase = useCallback(
    (val, cur) => {
      const converted = convertAmount(val, cur, base, snapFx);
      return converted.ok ? converted.value : null;
    },
    [snapFx, base]
  );
  const directBalanceValue = useMemo(() => {
    if (sourceMode !== "manual") return null;
    return convertToBase(account?.[base], base);
  }, [account, base, convertToBase, sourceMode]);
  const accountCostBasis = useMemo(() => {
    if (
      account?.costBasis === null ||
      account?.costBasis === undefined ||
      account?.costBasis === ""
    )
      return null;
    const value = Number(account.costBasis);
    return Number.isFinite(value) ? value : null;
  }, [account?.costBasis]);
  const accountCostBasisValue =
    accountCostBasis == null ? null : convertToBase(accountCostBasis, base);
  const hasAccountCostBasis = accountCostBasisValue !== null;
  const defaultAccountCostBasisValue = hasCashSource ? convertToBase(cash, cashCurrency) : null;
  const effectiveAccountCostBasisValue =
    accountCostBasisValue !== null ? accountCostBasisValue : defaultAccountCostBasisValue;
  const accountCostBasisInputValue =
    accountCostBasis !== null ? accountCostBasis : (defaultAccountCostBasisValue ?? undefined);
  const hasEffectiveAccountCostBasis = effectiveAccountCostBasisValue !== null;
  const showAccountCostBasisEditor =
    !hasSpecifiedHoldings && !hasCashSource && (hasAccountCostBasis || directBalanceValue !== null);
  const missingAccountCostBasis =
    showAccountCostBasisEditor &&
    !hasCashSource &&
    directBalanceValue !== null &&
    !hasAccountCostBasis;
  const missingAccountCostBasisLabel =
    T.netWorth.holdingsTable.missingAccountCostBasisWarning ||
    "Account cost basis missing \u2014 P/L unavailable";

  const classData = useMemo(() => {
    return classes.map((cls) => {
      let available = true;
      const value = (cls.holdings || []).reduce((s, h) => {
        if (s === null) return null;
        const converted = convertToBase(h.currentValue, h.currency || base);
        if (converted == null) {
          if (isSpecifiedHolding(h)) available = false;
          return s;
        }
        const nextValue = finiteAdd(s, converted);
        if (nextValue === null) available = false;
        return nextValue;
      }, 0);
      return { ...cls, value: available ? value : null, available };
    });
  }, [classes, convertToBase, base]);

  const cashInBase = convertToBase(cash, cashCurrency);
  const totalValue = useMemo(() => {
    if (classData.some((row) => row.value == null)) return null;
    if (hasCashSource && cashInBase == null) return null;
    return finiteSum([
      ...classData.map((row) => row.value),
      cashInBase ?? 0,
      directBalanceValue ?? 0,
    ]);
  }, [classData, hasCashSource, cashInBase, directBalanceValue]);
  const cashTargetEnabled = account.cashTarget != null;
  const reserveInBase = cashTargetEnabled
    ? convertToBase(account.cashTarget.amount, account.cashTarget.currency)
    : null;
  const postReserveValue = finiteSubtract(totalValue, reserveInBase);
  const allocationValue = cashTargetEnabled
    ? postReserveValue === null
      ? null
      : Math.max(0, postReserveValue)
    : totalValue;
  const conversionValue =
    cashTargetEnabled && targetMode === "cash"
      ? finiteSum(classData.map((cls) => cls.target))
      : allocationValue;
  const percentageDriftDomain = useMemo(() => {
    if (targetMode === "cash" || allocationValue == null || allocationValue <= 0) return null;
    let min = 0;
    let max = 100;
    for (const cls of classData) {
      const actualPct = finiteMultiply(finiteDivide(cls.value, allocationValue), 100);
      if (actualPct == null) continue;
      const target = cls.target || 0;
      min = Math.min(min, actualPct, target);
      max = Math.max(max, actualPct, target);
    }
    const span = finiteSubtract(max, min);
    return span != null && span > 0 ? { min, span } : null;
  }, [classData, targetMode, allocationValue]);
  const targetModeConversion = useMemo(
    () =>
      convertTargetModeTargets(
        account.assetClasses || [],
        account.targetMode || "pct",
        (account.targetMode || "pct") === "pct" ? "cash" : "pct",
        conversionValue
      ),
    [account.assetClasses, account.targetMode, conversionValue]
  );
  const targetModeConversionAvailable = targetModeConversion.ok;

  const imbalance =
    targetMode === "cash"
      ? computeImbalanceCash(classData)
      : computeImbalance(classData, allocationValue);
  const targetSum = finiteSum(classData.map((c) => c.target ?? 0));
  const holdingTargetChecks = classData.map((cls) => validateHoldingTargets(cls, targetMode));
  const holdingTargetsValid = holdingTargetChecks.every((check) => check.valid);
  const preciseTarget = (value) =>
    privacy
      ? "•••"
      : value == null || !Number.isFinite(value)
        ? "—"
        : new Intl.NumberFormat(getActiveLocale(), {
            style: "currency",
            currency: base,
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }).format(value);
  const percentageTargets = validatePercentageTargets(classData);
  const percentageExecution = validatePercentageExecution(classData, totalValue);
  const cashTargetValidation = validateCashTargets(classData, totalValue);
  const cashTargetsValid = validateCashTargets(classData).valid;
  const cashTargetsConserve = cashTargetValidation.valid;
  const knownCashInBase = hasCashSource ? cashInBase : null;
  const cashTargetDelta = finiteSubtract(reserveInBase, knownCashInBase);
  const reservePlan = useMemo(
    () =>
      cashTargetEnabled
        ? cashTargetRebalance({
            classes: compactCashView ? [] : classData,
            cash: knownCashInBase,
            total: totalValue,
            reserve: reserveInBase,
            targetMode,
            mode: rebalanceMode,
          })
        : null,
    [
      cashTargetEnabled,
      compactCashView,
      classData,
      knownCashInBase,
      totalValue,
      reserveInBase,
      targetMode,
      rebalanceMode,
    ]
  );
  const cashDriftUnavailable =
    targetMode === "cash" &&
    imbalance === null &&
    cashTargetsValid &&
    classData.length > 0 &&
    classData.every((row) => Number.isFinite(row.value)) &&
    finiteSum(classData.map((row) => row.value)) <= 0;
  const rebalanceInputsAvailable =
    holdingTargetsValid &&
    (cashTargetEnabled
      ? reservePlan.ok
      : totalValue !== null &&
        (targetMode === "cash"
          ? cashTargetsValid && (rebalanceMode !== "full" || cashTargetsConserve)
          : percentageTargets.valid && percentageExecution.valid));

  const rebalancePlan = useMemo(() => {
    if (!rebalanceInputsAvailable) return null;
    try {
      const availableCash = cashInBase ?? 0;
      let classActions;
      if (cashTargetEnabled) {
        classActions = reservePlan.classActions;
      } else if (targetMode === "cash") {
        classActions =
          rebalanceMode === "invest"
            ? investOnlyCash(classData, availableCash)
            : fullRebalanceCash(classData, totalValue);
      } else if (
        imbalance <= rebalanceThreshold &&
        rebalanceMode === "invest" &&
        availableCash > 0
      ) {
        classActions = investOnly(classData, availableCash);
      } else {
        classActions =
          rebalanceMode === "invest"
            ? investOnly(classData, availableCash)
            : fullRebalance(classData, availableCash);
      }

      const classActionMap = createSafeRecord();
      for (const action of classActions) setRecordValue(classActionMap, action.id, action.amount);
      const holdingActions = createSafeRecord();
      for (const cls of classData) {
        const hData = (cls.holdings || []).map((holding) => ({
          id: holding.id,
          target: holding.target || 0,
          value: convertToBase(holding.currentValue, holding.currency || base),
        }));
        const holdingValuesAvailable = hData.every((row) => row.value != null);
        const holdingTargetsValid =
          targetMode === "cash"
            ? validateCashTargets(hData, cls.target).valid
            : validatePercentageTargets(hData).valid;
        const classAction = getRecordValue(classActionMap, cls.id, 0);
        if (
          (rebalanceMode === "full" || classAction !== 0) &&
          holdingValuesAvailable &&
          holdingTargetsValid
        ) {
          setRecordValue(
            holdingActions,
            cls.id,
            targetMode === "cash"
              ? holdingRebalanceCash(hData, classAction, cls.target, rebalanceMode)
              : holdingRebalance(hData, classAction, rebalanceMode)
          );
        }
      }
      return { classActions, holdingActions };
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }, [
    classData,
    cashInBase,
    convertToBase,
    base,
    rebalanceMode,
    rebalanceThreshold,
    imbalance,
    targetMode,
    rebalanceInputsAvailable,
    totalValue,
    cashTargetEnabled,
    reservePlan,
  ]);
  const rebalanceAvailable = rebalancePlan !== null;
  const rebalanceArithmeticUnavailable = rebalanceInputsAvailable && !rebalanceAvailable;

  const actionMap = useMemo(() => {
    const map = createSafeRecord();
    for (const action of rebalancePlan?.classActions || []) {
      setRecordValue(map, action.id, action.amount);
    }
    return map;
  }, [rebalancePlan]);

  const toggleClass = useCallback((id) => {
    setCollapsedClasses((prev) => {
      const next = copySafeRecord(prev);
      setRecordValue(next, id, !getRecordValue(prev, id, false));
      return next;
    });
  }, []);

  const doRecompute = useCallback(() => {
    recomputeTotals(snapIdx);
  }, [recomputeTotals, snapIdx]);

  const handleDragEnd = useCallback(
    ({ type, source, destination, draggableId }) => {
      if (!destination) return;
      if (type === "ASSET_CLASS") {
        if (source.index === destination.index) return;
        reorderAssetClass?.(snapIdx, accountIdx, source.index, destination.index);
        return;
      }
      if (source.droppableId === destination.droppableId) return;
      moveHolding?.(snapIdx, accountIdx, source.droppableId, destination.droppableId, draggableId);
    },
    [moveHolding, reorderAssetClass, snapIdx, accountIdx]
  );

  const handleOpenIbkrImport = useCallback(() => {
    setIbkrError("");
    ibkrFileInputRef.current?.click();
  }, []);

  const handleIbkrFile = useCallback(
    async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      if (file.size > IBKR_MAX_STATEMENT_BYTES) {
        setIbkrError(T.netWorth.ibkr?.statementTooLarge);
        return;
      }
      const generation = ibkrSelectionGenerationRef.current + 1;
      ibkrSelectionGenerationRef.current = generation;
      const targetIdentity = ibkrTargetIdentityRef.current;
      setIbkrError("");
      setIbkrImport(null);
      const stillCurrent = () =>
        ibkrMountedRef.current &&
        ibkrSelectionGenerationRef.current === generation &&
        ibkrTargetIdentityRef.current === targetIdentity;
      try {
        const text = await file.text();
        if (!stillCurrent()) return;
        const parsed = parseIBKRStatement(text);
        parsed.statementId = await statementDigest(text);
        if (!stillCurrent()) return;
        const diff = computeImportDiff(parsed.positions, storedHoldings);
        const snapshot = cfg.snapshots?.[snapIdx];
        if (!snapshot?.id || !account?.id) throw new Error("Import target is unavailable");
        setIbkrError("");
        setIbkrImport({
          selectionGeneration: generation,
          targetIdentity,
          parsed,
          diff,
          target: {
            snapshotId: snapshot.id,
            snapshotDate: snapshot.date,
            accountId: account.id,
            positionsFingerprint: ibkrPositionFingerprint(
              account,
              parsed.baseCurrency || cfg.baseCurrency
            ),
          },
        });
      } catch (error) {
        if (!stillCurrent()) return;
        const message =
          error?.code === IBKR_STATEMENT_FX_INVALID
            ? T.netWorth.ibkr.errorStatementFxInvalid
            : error?.message === "Import target is unavailable"
              ? T.netWorth.ibkr.errorTargetUnavailable
              : error?.code === IBKR_POSITION_SYMBOL_MISSING
                ? (
                    T.netWorth.ibkr.errorPositionSymbolMissing || "Position symbol is missing"
                  ).replace("{row}", String(error.rowNumber || ""))
                : error?.code === IBKR_POSITION_LIMIT_EXCEEDED
                  ? (T.netWorth.ibkr.statementTooManyPositions || "Too many positions").replace(
                      "{limit}",
                      String(NETWORTH_MAX_HOLDINGS_PER_ACCOUNT)
                    )
                  : error?.code === IBKR_POSITION_IDENTITY_DUPLICATE
                    ? (
                        T.netWorth.ibkr.errorDuplicatePositionIdentity ||
                        "The IBKR statement repeats position {ticker} in {currency} and cannot be previewed."
                      )
                        .replace("{ticker}", String(error.ticker || ""))
                        .replace("{currency}", String(error.currency || ""))
                    : error?.code === IBKR_STATEMENT_IDENTITY_CONFLICT
                      ? T.netWorth.ibkr.errorStatementIdentityConflict
                      : error?.code === IBKR_CSV_UNTERMINATED_QUOTE
                        ? T.netWorth.ibkr.errorUnterminatedQuote
                        : error?.code === IBKR_CSV_INVALID_QUOTE
                          ? T.netWorth.ibkr.errorInvalidQuotePlacement
                          : error?.message ===
                              "Secure statement identity is unavailable in this runtime"
                            ? T.netWorth.ibkr.errorIdentityUnavailable
                            : error?.message ===
                                "IBKR statement base currency is missing or invalid"
                              ? T.netWorth.ibkr.errorBaseCurrencyMissing
                              : error?.message === "Not an IBKR activity statement"
                                ? T.netWorth.ibkr?.errorNotIbkr ||
                                  "Not a valid IBKR activity statement"
                                : error?.message ||
                                  T.netWorth.ibkr?.errorNotIbkr ||
                                  "Not a valid IBKR activity statement";
        setIbkrError(message);
        setIbkrImport(null);
      }
    },
    [account, cfg.baseCurrency, cfg.snapshots, snapIdx, storedHoldings]
  );

  const handleApplyIbkrImport = useCallback(
    (plan) => {
      if (
        !ibkrImport ||
        ibkrImport.selectionGeneration !== ibkrSelectionGenerationRef.current ||
        ibkrImport.targetIdentity !== ibkrTargetIdentityRef.current
      ) {
        return null;
      }
      return applyIbkrImport?.(plan);
    },
    [applyIbkrImport, ibkrImport]
  );

  const ibkrAssetClassOptions = useMemo(() => availableAssetClasses, [availableAssetClasses]);

  const renderIbkrImportButton = () => (
    <>
      <input
        ref={ibkrFileInputRef}
        type="file"
        accept=".csv,text/csv"
        onChange={handleIbkrFile}
        style={{ display: "none" }}
      />
      <button
        type="button"
        onClick={handleOpenIbkrImport}
        aria-describedby={ibkrError ? ibkrErrorId : undefined}
        style={{
          ...toolbarControlStyle,
          padding: "3px 8px",
          background: C.accent + "18",
          border: `1px solid ${C.accent}44`,
          borderRadius: 6,
          color: C.accent,
          cursor: "pointer",
          fontSize: 11,
          ...mono,
        }}
      >
        {T.netWorth.ibkr?.importButton || "Import IBKR statement"}
      </button>
    </>
  );

  const setRebalanceMode = useCallback(
    (mode) => {
      if (privacy) return;
      updateAccount(snapIdx, accountIdx, { rebalanceMode: mode });
    },
    [privacy, updateAccount, snapIdx, accountIdx]
  );

  const handleTargetModeSwitch = useCallback(
    (newMode) => {
      if (privacy) return;
      const currentMode = account.targetMode || "pct";
      if (newMode === currentMode) return;
      const converted = convertTargetModeTargets(
        account.assetClasses || [],
        currentMode,
        newMode,
        conversionValue
      );
      if (!converted.ok) return;
      updateAccount(snapIdx, accountIdx, {
        targetMode: newMode,
        assetClasses: converted.classes,
      });
    },
    [account, privacy, conversionValue, updateAccount, snapIdx, accountIdx]
  );

  const renderAccountCostBasisControl = () => {
    if (!showAccountCostBasisEditor) return null;
    return (
      <span
        data-testid="account-cost-basis-control"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          fontSize: 11,
          color: C.textDim,
          ...mono,
        }}
      >
        {T.netWorth.holdingsTable.accountCostBasis || "Account Cost Basis"}:
        <EditableCell
          value={accountCostBasisInputValue}
          ariaLabel={`${T.netWorth.holdingsTable.accountCostBasis}: ${account.name || account.id}`}
          display={
            hasEffectiveAccountCostBasis ? fmt(effectiveAccountCostBasisValue, base) : "\u2014"
          }
          cellKey={`acct-${account.id || accountIdx}-costBasis`}
          editingCell={editingCell}
          setEditingCell={setEditingCell}
          onCommit={(v) => updateAccount(snapIdx, accountIdx, { costBasis: v })}
          type="number"
          parseValue={parseOptionalNumber}
          editing={effectiveEditing}
          disabled={privacy}
          resetVersion={draftResetVersion}
          inputStyle={{ ...cellInput(), width: 76 }}
          style={{
            color: hasEffectiveAccountCostBasis ? C.text : C.accent2,
            fontVariantNumeric: "tabular-nums",
          }}
        />
        <InfoTip
          text={
            T.netWorth.holdingsTable.accountCostBasisInfo ||
            "Basis for direct/manual account value when holdings are not reported."
          }
        />
      </span>
    );
  };

  const renderAccountCostBasisWarning = () => {
    if (!missingAccountCostBasis) return null;
    return (
      <span
        data-testid="account-missing-cost-basis-warning"
        style={{
          display: "inline-flex",
          alignItems: "center",
          fontSize: 11,
          color: C.accent2,
          ...mono,
        }}
      >
        {missingAccountCostBasisLabel}
        <InfoTip
          text={
            T.netWorth.holdingsTable.missingAccountCostBasisInfo ||
            "P/L cannot be computed for a direct/manual account until cost basis is filled."
          }
        />
      </span>
    );
  };

  if (classes.length === 0 && !effectiveEditing && !compactCashView) {
    return (
      <tr>
        <td colSpan={99} style={{ padding: 0, border: "none" }}>
          <div
            style={{
              margin: "0 0 4px 36px",
              padding: "8px 12px",
              background: C.bg,
              border: `1px dashed ${C.border}`,
              borderRadius: 6,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span
                role={sourceMode === "manual" ? "status" : undefined}
                style={{ fontSize: 12, color: C.textDim, ...mono }}
              >
                {sourceMode === "manual"
                  ? hasInactiveStructuredData
                    ? T.netWorth.holdings.inactiveStructuredData
                    : T.netWorth.holdings.manualSource
                  : T.netWorth.holdings.noHoldings}
              </span>
              {directBalanceValue !== null && directBalanceValue !== 0 && (
                <span style={{ fontSize: 11, color: C.textDim, ...mono }}>
                  {fmt(directBalanceValue, base)}
                </span>
              )}
              {renderAccountCostBasisControl()}
              {renderAccountCostBasisWarning()}
              <button
                onClick={() => {
                  if (sourceMode === "manual") {
                    updateAccount(snapIdx, accountIdx, { mode: "structured" });
                    return;
                  }
                  addAssetClass(snapIdx, accountIdx, "");
                  setEditing(true);
                }}
                style={{
                  padding: "3px 8px",
                  background: C.accent3 + "22",
                  border: `1px solid ${C.accent3}44`,
                  borderRadius: 6,
                  color: C.accent3,
                  cursor: "pointer",
                  fontSize: 11,
                  ...mono,
                }}
              >
                {sourceMode === "manual"
                  ? T.netWorth.holdings.useStructured
                  : T.netWorth.holdings.addAssetClass}
              </button>
              {sourceMode === "structured" && hasStoredManualBalance && (
                <button
                  onClick={() => updateAccount(snapIdx, accountIdx, { mode: "manual" })}
                  style={{
                    padding: "3px 8px",
                    background: "transparent",
                    border: `1px solid ${C.border}`,
                    borderRadius: 6,
                    color: C.textDim,
                    cursor: "pointer",
                    fontSize: 11,
                    ...mono,
                  }}
                >
                  {T.netWorth.holdings.useDirect}
                </button>
              )}
              {renderIbkrImportButton()}
            </div>

            {ibkrError && (
              <div
                id={ibkrErrorId}
                role="alert"
                aria-live="assertive"
                style={{ marginTop: 8, color: C.danger, fontSize: 11, ...mono }}
              >
                {ibkrError}
              </div>
            )}
            <ImportModal
              open={Boolean(activeIbkrImport)}
              onClose={() => setIbkrImport(null)}
              account={account}
              snapshotAccounts={ibkrSnapshot?.accounts || []}
              parsed={activeIbkrImport?.parsed}
              target={activeIbkrImport?.target}
              allHoldings={storedHoldings}
              availableAssetClasses={ibkrAssetClassOptions}
              diff={activeIbkrImport?.diff}
              onApply={handleApplyIbkrImport}
              applyOutcome={ibkrApplyOutcome}
              privacy={privacy}
            />
          </div>
        </td>
      </tr>
    );
  }

  return (
    <tr data-testid={`account-detail-${account.id}`}>
      <td colSpan={99} style={{ padding: 0, border: "none", background: C.bg }}>
        <div
          style={{
            margin: "0 0 4px",
            padding: compactCashView
              ? `4px 12px 4px min(4%, ${HOLDINGS_TREE_INDENT}px)`
              : `8px 12px 10px min(4%, ${HOLDINGS_TREE_INDENT}px)`,
            background: C.text + "05",
            borderTop: `1px solid ${C.border}`,
            borderBottom: `1px solid ${C.border}`,
            boxSizing: "border-box",
          }}
        >
          {!compactCashView && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                marginBottom: 8,
              }}
            >
              <span style={{ fontSize: 11, letterSpacing: "normal", color: C.accent3, ...mono }}>
                {T.netWorth.holdings.title}
              </span>
              <span style={{ fontSize: 11, color: C.textDim, ...mono }}>
                {fmt(totalValue, base)}
              </span>
              {renderAccountCostBasisControl()}
              {renderAccountCostBasisWarning()}
              {missingCostBasisCount > 0 && (
                <span
                  data-testid="holdings-missing-cost-basis-warning"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    fontSize: 11,
                    color: C.accent2,
                    ...mono,
                  }}
                >
                  {missingCostBasisLabel}
                  <InfoTip
                    text={
                      T.netWorth.holdingsTable.missingCostBasisInfo ||
                      "P/L cannot be computed for non-cash holdings without a cost basis. Add cost basis to include them in P/L."
                    }
                  />
                </span>
              )}
              {imbalance > 0 && (
                <span
                  style={{
                    fontSize: 11,
                    color: imbalance > rebalanceThreshold ? C.danger : C.accent2,
                    ...mono,
                  }}
                >
                  {T.netWorth.rebalance.drift}: {formatPercent(imbalance, { valueIsPercent: true })}
                </span>
              )}
              {cashDriftUnavailable && (
                <span role="status" style={{ fontSize: 11, color: C.textDim, ...mono }}>
                  {T.netWorth.rebalance.cashDriftUnavailable}
                </span>
              )}
              {classes.length > 1 && (
                <button
                  onClick={() => {
                    if (allExpanded) {
                      const next = createSafeRecord();
                      for (const cls of classes) setRecordValue(next, cls.id, true);
                      setCollapsedClasses(next);
                    } else {
                      setCollapsedClasses(createSafeRecord());
                    }
                  }}
                  style={{
                    ...toolbarControlStyle,
                    background: "none",
                    border: "none",
                    color: C.muted,
                    cursor: "pointer",
                    fontSize: 11,
                    ...mono,
                  }}
                >
                  {allExpanded
                    ? `\u25B8 ${T.netWorth.accountTree.collapseAll}`
                    : `\u25BE ${T.netWorth.accountTree.expandAll}`}
                </button>
              )}
              <div style={{ flex: 1 }} />
              {hasStoredManualBalance && (
                <button
                  type="button"
                  onClick={() => updateAccount(snapIdx, accountIdx, { mode: "manual" })}
                  disabled={privacy}
                  style={{
                    ...toolbarControlStyle,
                    padding: "2px 8px",
                    background: "transparent",
                    border: `1px solid ${C.border}`,
                    borderRadius: 6,
                    color: C.textDim,
                    cursor: privacy ? "not-allowed" : "pointer",
                    opacity: privacy ? 0.55 : 1,
                    fontSize: 11,
                    ...mono,
                  }}
                >
                  {T.netWorth.holdings.useDirect}
                </button>
              )}
              {renderIbkrImportButton()}

              <button
                disabled={privacy}
                title={privacy ? T.netWorth.privacyEditDisabled : undefined}
                onClick={() => {
                  if (effectiveEditing) doRecompute();
                  setEditing(!editing);
                }}
                style={{
                  ...toolbarControlStyle,
                  padding: "2px 8px",
                  background: effectiveEditing ? C.accent + "22" : "transparent",
                  border: `1px solid ${effectiveEditing ? C.accent : C.border}`,
                  borderRadius: 6,
                  color: effectiveEditing ? C.accent : C.textDim,
                  cursor: privacy ? "not-allowed" : "pointer",
                  opacity: privacy ? 0.55 : 1,
                  fontSize: 11,
                  ...mono,
                }}
              >
                {effectiveEditing ? T.netWorth.holdings.done : T.netWorth.holdings.edit}
              </button>

              <div
                role="group"
                aria-label={T.netWorth.accessibility.rebalanceMode}
                style={{ display: "flex", gap: 0 }}
              >
                {["invest", "full"].map((mode) => (
                  <button
                    key={mode}
                    aria-pressed={privacy ? undefined : rebalanceMode === mode}
                    onClick={() => setRebalanceMode(mode)}
                    disabled={privacy}
                    title={privacy ? T.netWorth.privacyEditDisabled : undefined}
                    style={{
                      ...toolbarControlStyle,
                      padding: "2px 8px",
                      background:
                        !privacy && rebalanceMode === mode ? C.accent3 + "22" : "transparent",
                      border: `1px solid ${
                        !privacy && rebalanceMode === mode ? C.accent3 : C.border
                      }`,
                      borderRadius: mode === "invest" ? "3px 0 0 3px" : "0 3px 3px 0",
                      color: !privacy && rebalanceMode === mode ? C.accent3 : C.textDim,
                      cursor: privacy ? "not-allowed" : "pointer",
                      opacity: privacy ? 0.55 : 1,
                      fontSize: 11,
                      ...mono,
                    }}
                  >
                    {mode === "invest"
                      ? T.netWorth.rebalance.investOnly
                      : T.netWorth.rebalance.fullRebalance}
                  </button>
                ))}
              </div>

              <div
                role="group"
                aria-label={T.netWorth.accessibility.targetMode}
                style={{ display: "flex", gap: 0 }}
              >
                {["pct", "cash"].map((mode) => (
                  <button
                    key={mode}
                    aria-pressed={privacy ? undefined : targetMode === mode}
                    onClick={() => handleTargetModeSwitch(mode)}
                    disabled={privacy || (mode !== targetMode && !targetModeConversionAvailable)}
                    title={
                      privacy
                        ? T.netWorth.privacyEditDisabled
                        : mode !== targetMode && !targetModeConversionAvailable
                          ? !holdingTargetsValid
                            ? T.netWorth.rebalance.holdingTargetsUnavailable
                            : targetModeConversion.reason === "zero_parent_target"
                              ? T.netWorth.rebalance.targetModeZeroParent
                              : targetModeConversion.reason === "invalid_expected_total"
                                ? T.netWorth.rebalance.targetModeUnavailable
                                : T.netWorth.rebalance.targetModeTargetsUnavailable
                          : undefined
                    }
                    style={{
                      ...toolbarControlStyle,
                      padding: "2px 8px",
                      background: !privacy && targetMode === mode ? C.iris + "22" : "transparent",
                      border: `1px solid ${!privacy && targetMode === mode ? C.iris : C.border}`,
                      borderRadius: mode === "pct" ? "3px 0 0 3px" : "0 3px 3px 0",
                      color: !privacy && targetMode === mode ? C.iris : C.textDim,
                      cursor:
                        privacy || (mode !== targetMode && !targetModeConversionAvailable)
                          ? "not-allowed"
                          : "pointer",
                      opacity:
                        privacy || (mode !== targetMode && !targetModeConversionAvailable)
                          ? 0.45
                          : 1,
                      fontSize: 11,
                      ...mono,
                    }}
                  >
                    {mode === "pct" ? "%" : cashTargetLabel}
                  </button>
                ))}
              </div>
            </div>
          )}
          {ibkrError && (
            <div
              id={ibkrErrorId}
              role="alert"
              aria-live="assertive"
              style={{ marginBottom: 8, color: C.danger, fontSize: 11, ...mono }}
            >
              {ibkrError}
            </div>
          )}
          <ImportModal
            open={Boolean(activeIbkrImport)}
            onClose={() => setIbkrImport(null)}
            account={account}
            snapshotAccounts={ibkrSnapshot?.accounts || []}
            parsed={activeIbkrImport?.parsed}
            target={activeIbkrImport?.target}
            allHoldings={storedHoldings}
            availableAssetClasses={ibkrAssetClassOptions}
            diff={activeIbkrImport?.diff}
            onApply={handleApplyIbkrImport}
            applyOutcome={ibkrApplyOutcome}
            privacy={privacy}
          />

          {!compactCashView && (
            <HoldingsTableLayout label={T.netWorth.holdings.title} onDragEnd={handleDragEnd}>
              <Droppable droppableId="asset-classes" type="ASSET_CLASS">
                {(classDrop) => (
                  <div
                    ref={classDrop.innerRef}
                    {...classDrop.droppableProps}
                    style={{ minWidth: "fit-content" }}
                  >
                    {classData.map((cls, ci) => {
                      const actualPct =
                        allocationValue > 0 && cls.value != null
                          ? finiteMultiply(finiteDivide(cls.value, allocationValue), 100)
                          : null;
                      const driftPct =
                        actualPct == null ? null : finiteSubtract(actualPct, cls.target || 0);
                      const driftLeft =
                        driftPct == null || percentageDriftDomain == null
                          ? null
                          : finiteMultiply(
                              finiteDivide(
                                finiteSubtract(
                                  Math.min(actualPct, cls.target || 0),
                                  percentageDriftDomain.min
                                ),
                                percentageDriftDomain.span
                              ),
                              100
                            );
                      const driftWidth =
                        driftPct == null || percentageDriftDomain == null
                          ? null
                          : finiteMultiply(
                              finiteDivide(Math.abs(driftPct), percentageDriftDomain.span),
                              100
                            );
                      const driftCash = cls.value == null ? null : cls.value - (cls.target || 0);
                      const action = getRecordValue(actionMap, cls.id, 0);
                      const isCollapsed = getRecordValue(collapsedClasses, cls.id, false);
                      const holdings = cls.holdings || [];
                      const holdingCheck = holdingTargetChecks[ci];
                      const holdingDifference = finiteSubtract(cls.target ?? 0, holdingCheck.sum);
                      const sortDir = getRecordValue(holdingSort, cls.id, "original");
                      const sortedHoldings =
                        sortDir === "original"
                          ? holdings
                          : [...holdings].sort((a, b) => {
                              const an = (a.ticker || "").toLocaleLowerCase();
                              const bn = (b.ticker || "").toLocaleLowerCase();
                              if (an === bn) return 0;
                              const cmp = an < bn ? -1 : 1;
                              return sortDir === "asc" ? cmp : -cmp;
                            });
                      const hActions = getRecordValue(
                        rebalancePlan?.holdingActions || {},
                        cls.id,
                        []
                      );
                      const hActionMap = createSafeRecord();
                      for (const ha of hActions) setRecordValue(hActionMap, ha.id, ha.amount);
                      const holdingTableColSpan =
                        7 +
                        (visibleAggregateCols.showCostBasis ? 1 : 0) +
                        (visibleAggregateCols.showValue ? 1 : 0) +
                        (visibleAggregateCols.showPl ? 1 : 0) +
                        (effectiveEditing ? 1 : 0);

                      return (
                        <Draggable key={cls.id} draggableId={`cls-${cls.id}`} index={ci}>
                          {(classDrag, classSnap) => (
                            <div
                              ref={classDrag.innerRef}
                              {...classDrag.draggableProps}
                              style={{
                                marginBottom: 2,
                                ...(classSnap.isDragging
                                  ? {
                                      background: C.panel,
                                      borderRadius: 6,
                                      boxShadow: `0 6px 18px ${C.bg}cc`,
                                    }
                                  : {}),
                                ...(classDrag.draggableProps.style || {}),
                              }}
                            >
                              <div
                                ref={(element) => {
                                  if (element) classHeaderRefs.current.set(cls.id, element);
                                  else classHeaderRefs.current.delete(cls.id);
                                }}
                                tabIndex={-1}
                                data-testid={`holding-group-header-${cls.id}`}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  flexWrap: "wrap",
                                  padding: "2px 0",
                                  cursor: "pointer",
                                  userSelect: "none",
                                }}
                              >
                                <span
                                  {...classDrag.dragHandleProps}
                                  title={T.netWorth.holdingsTable.dragAssetClass}
                                  className="drag-handle"
                                  style={holdingDragHandleStyle()}
                                >
                                  <DragGrip />
                                </span>
                                <button
                                  type="button"
                                  onClick={() => toggleClass(cls.id)}
                                  aria-label={(isCollapsed
                                    ? T.netWorth.holdingsTable.expandAssetClass
                                    : T.netWorth.holdingsTable.collapseAssetClass
                                  ).replace("{name}", cls.name || "—")}
                                  style={{
                                    fontSize: 12,
                                    color: C.textDim,
                                    ...mono,
                                    width: 24,
                                    minWidth: 24,
                                    minHeight: 24,
                                    padding: 0,
                                    border: 0,
                                    background: "transparent",
                                    cursor: "pointer",
                                  }}
                                >
                                  {isCollapsed ? "\u25B8" : "\u25BE"}
                                </button>
                                <span
                                  style={{
                                    width: 100,
                                    flexShrink: 0,
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  <AssetClassNameCell
                                    value={cls.name}
                                    availableClasses={availableAssetClasses}
                                    cellKey={`ac-${cls.id}-name`}
                                    editingCell={editingCell}
                                    setEditingCell={setEditingCell}
                                    onCommit={(v) => {
                                      updateAssetClass(snapIdx, accountIdx, cls.id, { name: v });
                                      if (v && !availableAssetClasses.includes(v))
                                        addAvailableAssetClass(v);
                                    }}
                                    onCreateNew={addAvailableAssetClass}
                                    editing={effectiveEditing}
                                    style={{
                                      fontSize: 12,
                                      color: classNameColor(cls.name),
                                      fontWeight: 510,
                                      ...mono,
                                    }}
                                  />
                                </span>
                                <div
                                  style={{
                                    display: "flex",
                                    gap: 8,
                                    alignItems: "center",
                                    flex: "1 1 240px",
                                    flexWrap: "wrap",
                                  }}
                                >
                                  <span
                                    style={{
                                      fontSize: 11,
                                      color: C.textDim,
                                      ...mono,
                                      minWidth: 62,
                                      fontVariantNumeric: "tabular-nums",
                                    }}
                                  >
                                    {T.netWorth.holdingsTable.target}:{" "}
                                    <EditableCell
                                      value={cls.target}
                                      ariaLabel={`${T.netWorth.holdingsTable.target}: ${cls.name}`}
                                      display={
                                        targetMode === "cash"
                                          ? fmt(cls.target, base)
                                          : formatPercent(cls.target, {
                                              valueIsPercent: true,
                                              fractionDigits: Number.isInteger(cls.target) ? 0 : 1,
                                            })
                                      }
                                      cellKey={`ac-${cls.id}-target`}
                                      editingCell={editingCell}
                                      setEditingCell={setEditingCell}
                                      onCommit={(v) => {
                                        updateAssetClass(snapIdx, accountIdx, cls.id, {
                                          target: v,
                                        });
                                        doRecompute();
                                      }}
                                      editing={effectiveEditing}
                                      resetVersion={draftResetVersion}
                                      type="number"
                                      parseValue={(rawValue) =>
                                        parseTargetDraft(rawValue, targetMode)
                                      }
                                      invalidMessage={(rawValue) =>
                                        targetDraftErrorMessage(rawValue, targetMode)
                                      }
                                      disabled={privacy}
                                      inputStyle={{
                                        ...cellInput(),
                                        width: targetMode === "cash" ? 60 : 36,
                                      }}
                                    />
                                  </span>
                                  <span
                                    style={{
                                      fontSize: 11,
                                      color: C.textDim,
                                      ...mono,
                                      minWidth: 72,
                                      fontVariantNumeric: "tabular-nums",
                                    }}
                                  >
                                    {T.netWorth.rebalance.actual}:{" "}
                                    {targetMode === "cash"
                                      ? fmt(cls.value, base)
                                      : actualPct == null
                                        ? "\u2014"
                                        : formatPercent(actualPct, { valueIsPercent: true })}
                                  </span>
                                  <span style={{ minWidth: 70 }}>
                                    <DriftBadge
                                      drift={targetMode === "cash" ? driftCash : driftPct}
                                      threshold={rebalanceThreshold}
                                      targetMode={targetMode}
                                      base={base}
                                      privacy={privacy}
                                    />
                                  </span>
                                </div>
                                <span
                                  style={{
                                    fontSize: 11,
                                    ...mono,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    flexShrink: 0,
                                  }}
                                >
                                  <span style={{ color: C.textDim }}>
                                    {T.netWorth.rebalance.action}:
                                  </span>
                                  <span
                                    data-testid={`holding-group-action-${cls.id}`}
                                    style={{
                                      display: "inline-block",
                                      width: 46,
                                      marginLeft: 2,
                                      textAlign: "right",
                                      color: privacy
                                        ? C.textDim
                                        : Math.abs(action) > 0.5
                                          ? action > 0
                                            ? C.accent3
                                            : C.danger
                                          : C.muted,
                                      fontVariantNumeric: "tabular-nums",
                                    }}
                                  >
                                    {privacy
                                      ? fmt(action, base)
                                      : Math.abs(action) > 0.5
                                        ? `${action > 0 ? "+" : ""}${fmt(action, base)}`
                                        : "\u2014"}
                                  </span>
                                </span>
                                {effectiveEditing && (
                                  <button
                                    type="button"
                                    aria-label={`${T.common?.delete || "Delete"} ${cls.name || T.netWorth.holdingsTable.assetClass}`}
                                    onClick={() => removeAssetClass(snapIdx, accountIdx, cls.id)}
                                    style={{
                                      background: "none",
                                      border: "none",
                                      color: C.danger,
                                      cursor: "pointer",
                                      fontSize: 13,
                                      ...mono,
                                      padding: "0 2px",
                                      minWidth: 24,
                                      minHeight: 24,
                                      opacity: 0.5,
                                    }}
                                    onMouseEnter={(e) => {
                                      e.target.style.opacity = 1;
                                    }}
                                    onMouseLeave={(e) => {
                                      e.target.style.opacity = 0.5;
                                    }}
                                  >
                                    {"\u2715"}
                                  </button>
                                )}
                              </div>

                              {!holdingCheck.valid && (
                                <div
                                  role="status"
                                  data-testid={`holding-target-warning-${cls.id}`}
                                  style={{
                                    maxWidth: "calc(100cqw - 16px)",
                                    whiteSpace: "normal",
                                    overflowWrap: "anywhere",
                                    display: "flex",
                                    alignItems: "center",
                                    flexWrap: "wrap",
                                    gap: "4px 8px",
                                    margin: "2px 0 6px 16px",
                                    fontSize: 11,
                                    lineHeight: 1.5,
                                    color: C.accent2,
                                    ...mono,
                                  }}
                                >
                                  <span>
                                    {(holdingCheck.reason === "target_sum"
                                      ? targetMode === "cash"
                                        ? T.netWorth.rebalance.holdingCashMismatch
                                        : T.netWorth.rebalance.holdingPercentageMismatch
                                      : T.netWorth.rebalance.holdingTargetsInvalid
                                    )
                                      .replace(
                                        "{sum}",
                                        targetMode === "cash"
                                          ? preciseTarget(holdingCheck.sum)
                                          : privacy
                                            ? "•••"
                                            : formatTargetSum(holdingCheck.sum)
                                      )
                                      .replace("{target}", preciseTarget(cls.target ?? 0))
                                      .replace(
                                        "{difference}",
                                        preciseTarget(
                                          holdingDifference == null
                                            ? null
                                            : Math.abs(holdingDifference)
                                        )
                                      )}
                                  </span>
                                  {targetMode === "cash" &&
                                    holdingCheck.reason === "target_sum" &&
                                    !privacy && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          alignAssetClassTargetToHoldings(
                                            ibkrSnapshot.id,
                                            account.id,
                                            cls.id,
                                            cls.target,
                                            holdingCheck.sum
                                          );
                                          window.requestAnimationFrame(() =>
                                            classHeaderRefs.current.get(cls.id)?.focus()
                                          );
                                        }}
                                        style={{
                                          ...toolbarControlStyle,
                                          color: C.accent2,
                                          border: `1px solid ${C.accent2}66`,
                                          borderRadius: 4,
                                          background: "transparent",
                                          padding: "2px 6px",
                                          fontSize: 11,
                                          cursor: "pointer",
                                          ...mono,
                                        }}
                                      >
                                        {T.netWorth.rebalance.useHoldingTotal.replace(
                                          "{amount}",
                                          preciseTarget(holdingCheck.sum)
                                        )}
                                      </button>
                                    )}
                                </div>
                              )}

                              {targetMode !== "cash" &&
                                actualPct != null &&
                                driftPct != null &&
                                driftLeft != null &&
                                driftWidth != null && (
                                  <div
                                    style={{
                                      height: 2,
                                      background: C.border,
                                      borderRadius: 1,
                                      margin: "0 0 1px 16px",
                                      position: "relative",
                                      overflow: "hidden",
                                    }}
                                  >
                                    <div
                                      style={{
                                        position: "absolute",
                                        left: `${driftLeft}%`,
                                        width: `${driftWidth}%`,
                                        height: "100%",
                                        background:
                                          Math.abs(driftPct) > rebalanceThreshold
                                            ? C.danger
                                            : C.accent3,
                                        borderRadius: 1,
                                      }}
                                    />
                                  </div>
                                )}

                              {!isCollapsed && (
                                <div>
                                  <table
                                    data-holdings-table={cls.id}
                                    aria-label={`${T.netWorth.holdings.title}: ${cls.name || "—"}`}
                                    style={{
                                      width: "100%",
                                      borderCollapse: "collapse",
                                      overflowWrap: "normal",
                                      marginLeft: 0,
                                      marginBottom: 2,
                                    }}
                                  >
                                    <colgroup>
                                      {Array.from({ length: holdingTableColSpan }, (_, index) => (
                                        <col key={index} />
                                      ))}
                                    </colgroup>
                                    <thead>
                                      <tr>
                                        <th style={{ ...thStyle(), width: 20 }} />
                                        <th style={{ ...thStyle(), minWidth: 70 }}>
                                          <button
                                            type="button"
                                            data-testid={`holding-sort-${cls.id}`}
                                            onClick={() => cycleHoldingSort(cls.id)}
                                            title={
                                              sortDir === "original"
                                                ? T.netWorth.holdingsTable.sortAsc
                                                : sortDir === "asc"
                                                  ? T.netWorth.holdingsTable.sortDesc
                                                  : T.netWorth.holdingsTable.sortRestore
                                            }
                                            style={{
                                              border: 0,
                                              padding: 0,
                                              minHeight: 24,
                                              background: "transparent",
                                              color: "inherit",
                                              fontSize: "inherit",
                                              fontWeight: "inherit",
                                              lineHeight: "inherit",
                                              letterSpacing: "inherit",
                                              cursor: "pointer",
                                              userSelect: "none",
                                              ...mono,
                                            }}
                                          >
                                            {T.netWorth.holdingsTable.name}
                                            <span style={{ marginLeft: 4, color: C.textDim }}>
                                              {sortDir === "asc"
                                                ? "↑"
                                                : sortDir === "desc"
                                                  ? "↓"
                                                  : ""}
                                            </span>
                                          </button>
                                        </th>
                                        <th style={{ ...thStyle(), minWidth: 40 }}>
                                          {T.netWorth.holdingsTable.currency}
                                        </th>
                                        <th
                                          style={{ ...thStyle(), textAlign: "right", minWidth: 50 }}
                                        >
                                          {T.netWorth.holdingsTable.quantity}
                                        </th>
                                        {visibleAggregateCols.showCostBasis && (
                                          <th
                                            style={{
                                              ...thStyle(),
                                              textAlign: "right",
                                              minWidth: 80,
                                            }}
                                          >
                                            {T.netWorth.holdingsTable.costBasis}
                                          </th>
                                        )}
                                        {visibleAggregateCols.showValue && (
                                          <th
                                            style={{
                                              ...thStyle(),
                                              textAlign: "right",
                                              minWidth: 80,
                                            }}
                                          >
                                            {T.netWorth.holdingsTable.value}
                                          </th>
                                        )}
                                        {visibleAggregateCols.showPl && (
                                          <th
                                            style={{
                                              ...thStyle(),
                                              textAlign: "right",
                                              minWidth: 70,
                                            }}
                                          >
                                            {T.netWorth.holdingsTable.pl}
                                          </th>
                                        )}
                                        <th
                                          style={{ ...thStyle(), textAlign: "right", minWidth: 50 }}
                                        >
                                          {T.netWorth.holdingsTable.weightPct}
                                        </th>
                                        <th
                                          style={{ ...thStyle(), textAlign: "right", minWidth: 50 }}
                                        >
                                          {targetMode === "cash"
                                            ? T.netWorth.holdingsTable.target
                                            : T.netWorth.holdingsTable.targetPct}
                                        </th>
                                        <th
                                          style={{ ...thStyle(), textAlign: "right", minWidth: 65 }}
                                        >
                                          {T.netWorth.holdingsTable.action}
                                        </th>
                                        {effectiveEditing && (
                                          <th style={{ ...thStyle(), width: 24 }} />
                                        )}
                                      </tr>
                                    </thead>
                                    <Droppable droppableId={cls.id} type="HOLDING">
                                      {(dropProvided) => (
                                        <tbody
                                          ref={dropProvided.innerRef}
                                          {...dropProvided.droppableProps}
                                        >
                                          {sortedHoldings.map((h, hi) => {
                                            const hCur = h.currency || base;
                                            const isForeign = hCur !== base;
                                            const metrics = holdingMetrics(h, base, snapFx, {
                                              assetClassName: cls.name,
                                            });
                                            const costBasisDerived = metrics.costBasisDerived;
                                            const costBasisKnown = holdingHasKnownCostBasis(h);
                                            const missingCostBasis = metrics.missingCostBasis;
                                            const hVal = metrics.value;
                                            const hCostBase = metrics.costBasis;
                                            const hPct =
                                              cls.value > 0 && hVal != null
                                                ? (hVal / cls.value) * 100
                                                : null;
                                            const hAct = getRecordValue(hActionMap, h.id, 0);
                                            const plNative = costBasisDerived ? 0 : holdingPnl(h);
                                            const plPct = costBasisDerived ? 0 : holdingPnlPct(h);
                                            const plBase = costBasisDerived
                                              ? 0
                                              : plNative != null
                                                ? convertToBase(plNative, hCur)
                                                : null;
                                            const fmtExact = (n) =>
                                              n.toLocaleString(getActiveLocale(), {
                                                minimumFractionDigits: 0,
                                                maximumFractionDigits: 2,
                                              });
                                            const fmtPct = (p) =>
                                              formatPercent(p, { showPositiveSign: true });
                                            const currentValueNative =
                                              h.currentValue === null ||
                                              h.currentValue === undefined ||
                                              h.currentValue === "" ||
                                              !Number.isFinite(Number(h.currentValue))
                                                ? null
                                                : Number(h.currentValue);
                                            const valueTitle =
                                              !privacy && isForeign && currentValueNative != null
                                                ? `${fmtExact(currentValueNative)} ${hCur}`
                                                : undefined;
                                            const nativeCostForDisplay = costBasisDerived
                                              ? currentValueNative
                                              : costBasisKnown
                                                ? Number(h.costBasis || 0)
                                                : null;
                                            const costTitle =
                                              !privacy &&
                                              isForeign &&
                                              nativeCostForDisplay != null &&
                                              nativeCostForDisplay !== 0
                                                ? `${fmtExact(nativeCostForDisplay)} ${hCur}`
                                                : undefined;
                                            const plTitle =
                                              !privacy && plNative != null && isForeign
                                                ? `${plNative >= 0 ? "+" : "-"}${fmtExact(Math.abs(plNative))} ${hCur}${
                                                    plPct != null ? ` (${fmtPct(plPct)})` : ""
                                                  }`
                                                : !privacy && plNative != null && plPct != null
                                                  ? fmtPct(plPct)
                                                  : undefined;
                                            const costDisplay = costBasisDerived ? (
                                              <span
                                                style={{
                                                  display: "inline-flex",
                                                  alignItems: "center",
                                                  justifyContent: "flex-end",
                                                  color: C.muted,
                                                }}
                                              >
                                                {fmt(hCostBase, base)}
                                                <InfoTip
                                                  text={
                                                    T.netWorth.holdingsTable
                                                      .cashCostBasisDerivedInfo ||
                                                    "Cash held at par \u2014 cost basis = value, P/L = 0."
                                                  }
                                                />
                                              </span>
                                            ) : missingCostBasis ? (
                                              <span style={{ color: C.accent2 }}>{"\u2014"}</span>
                                            ) : costBasisKnown ? (
                                              fmt(hCostBase, base)
                                            ) : (
                                              "\u2014"
                                            );

                                            return (
                                              <Draggable key={h.id} draggableId={h.id} index={hi}>
                                                {(dragProvided, dragSnapshot) => (
                                                  <tr
                                                    ref={dragProvided.innerRef}
                                                    {...dragProvided.draggableProps}
                                                    style={{
                                                      ...(dirtyMap?.holdings?.[h.id]
                                                        ? DIRTY_ROW_STYLE()
                                                        : {}),
                                                      ...(dragSnapshot.isDragging
                                                        ? {
                                                            background: C.panel,
                                                            boxShadow: `0 4px 16px ${C.bg}cc, 0 1px 4px ${C.bg}88`,
                                                            border: `1px solid ${C.accent}44`,
                                                            borderRadius: 6,
                                                            display: "table",
                                                            tableLayout: "fixed",
                                                            width: "100%",
                                                          }
                                                        : {}),
                                                      ...(dragProvided.draggableProps.style || {}),
                                                    }}
                                                  >
                                                    <td
                                                      style={{
                                                        ...tdStyle(),
                                                        width: 20,
                                                        textAlign: "center",
                                                        color: C.textDim,
                                                      }}
                                                    >
                                                      <span
                                                        {...dragProvided.dragHandleProps}
                                                        title={T.netWorth.holdingsTable.dragHandle}
                                                        style={holdingDragHandleStyle()}
                                                        className="drag-handle"
                                                      >
                                                        <DragGrip />
                                                      </span>
                                                    </td>
                                                    <td
                                                      style={{
                                                        ...tdStyle(),
                                                        color: C.text,
                                                        fontWeight: 510,
                                                        whiteSpace: "normal",
                                                      }}
                                                    >
                                                      <EditableCell
                                                        value={h.ticker || ""}
                                                        ariaLabel={`${T.netWorth.holdingsTable.name}: ${h.ticker || cls.name}`}
                                                        display={h.ticker || "\u2014"}
                                                        cellKey={`h-${cls.id}-${h.id}-ticker`}
                                                        editingCell={editingCell}
                                                        setEditingCell={setEditingCell}
                                                        onCommit={(v) =>
                                                          updateHolding(
                                                            snapIdx,
                                                            accountIdx,
                                                            cls.id,
                                                            h.id,
                                                            {
                                                              ticker: v,
                                                            }
                                                          )
                                                        }
                                                        editing={effectiveEditing}
                                                        resetVersion={draftResetVersion}
                                                        inputStyle={{ ...nameInput(), width: 60 }}
                                                      />
                                                    </td>
                                                    <td
                                                      style={{
                                                        ...tdStyle(),
                                                        color: C.textDim,
                                                        fontSize: 11,
                                                      }}
                                                    >
                                                      <EditableCell
                                                        value={h.currency || base}
                                                        ariaLabel={`${T.netWorth.holdingsTable.currency}: ${h.ticker || cls.name}`}
                                                        cellKey={`h-${cls.id}-${h.id}-cur`}
                                                        editingCell={editingCell}
                                                        setEditingCell={setEditingCell}
                                                        onCommit={(v) =>
                                                          updateHolding(
                                                            snapIdx,
                                                            accountIdx,
                                                            cls.id,
                                                            h.id,
                                                            {
                                                              currency: v,
                                                            }
                                                          )
                                                        }
                                                        parseValue={(raw) => {
                                                          const currency =
                                                            normalizeCurrencyCode(raw);
                                                          return isCanonicalCurrencyCode(currency)
                                                            ? currency
                                                            : INVALID_OPTIONAL_NUMBER;
                                                        }}
                                                        invalidMessage={
                                                          T.netWorth.invalidCurrency ||
                                                          "Enter a three-letter currency code."
                                                        }
                                                        editing={effectiveEditing}
                                                        resetVersion={draftResetVersion}
                                                        inputStyle={{ ...nameInput(), width: 36 }}
                                                      />
                                                    </td>
                                                    <td
                                                      data-testid={`holding-qty-${h.id}`}
                                                      style={{
                                                        ...tdStyle(),
                                                        textAlign: "right",
                                                        fontVariantNumeric: "tabular-nums",
                                                      }}
                                                    >
                                                      <EditableCell
                                                        value={h.qty}
                                                        ariaLabel={`${T.netWorth.holdingsTable.quantity}: ${h.ticker || cls.name}`}
                                                        display={
                                                          privacy
                                                            ? "\u2022\u2022\u2022"
                                                            : h.qty
                                                              ? h.qty
                                                              : "\u2014"
                                                        }
                                                        cellKey={`h-${cls.id}-${h.id}-qty`}
                                                        editingCell={editingCell}
                                                        setEditingCell={setEditingCell}
                                                        onCommit={(v) => {
                                                          updateHolding(
                                                            snapIdx,
                                                            accountIdx,
                                                            cls.id,
                                                            h.id,
                                                            {
                                                              qty: v,
                                                            }
                                                          );
                                                          doRecompute();
                                                        }}
                                                        editing={effectiveEditing}
                                                        disabled={privacy}
                                                        resetVersion={draftResetVersion}
                                                        type="number"
                                                        inputStyle={cellInput()}
                                                      />
                                                    </td>
                                                    {visibleAggregateCols.showCostBasis && (
                                                      <td
                                                        data-testid={`holding-cost-${h.id}`}
                                                        title={costTitle}
                                                        style={{
                                                          ...tdStyle(),
                                                          textAlign: "right",
                                                          fontVariantNumeric: "tabular-nums",
                                                          color: costBasisDerived
                                                            ? C.muted
                                                            : missingCostBasis
                                                              ? C.accent2
                                                              : C.textDim,
                                                        }}
                                                      >
                                                        <EditableCell
                                                          value={h.costBasis ?? ""}
                                                          ariaLabel={`${T.netWorth.holdingsTable.costBasis}: ${h.ticker || cls.name}`}
                                                          display={costDisplay}
                                                          cellKey={`h-${cls.id}-${h.id}-cost`}
                                                          editingCell={editingCell}
                                                          setEditingCell={setEditingCell}
                                                          onCommit={(v) => {
                                                            updateHolding(
                                                              snapIdx,
                                                              accountIdx,
                                                              cls.id,
                                                              h.id,
                                                              {
                                                                costBasis: v,
                                                                costBasisKnown:
                                                                  v === undefined
                                                                    ? undefined
                                                                    : true,
                                                              }
                                                            );
                                                          }}
                                                          editing={effectiveEditing}
                                                          disabled={privacy}
                                                          resetVersion={draftResetVersion}
                                                          type="number"
                                                          parseValue={parseOptionalNumber}
                                                          inputStyle={cellInput()}
                                                          title={costTitle}
                                                        />
                                                        {!privacy &&
                                                          isForeign &&
                                                          Number.isFinite(nativeCostForDisplay) &&
                                                          nativeCostForDisplay !== 0 && (
                                                            <div
                                                              data-testid={`holding-cost-native-${h.id}`}
                                                              style={{
                                                                fontSize: 10,
                                                                color: C.muted,
                                                                lineHeight: 1.1,
                                                                marginTop: 1,
                                                              }}
                                                            >
                                                              {fmtExact(nativeCostForDisplay)}{" "}
                                                              {hCur}
                                                            </div>
                                                          )}
                                                      </td>
                                                    )}
                                                    {visibleAggregateCols.showValue && (
                                                      <td
                                                        data-testid={`holding-value-${h.id}`}
                                                        title={valueTitle}
                                                        style={{
                                                          ...tdStyle(),
                                                          textAlign: "right",
                                                          fontVariantNumeric: "tabular-nums",
                                                        }}
                                                      >
                                                        <EditableCell
                                                          value={h.currentValue}
                                                          ariaLabel={`${T.netWorth.holdingsTable.value}: ${h.ticker || cls.name}`}
                                                          display={fmt(hVal, base)}
                                                          cellKey={`h-${cls.id}-${h.id}-val`}
                                                          editingCell={editingCell}
                                                          setEditingCell={setEditingCell}
                                                          onCommit={(v) => {
                                                            updateHolding(
                                                              snapIdx,
                                                              accountIdx,
                                                              cls.id,
                                                              h.id,
                                                              {
                                                                currentValue: v,
                                                              }
                                                            );
                                                            doRecompute();
                                                          }}
                                                          editing={effectiveEditing}
                                                          disabled={privacy}
                                                          resetVersion={draftResetVersion}
                                                          type="number"
                                                          inputStyle={cellInput()}
                                                          title={valueTitle}
                                                        />
                                                        {!privacy &&
                                                          isForeign &&
                                                          currentValueNative != null && (
                                                            <div
                                                              data-testid={`holding-value-native-${h.id}`}
                                                              style={{
                                                                fontSize: 10,
                                                                color: C.muted,
                                                                lineHeight: 1.1,
                                                                marginTop: 1,
                                                              }}
                                                            >
                                                              {fmtExact(currentValueNative)} {hCur}
                                                            </div>
                                                          )}
                                                      </td>
                                                    )}
                                                    {visibleAggregateCols.showPl && (
                                                      <td
                                                        data-testid={`holding-pl-${h.id}`}
                                                        title={plTitle}
                                                        style={{
                                                          ...tdStyle(),
                                                          textAlign: "right",
                                                          fontVariantNumeric: "tabular-nums",
                                                          color:
                                                            plBase == null || privacy
                                                              ? C.textDim
                                                              : plBase > 0
                                                                ? C.accent3
                                                                : plBase < 0
                                                                  ? C.danger
                                                                  : C.textDim,
                                                        }}
                                                      >
                                                        <div>
                                                          {plBase == null
                                                            ? "\u2014"
                                                            : privacy
                                                              ? fmt(plBase, base)
                                                              : `${plBase > 0 ? "+" : ""}${fmt(plBase, base)}`}
                                                        </div>
                                                        {!privacy && plPct != null && (
                                                          <div
                                                            data-testid={`holding-pl-native-${h.id}`}
                                                            style={{
                                                              fontSize: 10,
                                                              color: C.muted,
                                                              lineHeight: 1.1,
                                                              marginTop: 1,
                                                            }}
                                                          >
                                                            {isForeign && plNative != null
                                                              ? `${plNative >= 0 ? "+" : "-"}${fmtExact(
                                                                  Math.abs(plNative)
                                                                )} ${hCur} \u00B7 ${fmtPct(plPct)}`
                                                              : fmtPct(plPct)}
                                                          </div>
                                                        )}
                                                      </td>
                                                    )}
                                                    <td
                                                      data-testid={`holding-actual-${h.id}`}
                                                      style={{
                                                        ...tdStyle(),
                                                        textAlign: "right",
                                                        fontVariantNumeric: "tabular-nums",
                                                        color: C.textDim,
                                                      }}
                                                    >
                                                      {formatPercent(hPct, {
                                                        valueIsPercent: true,
                                                      })}
                                                    </td>
                                                    <td
                                                      data-testid={`holding-target-${h.id}`}
                                                      style={{
                                                        ...tdStyle(),
                                                        textAlign: "right",
                                                        fontVariantNumeric: "tabular-nums",
                                                        color: C.muted,
                                                      }}
                                                    >
                                                      <EditableCell
                                                        value={h.target || 0}
                                                        ariaLabel={`${T.netWorth.holdingsTable.target}: ${h.ticker || cls.name}`}
                                                        display={
                                                          targetMode === "cash"
                                                            ? h.target
                                                              ? fmt(h.target, base)
                                                              : "\u2014"
                                                            : h.target
                                                              ? formatPercent(h.target, {
                                                                  valueIsPercent: true,
                                                                  fractionDigits: Number.isInteger(
                                                                    h.target
                                                                  )
                                                                    ? 0
                                                                    : 1,
                                                                })
                                                              : "\u2014"
                                                        }
                                                        cellKey={`h-${cls.id}-${h.id}-tgt`}
                                                        editingCell={editingCell}
                                                        setEditingCell={setEditingCell}
                                                        onCommit={(v) => {
                                                          updateHolding(
                                                            snapIdx,
                                                            accountIdx,
                                                            cls.id,
                                                            h.id,
                                                            {
                                                              target: v,
                                                            }
                                                          );
                                                          doRecompute();
                                                        }}
                                                        editing={effectiveEditing}
                                                        resetVersion={draftResetVersion}
                                                        type="number"
                                                        parseValue={(rawValue) =>
                                                          parseTargetDraft(rawValue, targetMode)
                                                        }
                                                        invalidMessage={(rawValue) =>
                                                          targetDraftErrorMessage(
                                                            rawValue,
                                                            targetMode
                                                          )
                                                        }
                                                        disabled={privacy}
                                                        inputStyle={{
                                                          ...cellInput(),
                                                          width: targetMode === "cash" ? 60 : 36,
                                                        }}
                                                      />
                                                    </td>
                                                    <td
                                                      style={{
                                                        ...tdStyle(),
                                                        textAlign: "right",
                                                        fontVariantNumeric: "tabular-nums",
                                                        color: privacy
                                                          ? C.textDim
                                                          : hAct > 0
                                                            ? C.accent3
                                                            : hAct < 0
                                                              ? C.danger
                                                              : C.textDim,
                                                      }}
                                                    >
                                                      {privacy
                                                        ? fmt(hAct, base)
                                                        : Math.abs(hAct) > 0.5
                                                          ? `${hAct > 0 ? "+" : ""}${fmt(hAct, base)}`
                                                          : "\u2014"}
                                                    </td>
                                                    {effectiveEditing && (
                                                      <td
                                                        style={{
                                                          ...tdStyle(),
                                                          textAlign: "center",
                                                        }}
                                                      >
                                                        <button
                                                          type="button"
                                                          aria-label={`${T.common?.delete || "Delete"} ${h.ticker || T.netWorth.holdingsTable.name}`}
                                                          onClick={() =>
                                                            removeHolding(
                                                              snapIdx,
                                                              accountIdx,
                                                              cls.id,
                                                              h.id
                                                            )
                                                          }
                                                          style={{
                                                            background: "none",
                                                            border: "none",
                                                            color: C.danger,
                                                            cursor: "pointer",
                                                            fontSize: 13,
                                                            ...mono,
                                                            padding: 0,
                                                            minWidth: 24,
                                                            minHeight: 24,
                                                            opacity: 0.5,
                                                          }}
                                                          onMouseEnter={(e) => {
                                                            e.target.style.opacity = 1;
                                                          }}
                                                          onMouseLeave={(e) => {
                                                            e.target.style.opacity = 0.5;
                                                          }}
                                                        >
                                                          {"\u2715"}
                                                        </button>
                                                      </td>
                                                    )}
                                                  </tr>
                                                )}
                                              </Draggable>
                                            );
                                          })}
                                          {sortedHoldings.length === 0 && (
                                            <tr>
                                              <td
                                                colSpan={holdingTableColSpan}
                                                style={{
                                                  ...tdStyle(),
                                                  color: C.muted,
                                                  fontSize: 11,
                                                  paddingLeft: 24,
                                                }}
                                              >
                                                {T.netWorth.holdings.noHoldings}
                                              </td>
                                            </tr>
                                          )}
                                          {dropProvided.placeholder}
                                        </tbody>
                                      )}
                                    </Droppable>
                                  </table>
                                </div>
                              )}

                              {!isCollapsed && effectiveEditing && (
                                <div style={{ marginLeft: 16, marginBottom: 4 }}>
                                  <button
                                    onClick={() => addHolding(snapIdx, accountIdx, cls.id)}
                                    style={{
                                      padding: "2px 8px",
                                      background: "transparent",
                                      border: `1px dashed ${C.border}`,
                                      borderRadius: 6,
                                      color: C.textDim,
                                      cursor: "pointer",
                                      fontSize: 11,
                                      ...mono,
                                    }}
                                  >
                                    {T.netWorth.holdings.addHolding}
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </Draggable>
                      );
                    })}
                    {classDrop.placeholder}
                  </div>
                )}
              </Droppable>
            </HoldingsTableLayout>
          )}

          <div
            data-testid="account-cash-control"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setCashSettingsOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && cashSettingsOpen) {
                setCashSettingsOpen(false);
                if (!event.defaultPrevented) {
                  setEditingCell(null);
                  window.requestAnimationFrame(() => cashSettingsRef.current?.focus());
                }
              }
            }}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              flexWrap: "wrap",
              padding: compactCashView ? 0 : "3px 0",
              marginLeft: 16,
            }}
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "max-content minmax(0, 1fr)",
                gap: 8,
                minWidth: 0,
              }}
            >
              <span
                ref={cashSettingsRef}
                role={privacy ? undefined : "button"}
                tabIndex={privacy ? undefined : 0}
                aria-label={privacy ? undefined : T.netWorth.holdings.cashSettings}
                title={privacy ? undefined : T.netWorth.holdings.cashSettingsHint}
                onDoubleClick={openCashSettings}
                onKeyDown={(event) => {
                  if (["Enter", " ", "F2"].includes(event.key)) {
                    event.preventDefault();
                    openCashSettings();
                  }
                }}
                style={{
                  fontSize: 12,
                  lineHeight: "24px",
                  color: C.textDim,
                  userSelect: "none",
                  ...mono,
                }}
              >
                {T.netWorth.holdings.cashBalance}
              </span>
              <div style={{ minWidth: 0 }}>
                <CashFxNote
                  amount={cash}
                  currency={cashCurrency}
                  base={base}
                  fxRates={snapFx}
                  snapshotDate={ibkrSnapshot?.date}
                  privacy={privacy}
                >
                  <div
                    data-testid="cash-native-value"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      minHeight: 24,
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <EditableCell
                      value={cash}
                      ariaLabel={`${T.netWorth.holdings.cash}: ${account.name || account.id}`}
                      display={privacy ? "•••" : formatCashAmount(cash)}
                      cellKey="cash"
                      editingCell={editingCell}
                      setEditingCell={setCashEditingCell}
                      onCommit={(v) => {
                        updateAccountCash(snapIdx, accountIdx, v, cashCurrency);
                        doRecompute();
                      }}
                      editing={effectiveEditing}
                      disabled={privacy}
                      resetVersion={draftResetVersion}
                      type="number"
                      style={{ fontSize: 12, color: C.text, ...mono }}
                      inputStyle={cellInput()}
                    />
                    {!privacy && (effectiveEditing || editingCell === "cash-currency") ? (
                      <select
                        ref={cashCurrencyRef}
                        aria-label={T.netWorth.holdings.cashCurrency || "Cash currency"}
                        value={cashCurrency}
                        onChange={(event) => {
                          if (event.target.value === cashCurrency) return;
                          updateAccountCash(
                            snapIdx,
                            accountIdx,
                            cash === null ? undefined : cash,
                            event.target.value
                          );
                          doRecompute();
                          setEditingCell(null);
                          window.requestAnimationFrame(() => cashCurrencyRef.current?.focus());
                        }}
                        onBlur={() => setEditingCell(null)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.preventDefault();
                            setEditingCell(null);
                            window.requestAnimationFrame(() => cashCurrencyRef.current?.focus());
                          }
                        }}
                        style={{
                          background: C.inputBg,
                          border: `1px solid ${C.border}`,
                          borderRadius: 4,
                          color: C.text,
                          ...mono,
                          fontSize: 11,
                          padding: "2px 4px",
                          outline: "none",
                          cursor: "pointer",
                        }}
                      >
                        {cashCurrencyOptions.map((currency) => (
                          <option key={currency} value={currency}>
                            {currency}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span
                        ref={cashCurrencyRef}
                        role={privacy ? undefined : "button"}
                        tabIndex={privacy ? undefined : 0}
                        aria-label={privacy ? undefined : T.netWorth.holdings.cashCurrency}
                        title={
                          privacy
                            ? undefined
                            : `${T.netWorth.doubleClickHint}; ${T.netWorth.keyboardEditHint}`
                        }
                        onClick={privacy ? undefined : () => setCashEditingCell("cash-currency")}
                        onDoubleClick={
                          privacy ? undefined : () => setCashEditingCell("cash-currency")
                        }
                        onKeyDown={(event) => {
                          if (!privacy && ["Enter", " ", "F2"].includes(event.key)) {
                            event.preventDefault();
                            setCashEditingCell("cash-currency");
                          }
                        }}
                        style={{
                          fontSize: 11,
                          color: C.muted,
                          cursor: privacy ? "default" : "pointer",
                          ...mono,
                        }}
                      >
                        {cashCurrency}
                      </span>
                    )}
                  </div>
                </CashFxNote>
              </div>
            </div>
            {(cashTargetEnabled || cashSettingsEditing) && (
              <div
                data-testid="cash-target-control"
                style={{
                  display: "flex",
                  alignItems: "center",
                  minHeight: 24,
                  gap: 8,
                  flexWrap: "wrap",
                  fontSize: 11,
                  color: C.textDim,
                  ...mono,
                }}
              >
                {privacy ? (
                  <span>{T.netWorth.rebalance.cashTarget} •••</span>
                ) : (
                  <>
                    {cashSettingsEditing ? (
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          cursor: "pointer",
                        }}
                      >
                        <input
                          ref={cashTargetToggleRef}
                          type="checkbox"
                          checked={cashTargetEnabled}
                          onChange={(event) => {
                            setEditingCell(null);
                            if (!event.target.checked)
                              disabledCashTargetRef.current = account.cashTarget;
                            updateAccount(snapIdx, accountIdx, {
                              cashTarget: event.target.checked
                                ? disabledCashTargetRef.current || {
                                    amount: Math.max(0, cash ?? 0),
                                    currency: cashCurrency,
                                  }
                                : null,
                            });
                          }}
                          style={{ accentColor: C.accent2, margin: 0 }}
                        />
                        {T.netWorth.rebalance.cashTarget}
                      </label>
                    ) : (
                      <span>{T.netWorth.rebalance.cashTarget}</span>
                    )}
                    {cashTargetEnabled && (
                      <>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            flexShrink: 0,
                          }}
                        >
                          <EditableCell
                            value={account.cashTarget.amount}
                            ariaLabel={T.netWorth.rebalance.cashTargetAmount}
                            display={formatCashAmount(account.cashTarget.amount)}
                            cellKey="cash-target"
                            editingCell={editingCell}
                            setEditingCell={setEditingCell}
                            onCommit={(amount) =>
                              updateAccount(snapIdx, accountIdx, {
                                cashTarget: { ...account.cashTarget, amount },
                              })
                            }
                            editing={effectiveEditing}
                            resetVersion={draftResetVersion}
                            type="number"
                            parseValue={(raw) => parseTargetDraft(raw, "cash")}
                            invalidMessage={T.netWorth.rebalance.targetCashRange}
                            style={{
                              color: C.text,
                              fontSize: 12,
                              display: "inline-flex",
                              alignItems: "center",
                              ...mono,
                            }}
                            inputStyle={cellInput()}
                          />
                          {cashSettingsEditing || editingCell === "cash-target-currency" ? (
                            <select
                              ref={cashTargetCurrencyRef}
                              onMouseDown={(event) => {
                                if (event.detail > 1) event.preventDefault();
                              }}
                              aria-label={T.netWorth.rebalance.cashTargetCurrency}
                              value={account.cashTarget.currency}
                              onChange={(event) => {
                                if (event.target.value === account.cashTarget.currency) return;
                                updateAccount(snapIdx, accountIdx, {
                                  cashTarget: {
                                    ...account.cashTarget,
                                    currency: event.target.value,
                                  },
                                });
                                setEditingCell(null);
                                window.requestAnimationFrame(() =>
                                  cashTargetCurrencyRef.current?.focus()
                                );
                              }}
                              onBlur={() => setEditingCell(null)}
                              onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  setEditingCell(null);
                                  window.requestAnimationFrame(() =>
                                    cashTargetCurrencyRef.current?.focus()
                                  );
                                }
                              }}
                              style={{
                                background: C.inputBg,
                                border: `1px solid ${C.border}`,
                                color: C.textDim,
                                borderRadius: 4,
                                padding: "2px 4px",
                                fontSize: 11,
                                ...mono,
                              }}
                            >
                              {[
                                ...new Set([...cashCurrencyOptions, account.cashTarget.currency]),
                              ].map((currency) => (
                                <option key={currency} value={currency}>
                                  {currency}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span
                              ref={cashTargetCurrencyRef}
                              role="button"
                              tabIndex={0}
                              aria-label={T.netWorth.rebalance.cashTargetCurrency}
                              title={`${T.netWorth.doubleClickHint}; ${T.netWorth.keyboardEditHint}`}
                              onClick={() => setEditingCell("cash-target-currency")}
                              onDoubleClick={() => setEditingCell("cash-target-currency")}
                              onKeyDown={(event) => {
                                if (["Enter", " ", "F2"].includes(event.key)) {
                                  event.preventDefault();
                                  setEditingCell("cash-target-currency");
                                }
                              }}
                              style={{ color: C.muted, cursor: "pointer" }}
                            >
                              {account.cashTarget.currency}
                            </span>
                          )}
                        </span>
                        <span
                          data-testid="cash-target-gap"
                          role="status"
                          style={{ color: cashTargetDelta === null ? C.danger : C.accent2 }}
                        >
                          {cashTargetDelta === null
                            ? T.netWorth.rebalance.cashTargetUnavailable
                            : Math.abs(cashTargetDelta) < 0.005
                              ? T.netWorth.rebalance.cashAtTarget
                              : `${cashTargetDelta > 0 ? T.netWorth.rebalance.cashToAdd : T.netWorth.rebalance.cashAboveTarget}: ${new Intl.NumberFormat(
                                  getActiveLocale(),
                                  {
                                    style: "currency",
                                    currency: base,
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  }
                                ).format(Math.abs(cashTargetDelta))}`}
                        </span>
                      </>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {!compactCashView && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                marginTop: 4,
                flexWrap: "wrap",
              }}
            >
              {effectiveEditing && (
                <button
                  type="button"
                  onClick={() => addAssetClass(snapIdx, accountIdx, "")}
                  style={{
                    padding: "2px 8px",
                    minHeight: 24,
                    background: "transparent",
                    border: `1px dashed ${C.border}`,
                    borderRadius: 6,
                    color: C.textDim,
                    cursor: "pointer",
                    fontSize: 11,
                    ...mono,
                  }}
                >
                  {T.netWorth.holdings.addAssetClass}
                </button>
              )}
              {classData.length > 0 &&
                (targetMode === "cash" ? (
                  <span
                    style={{
                      fontSize: 11,
                      color: holdingTargetsValid ? C.accent3 : C.accent2,
                      ...mono,
                    }}
                  >
                    {T.netWorth.rebalance.totalTarget.replace(
                      "{amount}",
                      fmt(
                        cashTargetEnabled
                          ? reservePlan.ok
                            ? reservePlan.totalTarget
                            : null
                          : targetSum,
                        base
                      )
                    )}
                  </span>
                ) : (
                  <span
                    style={{
                      fontSize: 11,
                      color: percentageTargets.valid && holdingTargetsValid ? C.accent3 : C.accent2,
                      ...mono,
                    }}
                  >
                    {(percentageTargets.valid
                      ? holdingTargetsValid
                        ? T.netWorth.rebalance.targetsValid
                        : T.netWorth.rebalance.targetsIncomplete
                      : T.netWorth.rebalance.targetsInvalid
                    ).replace("{sum}", formatTargetSum(percentageTargets.sum))}
                  </span>
                ))}
              {classData.length > 0 && !rebalanceAvailable && (
                <span
                  role="alert"
                  style={{
                    fontSize: 11,
                    color: holdingTargetsValid ? C.danger : C.accent2,
                    ...mono,
                  }}
                >
                  {!holdingTargetsValid
                    ? T.netWorth.rebalance.holdingTargetsUnavailable
                    : cashTargetEnabled
                      ? T.netWorth.rebalance[
                          reservePlan.reason === "targets"
                            ? "cashTargetInvalidInvestments"
                            : reservePlan.reason === "allocation"
                              ? "cashTargetAllocationUnavailable"
                              : reservePlan.reason === "arithmetic" ||
                                  rebalanceArithmeticUnavailable
                                ? "arithmeticUnavailable"
                                : "cashTargetUnavailable"
                        ]
                      : rebalanceArithmeticUnavailable
                        ? T.netWorth.rebalance.arithmeticUnavailable
                        : T.netWorth.rebalance.unavailable}
                </span>
              )}
              {!privacy &&
                holdingTargetsValid &&
                targetModeConversion.reason === "zero_parent_target" && (
                  <span
                    role="status"
                    data-testid="target-mode-notice"
                    style={{ fontSize: 11, color: C.textDim, ...mono }}
                  >
                    {T.netWorth.rebalance.targetModeZeroParent}
                  </span>
                )}
              {cashTargetEnabled && rebalanceAvailable && rebalanceMode === "full" && !privacy && (
                <span
                  data-testid="cash-target-net-transfer"
                  style={{ fontSize: 11, color: C.textDim, ...mono }}
                >
                  {T.netWorth.rebalance.afterTrades}:{" "}
                  {Math.abs(reservePlan.netTransfer) < 0.005
                    ? T.netWorth.rebalance.noNetTransfer
                    : `${reservePlan.netTransfer > 0 ? T.netWorth.rebalance.transferIn : T.netWorth.rebalance.transferOut} ${fmt(Math.abs(reservePlan.netTransfer), base)}`}
                </span>
              )}
            </div>
          )}
        </div>
      </td>
    </tr>
  );
}

const COLOR_TOKENS = ["accent", "accent2", "accent3", "pine", "iris", "muted"];

export function classNameColor(name) {
  const key = String(name || "")
    .trim()
    .toLowerCase();
  if (!key) return C.muted;
  let h = 5381;
  for (let i = 0; i < key.length; i++) {
    h = ((h << 5) + h + key.charCodeAt(i)) | 0;
  }
  return C[COLOR_TOKENS[Math.abs(h) % COLOR_TOKENS.length]];
}

function DriftBadge({ drift, threshold, targetMode, base, privacy }) {
  const fmt = (v, cur) => (privacy ? "\u2022\u2022\u2022" : fmtCur(v, cur));
  if (targetMode === "cash") {
    if (Math.abs(drift) < 1) return null;
    const color = drift > 0 ? C.accent3 : C.accent2;
    return (
      <span style={{ fontSize: 11, ...mono }}>
        <span style={{ color: C.textDim }}>{T.netWorth.rebalance.drift}: </span>
        <span style={{ color }}>
          {drift > 0 ? "+" : ""}
          {fmt(drift, base)}
        </span>
      </span>
    );
  }
  if (Math.abs(drift) < 0.5) return null;
  const color = Math.abs(drift) > (threshold ?? 5) ? C.danger : drift > 0 ? C.accent3 : C.accent2;
  return (
    <span style={{ fontSize: 11, ...mono }}>
      <span style={{ color: C.textDim }}>{T.netWorth.rebalance.drift}: </span>
      <span style={{ color }}>
        {drift > 0 ? "+" : ""}
        {formatPercent(drift, { valueIsPercent: true })}
      </span>
    </span>
  );
}
