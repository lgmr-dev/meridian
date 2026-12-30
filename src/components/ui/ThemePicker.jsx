import { C, THEME_LIST } from "../../theme";
import { useTheme } from "../../hooks/useTheme.jsx";

export default function ThemePicker() {
  const { themeName, setThemeName } = useTheme();

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "0 12px",
        borderLeft: `1px solid ${C.border}`,
      }}
    >
      {THEME_LIST.map((t) => (
        <button
          key={t.key}
          className="theme-option"
          onClick={() => setThemeName(t.key)}
          title={t.label}
          aria-label={t.label}
          aria-pressed={themeName === t.key}
          style={{
            width: 44,
            height: 44,
            borderRadius: "50%",
            background: "transparent",
            border: "none",
            cursor: "pointer",
            padding: 0,
            display: "grid",
            placeItems: "center",
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 14,
              height: 14,
              borderRadius: "50%",
              background: t.preview,
              border: themeName === t.key ? `2px solid ${C.accent}` : `1px solid ${C.muted}`,
            }}
          />
        </button>
      ))}
    </div>
  );
}
