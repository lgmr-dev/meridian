import React, { useState, useRef, useCallback, useEffect, useId } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import Section from "../../components/ui/Section";
import InfoTip from "../../components/ui/InfoTip";
import { CurrencyInput, DisplayCurrencies } from "../../components/ui/CurrencyInput";
import { assetClassKey, assetClassMutationIdentitySet } from "./useNetWorthConfig";
import { isInvalidOptionalNumber, parseOptionalNumber } from "./parseOptionalNumber";
import { formatPlainValue } from "../../utils/localeNumber";
import { NETWORTH_MAX_JSON_BYTES } from "./limits";

const checkRowStyle = () => ({
  display: "flex",
  alignItems: "center",
  gap: 8,
  fontSize: 12,
  color: C.textDim,
  ...mono,
});

export function ThresholdInput({ value, onChange, disabled = false }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(formatPlainValue(value));
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef(null);
  const errorId = useId();

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  useEffect(() => {
    if (disabled) {
      setEditing(false);
      setInvalid(false);
    }
  }, [disabled]);

  const commit = () => {
    if (disabled) {
      setEditing(false);
      return;
    }
    const parsed = parseOptionalNumber(draft);
    if (isInvalidOptionalNumber(parsed) || parsed === null || parsed < 0 || parsed > 50) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    onChange(parsed);
    setInvalid(false);
    setEditing(false);
  };

  const startEdit = () => {
    if (disabled) return;
    setDraft(formatPlainValue(value));
    setInvalid(false);
    setEditing(true);
  };

  if (editing && !disabled) {
    return (
      <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end" }}>
        <input
          ref={inputRef}
          aria-label={T.netWorth.rebalance.threshold}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (invalid) setInvalid(false);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setInvalid(false);
              setEditing(false);
            }
          }}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          title={invalid ? T.netWorth.rebalance.thresholdRange : undefined}
          style={{
            width: 48,
            padding: "3px 6px",
            background: C.inputBg,
            border: `1px solid ${invalid ? C.danger : C.border}`,
            borderRadius: 6,
            color: C.text,
            ...mono,
            fontSize: 13,
            textAlign: "right",
          }}
        />
        {invalid && (
          <span
            id={errorId}
            role="alert"
            style={{ maxWidth: 180, marginTop: 3, fontSize: 9, color: C.danger, ...mono }}
          >
            {T.netWorth.rebalance.thresholdRange}
          </span>
        )}
      </span>
    );
  }

  return (
    <span
      role={disabled ? undefined : "button"}
      aria-label={disabled ? undefined : T.netWorth.rebalance.threshold}
      tabIndex={disabled ? undefined : 0}
      onClick={disabled ? undefined : startEdit}
      onDoubleClick={disabled ? undefined : startEdit}
      onKeyDown={(event) => {
        if (!disabled && (event.key === "Enter" || event.key === " " || event.key === "F2")) {
          event.preventDefault();
          startEdit();
        }
      }}
      title={disabled ? undefined : `${T.netWorth.doubleClickHint}; ${T.netWorth.keyboardEditHint}`}
      style={{
        display: "inline-block",
        width: 48,
        padding: "3px 6px",
        background: C.inputBg,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        color: C.muted,
        ...mono,
        fontSize: 13,
        textAlign: "right",
        cursor: "default",
      }}
    >
      {value}
    </span>
  );
}

