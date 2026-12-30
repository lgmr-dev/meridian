import { useState, useRef, useEffect, useCallback, useId } from "react";
import { C, mono } from "../../theme";
import { T } from "../../i18n";
import { validateCurrency } from "../../utils/fetchFxRate";

export function CurrencyInput({ value, onChange, placeholder = "EUR", ariaLabel }) {
  const [local, setLocal] = useState(value || "");
  const [status, setStatus] = useState(value ? "valid" : "idle");
  const timerRef = useRef(null);
  const validationRef = useRef({ generation: 0, controller: null });
  const invalidMessageId = useId();

  useEffect(() => {
    validationRef.current.controller?.abort();
    validationRef.current.generation += 1;
    setLocal(value || "");
    setStatus(value ? "valid" : "idle");
  }, [value]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      validationRef.current.controller?.abort();
    },
    []
  );

  const handleChange = useCallback(
    (raw) => {
      const v = raw
        .toUpperCase()
        .replace(/[^A-Z]/g, "")
        .slice(0, 3);
      setLocal(v);
      if (timerRef.current) clearTimeout(timerRef.current);
      validationRef.current.controller?.abort();
      const generation = validationRef.current.generation + 1;
      validationRef.current.generation = generation;
      if (v.length !== 3) {
        setStatus("idle");
        return;
      }
      setStatus("loading");
      timerRef.current = setTimeout(async () => {
        const controller = new AbortController();
        validationRef.current.controller = controller;
        const result = await validateCurrency(v, { signal: controller.signal });
        if (controller.signal.aborted || validationRef.current.generation !== generation) return;
        setStatus(result);
        if (result === "valid" && v !== value) onChange(v);
      }, 600);
    },
    [onChange, value]
  );

  const icon =
    status === "valid"
      ? "\u2713"
      : status === "invalid"
        ? "\u2717"
        : status === "unavailable"
          ? "!"
          : status === "loading"
            ? "\u2026"
            : "";
  const iconColor =
    status === "valid"
      ? C.success
      : status === "invalid"
        ? C.danger
        : status === "unavailable"
          ? C.accent2
          : C.textDim;
  const hasDiagnostic = status === "invalid" || status === "unavailable";

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
      <input
        aria-label={ariaLabel}
        aria-invalid={status === "invalid"}
        aria-describedby={hasDiagnostic ? invalidMessageId : undefined}
        value={local}
        onChange={(e) => handleChange(e.target.value)}
        placeholder={placeholder}
        maxLength={3}
        style={{
          flex: 1,
          minWidth: 0,
          background: C.inputBg,
          border: `1px solid ${status === "invalid" ? C.danger + "88" : C.border}`,
          borderRadius: 6,
          color: C.text,
          ...mono,
          fontSize: 14,
          padding: "5px 8px",
          outline: "none",
        }}
      />
      {icon && (
        <span
          aria-hidden="true"
          style={{ fontSize: 14, color: iconColor, ...mono, width: 14, textAlign: "center" }}
        >
          {icon}
        </span>
      )}
      {hasDiagnostic && (
        <span
          id={invalidMessageId}
          role={status === "unavailable" ? "status" : undefined}
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            overflow: "hidden",
            clipPath: "inset(50%)",
          }}
        >
          {status === "invalid"
            ? T.allocation.settings.currencyInvalid
            : T.allocation.settings.currencyUnavailable}
        </span>
      )}
    </div>
  );
}

