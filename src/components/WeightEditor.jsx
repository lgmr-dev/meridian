import { useCallback, useState, useEffect, useId, useRef } from "react";
import { C, mono, sans } from "../theme";
import { getActiveLocale, T } from "../i18n";
import { WEIGHT_SUM_TOLERANCE } from "../constants";
import { fetchTickerValidation } from "../utils/tickerValidation";
import { formatRounded, parseLocaleNumber } from "../utils/localeNumber";
import InfoTip from "./ui/InfoTip";
import Label from "./ui/Label";
import { useReportFieldValidity } from "./ui/FormValidity";
import { stepNumber } from "./ui/NumInput";

function formatWeightPercent(weight, locale) {
  const parsed = Number(weight);
  return Number.isFinite(parsed) ? formatRounded(parsed * 100, 4, locale) : "";
}

function weightValueIsInvalid(value, requirePositive) {
  const parsed = Number(value);
  return !Number.isFinite(parsed) || (requirePositive ? parsed <= 0 : parsed < 0) || parsed > 10;
}

export default function WeightEditor({
  title,
  contextLabel,
  weights,
  onChange,
  info,
  allowLeverage = false,
  allowZeroWeights = false,
  maxLeverage = 1,
  dataSource = "yfinance",
}) {
  const accessibleContext = contextLabel || title || T.common.portfolio;
  const [invalidDraftIds, setInvalidDraftIds] = useState(() => new Set());
  const reportDraftValidity = useCallback((fieldId, valid) => {
    setInvalidDraftIds((current) => {
      const currentlyInvalid = current.has(fieldId);
      if ((valid && !currentlyInvalid) || (!valid && currentlyInvalid)) return current;
      const next = new Set(current);
      if (valid) next.delete(fieldId);
      else next.add(fieldId);
      return next;
    });
  }, []);
  const numericWeights = weights.map((w) => Number(w.weight));
  const grossExposure = numericWeights.reduce(
    (sum, weight) => sum + (Number.isFinite(weight) ? Math.abs(weight) : 0),
    0
  );
  const grossPct = formatRounded(grossExposure * 100, 4);
  const hasInvalidWeight =
    invalidDraftIds.size > 0 ||
    weights.some((row, index) => {
      if (!String(row.ticker || "").trim()) return false;
      const weight = numericWeights[index];
      return (
        !Number.isFinite(weight) || (allowZeroWeights ? weight < 0 : weight <= 0) || weight > 10
      );
    });
  const leveraged = !hasInvalidWeight && allowLeverage && grossExposure > 1 + WEIGHT_SUM_TOLERANCE;
  const warn =
    hasInvalidWeight ||
    (allowLeverage
      ? grossExposure < 1 - WEIGHT_SUM_TOLERANCE ||
        grossExposure > maxLeverage + WEIGHT_SUM_TOLERANCE
      : Math.abs(grossExposure - 1) > WEIGHT_SUM_TOLERANCE);
  const warning = hasInvalidWeight
    ? allowZeroWeights
      ? T.common.weightsNonNegative
      : T.common.weightsPositive
    : allowLeverage
      ? T.common.grossExposureRange.replace("{max}", formatRounded(maxLeverage * 100, 4))
      : T.common.mustEqual100;
  const warningId = useId();

  const [validation, setValidation] = useState({});
  const validationRef = useRef(validation);
  validationRef.current = validation;
  const timersRef = useRef({});

  const update = (i, field, val) =>
    onChange(weights.map((w, idx) => (idx === i ? { ...w, [field]: val } : w)));

  const validateTicker = useCallback(
    (ticker) => {
      if (!ticker || ticker.length < 1) return;
      const key = ticker.trim().toUpperCase();

      if (validationRef.current[key]?.dataSource === dataSource) return;

      const pending = {
        ...validationRef.current,
        [key]: { status: "pending", dataSource },
      };
      validationRef.current = pending;
      setValidation(pending);

      const timerKey = `${dataSource}:${key}`;
      if (timersRef.current[timerKey]) clearTimeout(timersRef.current[timerKey]);

      timersRef.current[timerKey] = setTimeout(async () => {
        try {
          const data = await fetchTickerValidation(key, dataSource);
          setValidation((prev) => {
            if (prev[key]?.dataSource !== dataSource) return prev;
            const next = {
              ...prev,
              [key]: {
                status: "done",
                valid: data.valid,
                name: data.name,
                dataSource,
              },
            };
            validationRef.current = next;
            return next;
          });
        } catch {
          setValidation((prev) => {
            if (prev[key]?.dataSource !== dataSource) return prev;
            const next = {
              ...prev,
              [key]: { status: "done", valid: false, name: null, dataSource },
            };
            validationRef.current = next;
            return next;
          });
        }
      }, 500);
    },
    [dataSource]
  );

  const handleTickerChange = (i, val) => {
    const upper = val.toUpperCase();
    update(i, "ticker", upper);
    if (upper.length >= 1) {
      setValidation((prev) => {
        const next = { ...prev };
        delete next[upper];
        return next;
      });
    }
  };

  useEffect(() => {
    Object.values(timersRef.current).forEach((timer) => clearTimeout(timer));
    timersRef.current = {};
    validationRef.current = {};
    setValidation({});
  }, [dataSource]);

  const tickerKey = weights.map((w) => w.ticker).join(",");
  useEffect(() => {
    weights.forEach((w) => {
      if (w.ticker && w.ticker.length >= 1) validateTicker(w.ticker);
    });
  }, [tickerKey, validateTicker, weights]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      Object.values(timers).forEach((t) => clearTimeout(t));
    };
  }, []);

  const getTickerStatus = (ticker) => {
    if (!ticker) return null;
    const v = validation[ticker.trim().toUpperCase()];
    if (!v || v.dataSource !== dataSource) return null;
    if (v.status === "pending") return "pending";
    return v.valid ? "valid" : "invalid";
  };

  return (
    <div style={{ marginBottom: 16 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          marginBottom: warn ? 4 : 8,
          minWidth: 0,
        }}
      >
        {title ? <Label info={info}>{title}</Label> : <span style={{ minWidth: 0 }} />}
        <span
          role="status"
          aria-label={`${T.common.grossExposureStatus.replace("{pct}", grossPct)}${leveraged ? `, ${T.common.leveraged}` : ""}`}
          style={{
            fontSize: 11,
            ...mono,
            fontWeight: 590,
            flexShrink: 0,
            whiteSpace: "nowrap",
            color: warn ? C.danger : leveraged ? C.accent2 : C.success,
            background: warn ? C.danger + "18" : leveraged ? C.accent2 + "18" : C.success + "18",
            border: `1px solid ${warn ? C.danger : leveraged ? C.accent2 : C.success}44`,
            borderRadius: 9999,
            padding: "1px 7px",
          }}
        >
          {"\u03A3|w|"} = {grossPct}%
          {warn ? " \u26A0" : leveraged ? ` ${T.common.leveraged}` : " \u2713"}
        </span>
      </div>

      {warn && (
        <div
          id={warningId}
          role="alert"
          style={{ fontSize: 12, lineHeight: 1.35, color: C.danger, marginBottom: 8, ...sans }}
        >
          {warning}
        </div>
      )}

      <div style={{ display: "flex", gap: 4, marginBottom: 4, alignItems: "center" }}>
        <span
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            fontSize: 12,
            color: C.textDim,
            ...sans,
            fontWeight: 510,
            letterSpacing: "normal",
          }}
        >
          {T.common.ticker}
          <InfoTip text={T.common.tickerInfo} label={T.common.ticker} />
        </span>
        <span
          style={{
            width: 50,
            flexShrink: 0,
            fontSize: 12,
            color: C.textDim,
            ...sans,
            fontWeight: 510,
            letterSpacing: "normal",
            textAlign: "center",
          }}
        >
          {T.common.wt}
        </span>
        <span style={{ fontSize: 13, color: "transparent", flexShrink: 0 }}>%</span>
        <InfoTip text={T.common.weightInfo} label={T.common.wt} />
      </div>

      {weights.map((w, i) => {
        const status = getTickerStatus(w.ticker);
        const rowLabel = T.common.weightTickerInput
          .replace("{context}", accessibleContext)
          .replace("{index}", String(i + 1));
        const borderColor =
          status === "invalid" ? C.danger : status === "valid" ? C.success : C.border;
        return (
          <div key={i} style={{ marginBottom: 8 }}>
            <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center" }}>
                <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
                  <input
                    type="text"
                    placeholder="SPY"
                    aria-label={rowLabel}
                    value={w.ticker}
                    onChange={(e) => handleTickerChange(i, e.target.value)}
                    onBlur={() => handleTickerChange(i, w.ticker.trim())}
                    style={{
                      width: "100%",
                      background: C.inputBg,
                      border: `1px solid ${borderColor}`,
                      borderRadius: 6,
                      color: C.accent,
                      ...mono,
                      fontSize: 14,
                      padding: "4px 5px",
                      paddingRight: 18,
                      outline: "none",
                    }}
                  />
                  {status === "valid" && (
                    <span
                      style={{
                        position: "absolute",
                        right: 4,
                        top: "50%",
                        transform: "translateY(-50%)",
                        color: C.success,
                        fontSize: 13,
                      }}
                    >
                      {"\u2713"}
                    </span>
                  )}
                  {status === "invalid" && (
                    <span
                      style={{
                        position: "absolute",
                        right: 4,
                        top: "50%",
                        transform: "translateY(-50%)",
                        color: C.danger,
                        fontSize: 13,
                      }}
                    >
                      {"\u2715"}
                    </span>
                  )}
                  {status === "pending" && (
                    <span
                      style={{
                        position: "absolute",
                        right: 4,
                        top: "50%",
                        transform: "translateY(-50%)",
                        color: C.textDim,
                        fontSize: 12,
                      }}
                    >
                      {"\u2026"}
                    </span>
                  )}
                </div>
                <InfoTip text={T.common.weightRowInfo} label={rowLabel} />
              </div>
              <WeightPercentInput
                value={w.weight}
                onChange={(value) => update(i, "weight", value)}
                ariaLabel={T.common.assetWeight.replace("{ticker}", w.ticker || T.common.ticker)}
                requirePositive={!allowZeroWeights && Boolean(String(w.ticker || "").trim())}
                describedBy={warn ? warningId : undefined}
                onValidityChange={reportDraftValidity}
              />
              <span style={{ fontSize: 13, color: C.textDim, flexShrink: 0 }}>%</span>
              <button
                type="button"
                aria-label={T.common.removeWeightTicker
                  .replace("{context}", accessibleContext)
                  .replace(
                    "{ticker}",
                    String(w.ticker || "").trim() || `${T.common.ticker} ${i + 1}`
                  )}
                onClick={() => onChange(weights.filter((_, idx) => idx !== i))}
                style={{
                  background: "none",
                  border: "none",
                  color: C.muted,
                  cursor: "pointer",
                  fontSize: 13,
                  padding: "0 2px",
                  width: 24,
                  minHeight: 24,
                }}
              >
                {"\u2715"}
              </button>
            </div>
            {status === "invalid" && w.ticker && (
              <div style={{ fontSize: 12, color: C.danger, marginTop: 2, marginLeft: 2, ...mono }}>
                {T.common.tickerNotFound.replace("{ticker}", w.ticker)}
              </div>
            )}
            {status === "valid" && validation[w.ticker.trim().toUpperCase()]?.name && (
              <div style={{ fontSize: 12, color: C.textDim, marginTop: 2, marginLeft: 2, ...mono }}>
                {validation[w.ticker.trim().toUpperCase()].name}
              </div>
            )}
          </div>
        );
      })}

      <button
        type="button"
        onClick={() => onChange([...weights, { ticker: "", weight: 0 }])}
        style={{
          background: "none",
          border: `1px dashed ${C.muted}`,
          borderRadius: 6,
          color: C.textDim,
          cursor: "pointer",
          fontSize: 14,
          padding: "4px 12px",
          width: "100%",
          ...mono,
          letterSpacing: "normal",
        }}
      >
        {T.common.addTicker}
      </button>
    </div>
  );
}

