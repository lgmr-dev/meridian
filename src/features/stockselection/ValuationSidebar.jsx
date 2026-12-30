import { useEffect, useState } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import { VALUATION_INFO } from "../../constants";
import NumInput from "../../components/ui/NumInput";
import Section from "../../components/ui/Section";
import InfoTip from "../../components/ui/InfoTip";
import { useReportFieldValidity } from "../../components/ui/FormValidity";
import useTickerValidation from "./useTickerValidation";

export default function ValuationSidebar({
  cfg,
  upd,
  setValuationThresholds,
  addTicker,
  removeTicker,
  toggleStar,
  setModel,
  dataSource,
}) {
  const tx = T.stockSelection.valuationSidebar;
  const [tab, setTab] = useState("watchlist");
  const [input, setInput] = useState("");
  const [thresholdDrafts, setThresholdDrafts] = useState(() => ({
    undervaluedBelow: { valid: true, value: cfg.valuationSettings.undervaluedBelow },
    overvaluedAbove: { valid: true, value: cfg.valuationSettings.overvaluedAbove },
  }));
  const { validateTicker, validating, validationResult, isValidated, cancel } =
    useTickerValidation(dataSource);
  useEffect(() => {
    setThresholdDrafts({
      undervaluedBelow: { valid: true, value: cfg.valuationSettings.undervaluedBelow },
      overvaluedAbove: { valid: true, value: cfg.valuationSettings.overvaluedAbove },
    });
  }, [cfg.valuationSettings.overvaluedAbove, cfg.valuationSettings.undervaluedBelow, tab]);
  const thresholdsIndividuallyValid = Object.values(thresholdDrafts).every((draft) => draft.valid);
  const thresholdsOrdered =
    !thresholdsIndividuallyValid ||
    thresholdDrafts.undervaluedBelow.value < thresholdDrafts.overvaluedAbove.value;
  useReportFieldValidity(thresholdsOrdered);

  const updateThresholdDraft = (field, draft) => {
    const next = {
      ...thresholdDrafts,
      [field]: { valid: draft.valid, value: draft.parsed },
    };
    setThresholdDrafts(next);
    if (
      Object.values(next).every((candidate) => candidate.valid) &&
      next.undervaluedBelow.value < next.overvaluedAbove.value
    ) {
      setValuationThresholds(next.undervaluedBelow.value, next.overvaluedAbove.value);
    }
  };

  const tabs = [
    [tx.watchlistTab, "watchlist"],
    [tx.settingsTab, "settings"],
  ];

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

  const modelSelectStyle = {
    minHeight: 24,
    padding: "2px 4px",
    background: C.inputBg,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.text,
    fontSize: 12,
    ...mono,
    outline: "none",
    cursor: "pointer",
  };

  return (
    <>
      <div style={{ display: "flex", flexWrap: "wrap", borderBottom: `1px solid ${C.border}` }}>
        {tabs.map(([label, key]) => (
          <button
            type="button"
            aria-pressed={tab === key}
            key={key}
            onClick={() => setTab(key)}
            style={{
              flex: 1,
              padding: "9px 4px",
              outlineOffset: -2,
              background: tab === key ? C.bg : "none",
              border: "none",
              borderBottom: `2px solid ${tab === key ? C.accent : "transparent"}`,
              color: tab === key ? C.accent : C.textDim,
              cursor: "pointer",
              fontSize: 12,
              letterSpacing: "normal",
              ...sans,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div style={{ padding: 16, flex: 1, overflowY: "auto", overscrollBehavior: "contain" }}>
        {tab === "watchlist" && (
          <>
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
                  disabled={!isValidated(input)}
                  style={{
                    padding: "6px 12px",
                    background: C.accent,
                    border: "none",
                    borderRadius: 6,
                    color: C.bg,
                    cursor: "pointer",
                    fontSize: 13,
                    fontWeight: 590,
                    ...sans,
                    opacity: isValidated(input) ? 1 : 0.4,
                  }}
                >
                  +
                </button>
              </div>
              {input.trim() && (
                <div
                  role="status"
                  aria-live="polite"
                  style={{ fontSize: 13, marginTop: 4, ...mono }}
                >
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

            <Section title={tx.tickers.replace("{count}", cfg.watchlist.length)}>
              {cfg.watchlist.length === 0 && (
                <div style={{ fontSize: 13, color: C.textDim, ...mono, padding: "8px 0" }}>
                  {tx.noTickers}
                </div>
              )}
              {cfg.watchlist.map((item) => {
                const ticker = item.ticker;
                const model = item.model;
                const isStarred = cfg.starred.includes(ticker);
                return (
                  <div
                    key={ticker}
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 8,
                      padding: "5px 0",
                      borderBottom: `1px solid ${C.border}22`,
                    }}
                  >
                    <button
                      type="button"
                      className="stock-selection-icon-action"
                      aria-label={(isStarred ? tx.removeFromWatchlist : tx.addToWatchlist).replace(
                        "{ticker}",
                        ticker
                      )}
                      aria-pressed={isStarred}
                      onClick={() => toggleStar(ticker)}
                      style={{
                        background: "none",
                        border: "none",
                        cursor: "pointer",
                        fontSize: 15,
                        padding: 0,
                        lineHeight: 1,
                        color: isStarred ? C.accent2 : C.textDim,
                      }}
                      title={isStarred ? tx.removeFromWatchlistTitle : tx.addToWatchlistTitle}
                    >
                      {isStarred ? "\u2605" : "\u2606"}
                    </button>
                    <span style={{ flex: 1, fontSize: 14, color: C.text, ...mono }}>{ticker}</span>
                    <span
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        marginLeft: "auto",
                      }}
                    >
                      <select
                        aria-label={tx.valuationModelFor.replace("{ticker}", ticker)}
                        value={model}
                        onChange={(e) => setModel(ticker, e.target.value)}
                        style={modelSelectStyle}
                        title={tx.valuationModel}
                      >
                        <option value="auto">{tx.automatic}</option>
                        <option value="fcfe">FCFE</option>
                        <option value="ddm">DDM</option>
                        <option value="excess_return">{tx.excessReturn}</option>
                      </select>
                      <InfoTip text={VALUATION_INFO.modelOverride} />
                      <button
                        type="button"
                        className="stock-selection-icon-action"
                        aria-label={tx.removeTicker.replace("{ticker}", ticker)}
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
                    </span>
                  </div>
                );
              })}
            </Section>
          </>
        )}

        {tab === "settings" && (
          <>
            <Section title={tx.valuationParameters}>
              <NumInput
                label={tx.perpetualGrowthRate}
                info={VALUATION_INFO.perpetualGrowth}
                value={cfg.valuationSettings.perpetualGrowth}
                onChange={(v) => upd("valuationSettings.perpetualGrowth", v)}
                suffix="%"
                min={-5}
                max={10}
                step={0.1}
              />
              <NumInput
                label={tx.projectionYears}
                info={VALUATION_INFO.projectionYears}
                value={cfg.valuationSettings.projectionYears}
                onChange={(v) => upd("valuationSettings.projectionYears", v)}
                suffix={tx.yearsSuffix}
                min={1}
                max={50}
                step={1}
              />
              <NumInput
                label={tx.brGrowthRate}
                info={VALUATION_INFO.brGrowthRate}
                value={cfg.valuationSettings.brGrowthRate}
                onChange={(v) => upd("valuationSettings.brGrowthRate", v)}
                suffix="%"
                min={-5}
                max={20}
                step={0.1}
              />
            </Section>
            <Section title={tx.signalThresholds}>
              <NumInput
                label={tx.undervaluedBelow}
                info={VALUATION_INFO.undervaluedBelow}
                value={cfg.valuationSettings.undervaluedBelow}
                onDraftChange={(draft) => updateThresholdDraft("undervaluedBelow", draft)}
                min={0}
                max={2}
                step={0.01}
                exclusiveMin
                exclusiveMax
              />
              <NumInput
                label={tx.overvaluedAbove}
                info={VALUATION_INFO.overvaluedAbove}
                value={cfg.valuationSettings.overvaluedAbove}
                onDraftChange={(draft) => updateThresholdDraft("overvaluedAbove", draft)}
                min={0}
                max={2}
                step={0.01}
                exclusiveMin
                exclusiveMax
              />
              {!thresholdsOrdered && (
                <div role="alert" style={{ color: C.danger, fontSize: 12, ...mono }}>
                  {tx.thresholdOrder}
                </div>
              )}
            </Section>
          </>
        )}
      </div>
    </>
  );
}
