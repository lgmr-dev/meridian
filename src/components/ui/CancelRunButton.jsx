import { useState } from "react";
import { C, sans } from "../../theme";
import { T } from "../../i18n";

export default function CancelRunButton({ onClick }) {
  const [focused, setFocused] = useState(false);

  return (
    <button
      type="button"
      onClick={onClick}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        background: "transparent",
        border: `1px solid ${focused ? C.accent : C.border}`,
        borderRadius: 6,
        color: C.textDim,
        padding: "6px 16px",
        cursor: "pointer",
        fontSize: 13,
        fontWeight: 510,
        letterSpacing: "normal",
        outline: focused ? `2px solid ${C.accent}44` : "none",
        outlineOffset: 2,
        ...sans,
      }}
    >
      {T.common.cancel || "Cancel"}
    </button>
  );
}
