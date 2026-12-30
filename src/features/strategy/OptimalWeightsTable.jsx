import { useMemo, useState, useEffect } from "react";
import { formatFixed } from "../../utils/localeNumber";
import { C, mono } from "../../theme";
import { T } from "../../i18n";
import { RESULT_INFO } from "../../constants";
import InfoTip from "../../components/ui/InfoTip";
import { fetchTickerValidation } from "../../utils/tickerValidation";

export default function OptimalWeightsTable({
  optimalWeights,
  weightUncertainty = null,
  dataSource = "yfinance",
}) {
  const [names, setNames] = useState({});
  const hasJointScenarios =
    weightUncertainty?.method === "observed_bootstrap_portfolios_by_pc1_score";

  const sorted = useMemo(() => {
    if (!optimalWeights) return [];
    return Object.entries(optimalWeights)
      .map(([ticker, w]) => ({ ticker, ...w }))
      .sort((a, b) => (b.weight ?? b.median) - (a.weight ?? a.median));
  }, [optimalWeights]);
  const tickerKey = useMemo(() => sorted.map((w) => w.ticker).join(","), [sorted]);

  useEffect(() => {
    if (!sorted.length) return;
    const tickers = sorted.map((w) => w.ticker);
    let cancelled = false;
    Promise.all(
      tickers.map((t) =>
        fetchTickerValidation(t, dataSource)
          .then((d) => [t, d.valid ? d.name : null])
          .catch(() => [t, null])
      )
    ).then((pairs) => {
      if (cancelled) return;
      const map = {};
      for (const [t, name] of pairs) if (name) map[t] = name;
      setNames(map);
    });
    return () => {
      cancelled = true;
    };
  }, [tickerKey, sorted, dataSource]);

  const totalWeight = useMemo(
    () => sorted.reduce((s, w) => s + (w.weight ?? w.median ?? 0), 0),
    [sorted]
  );
  const isLeveraged = totalWeight > 1.005;

  const maxWeight = useMemo(
    () =>
      Math.max(
        ...sorted.map((w) => Math.max(w.weight ?? 0, w.p10 ?? 0, w.median ?? 0, w.p90 ?? 0)),
        0.01
      ),
    [sorted]
  );

  if (!sorted.length) return null;

  const cellStyle = {
    padding: "7px 10px",
    borderBottom: `1px solid ${C.border}`,
    ...mono,
    fontSize: 14,
    color: C.text,
  };

  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th
              style={{
                ...cellStyle,
                color: C.accent,
                fontWeight: 590,
                borderBottom: `2px solid ${C.border}`,
                textAlign: "left",
              }}
            >
              {T.optimize.weightsTableTicker}
            </th>
            <th
              style={{
                ...cellStyle,
                color: C.accent,
                fontWeight: 590,
                borderBottom: `2px solid ${C.border}`,
                textAlign: "right",
              }}
            >
              {T.optimize.weightsTableWeight}
            </th>
            <th
              style={{
                ...cellStyle,
                color: C.accent,
                fontWeight: 590,
                borderBottom: `2px solid ${C.border}`,
                textAlign: "left",
                width: "50%",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center" }}>
                <InfoTip
                  text={
                    hasJointScenarios
                      ? RESULT_INFO.allocationJointScenarios
                      : RESULT_INFO.allocationBar
                  }
                />
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((w) => {
            const weight = w.weight ?? w.median;
            const p10 = w.p10 ?? weight;
            const median = w.median ?? weight;
            const p90 = w.p90 ?? weight;
            const jointScenarioPoints = [
              {
                key: "low",
                label: T.optimize.weightsTableJointLow,
                value: p10,
                color: C.textDim,
              },
              {
                key: "median",
                label: T.optimize.weightsTableJointMedian,
                value: median,
                color: C.pine,
              },
              {
                key: "high",
                label: T.optimize.weightsTableJointHigh,
                value: p90,
                color: C.accent2,
              },
            ];
            return (
              <tr key={w.ticker}>
                <td style={{ ...cellStyle, color: C.accent, fontWeight: 510 }}>
                  {w.ticker}
                  {names[w.ticker] && (
                    <div style={{ fontSize: 12, color: C.textDim, fontWeight: 400, marginTop: 1 }}>
                      {names[w.ticker]}
                    </div>
                  )}
                </td>
                <td style={{ ...cellStyle, textAlign: "right", fontWeight: 510 }}>
                  {formatFixed(weight * 100, 1)}%
                </td>
                <td style={{ ...cellStyle, width: "50%" }}>
                  <div
                    style={{ position: "relative", height: 18, background: C.bg, borderRadius: 3 }}
                  >
                    {hasJointScenarios ? (
                      jointScenarioPoints.map((point) => (
                        <div
                          key={point.key}
                          aria-label={T.optimize.jointScenarioAria
                            .replace("{scenario}", point.label)
                            .replace("{weight}", formatFixed(point.value * 100, 1))}
                          style={{
                            position: "absolute",
                            left: `${(point.value / maxWeight) * 100}%`,
                            top: 1,
                            width: 2,
                            height: 16,
                            background: point.color,
                            borderRadius: 1,
                            transform: "translateX(-1px)",
                          }}
                        />
                      ))
                    ) : (
                      <div
                        style={{
                          position: "absolute",
                          left: `${(Math.min(p10, p90) / maxWeight) * 100}%`,
                          width: `${(Math.abs(p90 - p10) / maxWeight) * 100}%`,
                          height: "100%",
                          background: C.pine + "30",
                          borderRadius: 6,
                        }}
                      />
                    )}
                    <div
                      style={{
                        position: "absolute",
                        left: 0,
                        width: `${(weight / maxWeight) * 100}%`,
                        height: "100%",
                        background: C.accent + "33",
                        borderRadius: 6,
                      }}
                    />
                    {weight > 0.02 && (
                      <div
                        style={{
                          position: "absolute",
                          left: `${Math.min((weight / maxWeight) * 100, 92)}%`,
                          top: "50%",
                          transform: "translate(-100%, -50%)",
                          fontSize: 12,
                          color: C.text,
                          ...mono,
                          padding: "0 4px",
                        }}
                      >
                        {formatFixed(weight * 100, 0)}%
                      </div>
                    )}
                  </div>
                  {hasJointScenarios ? (
                    <div style={{ fontSize: 11, color: C.muted, marginTop: 1, ...mono }}>
                      {T.optimize.jointScenarioInline
                        .replace("{low}", formatFixed(p10 * 100, 1))
                        .replace("{median}", formatFixed(median * 100, 1))
                        .replace("{high}", formatFixed(p90 * 100, 1))}
                    </div>
                  ) : (
                    Math.abs(p90 - p10) > 0.005 && (
                      <div style={{ fontSize: 11, color: C.muted, marginTop: 1, ...mono }}>
                        {formatFixed(Math.min(p10, p90) * 100, 1)}
                        {"\u2013"}
                        {formatFixed(Math.max(p10, p90) * 100, 1)}%
                      </div>
                    )
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td
              style={{
                ...cellStyle,
                fontWeight: 590,
                borderBottom: "none",
                borderTop: `2px solid ${C.border}`,
              }}
            >
              {T.common.total}
            </td>
            <td
              style={{
                ...cellStyle,
                textAlign: "right",
                fontWeight: 590,
                borderBottom: "none",
                borderTop: `2px solid ${C.border}`,
                color: isLeveraged ? C.accent2 : C.text,
              }}
            >
              {formatFixed(totalWeight * 100, 1)}%
              {isLeveraged && (
                <span
                  style={{
                    fontSize: 11,
                    marginLeft: 6,
                    color: C.accent2,
                    fontWeight: 510,
                  }}
                >
                  {T.common.leveraged}
                </span>
              )}
            </td>
            <td
              style={{
                ...cellStyle,
                borderBottom: "none",
                borderTop: `2px solid ${C.border}`,
              }}
            />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
