import { useId } from "react";
import { C, sans } from "../../theme";
import Label from "./Label";

export default function Select({ label, info, value, onChange, options, id, ariaLabel }) {
  const generatedId = useId();
  const controlId = id || generatedId;

  return (
    <div style={{ marginBottom: 8 }}>
      {label && (
        <Label info={info} htmlFor={controlId}>
          {label}
        </Label>
      )}
      <select
        id={controlId}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          background: C.inputBg,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          color: C.text,
          ...sans,
          fontSize: 13,
          padding: "6px 10px",
          width: "100%",
          outline: "none",
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
