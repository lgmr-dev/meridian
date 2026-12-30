import { C, mono } from "../../theme";
import { formatFixed } from "../../utils/localeNumber";
import ChartZoom, { useChartZoom } from "./ChartZoom";

export default function MatrixGrid({
  matrix,
  tickers,
  order,
  label,
  cellStyle,
  blankDiagonal = false,
  testId,
}) {
  const n = tickers?.length || 0;
  const labelWidth = Math.max(56, ...(tickers || []).map((ticker) => ticker.length * 12 + 8));
  const chart = useChartZoom(labelWidth + n * labelWidth);
  if (!matrix || !n) return null;
  const indices = order || tickers.map((_, i) => i);
  const cellWidth = Math.max(1, (chart.width - labelWidth) / n);
  const rowHeight = Math.min(28, cellWidth);
  const columnStride = Math.max(1, Math.ceil(labelWidth / (cellWidth + 0.01)));
  const rowStride = Math.max(1, Math.ceil(16 / rowHeight));
  const showNumbers = cellWidth >= 38;
  const labelStyle = {
    ...mono,
    fontSize: 12,
    color: C.accent,
    fontWeight: 510,
    whiteSpace: "nowrap",
  };
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8 }}>
        <ChartZoom label={label} {...chart} />
      </div>
      <div
        ref={chart.viewportRef}
        style={{ overflowX: "auto", width: "100%" }}
        data-testid={testId && `${testId}-scroll`}
      >
        <div
          role="table"
          aria-label={label}
          data-testid={testId && `${testId}-plot`}
          style={{
            ...mono,
            fontSize: 11,
            lineHeight: `${rowHeight}px`,
            textAlign: "center",
            display: "grid",
            gridTemplateColumns: `${labelWidth}px repeat(${n}, minmax(0, 1fr))`,
            gridTemplateRows: `24px repeat(${n}, ${rowHeight}px)`,
            width: chart.width,
            boxSizing: "border-box",
          }}
        >
          <div role="row" style={{ display: "contents" }}>
            <div role="columnheader" />
            {indices.map((j, position) => (
              <div
                key={`h-${j}`}
                role="columnheader"
                aria-label={tickers[j]}
                style={{ position: "relative" }}
              >
                {position % columnStride === 0 && position + columnStride <= n && (
                  <span
                    style={{
                      ...labelStyle,
                      lineHeight: "16px",
                      position: "absolute",
                      left: 0,
                      bottom: 4,
                    }}
                  >
                    {tickers[j]}
                  </span>
                )}
              </div>
            ))}
          </div>
          {indices.map((i, position) => (
            <div key={i} role="row" style={{ display: "contents" }}>
              <div
                role="rowheader"
                aria-label={tickers[i]}
                style={{
                  ...labelStyle,
                  textAlign: "right",
                  paddingRight: 8,
                }}
              >
                {position % rowStride === 0 ? tickers[i] : ""}
              </div>
              {indices.map((j) => {
                const value = matrix[i][j];
                return (
                  <div
                    key={j}
                    role="cell"
                    aria-label={formatFixed(value, 2)}
                    title={`${tickers[i]} / ${tickers[j]}: ${formatFixed(value, 2)}`}
                    style={{
                      ...cellStyle(value, i === j),
                      border: cellWidth >= 12 ? `0.5px solid ${C.bg}` : undefined,
                    }}
                  >
                    {showNumbers && !(blankDiagonal && i === j) ? formatFixed(value, 2) : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
