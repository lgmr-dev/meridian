import { useState, useRef, useCallback, useEffect } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import Section from "../../components/ui/Section";
import { PREVIEW_BUDGET_KEY } from "./datasetIdentity";

export default function BudgetSidebar({ config, children }) {
  const {
    cfg,
    exportJSON,
    importJSON,
    upd,
    addAvailableTag,
    removeAvailableTag,
    reloadSavedConfigs,
  } = config;
  const fileInputRef = useRef(null);
  const importMsgTimerRef = useRef(null);
  const jsonOperationGenerationRef = useRef(0);
  const activeJsonReaderRef = useRef(null);
  const activeJsonReloadRef = useRef(null);
  const [importMsg, setImportMsg] = useState(null);
  const [newTag, setNewTag] = useState("");
  const [baseCurrencyDraft, setBaseCurrencyDraft] = useState(cfg.baseCurrency || "EUR");
  const cancelCurrencyBlurRef = useRef(false);

  useEffect(() => setBaseCurrencyDraft(cfg.baseCurrency || "EUR"), [cfg.baseCurrency]);
  useEffect(() => {
    return () => {
      jsonOperationGenerationRef.current += 1;
      activeJsonReaderRef.current?.abort?.();
      activeJsonReloadRef.current?.abort();
      if (importMsgTimerRef.current) clearTimeout(importMsgTimerRef.current);
    };
  }, []);

  const showImportMsg = useCallback((text, role = "status") => {
    if (importMsgTimerRef.current) clearTimeout(importMsgTimerRef.current);
    setImportMsg({ text, role });
    importMsgTimerRef.current = setTimeout(() => {
      setImportMsg(null);
      importMsgTimerRef.current = null;
    }, 3000);
  }, []);

  const beginJsonOperation = useCallback(() => {
    const generation = ++jsonOperationGenerationRef.current;
    activeJsonReaderRef.current?.abort?.();
    activeJsonReaderRef.current = null;
    activeJsonReloadRef.current?.abort();
    activeJsonReloadRef.current = null;
    return generation;
  }, []);

  const handleImport = useCallback(
    (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const generation = beginJsonOperation();
      const reader = new FileReader();
      activeJsonReaderRef.current = reader;
      reader.onload = (ev) => {
        if (generation !== jsonOperationGenerationRef.current) return;
        activeJsonReaderRef.current = null;
        const ok = importJSON(ev.target.result, { mergeDirty: true });
        if (generation !== jsonOperationGenerationRef.current) return;
        showImportMsg(ok ? T.budget.importSuccess : T.budget.importError, ok ? "status" : "alert");
      };
      reader.onerror = () => {
        if (generation !== jsonOperationGenerationRef.current) return;
        activeJsonReaderRef.current = null;
        showImportMsg(T.budget.importError, "alert");
      };
      reader.readAsText(file);
      e.target.value = "";
    },
    [beginJsonOperation, importJSON, showImportMsg]
  );

  const handleReload = useCallback(async () => {
    const generation = beginJsonOperation();
    const controller = new AbortController();
    activeJsonReloadRef.current = controller;
    try {
      const configs = await reloadSavedConfigs({
        signal: controller.signal,
        key: PREVIEW_BUDGET_KEY,
      });
      if (generation !== jsonOperationGenerationRef.current) return;
      const data = configs?.[PREVIEW_BUDGET_KEY];
      if (data) {
        const ok = importJSON(JSON.stringify(data), { mergeDirty: true });
        if (generation !== jsonOperationGenerationRef.current) return;
        showImportMsg(ok ? T.budget.importSuccess : T.budget.importError, ok ? "status" : "alert");
      } else {
        showImportMsg(T.budget.importError, "alert");
      }
    } catch (error) {
      if (generation !== jsonOperationGenerationRef.current || error?.name === "AbortError") return;
      showImportMsg(T.budget.importError, "alert");
    } finally {
      if (generation === jsonOperationGenerationRef.current) {
        activeJsonReloadRef.current = null;
      }
    }
  }, [beginJsonOperation, importJSON, reloadSavedConfigs, showImportMsg]);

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
          ...sans,
        }}
      >
        {T.budget.sidebarTitle}
      </div>

      <div style={{ flex: 1, overflow: "auto", overscrollBehavior: "contain" }}>
        <div style={{ padding: "8px 12px" }}>
          {children}
          <Section title={T.budget.supportedBanks}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {["N26", "DKB", "American Express", "C6 Bank"].map((bank) => (
                <span
                  key={bank}
                  style={{
                    padding: "3px 10px",
                    fontSize: 12,
                    ...mono,
                    background: C.iris + "15",
                    border: `1px solid ${C.iris}30`,
                    borderRadius: 9999,
                    color: C.iris,
                    cursor: "default",
                    userSelect: "none",
                  }}
                >
                  {bank}
                </span>
              ))}
            </div>
          </Section>

          <Section title={T.budget.decimalPlaces} info={T.budget.decimalPlacesInfo}>
            <div style={{ display: "flex", gap: 0 }}>
              {[0, 1, 2].map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={(cfg.decimals ?? 0) === d}
                  onClick={() => upd("decimals", d)}
                  style={{
                    flex: 1,
                    padding: "5px 0",
                    background: (cfg.decimals ?? 0) === d ? C.accent + "22" : "transparent",
                    border: `1px solid ${(cfg.decimals ?? 0) === d ? C.accent + "44" : C.border}`,
                    borderRadius: d === 0 ? "3px 0 0 3px" : d === 2 ? "0 3px 3px 0" : 0,
                    color: (cfg.decimals ?? 0) === d ? C.accent : C.textDim,
                    cursor: "pointer",
                    fontSize: 12,
                    ...sans,
                  }}
                >
                  {d}
                </button>
              ))}
            </div>
          </Section>

          <Section title={T.budget.baseCurrency} info={T.budget.baseCurrencyInfo}>
            <input
              type="text"
              inputMode="text"
              autoComplete="off"
              list="budget-currency-codes"
              aria-label={T.budget.baseCurrency}
              aria-describedby={
                config.baseCurrencyLocked ? "budget-base-currency-locked" : undefined
              }
              disabled={config.baseCurrencyLocked}
              value={baseCurrencyDraft}
              maxLength={3}
              onChange={(event) =>
                setBaseCurrencyDraft(event.target.value.toUpperCase().replace(/[^A-Z]/g, ""))
              }
              onBlur={() => {
                if (cancelCurrencyBlurRef.current) {
                  cancelCurrencyBlurRef.current = false;
                  return;
                }
                if (/^[A-Z]{3}$/.test(baseCurrencyDraft)) upd("baseCurrency", baseCurrencyDraft);
                else setBaseCurrencyDraft(cfg.baseCurrency || "EUR");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  cancelCurrencyBlurRef.current = true;
                  setBaseCurrencyDraft(cfg.baseCurrency || "EUR");
                  event.currentTarget.blur();
                }
              }}
              style={{
                width: "100%",
                minHeight: 36,
                padding: "5px 8px",
                background: C.inputBg,
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                color: config.baseCurrencyLocked ? C.muted : C.text,
                fontSize: 12,
                cursor: config.baseCurrencyLocked ? "not-allowed" : "text",
                ...mono,
              }}
            />
            <datalist id="budget-currency-codes">
              {["EUR", "USD", "BRL"].map((currency) => (
                <option key={currency} value={currency} />
              ))}
            </datalist>
            {config.baseCurrencyLocked && (
              <p
                id="budget-base-currency-locked"
                style={{ margin: "6px 0 0", color: C.textDim, fontSize: 11, lineHeight: 1.4 }}
              >
                {T.budget.baseCurrencyLocked}
              </p>
            )}
          </Section>

          <Section title={T.budget.tags.title} info={T.budget.tags.info}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
              {(cfg.availableTags || []).map((tag) => (
                <span
                  key={tag}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "2px 8px",
                    background: C.iris + "18",
                    border: `1px solid ${C.iris}33`,
                    borderRadius: 9999,
                    color: C.iris,
                    fontSize: 12,
                    ...mono,
                  }}
                >
                  {tag}
                  <button
                    type="button"
                    aria-label={(T.budget.tags.removeLabel || "Remove tag {tag}").replace(
                      "{tag}",
                      tag
                    )}
                    onClick={() => removeAvailableTag(tag)}
                    style={{
                      background: "none",
                      border: "none",
                      color: C.iris,
                      cursor: "pointer",
                      fontSize: 12,
                      padding: 0,
                      minWidth: 28,
                      minHeight: 28,
                      lineHeight: 1,
                    }}
                  >
                    {"\u2715"}
                  </button>
                </span>
              ))}
            </div>
            <input
              aria-label={T.budget.tags.addLabel || "Add tag"}
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && newTag.trim()) {
                  addAvailableTag(newTag.trim());
                  setNewTag("");
                }
              }}
              placeholder={T.budget.tags.addPlaceholder}
              style={{
                width: "100%",
                padding: "5px 8px",
                background: C.inputBg,
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                color: C.text,
                fontSize: 12,
                ...mono,
              }}
            />
          </Section>

          <Section title={T.budget.importExport}>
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
                {T.budget.exportJson}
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
                {T.budget.importJson}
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
                {"\u21BB"} {T.budget.reloadServer}
              </button>
            </div>
            {importMsg && (
              <div
                role={importMsg.role}
                aria-live={importMsg.role === "alert" ? "assertive" : "polite"}
                style={{ fontSize: 12, color: C.accent3, marginTop: 4, ...mono }}
              >
                {importMsg.text}
              </div>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}
