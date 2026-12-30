import { useMemo } from "react";
import { C, mono, hexToRgb } from "../../theme";
import { T } from "../../i18n";
import MatrixGrid from "./MatrixGrid";

function corrColor(value) {
  if (value >= 0) {
    const t = Math.min(value, 1);
    const [r, g, b] = hexToRgb(C.danger);
    return `rgba(${r}, ${g}, ${b}, ${t * 0.65})`;
  } else {
    const t = Math.min(-value, 1);
    const [r, g, b] = hexToRgb(C.pine);
    return `rgba(${r}, ${g}, ${b}, ${t * 0.65})`;
  }
}

export default function CorrelationMatrix({ correlationMatrix, tickers, clusterOrder }) {
  const order = useMemo(
    () => clusterOrder || tickers?.map((_, i) => i) || [],
    [clusterOrder, tickers]
  );
  if (!correlationMatrix || !tickers || tickers.length === 0) return null;

  return (
    <div>
      <MatrixGrid
        matrix={correlationMatrix}
        tickers={tickers}
        order={order}
        label={T.explore.correlationClustered}
        testId="correlation-matrix"
        cellStyle={(value, isDiag) => ({
          background: isDiag ? C.border : corrColor(value),
          color: isDiag ? C.textDim : Math.abs(value) > 0.4 ? C.text : C.textDim,
        })}
      />
      <div
        style={{
          display: "flex",
          gap: 16,
          marginTop: 8,
          fontSize: 12,
          color: C.textDim,
          ...mono,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <div style={{ width: 12, height: 12, borderRadius: 2, background: corrColor(-1) }} />
          <span>{T.explore?.negative || "negative"}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <div
            style={{
              width: 12,
              height: 12,
              borderRadius: 2,
              background: C.panel,
              border: `1px solid ${C.border}`,
            }}
          />
          <span>{T.explore?.zero || "zero"}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <div style={{ width: 12, height: 12, borderRadius: 2, background: corrColor(1) }} />
          <span>{T.explore?.positive || "positive"}</span>
        </div>
      </div>
    </div>
  );
}
