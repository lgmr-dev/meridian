import { useEffect, useId, useRef, useState } from "react";
import { C, mono } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import { formatPlainNumber, formatPlainValue, parseLocaleNumber } from "../../utils/localeNumber";
import Label from "./Label";
import { useReportFieldValidity } from "./FormValidity";

function parseNumericDraft(
  rawDraft,
  { allowEmpty, enforceStep, exclusiveMin, exclusiveMax, min, max, step }
) {
  const raw = rawDraft.trim();
  if (raw === "") {
    return allowEmpty ? { valid: true, empty: true } : { valid: false, error: "invalid" };
  }
  if (raw === "-") return { valid: false, error: "invalid" };
  const parsed = parseLocaleNumber(raw);
  if (parsed == null) return { valid: false, error: "invalid" };
  const numericStep = Number(step);
  const stepOrigin = Number.isFinite(Number(min)) ? Number(min) : 0;
  const stepPosition = (parsed - stepOrigin) / numericStep;
  if (
    Number.isFinite(numericStep) &&
    numericStep > 0 &&
    (step === 1 || enforceStep) &&
    Math.abs(stepPosition - Math.round(stepPosition)) > 1e-9
  ) {
    return { valid: false, error: "invalid" };
  }
  const range =
    (min != null && (exclusiveMin ? parsed <= min : parsed < min)) ||
    (max != null && (exclusiveMax ? parsed >= max : parsed > max));
  return range ? { valid: false, error: "range", parsed } : { valid: true, empty: false, parsed };
}

function decimalPlaces(value) {
  const [, fraction = ""] = String(value).split(".");
  return fraction.length;
}

export function stepNumber(current, direction, { step, min, max }) {
  const numericStep = Number(step);
  const size = Number.isFinite(numericStep) && numericStep > 0 ? numericStep : 1;
  const places = Math.min(20, Math.max(decimalPlaces(current), decimalPlaces(size)));
  const next = Number((current + direction * size).toFixed(places));
  if (min != null && next < min) return min;
  if (max != null && next > max) return max;
  return next;
}

export default function NumInput({
  label,
  info,
  value,
  onChange,
  onDraftChange,
  suffix,
  width,
  min,
  max,
  step,
  placeholder,
  allowEmpty = false,
  exclusiveMin = false,
  exclusiveMax = false,
  emptyValue = null,
  ariaLabel,
  rawDraft = false,
  compact = false,
  enforceStep = false,
}) {
  const initialDraft = formatPlainValue(value);
  const [draft, setDraft] = useState(initialDraft);
  const [validationError, setValidationError] = useState(() => {
    const parsedDraft = parseNumericDraft(initialDraft, {
      allowEmpty,
      enforceStep,
      exclusiveMin,
      exclusiveMax,
      min,
      max,
      step,
    });
    return parsedDraft.valid ? null : parsedDraft.error;
  });
  const editingRef = useRef(false);
  const skipCommitRef = useRef(false);
  const errorId = useId();
  const locale = getActiveLocale();

  useEffect(() => {
    if (!editingRef.current) {
      const nextDraft = formatPlainValue(value, locale);
      setDraft(nextDraft);
      const parsedDraft = parseNumericDraft(nextDraft, {
        allowEmpty,
        enforceStep,
        exclusiveMin,
        exclusiveMax,
        min,
        max,
        step,
      });
      setValidationError(parsedDraft.valid ? null : parsedDraft.error);
    }
  }, [
    allowEmpty,
    enforceStep,
    exclusiveMax,
    exclusiveMin,
    locale,
    max,
    min,
    rawDraft,
    step,
    value,
  ]);

  const parseDraft = (nextDraft) =>
    parseNumericDraft(nextDraft, {
      allowEmpty,
      enforceStep,
      exclusiveMin,
      exclusiveMax,
      min,
      max,
      step,
    });

  const applyDraft = (nextDraft) => {
    const parsedDraft = parseDraft(nextDraft);
    setDraft(nextDraft);
    setValidationError(parsedDraft.valid ? null : parsedDraft.error);
    onDraftChange?.(parsedDraft);
    if (parsedDraft.valid) {
      onChange?.(parsedDraft.empty ? emptyValue : parsedDraft.parsed);
    }
  };

  const commit = () => {
    editingRef.current = false;
    if (skipCommitRef.current) {
      skipCommitRef.current = false;
      return;
    }
    const parsedDraft = parseDraft(draft);
    if (!parsedDraft.valid) {
      setValidationError(parsedDraft.error);
      return;
    }
    setValidationError(null);
  };

  useReportFieldValidity(validationError == null);

  const errorText =
    validationError === "range"
      ? (exclusiveMin && exclusiveMax
          ? T.common.numericRangeExclusive
          : exclusiveMin
            ? T.common.numericRangeExclusiveMin
            : exclusiveMax
              ? T.common.numericRangeExclusiveMax
              : T.common.numericRange
        )
          .replace("{min}", min == null ? "−∞" : formatPlainNumber(min))
          .replace("{max}", max == null ? "∞" : formatPlainNumber(max))
      : T.common.numericInvalid;

  return (
    <div style={{ marginBottom: compact ? 0 : 8, minWidth: 0 }}>
      {label && (
        <Label info={info} htmlFor={errorId}>
          {label}
        </Label>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input
          id={errorId}
          type="text"
          role={rawDraft ? undefined : "spinbutton"}
          inputMode="decimal"
          value={draft}
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-invalid={validationError != null}
          aria-describedby={validationError ? `${errorId}-error` : undefined}
          min={min}
          max={max}
          step={step}
          onFocus={() => {
            editingRef.current = true;
            skipCommitRef.current = false;
          }}
          onChange={(e) => applyDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (!rawDraft && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
              const current = parseDraft(draft).parsed;
              if (current == null) return;
              e.preventDefault();
              const direction = e.key === "ArrowUp" ? 1 : -1;
              applyDraft(formatPlainNumber(stepNumber(current, direction, { step, min, max })));
            }
            if (e.key === "Escape") {
              skipCommitRef.current = true;
              editingRef.current = false;
              const restoredDraft = formatPlainValue(value);
              const restored = parseDraft(restoredDraft);
              setDraft(restoredDraft);
              setValidationError(restored.valid ? null : restored.error);
              onDraftChange?.(restored);
              e.currentTarget.blur();
            }
          }}
          style={{
            background: C.inputBg,
            border: `1px solid ${validationError ? C.danger : C.border}`,
            borderRadius: 6,
            color: C.text,
            ...mono,
            fontSize: 13,
            padding: compact ? "4px 2px" : "6px 10px",
            width: width || "100%",
            minWidth: `calc(${Math.max(draft.length, 2) + 2}ch + ${compact ? 6 : 22}px)`,
            boxSizing: "border-box",
            outline: "none",
            textAlign: compact ? "center" : undefined,
          }}
        />
        {suffix && <span style={{ color: C.textDim, fontSize: 14 }}>{suffix}</span>}
      </div>
      {validationError && (
        <div
          id={`${errorId}-error`}
          role="alert"
          style={{
            color: C.danger,
            fontSize: compact ? 10 : 12,
            lineHeight: 1.25,
            marginTop: 3,
            overflowWrap: "anywhere",
            ...mono,
          }}
        >
          {errorText}
        </div>
      )}
    </div>
  );
}
