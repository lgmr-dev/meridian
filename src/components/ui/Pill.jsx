import { sans } from "../../theme";

export default function Pill({ color, label, title }) {
  return (
    <span
      title={title}
      style={{
        background: color + "22",
        border: `1px solid ${color}44`,
        color,
        fontSize: 13,
        padding: "2px 8px",
        borderRadius: 9999,
        flexShrink: 0,
        maxWidth: "100%",
        boxSizing: "border-box",
        ...sans,
        fontWeight: 510,
        letterSpacing: "normal",
      }}
    >
      {label}
    </span>
  );
}
