import { C, sans } from "../theme";

export default function MethodologyGuide({ sections }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        maxWidth: 640,
        width: "100%",
      }}
    >
      {sections.map((sec, i) => (
        <div
          key={i}
          style={{
            background: C.text + "05",
            border: `1px solid ${C.border}`,
            borderRadius: 8,
            padding: "12px 16px",
          }}
        >
          <div
            style={{
              fontSize: 13,
              letterSpacing: "normal",
              color: C.accent,
              marginBottom: 8,
              ...sans,
              fontWeight: 510,
            }}
          >
            {sec.title}
          </div>
          {sec.description && (
            <div
              style={{
                fontSize: 14,
                color: C.textDim,
                lineHeight: 1.65,
                marginBottom: sec.bullets ? 6 : 0,
                ...sans,
              }}
            >
              {sec.description}
            </div>
          )}
          {sec.bullets && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {sec.bullets.map((b, j) => (
                <div
                  key={j}
                  style={{
                    fontSize: 13,
                    color: C.muted,
                    lineHeight: 1.5,
                    ...sans,
                    paddingLeft: 12,
                    position: "relative",
                  }}
                >
                  <span
                    style={{
                      position: "absolute",
                      left: 0,
                      color: C.muted,
                    }}
                  >
                    {"\u2022"}
                  </span>
                  {b}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
