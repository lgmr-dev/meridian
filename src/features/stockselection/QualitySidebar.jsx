import { useState, useRef } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import { QUALITY_INFO } from "../../constants";
import Section from "../../components/ui/Section";
import InfoTip from "../../components/ui/InfoTip";
import { useReportFieldValidity } from "../../components/ui/FormValidity";
import useTickerValidation from "./useTickerValidation";

function getSourceGroups() {
  return [
    {
      key: "indices",
      label: T.stockSelection.qualitySidebar.indices,
      sources: [
        { key: "sp500", label: "S&P 500" },
        { key: "nasdaq100", label: "NASDAQ 100" },
      ],
    },
    {
      key: "fii-managers",
      label: T.stockSelection.curatedFiiSubsets,
      sources: [
        { key: "fii:Patria", label: "Patria" },
        { key: "fii:Kinea", label: "Kinea" },
        { key: "fii:Vinci", label: "Vinci" },
        { key: "fii:XP", label: "XP" },
      ],
    },
  ];
}

export default function QualitySidebar({
  cfg,
  addTicker,
  removeTicker,
  selectedSources,
  toggleSource,
  loading,
  error,
  status,
  onCancel,
  dataSource,
  smaPeriods,
  setSmaPeriods,
  defaultSmaPeriods,
}) {
  const tx = T.stockSelection.qualitySidebar;
  const sourceGroups = getSourceGroups();
  const [input, setInput] = useState("");
  const { validateTicker, validating, validationResult, isValidated, cancel } =
    useTickerValidation(dataSource);
  const [smaEditing, setSmaEditing] = useState(false);
  const [smaDraft, setSmaDraft] = useState("");
  const smaInputRef = useRef(null);
  const cancelSmaEditRef = useRef(false);
  const parsedSmaDraft = Number(smaDraft);
  const smaDraftValid =
    !smaEditing ||
    (/^\d+$/.test(smaDraft) &&
      Number.isInteger(parsedSmaDraft) &&
      parsedSmaDraft >= 2 &&
      parsedSmaDraft <= 20);
  useReportFieldValidity(smaDraftValid);

  const beginSmaEdit = () => {
    if (loading) return;
    cancelSmaEditRef.current = false;
    setSmaDraft(String(smaPeriods ?? defaultSmaPeriods));
    setSmaEditing(true);
    setTimeout(() => smaInputRef.current?.select(), 0);
  };

  const commitSmaEdit = () => {
    if (!smaEditing) return;
    if (cancelSmaEditRef.current) {
      cancelSmaEditRef.current = false;
      setSmaEditing(false);
      return;
    }
    if (!smaDraftValid) return;
    setSmaPeriods(parsedSmaDraft);
    setSmaEditing(false);
  };

  const sources = Array.isArray(selectedSources) ? selectedSources : [];
  const handleInputChange = (e) => {
    const val = e.target.value.toUpperCase();
    setInput(val);
    validateTicker(val);
  };

  const handleAdd = () => {
    if (!isValidated(input)) return;
    addTicker(input.trim());
    setInput("");
    cancel();
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") handleAdd();
  };

  const pillBtn = (isActive) => ({
    padding: "5px 12px",
    background: isActive ? C.accent + "22" : C.inputBg,
    border: `1px solid ${isActive ? C.accent + "66" : C.border}`,
    borderRadius: 12,
    color: isActive ? C.accent : C.text,
    cursor: loading ? "not-allowed" : "pointer",
    fontSize: 12,
    fontWeight: 510,
    letterSpacing: "normal",
    opacity: loading ? 0.6 : 1,
    ...sans,
  });

  return (
    <div style={{ padding: 16, flex: 1, overflowY: "auto", overscrollBehavior: "contain" }}>
      <Section title={tx.addTicker} info={T.stockSelection.addTickerInfo}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="text"
            aria-label={tx.tickerSymbol}
            value={input}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            placeholder={tx.tickerPlaceholder}
            style={{
              flex: 1,
              minWidth: 0,
              padding: "6px 10px",
              background: C.inputBg,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.text,
              fontSize: 14,
              ...mono,
              outline: "none",
            }}
          />
          <button
            type="button"
            className="stock-selection-icon-action"
            aria-label={tx.addValidatedTicker}
            onClick={handleAdd}
            disabled={loading || !isValidated(input)}
            style={{
              padding: "6px 12px",
              background: C.accent,
              border: "none",
              borderRadius: 6,
              color: C.bg,
              cursor: loading ? "not-allowed" : "pointer",
              fontSize: 13,
              fontWeight: 590,
              ...sans,
              opacity: loading || !isValidated(input) ? 0.4 : 1,
            }}
          >
            +
          </button>
        </div>
        {input.trim() && (
          <div role="status" aria-live="polite" style={{ fontSize: 13, marginTop: 4, ...mono }}>
            {validating && <span style={{ color: C.textDim }}>{tx.validating}</span>}
            {!validating && validationResult?.valid && (
              <span style={{ color: C.success }}>
                {"\u2713"} {validationResult.name || input}
              </span>
            )}
            {!validating && validationResult && !validationResult.valid && (
              <span style={{ color: C.danger }}>
                {"\u2717"}{" "}
                {validationResult.error === "unavailable"
                  ? tx.validationUnavailable
                  : tx.invalidTicker}
              </span>
            )}
          </div>
        )}
      </Section>

      <Section title={tx.settings}>
        <div style={{ marginBottom: 4 }}>
          <div
            style={{
              fontSize: 12,
              color: C.textDim,
              marginBottom: 4,
              letterSpacing: "normal",
              fontWeight: 510,
            }}
          >
            {tx.smaPeriods} <InfoTip text={tx.smaInfo} />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              ref={smaInputRef}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              aria-label={tx.smaAria}
              value={smaEditing ? smaDraft : (smaPeriods ?? defaultSmaPeriods)}
              readOnly={!smaEditing}
              onChange={(e) => {
                setSmaDraft(e.target.value.replace(/[^0-9]/g, ""));
              }}
              onDoubleClick={beginSmaEdit}
              onBlur={commitSmaEdit}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.target.blur();
                } else if (e.key === "Escape") {
                  cancelSmaEditRef.current = true;
                  setSmaEditing(false);
                  e.target.blur();
                }
              }}
              disabled={loading}
              aria-invalid={!smaDraftValid}
              aria-describedby={!smaDraftValid ? "stock-selection-sma-error" : undefined}
              style={{
                width: 44,
                padding: "5px 8px",
                background: smaEditing ? C.inputBg : C.panel,
                border: `1px solid ${smaEditing ? C.accent + "66" : C.border}`,
                borderRadius: 6,
                color: smaEditing ? C.text : C.textDim,
                fontSize: 13,
                ...mono,
                outline: "none",
                cursor: smaEditing ? "text" : "default",
                textAlign: "center",
                MozAppearance: "textfield",
              }}
            />
            {!smaEditing && (
              <button
                type="button"
                className="stock-selection-icon-action"
                aria-label={tx.editSmaAria}
                onClick={beginSmaEdit}
                disabled={loading}
                aria-disabled={loading}
                style={{
                  background: "none",
                  border: "none",
                  cursor: loading ? "not-allowed" : "pointer",
                  padding: "5px 6px",
                  fontSize: 14,
                  color: C.textDim,
                  lineHeight: 1,
                  opacity: loading ? 0.4 : 1,
                }}
                title={tx.editSmaTitle}
              >
                {"\u270E"}
              </button>
            )}
            <span style={{ fontSize: 12, color: C.textDim, ...mono }}>
              {smaPeriods == null ? tx.periodsDefault : tx.periods}
            </span>
          </div>
          {!smaDraftValid && (
            <div
              id="stock-selection-sma-error"
              role="alert"
              style={{ color: C.danger, fontSize: 12, marginTop: 4 }}
            >
              {tx.smaRange}
            </div>
          )}
        </div>
      </Section>

      <Section title={tx.sources} info={QUALITY_INFO.bulkImport}>
        {sourceGroups.map((group) => (
          <div key={group.key} style={{ marginBottom: 8 }}>
            <div
              style={{
                fontSize: 12,
                color: C.textDim,
                marginBottom: 4,
                letterSpacing: "normal",
                fontWeight: 510,
              }}
            >
              {group.label}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {group.sources.map((src) => {
                const isActive = sources.includes(src.key);
                return (
                  <button
                    type="button"
                    aria-pressed={isActive}
                    key={src.key}
                    onClick={() => !loading && toggleSource(src.key)}
                    disabled={loading}
                    style={pillBtn(isActive)}
                  >
                    {isActive ? "\u2713 " : ""}
                    {src.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}

        {sources.length > 0 && (
          <div style={{ marginTop: 4, fontSize: 12, color: C.textDim, ...mono }}>
            {(sources.length === 1 ? tx.sourceSelected : tx.sourcesSelected).replace(
              "{count}",
              sources.length
            )}
            {cfg.watchlist.length > 0 && tx.plusWatchlist.replace("{count}", cfg.watchlist.length)}
          </div>
        )}

        {status && (
          <div
            style={{
              marginTop: 8,
              fontSize: 13,
              color: C.accent,
              ...mono,
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            <span
              className="stock-selection-pulse"
              aria-hidden="true"
              style={{
                display: "inline-block",
                flex: 1,
              }}
            >
              {status}
            </span>
            {onCancel && loading && (
              <button
                type="button"
                onClick={onCancel}
                style={{
                  padding: "3px 8px",
                  background: "none",
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  color: C.textDim,
                  cursor: "pointer",
                  fontSize: 11,
                  fontWeight: 510,
                  letterSpacing: "normal",
                  ...sans,
                  flexShrink: 0,
                }}
              >
                {tx.cancel}
              </button>
            )}
          </div>
        )}
        {!status && error && (
          <div style={{ marginTop: 8, fontSize: 13, color: C.danger, ...mono, lineHeight: 1.4 }}>
            {"\u26A0"} {error}
          </div>
        )}
      </Section>

      <Section title={tx.watchlist.replace("{count}", cfg.starred.length)}>
        {cfg.starred.length === 0 && (
          <div style={{ fontSize: 13, color: C.textDim, ...mono, padding: "8px 0" }}>
            {tx.emptyWatchlist}
          </div>
        )}
        {cfg.watchlist.map((item) => {
          const ticker = typeof item === "string" ? item : item.ticker;
          if (!cfg.starred.includes(ticker)) return null;
          return (
            <div
              key={ticker}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "5px 0",
                borderBottom: `1px solid ${C.border}22`,
              }}
            >
              <span style={{ fontSize: 15, lineHeight: 1, color: C.accent2 }}>{"\u2605"}</span>
              <span style={{ flex: 1, fontSize: 14, color: C.text, ...mono }}>{ticker}</span>
              <button
                type="button"
                className="stock-selection-icon-action"
                aria-label={tx.removeFromWatchlist.replace("{ticker}", ticker)}
                onClick={() => removeTicker(ticker)}
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  fontSize: 13,
                  color: C.textDim,
                  padding: "0 4px",
                  lineHeight: 1,
                }}
                title={tx.remove}
              >
                {"\u2715"}
              </button>
            </div>
          );
        })}
      </Section>
    </div>
  );
}
