import { C, sans } from "../../theme.js";
import { T } from "../../i18n";
import InfoTip from "./InfoTip";

export const DEFAULT_UCITS_TOOLTIP =
  "Toggle EUR to model unhedged EUR returns and Euro-area HICP. This is a denomination transform, not an eligibility or fund-substitution check.";

export default function DenominationToggle({ value, onChange, info }) {
  const current = value === "EUR" ? "EUR" : "USD";
  const tooltip = info || T.common?.ucitsTooltip || DEFAULT_UCITS_TOOLTIP;

  return (
    <div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: 8,
        }}
      >
        <div style={{ fontSize: 12, color: C.textDim, ...sans, fontWeight: 510 }}>
          {T.common?.ucitsMode || "EUR Investor Mode"}
          <InfoTip text={tooltip} />
        </div>
      </div>
      <div
        style={{
          display: "flex",
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          overflow: "hidden",
          background: C.inputBg,
        }}
      >
        {["USD", "EUR"].map((next) => {
          const active = current === next;
          const eurActive = active && next === "EUR";
          return (
            <button
              key={next}
              type="button"
              aria-pressed={active}
              onClick={() => onChange && onChange(next)}
              style={{
                flex: 1,
                minWidth: 0,
                padding: "7px 8px",
                background: eurActive ? C.accent2 : active ? C.accent + "22" : "transparent",
                border: "none",
                borderRight: next === "USD" ? `1px solid ${C.border}` : "none",
                color: eurActive ? C.bg : active ? C.accent : C.textDim,
                cursor: "pointer",
                fontSize: 13,
                fontWeight: active ? 590 : 510,
                letterSpacing: "normal",
                outlineOffset: -2,
                ...sans,
              }}
            >
              {next}
            </button>
          );
        })}
      </div>
    </div>
  );
}