export function DisplayCurrencies({
  currencies,
  onChange,
  protectedCurrencies = [],
  inputAriaLabel,
  addAriaLabel,
}) {
  const [adding, setAdding] = useState("");
  const [addStatus, setAddStatus] = useState("idle");
  const validationRef = useRef({ generation: 0, controller: null });
  const invalidMessageId = useId();

  useEffect(() => {
    validationRef.current.controller?.abort();
    validationRef.current.generation += 1;
    setAddStatus((current) => (current === "loading" ? "idle" : current));
  }, [currencies]);

  useEffect(
    () => () => {
      validationRef.current.controller?.abort();
    },
    []
  );

  const handleAdd = useCallback(() => {
    const v = adding.toUpperCase().trim();
    if (v.length !== 3) return;
    if (currencies.includes(v)) return;
    validationRef.current.controller?.abort();
    const controller = new AbortController();
    const generation = validationRef.current.generation + 1;
    validationRef.current = { generation, controller };
    setAddStatus("loading");
    validateCurrency(v, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || validationRef.current.generation !== generation) return;
      if (result === "valid") {
        onChange([...currencies, v]);
        setAdding("");
        setAddStatus("idle");
      } else {
        setAddStatus(result);
      }
    });
  }, [adding, currencies, onChange]);

  const handleRemove = useCallback(
    (cur) => {
      onChange(currencies.filter((c) => c !== cur));
    },
    [currencies, onChange]
  );

  return (
    <div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 4,
          marginBottom: currencies.length ? 6 : 0,
        }}
      >
        {currencies.map((cur) => {
          const isProtected = protectedCurrencies.includes(cur);
          return (
            <span
              key={cur}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "2px 6px",
                background: C.accent + "22",
                border: `1px solid ${C.accent}44`,
                borderRadius: 9999,
                fontSize: 12,
                color: C.accent,
                ...mono,
              }}
            >
              {cur}
              <button
                type="button"
                onClick={() => handleRemove(cur)}
                disabled={isProtected}
                aria-label={
                  isProtected
                    ? T.netWorth.baseCurrencyRequired
                    : (T.netWorth.tags.remove || "Remove {tag}").replace("{tag}", cur)
                }
                title={isProtected ? T.netWorth.baseCurrencyRequired : undefined}
                style={{
                  cursor: isProtected ? "not-allowed" : "pointer",
                  fontSize: 13,
                  lineHeight: 1,
                  color: C.textDim,
                  background: "transparent",
                  border: 0,
                  padding: 0,
                  minWidth: 24,
                  minHeight: 24,
                  opacity: isProtected ? 0.4 : 1,
                }}
              >
                {"\u00d7"}
              </button>
            </span>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: 4 }}>
        <input
          aria-label={inputAriaLabel}
          aria-invalid={addStatus === "invalid"}
          aria-describedby={
            addStatus === "invalid" || addStatus === "unavailable" ? invalidMessageId : undefined
          }
          value={adding}
          onChange={(e) => {
            validationRef.current.controller?.abort();
            validationRef.current.generation += 1;
            setAdding(
              e.target.value
                .toUpperCase()
                .replace(/[^A-Z]/g, "")
                .slice(0, 3)
            );
            setAddStatus("idle");
          }}
          placeholder="BRL"
          maxLength={3}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleAdd();
          }}
          style={{
            flex: 1,
            minWidth: 0,
            background: C.inputBg,
            border: `1px solid ${addStatus === "invalid" ? C.danger + "88" : C.border}`,
            borderRadius: 6,
            color: C.text,
            ...mono,
            fontSize: 13,
            padding: "4px 6px",
            outline: "none",
          }}
        />
        <button
          type="button"
          aria-label={addAriaLabel}
          onClick={handleAdd}
          disabled={adding.length !== 3 || addStatus === "loading"}
          style={{
            background: C.accent + "22",
            border: `1px solid ${C.accent}44`,
            borderRadius: 6,
            color: adding.length === 3 ? C.accent : C.muted,
            cursor: adding.length === 3 ? "pointer" : "default",
            fontSize: 12,
            padding: "3px 8px",
            ...mono,
          }}
        >
          +
        </button>
      </div>
      {(addStatus === "invalid" || addStatus === "unavailable") && (
        <div
          id={invalidMessageId}
          role={addStatus === "invalid" ? "alert" : "status"}
          style={{
            fontSize: 11,
            color: addStatus === "invalid" ? C.danger : C.textDim,
            ...mono,
            marginTop: 2,
          }}
        >
          {addStatus === "invalid"
            ? T.allocation.settings.currencyInvalid
            : T.allocation.settings.currencyUnavailable}
        </div>
      )}
    </div>
  );
}
