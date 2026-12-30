import { useMemo } from "react";
import { formatFixed, formatRounded } from "../../utils/localeNumber";
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Area,
  ComposedChart,
  Line,
} from "recharts";
import { C, mono, sans, fmtCcy } from "../../theme";
import { T } from "../../i18n";
import { buildMonteCarloChartData, monteCarloMilestoneMonths } from "./mcBacktestChartData";

const TOOLTIP_KEYS = new Set(["p50", "p90", "p10", "contributions"]);

const CustomTooltip = ({ active, payload, label, denomination }) => {
  if (!active || !payload?.length) return null;
  const yr = formatFixed(label / 12, 1);
  const visible = payload.filter((p) => TOOLTIP_KEYS.has(p.dataKey));
  if (!visible.length) return null;
  return (
    <div
      style={{
        background: C.panel,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        padding: "10px 14px",
        ...mono,
        fontSize: 14,
      }}
    >
      <div style={{ color: C.textDim, marginBottom: 8 }}>
        {T.common.year} {yr}
      </div>
      {visible.map((p) => (
        <div key={p.dataKey} style={{ color: p.color || C.text, marginBottom: 2 }}>
          {p.name}: {fmtCcy(p.value, denomination)}
        </div>
      ))}
    </div>
  );
};

export default function MCBacktestChart({ mcResult, denomination = "USD" }) {
  const chartData = useMemo(() => buildMonteCarloChartData(mcResult), [mcResult]);
  const milestoneRows = useMemo(
    () =>
      monteCarloMilestoneMonths(mcResult?.simulation_months)
        .map((month) => chartData[month])
        .filter(Boolean),
    [chartData, mcResult?.simulation_months]
  );
  const samplePathCount = Array.isArray(mcResult?.sample_paths) ? mcResult.sample_paths.length : 0;
  const hasContributions = chartData.some((row) => Number.isFinite(row.contributions));

  if (!mcResult) return null;

  return (
    <div>
      <div
        style={{
          display: "flex",
          gap: 16,
          marginBottom: 8,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        {[
          { color: C.text + "18", label: T.strategyCharts.samplePaths },
          { color: C.p5_95, label: T.strategyCharts.p5_95 },
          { color: C.p10_90, label: T.strategyCharts.p10_90 },
          { color: C.p25_75, label: T.strategyCharts.p25_75 },
          { color: C.p50, label: T.strategyCharts.median },
          ...(hasContributions
            ? [{ color: C.accent2, label: T.strategyCharts.cumulativeContributions }]
            : []),
        ].map((item) => (
          <div key={item.label} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span
              style={{
                width: 18,
                height: 10,
                background: item.color,
                border: `1px solid ${item.color}88`,
                display: "inline-block",
                borderRadius: 2,
              }}
            />
            <span style={{ fontSize: 13, color: C.textDim, ...mono }}>{item.label}</span>
          </div>
        ))}
      </div>

      <ResponsiveContainer width="100%" height={340}>
        <ComposedChart
          accessibilityLayer={false}
          data={chartData}
          margin={{ top: 8, right: 16, bottom: 0, left: 0 }}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" strokeOpacity={0.4} />
          <XAxis
            tickMargin={8}
            dataKey="month"
            type="number"
            domain={[0, mcResult.simulation_months]}
            tickFormatter={(v) => `${T.common.yearShort}${Math.round(v / 12)}`}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
          />
          <YAxis
            tickFormatter={(v) => fmtCcy(v, denomination)}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
            width={68}
          />
          <Tooltip
            isAnimationActive={false}
            content={<CustomTooltip denomination={denomination} />}
          />

          {Array.from({ length: samplePathCount }, (_, index) => (
            <Line
              key={`sp_${index}`}
              dataKey={`sample_${index}`}
              connectNulls
              dot={false}
              activeDot={false}
              tooltipType="none"
              stroke={C.text}
              strokeWidth={0.5}
              strokeOpacity={0.07}
              isAnimationActive={false}
              legendType="none"
            />
          ))}

          <Area
            dataKey="p5_95"
            stroke="none"
            fill={C.p5_95}
            fillOpacity={1}
            dot={false}
            tooltipType="none"
            legendType="none"
            name="_p5_95"
            isAnimationActive={false}
          />
          <Area
            dataKey="p10_90"
            stroke="none"
            fill={C.p10_90}
            fillOpacity={1}
            dot={false}
            tooltipType="none"
            legendType="none"
            name="_p10_90"
            isAnimationActive={false}
          />
          <Area
            dataKey="p25_75"
            stroke="none"
            fill={C.p25_75}
            fillOpacity={1}
            dot={false}
            tooltipType="none"
            legendType="none"
            name="_p25_75"
            isAnimationActive={false}
          />

          <Line
            dataKey="p90"
            stroke={C.pine}
            strokeWidth={1.2}
            strokeDasharray="4 2"
            dot={false}
            name={T.strategyCharts.p90}
            isAnimationActive={false}
          />
          <Line
            dataKey="p10"
            stroke={C.pine + "88"}
            strokeWidth={1.2}
            strokeDasharray="4 2"
            dot={false}
            name={T.strategyCharts.p10}
            isAnimationActive={false}
          />
          <Line
            dataKey="p50"
            stroke={C.p50}
            strokeWidth={2.5}
            dot={false}
            name={T.strategyCharts.median}
            isAnimationActive={false}
          />
          {hasContributions && (
            <Line
              dataKey="contributions"
              stroke={C.accent2}
              strokeWidth={1.5}
              strokeDasharray="6 3"
              dot={false}
              name={T.strategyCharts.cumulativeContributions}
              isAnimationActive={false}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>

      {milestoneRows.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 12, color: C.textDim, marginBottom: 6, ...sans }}>
            {T.strategyCharts.progressionTitle}
          </div>
          <div style={{ overflowX: "auto" }}>
            <table
              aria-label={T.strategyCharts.progressionTitle}
              style={{ width: "100%", minWidth: 420, borderCollapse: "collapse" }}
            >
              <thead>
                <tr>
                  {[
                    T.common.year,
                    T.strategyCharts.p10,
                    T.strategyCharts.median,
                    T.strategyCharts.p90,
                    ...(hasContributions ? [T.strategyCharts.cumulativeContributions] : []),
                  ].map((label) => (
                    <th
                      key={label}
                      style={{
                        padding: "6px 8px",
                        borderBottom: `1px solid ${C.border}`,
                        color: C.textDim,
                        fontSize: 12,
                        fontWeight: 510,
                        textAlign: label === T.common.year ? "left" : "right",
                        ...sans,
                      }}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {milestoneRows.map((row) => (
                  <tr key={row.month}>
                    <td
                      style={{
                        padding: "6px 8px",
                        borderBottom: `1px solid ${C.border}`,
                        color: C.text,
                        fontSize: 13,
                        textAlign: "left",
                        ...mono,
                      }}
                    >
                      {formatRounded(row.month / 12, 1)}
                    </td>
                    {[
                      row.p10,
                      row.p50,
                      row.p90,
                      ...(hasContributions ? [row.contributions] : []),
                    ].map((value, index) => (
                      <td
                        key={index}
                        style={{
                          padding: "6px 8px",
                          borderBottom: `1px solid ${C.border}`,
                          color: index === 1 ? C.text : C.textDim,
                          fontSize: 13,
                          textAlign: "right",
                          ...mono,
                        }}
                      >
                        {fmtCcy(value, denomination)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ marginTop: 6, color: C.muted, fontSize: 11, lineHeight: 1.45, ...sans }}>
            {T.strategyCharts.progressionNote}
          </div>
        </div>
      )}
    </div>
  );
}
