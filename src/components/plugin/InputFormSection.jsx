import { createContext, useContext, useEffect, useState } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "../ui/InfoTip";
import { toCanonicalDecimalText, toLocaleDecimalText } from "../../utils/localeNumber";
import { FIELD_KINDS, isDecimalText, ROW_KEY_KINDS, toStoredValue } from "./typedCells";

const labelRow = () => ({
  display: "flex",
  alignItems: "center",
  gap: 4,
  fontSize: 13,
  color: C.text,
  fontWeight: 510,
  ...sans,
});

const inputStyle = () => ({
  background: C.inputBg,
  color: C.text,
  border: `1px solid ${C.border}`,
  borderRadius: 6,
  padding: "6px 8px",
  fontSize: 13,
  minWidth: 0,
  maxWidth: "100%",
  boxSizing: "border-box",
  ...mono,
});

const ReadOnlyContext = createContext(false);

export const buttonStyle = (disabled = false) => ({
  background: "transparent",
  color: disabled ? C.muted : C.accent,
  border: `1px solid ${C.border}`,
  borderRadius: 6,
  padding: "6px 10px",
  minHeight: 24,
  fontSize: 13,
  cursor: disabled ? "not-allowed" : "pointer",
  ...sans,
});

function textOf(value) {
  return value === undefined || value === null ? "" : String(value);
}

function alertText(reason, minimum, maximum) {
  if (reason !== "bounds") return T.pluginSections.invalidValue;
  if (minimum !== undefined && maximum !== undefined) {
    return T.pluginSections.valueBetween
      .replace("{minimum}", toLocaleDecimalText(minimum))
      .replace("{maximum}", toLocaleDecimalText(maximum));
  }
  if (minimum !== undefined) {
    return T.pluginSections.valueAtLeast.replace("{minimum}", toLocaleDecimalText(minimum));
  }
  return T.pluginSections.valueAtMost.replace("{maximum}", toLocaleDecimalText(maximum));
}

