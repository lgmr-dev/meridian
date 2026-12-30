import { C } from "../../theme";
import "./period-navigation.css";

export default function PeriodNavigationButton({ direction, label, disabled = false, onClick }) {
  return (
    <button
      type="button"
      className="period-navigation-button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      style={{
        background: "transparent",
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        color: disabled ? C.muted : C.accent,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <svg
        aria-hidden="true"
        focusable="false"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={direction === "previous" ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
      </svg>
    </button>
  );
}
