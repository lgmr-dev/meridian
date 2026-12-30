import { C, sans } from "../../theme";
import { T } from "../../i18n";

export default function LeverageAcknowledgement({ onConfirm, onCancel }) {
  const bullets = T.optimize.beastModeBullets;

  return (
    <div
      role="group"
      aria-labelledby="leverage-warning-title"
      style={{
        background: C.panel,
        border: `1px solid ${C.danger}`,
        borderRadius: 6,
        padding: 12,
        marginTop: 10,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: 8,
        }}
      >
        <div
          id="leverage-warning-title"
          style={{
            fontSize: 14,
            fontWeight: 590,
            color: C.danger,
            letterSpacing: "normal",
            ...sans,
          }}
        >
          {T.optimize.beastModeTitle}
        </div>
      </div>
      <div style={{ fontSize: 12, color: C.text, lineHeight: 1.45, marginBottom: 8, ...sans }}>
        {T.optimize.beastModeWarning}
      </div>
      <ul
        style={{
          margin: "0 0 8px 16px",
          padding: 0,
          fontSize: 12,
          color: C.text,
          lineHeight: 1.45,
          ...sans,
        }}
      >
        {bullets.map((bullet) => (
          <li key={bullet} style={{ marginBottom: 3 }}>
            {bullet}
          </li>
        ))}
      </ul>
      <div style={{ fontSize: 12, color: C.textDim, lineHeight: 1.45, marginBottom: 10, ...sans }}>
        {T.optimize.beastModeNotModeled}
      </div>
      <button
        type="button"
        onClick={onConfirm}
        style={{
          width: "100%",
          padding: "8px 12px",
          background: C.danger,
          border: `1px solid ${C.danger}`,
          borderRadius: 6,
          color: C.bg,
          cursor: "pointer",
          fontSize: 13,
          fontWeight: 590,
          ...sans,
        }}
      >
        {T.optimize.beastModeConfirm}
      </button>
      <button
        type="button"
        onClick={onCancel}
        style={{
          width: "100%",
          padding: "7px 12px",
          marginTop: 6,
          background: "transparent",
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          color: C.textDim,
          cursor: "pointer",
          fontSize: 13,
          ...sans,
        }}
      >
        {T.optimize.beastModeCancel}
      </button>
    </div>
  );
}