function AssetClassChipRow({
  name,
  pool,
  config,
  replacementRevision,
  onRename,
  onMerge,
  onRemove,
  onStale,
  onConfirmationStart,
  fallbackFocusRef,
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pendingMerge, setPendingMerge] = useState(null);
  const inputRef = useRef(null);
  const renameOpenerRef = useRef(null);
  const removeOpenerRef = useRef(null);
  const confirmationCancelRef = useRef(null);
  const priorReplacementRevisionRef = useRef(replacementRevision);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const startEdit = () => {
    setDraft(name);
    setEditing(true);
  };

  const cancelEdit = useCallback(() => {
    setEditing(false);
    setDraft(name);
  }, [name]);

  const restoreConfirmationOpener = useCallback((openerRef) => {
    setTimeout(() => openerRef.current?.focus(), 0);
  }, []);

  const dismissMerge = useCallback(() => {
    setPendingMerge(null);
    cancelEdit();
    restoreConfirmationOpener(renameOpenerRef);
  }, [cancelEdit, restoreConfirmationOpener]);

  const dismissRemove = useCallback(() => {
    setConfirmRemove(false);
    restoreConfirmationOpener(removeOpenerRef);
  }, [restoreConfirmationOpener]);

  useEffect(() => {
    const dismiss = pendingMerge ? dismissMerge : confirmRemove ? dismissRemove : null;
    if (!dismiss) return undefined;
    confirmationCancelRef.current?.focus();
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismiss();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [confirmRemove, dismissMerge, dismissRemove, pendingMerge]);

  useEffect(() => {
    if (priorReplacementRevisionRef.current === replacementRevision) return;
    priorReplacementRevisionRef.current = replacementRevision;
    if (!pendingMerge && !confirmRemove) return;
    const openerRef = pendingMerge ? renameOpenerRef : removeOpenerRef;
    setPendingMerge(null);
    setConfirmRemove(false);
    setEditing(false);
    onStale?.();
    restoreConfirmationOpener(openerRef);
  }, [confirmRemove, onStale, pendingMerge, replacementRevision, restoreConfirmationOpener]);

  const commitEdit = () => {
    const cleaned = String(draft).trim().replace(/\s+/g, " ");
    if (!cleaned) {
      cancelEdit();
      return;
    }
    if (cleaned === name) {
      setEditing(false);
      return;
    }
    const cleanedKey = assetClassKey(cleaned);
    const nameKey = assetClassKey(name);
    if (cleanedKey !== nameKey) {
      const clash = (pool || []).find((c) => c !== name && assetClassKey(c) === cleanedKey);
      if (clash) {
        onConfirmationStart?.();
        setPendingMerge({
          target: clash,
          expectedIdentitySet: assetClassMutationIdentitySet(config, [name, clash]),
          replacementRevision,
        });
        return;
      }
    }
    onRename?.(name, cleaned);
    setEditing(false);
  };

  if (pendingMerge) {
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "3px 8px",
          background: C.accent2 + "22",
          border: `1px solid ${C.accent2}`,
          borderRadius: 6,
          fontSize: 12,
          color: C.accent2,
          ...mono,
        }}
      >
        {T.netWorth.assetClassesSidebar.mergeInto.replace("{target}", pendingMerge.target)}
        <button
          type="button"
          aria-label={T.netWorth.assetClassesSidebar.confirm}
          onClick={() => {
            const outcome = onMerge?.(
              name,
              pendingMerge.target,
              pendingMerge.expectedIdentitySet,
              pendingMerge.replacementRevision
            );
            if (outcome?.ok === false) {
              if (outcome.reason === "stale_confirmation") {
                setPendingMerge(null);
                setEditing(false);
                onStale?.();
                restoreConfirmationOpener(fallbackFocusRef);
                return;
              }
              setPendingMerge((current) => ({ ...current, error: outcome.reason }));
              return;
            }
            setPendingMerge(null);
            setEditing(false);
            restoreConfirmationOpener(fallbackFocusRef);
          }}
          style={chipActionStyle(C.accent3)}
          title={T.netWorth.assetClassesSidebar.confirm}
        >
          {"✓"}
        </button>
        <button
          ref={confirmationCancelRef}
          type="button"
          aria-label={T.netWorth.assetClassesSidebar.cancel}
          onClick={dismissMerge}
          style={chipActionStyle(C.textDim)}
          title={T.netWorth.assetClassesSidebar.cancel}
        >
          {"✕"}
        </button>
        {pendingMerge.error && (
          <span role="alert" style={{ color: C.danger }}>
            {T.netWorth.assetClassesSidebar.mergeTargetConflict}
          </span>
        )}
      </span>
    );
  }

  if (editing) {
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          padding: "1px 6px",
          background: C.inputBg,
          border: `1px solid ${C.accent}`,
          borderRadius: 6,
          fontSize: 12,
          ...mono,
        }}
      >
        <input
          ref={inputRef}
          aria-label={`${T.netWorth.assetClassesSidebar.rename}: ${name}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitEdit();
            if (e.key === "Escape") cancelEdit();
          }}
          onBlur={commitEdit}
          style={{
            border: "none",
            background: "transparent",
            outline: "none",
            color: C.text,
            fontSize: 12,
            ...mono,
            minWidth: 60,
            width: 120,
          }}
        />
      </span>
    );
  }

  if (confirmRemove) {
    return (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "3px 8px",
          background: C.danger + "22",
          border: `1px solid ${C.danger}`,
          borderRadius: 6,
          fontSize: 12,
          color: C.danger,
          ...mono,
        }}
      >
        {T.netWorth.assetClassesSidebar.confirmRemove}
        <button
          type="button"
          aria-label={T.netWorth.assetClassesSidebar.confirm}
          onClick={() => {
            const accepted = onRemove?.(
              name,
              confirmRemove.expectedIdentitySet,
              confirmRemove.replacementRevision
            );
            if (accepted === false) {
              setConfirmRemove(null);
              onStale?.();
              restoreConfirmationOpener(fallbackFocusRef);
              return;
            }
            setConfirmRemove(false);
            restoreConfirmationOpener(fallbackFocusRef);
          }}
          style={chipActionStyle(C.danger)}
          title={T.netWorth.assetClassesSidebar.confirm}
        >
          {"✓"}
        </button>
        <button
          ref={confirmationCancelRef}
          type="button"
          aria-label={T.netWorth.assetClassesSidebar.cancel}
          onClick={dismissRemove}
          style={chipActionStyle(C.textDim)}
          title={T.netWorth.assetClassesSidebar.cancel}
        >
          {"✕"}
        </button>
      </span>
    );
  }

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "3px 8px",
        background: C.accent3 + "22",
        border: `1px solid ${C.accent3}33`,
        borderRadius: 6,
        fontSize: 12,
        color: C.accent3,
        ...mono,
      }}
    >
      {name || (
        <span style={{ fontStyle: "italic", color: C.muted }}>
          {T.netWorth.assetClassesSidebar.unnamed}
        </span>
      )}
      <button
        ref={renameOpenerRef}
        type="button"
        aria-label={T.netWorth.assetClassesSidebar.rename}
        onClick={startEdit}
        style={chipActionStyle(C.accent3)}
        title={T.netWorth.assetClassesSidebar.rename}
      >
        {"✎"}
      </button>
      <button
        ref={removeOpenerRef}
        type="button"
        aria-label={T.netWorth.assetClassesSidebar.remove}
        onClick={() => {
          onConfirmationStart?.();
          setConfirmRemove({
            expectedIdentitySet: assetClassMutationIdentitySet(config, [name]),
            replacementRevision,
          });
        }}
        style={chipActionStyle(C.textDim)}
        title={T.netWorth.assetClassesSidebar.remove}
      >
        {"✕"}
      </button>
    </span>
  );
}

function chipActionStyle(color) {
  return {
    background: "transparent",
    border: "none",
    color,
    cursor: "pointer",
    fontSize: 11,
    padding: 0,
    minWidth: 24,
    minHeight: 24,
    lineHeight: 1,
  };
}

export function AssetClassesEditor({
  pool,
  config,
  replacementRevision,
  onAdd,
  onRename,
  onRemove,
  onMerge,
}) {
  const [newClass, setNewClass] = useState("");
  const [confirmationError, setConfirmationError] = useState(false);
  const addInputRef = useRef(null);

  const sortedPool = React.useMemo(
    () => [...(pool || [])].sort((a, b) => a.localeCompare(b)),
    [pool]
  );

  const handleAdd = () => {
    const cleaned = String(newClass).trim();
    if (!cleaned) return;
    onAdd?.(cleaned);
    setNewClass("");
  };

  return (
    <div>
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 8 }}>
        {sortedPool.length > 0 ? (
          sortedPool.map((cls) => (
            <AssetClassChipRow
              key={cls}
              name={cls}
              pool={pool}
              config={config}
              replacementRevision={replacementRevision}
              onRename={onRename}
              onMerge={onMerge}
              onRemove={onRemove}
              onStale={() => setConfirmationError(true)}
              onConfirmationStart={() => setConfirmationError(false)}
              fallbackFocusRef={addInputRef}
            />
          ))
        ) : (
          <span style={{ fontSize: 12, color: C.muted, ...mono }}>
            {T.netWorth.assetClassesSidebar.empty}
          </span>
        )}
      </div>
      {confirmationError && (
        <div role="alert" style={{ marginBottom: 8, color: C.danger, fontSize: 11, ...mono }}>
          {T.netWorth.assetClassesSidebar.changedRemotely}
        </div>
      )}
      <div style={{ display: "flex", gap: 4 }}>
        <input
          ref={addInputRef}
          aria-label={T.netWorth.assetClassesSidebar.addPlaceholder}
          value={newClass}
          onChange={(e) => setNewClass(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleAdd();
          }}
          placeholder={T.netWorth.assetClassesSidebar.addPlaceholder}
          style={{
            flex: 1,
            minWidth: 0,
            background: C.inputBg,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            color: C.text,
            fontSize: 12,
            padding: "4px 6px",
            outline: "none",
            ...mono,
          }}
        />
        <button
          onClick={handleAdd}
          style={{
            background: C.accent + "22",
            border: `1px solid ${C.accent}66`,
            borderRadius: 6,
            color: C.accent,
            fontSize: 12,
            padding: "4px 10px",
            cursor: "pointer",
            ...sans,
          }}
        >
          {T.netWorth.assetClassesSidebar.add}
        </button>
        <InfoTip
          text={T.netWorth.assetClassesSidebar.addInfo}
          label={T.netWorth.assetClassesSidebar.addPlaceholder}
        />
      </div>
    </div>
  );
}

export default function NetWorthSidebar({
  config,
  aggregateCols,
  aggregateColHandlers,
  tableLayout,
  assetClassAllocationVisible,
  setAssetClassAllocationVisible,
  privacy = false,
}) {
  const {
    cfg,
    exportJSON,
    importJSON,
    upd,
    removeAvailableTag,
    addAvailableAssetClass,
    renameAvailableAssetClass,
    removeAvailableAssetClass,
    mergeAvailableAssetClasses,
    isDirty,
    resetDraft,
    replacementRevision,
    reloadSavedConfigs,
  } = config;

  const fileInputRef = useRef(null);
  const [importMsg, setImportMsg] = useState(null);
  const [pendingReplacement, setPendingReplacement] = useState(null);
  const replacementGenerationRef = useRef(0);
  const activeFileReaderRef = useRef(null);
  const activeReloadControllerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      replacementGenerationRef.current += 1;
      try {
        activeFileReaderRef.current?.abort();
      } catch {}
      activeReloadControllerRef.current?.abort();
    };
  }, []);

  const beginReplacement = useCallback(() => {
    replacementGenerationRef.current += 1;
    const generation = replacementGenerationRef.current;
    const priorReader = activeFileReaderRef.current;
    activeFileReaderRef.current = null;
    try {
      priorReader?.abort();
    } catch {}
    activeReloadControllerRef.current?.abort();
    activeReloadControllerRef.current = null;
    setImportMsg(null);
    return generation;
  }, []);

  const showImportMessage = useCallback((message, kind = "status") => {
    if (!mountedRef.current) return;
    setImportMsg({ message, kind });
  }, []);

  const readImportFile = useCallback(
    (file) => {
      const generation = beginReplacement();
      const reader = new FileReader();
      activeFileReaderRef.current = reader;
      reader.onload = (ev) => {
        if (!mountedRef.current || replacementGenerationRef.current !== generation) return;
        activeFileReaderRef.current = null;
        const ok = importJSON(ev.target.result);
        showImportMessage(
          ok ? T.netWorth.importSuccess : T.netWorth.importError,
          ok ? "status" : "error"
        );
      };
      reader.onerror = () => {
        if (!mountedRef.current || replacementGenerationRef.current !== generation) return;
        activeFileReaderRef.current = null;
        showImportMessage(T.netWorth.importError, "error");
      };
      reader.readAsText(file);
    },
    [beginReplacement, importJSON, showImportMessage]
  );

  const performReload = useCallback(async () => {
    const generation = beginReplacement();
    const controller = new AbortController();
    activeReloadControllerRef.current = controller;
    try {
      const configs = await reloadSavedConfigs({ signal: controller.signal });
      if (!mountedRef.current || replacementGenerationRef.current !== generation) return;
      activeReloadControllerRef.current = null;
      const netWorth = configs?.["meridian:networth"];
      const ok = netWorth ? importJSON(netWorth) : false;
      showImportMessage(
        ok ? T.netWorth.importSuccess : T.netWorth.importError,
        ok ? "status" : "error"
      );
    } catch (error) {
      if (
        !mountedRef.current ||
        replacementGenerationRef.current !== generation ||
        error?.name === "AbortError"
      ) {
        return;
      }
      activeReloadControllerRef.current = null;
      showImportMessage(T.netWorth.importError, "error");
    }
  }, [beginReplacement, importJSON, reloadSavedConfigs, showImportMessage]);

  const handleImport = useCallback(
    (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      if (file.size > NETWORTH_MAX_JSON_BYTES) {
        showImportMessage(T.netWorth.importTooLarge, "error");
        return;
      }
      if (isDirty) {
        setPendingReplacement({ type: "import", file });
        return;
      }
      readImportFile(file);
    },
    [isDirty, readImportFile, showImportMessage]
  );

  const handleReload = useCallback(() => {
    if (isDirty) {
      setPendingReplacement({ type: "reload" });
      return;
    }
    performReload();
  }, [isDirty, performReload]);

  const discardDraftAndReplace = useCallback(() => {
    const pending = pendingReplacement;
    setPendingReplacement(null);
    resetDraft();
    if (pending?.type === "import" && pending.file) readImportFile(pending.file);
    if (pending?.type === "reload") performReload();
  }, [pendingReplacement, performReload, readImportFile, resetDraft]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        height: "100%",
      }}
    >
      <div
        style={{
          padding: "8px 12px",
          borderBottom: `1px solid ${C.border}`,
          fontSize: 12,
          letterSpacing: "normal",
          color: C.accent,
          minHeight: 44,
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          ...sans,
        }}
      >
        {T.netWorth.sidebarTabs.settings}
      </div>

      <div style={{ flex: 1, overflow: "auto", overscrollBehavior: "contain" }}>
        <SettingsPanel
          cfg={cfg}
          upd={upd}
          removeAvailableTag={removeAvailableTag}
          addAvailableAssetClass={addAvailableAssetClass}
          renameAvailableAssetClass={renameAvailableAssetClass}
          removeAvailableAssetClass={removeAvailableAssetClass}
          mergeAvailableAssetClasses={mergeAvailableAssetClasses}
          replacementRevision={replacementRevision ?? 0}
          exportJSON={exportJSON}
          handleImport={handleImport}
          handleReload={handleReload}
          fileInputRef={fileInputRef}
          importMsg={importMsg}
          pendingReplacement={pendingReplacement}
          discardDraftAndReplace={discardDraftAndReplace}
          cancelReplacement={() => setPendingReplacement(null)}
          aggregateCols={aggregateCols}
          aggregateColHandlers={aggregateColHandlers}
          tableLayout={tableLayout}
          assetClassAllocationVisible={assetClassAllocationVisible}
          setAssetClassAllocationVisible={setAssetClassAllocationVisible}
          privacy={privacy}
        />
      </div>
    </div>
  );
}

function SettingsPanel({
  cfg,
  upd,
  removeAvailableTag,
  addAvailableAssetClass,
  renameAvailableAssetClass,
  removeAvailableAssetClass,
  mergeAvailableAssetClasses,
  replacementRevision,
  exportJSON,
  handleImport,
  handleReload,
  fileInputRef,
  importMsg,
  pendingReplacement,
  discardDraftAndReplace,
  cancelReplacement,
  aggregateCols,
  aggregateColHandlers,
  tableLayout,
  assetClassAllocationVisible,
  setAssetClassAllocationVisible,
  privacy,
}) {
  const [newTag, setNewTag] = useState("");

  const availableTags = cfg.availableTags || [];
  const costBasisLabel = T.netWorth.aggregateColumns.costBasis;
  const valueLabel = T.netWorth.aggregateColumns.value;
  const plLabel = T.netWorth.aggregateColumns.pl;
  const pctLabel = T.netWorth.showColumns.pctOfTotal;
  const assetClassLabel = T.netWorth.showColumns.assetClass;
  const tagsLabel = T.netWorth.showColumns.tags;
  const showColumnItems = React.useMemo(
    () => [
      {
        id: "agg:costBasis",
        legacyKey: "showCostBasis",
        label: costBasisLabel,
        info: T.netWorth.aggregateColumns.costBasisInfo,
        legacySetter: aggregateColHandlers?.setShowCostBasis,
      },
      {
        id: "agg:value",
        legacyKey: "showValue",
        label: valueLabel,
        info: T.netWorth.aggregateColumns.valueInfo,
        legacySetter: aggregateColHandlers?.setShowValue,
      },
      {
        id: "agg:pl",
        legacyKey: "showPl",
        label: plLabel,
        info: T.netWorth.aggregateColumns.plInfo,
        legacySetter: aggregateColHandlers?.setShowPl,
      },
      {
        id: "pct",
        label: pctLabel,
        info: T.netWorth.showColumns.pctOfTotalInfo,
      },
      {
        id: "assetClass",
        label: assetClassLabel,
        info: T.netWorth.showColumns.assetClassInfo,
      },
      {
        id: "tags",
        label: tagsLabel,
        info: T.netWorth.showColumns.tagsInfo,
      },
    ],
    [
      aggregateColHandlers,
      costBasisLabel,
      valueLabel,
      plLabel,
      pctLabel,
      assetClassLabel,
      tagsLabel,
    ]
  );
  const columnChecked = useCallback(
    (item) => {
      if (tableLayout?.visibility) return tableLayout.visibility[item.id] !== false;
      if (item.legacyKey) return aggregateCols?.[item.legacyKey] ?? true;
      return true;
    },
    [aggregateCols, tableLayout]
  );
  const setColumnChecked = useCallback(
    (item, checked) => {
      if (tableLayout?.setVisibility) {
        tableLayout.setVisibility((prev) => ({
          ...(prev && typeof prev === "object" ? prev : {}),
          [item.id]: checked,
        }));
        return;
      }
      item.legacySetter?.(checked);
    },
    [tableLayout]
  );

  const ownerTagSet = React.useMemo(() => {
    const set = new Set();
    const scopedWeightMaps = [
      cfg.groupTagWeights,
      ...(cfg.snapshots || []).map((snapshot) => snapshot?.groupTagWeights),
    ];
    for (const weightMap of scopedWeightMaps) {
      for (const gWeights of Object.values(weightMap || {})) {
        for (const [tag, w] of Object.entries(gWeights || {})) {
          if (w < 1) set.add(tag);
        }
      }
    }
    return set;
  }, [cfg.groupTagWeights, cfg.snapshots]);

  const ownerTags = availableTags.filter((t) => ownerTagSet.has(t));
  const generalTags = availableTags.filter((t) => !ownerTagSet.has(t));

  const addTag = () => {
    const tag = newTag.trim();
    if (!tag || availableTags.includes(tag)) return;
    upd("availableTags", [...availableTags, tag]);
    setNewTag("");
  };

  const tagChip = (tag, color) => (
    <span
      key={tag}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "3px 8px",
        background: color + "22",
        border: `1px solid ${color}33`,
        borderRadius: 6,
        fontSize: 12,
        color: color,
        ...mono,
      }}
    >
      {tag}
      <button
        type="button"
        onClick={() => removeAvailableTag(tag)}
        aria-label={(T.netWorth.tags.remove || "Remove {tag}").replace("{tag}", tag)}
        style={{
          cursor: "pointer",
          fontSize: 12,
          border: 0,
          background: "transparent",
          color: "inherit",
          minWidth: 24,
          minHeight: 24,
        }}
      >
        {"\u2715"}
      </button>
    </span>
  );

  return (
    <div style={{ padding: "8px 12px" }}>
      <Section title={T.netWorth.baseCurrency} info={T.netWorth.baseCurrencyInfo}>
        <div className="networth-base-currency">
          <CurrencyInput
            value={cfg.baseCurrency || "EUR"}
            onChange={(v) => upd("baseCurrency", v)}
            ariaLabel={T.netWorth.baseCurrency}
          />
        </div>
      </Section>

      <Section title={T.netWorth.displayCurrencies} info={T.netWorth.displayCurrenciesInfo}>
        <DisplayCurrencies
          currencies={cfg.displayCurrencies || []}
          protectedCurrencies={[cfg.baseCurrency || "EUR"]}
          onChange={(v) => upd("displayCurrencies", v)}
          inputAriaLabel={T.netWorth.displayCurrencies}
          addAriaLabel={T.netWorth.addDisplayCurrency}
        />
      </Section>

      <Section title={T.netWorth.aggregateColumns.title} info={T.netWorth.aggregateColumns.info}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {showColumnItems.map((item) => (
            <div key={item.id} style={{ display: "flex", alignItems: "center" }}>
              <label className="networth-check-row" style={checkRowStyle()}>
                <input
                  type="checkbox"
                  checked={columnChecked(item)}
                  onChange={(e) => setColumnChecked(item, e.target.checked)}
                />
                {item.label}
              </label>
              <InfoTip text={item.info} label={item.label} />
            </div>
          ))}
        </div>
      </Section>

      <Section
        title={T.netWorth.assetClassAllocation.title}
        info={T.netWorth.assetClassAllocation.info}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          <label className="networth-check-row" style={checkRowStyle()}>
            <input
              type="checkbox"
              data-testid="asset-allocation-visible-toggle"
              checked={!!assetClassAllocationVisible}
              onChange={(e) => setAssetClassAllocationVisible?.(e.target.checked)}
            />
            {T.netWorth.assetClassAllocation.showCharts}
          </label>
          <InfoTip
            text={T.netWorth.assetClassAllocation.showChartsInfo}
            label={T.netWorth.assetClassAllocation.showCharts}
          />
        </div>
      </Section>

      <Section
        title={T.netWorth.assetClassesSidebar.title}
        info={T.netWorth.assetClassesSidebar.info}
      >
        <AssetClassesEditor
          pool={cfg.availableAssetClasses || []}
          config={cfg}
          replacementRevision={replacementRevision ?? 0}
          onAdd={addAvailableAssetClass}
          onRename={renameAvailableAssetClass}
          onRemove={removeAvailableAssetClass}
          onMerge={mergeAvailableAssetClasses}
        />
      </Section>

      <Section title={T.netWorth.tags.available} info={T.netWorth.tags.info}>
        {ownerTags.length > 0 && (
          <>
            <div
              style={{
                fontSize: 11,
                letterSpacing: "normal",
                color: C.textDim,
                ...mono,
                marginBottom: 4,
              }}
            >
              {T.netWorth.tagBreakdown.ownerTags}
            </div>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 8 }}>
              {ownerTags.map((tag) => tagChip(tag, C.accent))}
            </div>
          </>
        )}
        <div
          style={{
            fontSize: 11,
            letterSpacing: "normal",
            color: C.textDim,
            ...mono,
            marginBottom: 4,
          }}
        >
          {T.netWorth.tagBreakdown.generalTags}
        </div>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 8 }}>
          {generalTags.length > 0 ? (
            generalTags.map((tag) => tagChip(tag, C.iris))
          ) : (
            <span style={{ fontSize: 12, color: C.muted, ...mono }}>
              {T.netWorth.tagBreakdown.noGeneralTags}
            </span>
          )}
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          <input
            aria-label={T.netWorth.tags.newPlaceholder}
            value={newTag}
            onChange={(e) => setNewTag(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addTag();
            }}
            placeholder={T.netWorth.tags.newPlaceholder}
            style={{
              flex: 1,
              minWidth: 0,
              background: C.inputBg,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.text,
              ...mono,
              fontSize: 12,
              padding: "4px 6px",
              outline: "none",
            }}
          />
          <button
            onClick={addTag}
            style={{
              background: C.iris + "22",
              border: `1px solid ${C.iris}44`,
              borderRadius: 6,
              color: C.iris,
              cursor: "pointer",
              fontSize: 12,
              padding: "4px 8px",
              ...sans,
            }}
          >
            {T.netWorth.tags.addTag}
          </button>
          <InfoTip text={T.netWorth.tags.newInfo} label={T.netWorth.tags.newPlaceholder} />
        </div>
      </Section>

      <Section title={T.netWorth.importExport}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            onClick={exportJSON}
            style={{
              flex: 1,
              padding: "6px 0",
              background: C.accent + "22",
              border: `1px solid ${C.accent}44`,
              borderRadius: 6,
              color: C.accent,
              cursor: "pointer",
              fontSize: 12,
              ...sans,
              letterSpacing: "normal",
              minWidth: 80,
            }}
          >
            {T.netWorth.exportJson}
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            style={{
              flex: 1,
              padding: "6px 0",
              background: "transparent",
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.textDim,
              cursor: "pointer",
              fontSize: 12,
              ...sans,
              letterSpacing: "normal",
              minWidth: 80,
            }}
          >
            {T.netWorth.importJson}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            onChange={handleImport}
            style={{ display: "none" }}
          />
          <button
            onClick={handleReload}
            style={{
              width: "100%",
              padding: "6px 0",
              background: "transparent",
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.textDim,
              cursor: "pointer",
              fontSize: 12,
              ...sans,
              letterSpacing: "normal",
            }}
          >
            {"\u21BB"} {T.netWorth.reloadServer}
          </button>
        </div>
        {pendingReplacement && (
          <div
            role="alert"
            style={{
              display: "grid",
              gap: 6,
              marginTop: 8,
              padding: 8,
              border: `1px solid ${C.accent2}66`,
              borderRadius: 6,
              color: C.textDim,
              fontSize: 11,
              ...sans,
            }}
          >
            <span>{T.netWorth.replacementDirty}</span>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button type="button" onClick={exportJSON} style={replacementButtonStyle()}>
                {T.netWorth.exportJson}
              </button>
              <button
                type="button"
                onClick={discardDraftAndReplace}
                style={replacementButtonStyle()}
              >
                {T.netWorth.discardAndContinue}
              </button>
              <button type="button" onClick={cancelReplacement} style={replacementButtonStyle()}>
                {T.netWorth.keepEditing}
              </button>
            </div>
          </div>
        )}
        {importMsg && (
          <div
            role={importMsg.kind === "error" ? "alert" : "status"}
            aria-live={importMsg.kind === "error" ? "assertive" : "polite"}
            style={{
              fontSize: 12,
              color: importMsg.kind === "error" ? C.danger : C.accent3,
              marginTop: 4,
              ...mono,
            }}
          >
            {importMsg.message}
          </div>
        )}
      </Section>

      <Section
        title={T.netWorth.rebalance?.title || "REBALANCE"}
        info={T.netWorth.rebalance.thresholdInfo}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 12, color: C.textDim, ...mono, minWidth: 60 }}>
            {T.netWorth.rebalance.threshold}
          </span>
          <ThresholdInput
            value={cfg.rebalanceThreshold ?? 5}
            onChange={(v) => upd("rebalanceThreshold", v)}
            disabled={privacy}
          />
          <span style={{ fontSize: 12, color: C.muted, ...mono }}>%</span>
        </div>
        <div style={{ fontSize: 11, color: C.muted, ...mono, marginTop: 4 }}>
          {T.netWorth.rebalance.modeHelp}
        </div>
      </Section>
    </div>
  );
}

const replacementButtonStyle = () => ({
  background: "transparent",
  border: `1px solid ${C.border}`,
  borderRadius: 6,
  color: C.textDim,
  cursor: "pointer",
  padding: "4px 7px",
  ...mono,
  fontSize: 11,
});
