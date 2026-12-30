import { C, mono } from "../../theme";
import Label from "./Label";

export default function TextInput({ label, info, value, onChange, type = "text" }) {
  return (
    <div style={{ marginBottom: 12 }}>
      {label && <Label info={info}>{label}</Label>}
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          background: C.inputBg,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          color: C.text,
          ...mono,
          fontSize: 14,
          padding: "6px 10px",
          width: "100%",
          outline: "none",
        }}
      />
    </div>
  );
}
