import { C, mono, sans } from "../../theme";

export default function MalformedConfigRepair({ message, actionLabel, onReset }) {
  return (
    <div
      role="alert"
      style={{
        color: C.danger,
        fontSize: 12,
        ...sans,
        padding: "8px 10px",
        border: `1px solid ${C.danger}`,
        borderRadius: 6,
      }}
    >
      <div>{message}</div>
      <button
        type="button"
        onClick={onReset}
        style={{
          ...mono,
          marginTop: 8,
          padding: "5px 8px",
          color: C.danger,
          background: "transparent",
          border: `1px solid ${C.danger}`,
          borderRadius: 4,
          cursor: "pointer",
        }}
      >
        {actionLabel}
      </button>
    </div>
  );
}