function WeightPercentInput({
  value,
  onChange,
  ariaLabel,
  requirePositive,
  describedBy,
  onValidityChange,
}) {
  const locale = getActiveLocale();
  const [draft, setDraft] = useState(() => formatWeightPercent(value, locale));
  const [invalid, setInvalid] = useState(() => weightValueIsInvalid(value, requirePositive));
  const editingRef = useRef(false);
  const fieldId = useId();

  useReportFieldValidity(!invalid);

  useEffect(() => {
    onValidityChange(fieldId, !invalid);
  }, [fieldId, invalid, onValidityChange]);

  useEffect(
    () => () => {
      onValidityChange(fieldId, true);
    },
    [fieldId, onValidityChange]
  );

  useEffect(() => {
    if (!editingRef.current) {
      setDraft(formatWeightPercent(value, locale));
      setInvalid(weightValueIsInvalid(value, requirePositive));
    }
  }, [locale, requirePositive, value]);

  const applyDraft = (raw) => {
    setDraft(raw);
    const parsed = parseLocaleNumber(raw);
    if (parsed == null) {
      setInvalid(true);
      return;
    }
    const inRange = parsed >= 0 && parsed <= 1000;
    const nextInvalid = !inRange || (requirePositive && parsed === 0);
    setInvalid(nextInvalid);
    if (inRange) onChange(parsed / 100);
  };

  return (
    <input
      type="text"
      role="spinbutton"
      inputMode="decimal"
      step="any"
      min={0}
      max={1000}
      value={draft}
      aria-label={ariaLabel}
      aria-invalid={invalid}
      aria-describedby={invalid ? describedBy : undefined}
      onFocus={() => {
        editingRef.current = true;
      }}
      onChange={(e) => applyDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        const current = parseLocaleNumber(draft);
        if (current == null) return;
        e.preventDefault();
        const direction = e.key === "ArrowUp" ? 1 : -1;
        applyDraft(formatRounded(stepNumber(current, direction, { min: 0, max: 1000 }), 4));
      }}
      onBlur={() => {
        editingRef.current = false;
      }}
      style={{
        width: 50,
        flexShrink: 0,
        background: C.inputBg,
        border: `1px solid ${invalid ? C.danger : C.border}`,
        borderRadius: 6,
        color: C.text,
        ...mono,
        fontSize: 13,
        padding: "4px 2px",
        outline: "none",
        textAlign: "center",
      }}
    />
  );
}
