import { C, mono, sans } from "../../theme";
import InfoTip from "./InfoTip";

export default function StatCard({
  label,
  value,
  sub,
  color = C.accent,
  info,
  minWidth = 120,
  className,
}) {
  return (
    <div
      className={className}
      style={{
        background: C.text + "05",
        border: `1px solid ${C.border}`,
        borderTop: `2px solid ${color}`,
        borderRadius: 8,
        padding: "16px 16px",
        flex: 1,
        minWidth,
      }}
    >
      <div
        className="stat-card-label"
        style={{
          display: "flex",
          alignItems: "center",
          fontSize: 12,
          color: C.textDim,
          letterSpacing: "normal",
          ...sans,
          fontWeight: 510,
          marginBottom: 4,
        }}
      >
        {label}
        {info && <InfoTip text={info} label={label} />}
      </div>
      <div style={{ fontSize: 22, ...mono, color, fontWeight: 590, letterSpacing: "-0.288px" }}>
        {value}
      </div>
      {sub && <div style={{ fontSize: 14, color: C.textDim, marginTop: 2, ...sans }}>{sub}</div>}
    </div>
  );
}
