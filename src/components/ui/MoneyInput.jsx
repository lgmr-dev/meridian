import { useEffect, useId, useRef, useState } from "react";
import { C, mono, fmtCcy } from "../../theme";
import { CURRENCIES, getActiveLocale, T } from "../../i18n";
import { formatPlainNumber, formatPlainValue, parseLocaleNumber } from "../../utils/localeNumber";
import Label from "./Label";
import { useReportFieldValidity } from "./FormValidity";

const CCY_OPTIONS = CURRENCIES.map((c) => c.code);

function parseMoneyDraft(rawDraft, { exclusiveMin, min, max }) {
  const parsed = parseLocaleNumber(rawDraft);
  if (parsed == null) return { valid: false, error: "invalid" };
  const outsideRange =
    (min != null && (exclusiveMin ? parsed <= min : parsed < min)) || (max != null && parsed > max);
  return outsideRange ? { valid: false, error: "range", parsed } : { valid: true, parsed };
}

export default function MoneyInput({
  label,
  info,
  value,
  onChange,
  currency,
  onCurrencyChange,
  baseCurrency,
  convert,
  periodSuffix,
  width,
  min,
  max,
  exclusiveMin = false,
  id,
  ariaLabel,
}) {
  const generatedId = useId();
  const controlId = id || generatedId;
  const currencyId = `${controlId}-currency`;
  const errorId = `${controlId}-error`;
  const initialDraft = formatPlainValue(value);
  const [draft, setDraft] = useState(initialDraft);
  const [validationError, setValidationError] = useState(() => {
    const parsedDraft = parseMoneyDraft(initialDraft, { exclusiveMin, min, max });
    return parsedDraft.valid ? null : parsedDraft.error;
  });
  const editingRef = useRef(false);
  const locale = getActiveLocale();

  useEffect(() => {
    if (editingRef.current) return;
    const nextDraft = formatPlainValue(value, locale);
    const parsedDraft = parseMoneyDraft(nextDraft, { exclusiveMin, min, max });
    setDraft(nextDraft);
    setValidationError(parsedDraft.valid ? null : parsedDraft.error);
  }, [exclusiveMin, locale, max, min, value]);

  const parseDraft = (nextDraft) => parseMoneyDraft(nextDraft, { exclusiveMin, min, max });
  const parsedDraft = parseDraft(draft);
  const needsConversion = currency && baseCurrency && currency !== baseCurrency;
  const converted =
    parsedDraft.valid && needsConversion && convert
      ? convert(parsedDraft.parsed, currency, baseCurrency)
      : null;
  const amountAccessibleName = ariaLabel || label;
  const currencyAccessibleName = `${amountAccessibleName ? `${amountAccessibleName} — ` : ""}${T.common.currency}`;

  useReportFieldValidity(validationError == null);

  const errorText =
    validationError === "range"
      ? (exclusiveMin ? T.common.numericRangeExclusiveMin : T.common.numericRange)
          .replace("{min}", min == null ? "−∞" : formatPlainNumber(min))
          .replace("{max}", max == null ? "∞" : formatPlainNumber(max))
      : T.common.numericInvalid;

  return (
    <div style={{ marginBottom: 12, minWidth: 0 }}>
      {label && (
        <Label info={info} htmlFor={controlId}>
          {label}
        </Label>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input
          id={controlId}
          type="text"
          inputMode="decimal"
          value={draft}
          aria-label={label ? undefined : ariaLabel}
          aria-invalid={validationError != null}
          aria-describedby={validationError ? errorId : undefined}
          onFocus={() => {
            editingRef.current = true;
          }}
          onChange={(event) => {
            const nextDraft = event.target.value;
            const parsed = parseDraft(nextDraft);
            setDraft(nextDraft);
            setValidationError(parsed.valid ? null : parsed.error);
            if (parsed.valid) onChange(parsed.parsed);
          }}
          onBlur={() => {
            editingRef.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              editingRef.current = false;
              const restoredDraft = formatPlainValue(value);
              const restored = parseDraft(restoredDraft);
              setDraft(restoredDraft);
              setValidationError(restored.valid ? null : restored.error);
              event.currentTarget.blur();
            }
          }}
          style={{
            background: C.inputBg,
            border: `1px solid ${validationError ? C.danger : C.border}`,
            borderRadius: 6,
            color: C.text,
            ...mono,
            fontSize: 14,
            padding: "4px 8px",
            width: width || "100%",
            boxSizing: "border-box",
            outline: "none",
          }}
        />
        {onCurrencyChange ? (
          <select
            id={currencyId}
            aria-label={currencyAccessibleName}
            value={currency || baseCurrency}
            onChange={(event) => onCurrencyChange(event.target.value)}
            style={{
              background: C.inputBg,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.text,
              ...mono,
              fontSize: 13,
              padding: "4px 4px",
              cursor: "pointer",
              outline: "none",
              minWidth: 56,
            }}
          >
            {CCY_OPTIONS.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        ) : (
          <span style={{ color: C.textDim, fontSize: 14, whiteSpace: "nowrap" }}>
            {currency || "$"}
          </span>
        )}
        {periodSuffix && (
          <span style={{ color: C.textDim, fontSize: 13, whiteSpace: "nowrap" }}>
            {periodSuffix}
          </span>
        )}
      </div>
      {validationError && (
        <div
          id={errorId}
          role="alert"
          style={{
            color: C.danger,
            fontSize: 12,
            lineHeight: 1.25,
            marginTop: 3,
            overflowWrap: "anywhere",
            ...mono,
          }}
        >
          {errorText}
        </div>
      )}
      {needsConversion && Number.isFinite(converted) && (
        <div
          style={{
            fontSize: 12,
            color: C.muted,
            marginTop: 3,
            ...mono,
          }}
        >
          {"\u2248"} {fmtCcy(converted, baseCurrency)}
          {periodSuffix || ""}
        </div>
      )}
    </div>
  );
}
