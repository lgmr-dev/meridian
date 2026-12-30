import { C, sans } from "../../theme";
import InfoTip from "./InfoTip";

export default function Section({ title, info, children }) {
  return (
    <div style={{ marginBottom: 24 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          fontSize: 13,
          letterSpacing: "-0.13px",
          color: C.text,
          ...sans,
          fontWeight: 510,
          borderBottom: `1px solid ${C.border}`,
          paddingBottom: 6,
          marginBottom: 12,
          minWidth: 0,
        }}
      >
        <span
          style={{
            minWidth: 0,
            overflowWrap: "break-word",
          }}
        >
          {title}
        </span>
        {info && <InfoTip text={info} />}
      </div>
      {children}
    </div>
  );
}
