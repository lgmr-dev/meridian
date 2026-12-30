import { useCallback, useRef, useState } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "../ui/InfoTip";
import { buttonStyle, FieldControl } from "./InputFormSection";

function Record({ record, fields, canPut, canDelete, onAction, putOperation, deleteOperation }) {
  const [values, setValues] = useState(record.values || {});
  const invalidInputs = useRef(new Set());
  const [invalidCount, setInvalidCount] = useState(0);
  const markInvalid = useCallback((inputId, invalid) => {
    if (invalid) invalidInputs.current.add(inputId);
    else invalidInputs.current.delete(inputId);
    setInvalidCount(invalidInputs.current.size);
  }, []);
  return (
    <div
      style={{
        display: "grid",
        gap: 8,
        padding: "12px 0",
        borderBottom: `1px solid ${C.border}`,
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "baseline" }}>
        <span style={{ color: C.text, fontWeight: 510, ...sans }}>{record.label}</span>
        <span style={{ color: C.textDim, fontSize: 12, ...mono }}>{record.key}</span>
        {record.overridden && (
          <span style={{ color: C.accent2, fontSize: 12, ...sans }}>
            {T.pluginSections.overridden}
          </span>
        )}
      </div>
      {fields.map((field) => (
        <div
          key={field.id}
          style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
        >
          <span
            style={{
              display: "flex",
              alignItems: "center",
              fontSize: 13,
              color: C.textDim,
              ...sans,
            }}
          >
            {field.label}
            <InfoTip text={field.help} label={field.label} />
          </span>
          <FieldControl
            field={field}
            idPrefix={`record-${record.key}`}
            value={values[field.id]}
            onChange={(stored) => setValues((current) => ({ ...current, [field.id]: stored }))}
            onInvalid={markInvalid}
          />
        </div>
      ))}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {canPut && (
          <button
            type="button"
            style={buttonStyle()}
            disabled={invalidCount > 0}
            onClick={() => {
              if (invalidInputs.current.size > 0) return;
              onAction?.({ operation: putOperation, parameters: { isin: record.key, values } });
            }}
          >
            {T.pluginSections.save}
          </button>
        )}
        {canDelete && record.overridden && (
          <button
            type="button"
            style={buttonStyle()}
            onClick={() =>
              onAction?.({ operation: deleteOperation, parameters: { isin: record.key } })
            }
          >
            {T.pluginSections.removeOverride}
          </button>
        )}
      </div>
    </div>
  );
}

export default function RecordEditorSection({ section, allowedOperations, onAction }) {
  const allowed = new Set(allowedOperations || []);
  return (
    <div>
      {(section.records || []).map((record) => (
        <Record
          key={`${record.key}:${JSON.stringify(record.values ?? {})}`}
          record={record}
          fields={section.fields || []}
          canPut={allowed.has(section.put_operation)}
          canDelete={allowed.has(section.delete_operation)}
          putOperation={section.put_operation}
          deleteOperation={section.delete_operation}
          onAction={onAction}
        />
      ))}
    </div>
  );
}