function ValueInput({
  id,
  kind,
  storedType,
  options,
  minimum,
  maximum,
  value,
  label,
  onCommit,
  onInvalid,
}) {
  const readOnly = useContext(ReadOnlyContext);
  const [draft, setDraft] = useState(null);
  const [alert, setAlert] = useState(null);
  const invalid = alert !== null;
  useEffect(() => {
    onInvalid?.(id, invalid);
    return () => onInvalid?.(id, false);
  }, [id, invalid, onInvalid]);
  if (kind === "boolean") {
    return (
      <input
        id={id}
        type="checkbox"
        aria-label={label}
        disabled={readOnly}
        checked={value === true}
        onChange={(event) => onCommit(event.target.checked)}
        style={{ width: 24, height: 24, accentColor: C.accent }}
      />
    );
  }
  if (kind === "enum") {
    const index = (options || []).findIndex((option) => option.value === value);
    return (
      <select
        id={id}
        aria-label={label}
        disabled={readOnly}
        value={index === -1 ? "" : String(index)}
        onChange={(event) => onCommit(options[Number(event.target.value)]?.value)}
        style={inputStyle()}
      >
        {index === -1 && <option value="">{T.pluginSections.unavailable}</option>}
        {(options || []).map((option, position) => (
          <option key={String(option.value)} value={String(position)}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  const decimal = kind === "decimal";
  const shown = draft ?? (decimal ? toLocaleDecimalText(textOf(value)) : textOf(value));
  const commit = () => {
    if (draft === null) return;
    const entered = decimal ? (toCanonicalDecimalText(draft) ?? draft) : draft;
    const stored = toStoredValue(entered, kind, storedType, { minimum, maximum });
    const empty = draft.trim() === "";
    let reason = null;
    if (!empty && stored === undefined) {
      const declared = [minimum, maximum].filter((bound) => bound !== undefined);
      const textOutsideBounds =
        isDecimalText(entered.trim()) &&
        toStoredValue(entered, kind, "string", { minimum, maximum }) === undefined;
      const outOfBounds =
        decimal &&
        declared.every(isDecimalText) &&
        (textOutsideBounds || toStoredValue(entered, kind, storedType) !== undefined);
      reason = outOfBounds ? "bounds" : "format";
    }
    setAlert(reason);
    onInvalid?.(id, reason !== null);
    if (empty || stored !== undefined) {
      onCommit(stored);
      setDraft(null);
    }
  };
  return (
    <>
      <input
        id={id}
        aria-label={label}
        aria-invalid={invalid || undefined}
        disabled={readOnly}
        type={kind === "date" ? "date" : "text"}
        inputMode={decimal ? "decimal" : undefined}
        value={shown}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
        style={{ ...inputStyle(), width: kind === "text" ? "100%" : 180 }}
      />
      {invalid && (
        <span role="alert" style={{ color: C.danger, fontSize: 12, ...sans }}>
          {alertText(alert, minimum, maximum)}
        </span>
      )}
    </>
  );
}

function withYear(map, year, value) {
  const next = { ...(map && typeof map === "object" ? map : {}) };
  if (value === undefined) delete next[String(year)];
  else next[String(year)] = value;
  return next;
}

function YearSet({ field, value, onChange }) {
  const readOnly = useContext(ReadOnlyContext);
  const selected = new Set(Array.isArray(value) ? value.map(Number) : []);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
      {(field.years || []).map((year) => (
        <span key={year} style={{ display: "flex", gap: 2, alignItems: "center" }}>
          <label style={{ display: "flex", gap: 4, alignItems: "center", ...mono }}>
            <input
              type="checkbox"
              disabled={readOnly}
              checked={selected.has(year)}
              onChange={(event) => {
                const next = new Set(selected);
                if (event.target.checked) next.add(year);
                else next.delete(year);
                onChange([...next].sort((a, b) => a - b));
              }}
              style={{ width: 24, height: 24, accentColor: C.accent }}
            />
            {year}
          </label>
          <InfoTip text={field.help} label={`${field.label} ${year}`} />
        </span>
      ))}
    </div>
  );
}

function ByYear({ field, value, onChange, onInvalid, idPrefix }) {
  return (
    <div style={{ display: "grid", gap: 6 }}>
      {(field.years || []).map((year) => (
        <div key={year} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <span style={{ ...mono, color: C.textDim, minWidth: 48 }}>{year}</span>
          <InfoTip text={field.help} label={`${field.label} ${year}`} />
          <ValueInput
            id={`${idPrefix}-${field.id}-${year}`}
            kind={field.value_kind}
            storedType={field.value_stored_type}
            options={field.options}
            minimum={field.minimum}
            maximum={field.maximum}
            value={value?.[String(year)]}
            label={`${field.label} ${year}`}
            onCommit={(next) => onChange(withYear(value, year, next))}
            onInvalid={onInvalid}
          />
        </div>
      ))}
    </div>
  );
}

function ByYearRows({ field, value, onChange, onInvalid, idPrefix }) {
  const readOnly = useContext(ReadOnlyContext);
  const keys = field.row_keys || [];
  const [rowKeys, setRowKeys] = useState({});
  return (
    <div style={{ display: "grid", gap: 10 }}>
      {(field.years || []).map((year) => {
        const rows = Array.isArray(value?.[String(year)]) ? value[String(year)] : [];
        const setRows = (next) => onChange(withYear(value, year, next.length ? next : undefined));
        const { keys: stored = [], next = 0 } = rowKeys[year] || {};
        const rowKeyOf = rows.map((_, index) => stored[index] ?? next + index);
        const setYearKeys = (keysOfYear, nextOfYear) =>
          setRowKeys((current) => ({ ...current, [year]: { keys: keysOfYear, next: nextOfYear } }));
        const addRow = () => {
          setYearKeys([...rowKeyOf, next + rows.length], next + rows.length + 1);
          setRows([...rows, {}]);
        };
        const removeRow = (index) => {
          setYearKeys(
            rowKeyOf.filter((_, position) => position !== index),
            next + rows.length
          );
          setRows(rows.filter((_, position) => position !== index));
        };
        return (
          <fieldset
            key={year}
            style={{
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: 8,
              margin: 0,
              minWidth: 0,
            }}
          >
            <legend style={{ ...mono, color: C.textDim, fontSize: 12 }}>{year}</legend>
            {rows.map((row, index) => (
              <div
                key={rowKeyOf[index]}
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 8,
                  alignItems: "center",
                  marginBottom: 6,
                }}
              >
                <InfoTip text={field.help} label={`${field.label} ${year} ${index + 1}`} />
                {keys.map((key) => (
                  <ValueInput
                    key={key.id}
                    id={`${idPrefix}-${field.id}-${year}-${index}-${key.id}`}
                    kind={key.kind}
                    storedType={key.stored_type}
                    value={row?.[key.id]}
                    label={`${key.label} ${year}`}
                    onInvalid={onInvalid}
                    onCommit={(next) => {
                      const updated = { ...row };
                      if (next === undefined) delete updated[key.id];
                      else updated[key.id] = next;
                      setRows(rows.map((item, position) => (position === index ? updated : item)));
                    }}
                  />
                ))}
                <button
                  type="button"
                  disabled={readOnly}
                  style={buttonStyle(readOnly)}
                  onClick={() => removeRow(index)}
                >
                  {T.pluginSections.removeRow}
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={readOnly}
              style={buttonStyle(readOnly)}
              onClick={addRow}
            >
              {T.pluginSections.addRow}
            </button>
          </fieldset>
        );
      })}
    </div>
  );
}

function hasValidRowKeys(field) {
  if (field.kind !== "by_year_rows" || field.row_keys === undefined) return true;
  return (
    Array.isArray(field.row_keys) &&
    field.row_keys.every((key) => ROW_KEY_KINDS.includes(key?.kind))
  );
}

export function FieldControl({ field, value, onChange, onInvalid, idPrefix = "field" }) {
  if (!FIELD_KINDS.includes(field.kind) || !hasValidRowKeys(field)) {
    return <span style={{ color: C.muted, ...sans }}>{T.pluginSections.unavailable}</span>;
  }
  if (field.kind === "year_set") return <YearSet field={field} value={value} onChange={onChange} />;
  if (field.kind === "by_year") {
    return (
      <ByYear
        field={field}
        value={value}
        onChange={onChange}
        onInvalid={onInvalid}
        idPrefix={idPrefix}
      />
    );
  }
  if (field.kind === "by_year_rows") {
    return (
      <ByYearRows
        field={field}
        value={value}
        onChange={onChange}
        onInvalid={onInvalid}
        idPrefix={idPrefix}
      />
    );
  }
  return (
    <ValueInput
      id={`${idPrefix}-${field.id}`}
      kind={field.kind}
      storedType={field.stored_type}
      options={field.options}
      minimum={field.minimum}
      maximum={field.maximum}
      value={value}
      label={field.label}
      onCommit={onChange}
      onInvalid={onInvalid}
    />
  );
}

export default function InputFormSection({ section, values, onFieldChange }) {
  return (
    <ReadOnlyContext.Provider value={!onFieldChange}>
      {(section.fields || []).map((field) => (
        <fieldset
          key={field.id}
          style={{
            border: "none",
            borderBottom: `1px solid ${C.border}`,
            padding: "12px 0",
            margin: 0,
            minWidth: 0,
          }}
        >
          <legend style={{ padding: 0, float: "left", width: "100%", marginBottom: 6 }}>
            <span style={labelRow()}>
              {field.label}
              <InfoTip text={field.help} label={field.label} />
            </span>
          </legend>
          <div style={{ clear: "both", minWidth: 0, maxWidth: "100%" }}>
            <FieldControl
              field={field}
              value={values?.[field.id]}
              onChange={(stored) => onFieldChange?.(field, stored)}
            />
          </div>
        </fieldset>
      ))}
    </ReadOnlyContext.Provider>
  );
}
