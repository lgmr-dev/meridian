import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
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
import { C, mono, fmtCcy } from "../../theme";
import { T } from "../../i18n";

const TOOLTIP_KEYS = new Set(["p50", "p90", "p10"]);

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
      {visible.map((p, i) => (
        <div key={i} style={{ color: p.color || C.text, marginBottom: 2 }}>
          {p.name}: {fmtCcy(p.value, denomination)}
        </div>
      ))}
    </div>
  );
};

export default function ProjectionChart({ projection, denomination = "USD" }) {
  const percentiles = projection?.percentiles;
  const sample_paths = projection?.sample_paths;
  const sample_path_months = projection?.sample_path_months;
  const projection_months = projection?.projection_months;

  const chartData = useMemo(
    () =>
      percentiles
        ? percentiles.p50.map((_, i) => ({
            month: i,
            p50: percentiles.p50[i],
            p90: percentiles.p90[i],
            p10: percentiles.p10[i],
            p5_95: [percentiles.p5[i], percentiles.p95[i]],
            p10_90: [percentiles.p10[i], percentiles.p90[i]],
            p25_75: [percentiles.p25[i], percentiles.p75[i]],
          }))
        : [],
    [percentiles]
  );

  const samplePathData = useMemo(() => {
    const paths = sample_paths || [];
    const explicitMonths =
      Array.isArray(sample_path_months) &&
      paths.every((path) => Array.isArray(path) && path.length === sample_path_months.length)
        ? sample_path_months
        : null;
    return paths.map((path) =>
      path.map((v, index) => ({ month: explicitMonths?.[index] ?? index * 5, v }))
    );
  }, [sample_paths, sample_path_months]);

  if (!projection) return null;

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
        ].map((x) => (
          <div key={x.label} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span
              style={{
                width: 18,
                height: 10,
                background: x.color,
                border: `1px solid ${x.color}88`,
                display: "inline-block",
                borderRadius: 2,
              }}
            />
            <span style={{ fontSize: 13, color: C.textDim, ...mono }}>{x.label}</span>
          </div>
        ))}
      </div>

      <ResponsiveContainer width="100%" height={340}>
        <ComposedChart
          accessibilityLayer={false}
          margin={{ top: 8, right: 16, bottom: 0, left: 0 }}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" strokeOpacity={0.4} />
          <XAxis
            tickMargin={8}
            dataKey="month"
            type="number"
            domain={[0, projection_months]}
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

          {samplePathData.map((data, i) => (
            <Line
              key={`sp_${i}`}
              data={data}
              dataKey="v"
              dot={false}
              stroke={C.text}
              strokeWidth={0.5}
              strokeOpacity={0.07}
              isAnimationActive={false}
              legendType="none"
            />
          ))}

          <Area
            data={chartData}
            dataKey="p5_95"
            stroke="none"
            fill={C.p5_95}
            fillOpacity={1}
            dot={false}
            legendType="none"
            name="_p5_95"
            isAnimationActive={false}
          />
          <Area
            data={chartData}
            dataKey="p10_90"
            stroke="none"
            fill={C.p10_90}
            fillOpacity={1}
            dot={false}
            legendType="none"
            name="_p10_90"
            isAnimationActive={false}
          />
          <Area
            data={chartData}
            dataKey="p25_75"
            stroke="none"
            fill={C.p25_75}
            fillOpacity={1}
            dot={false}
            legendType="none"
            name="_p25_75"
            isAnimationActive={false}
          />

          <Line
            data={chartData}
            dataKey="p90"
            stroke={C.pine}
            strokeWidth={1.2}
            strokeDasharray="4 2"
            dot={false}
            name={T.strategyCharts.p90}
            isAnimationActive={false}
          />
          <Line
            data={chartData}
            dataKey="p10"
            stroke={C.pine + "88"}
            strokeWidth={1.2}
            strokeDasharray="4 2"
            dot={false}
            name={T.strategyCharts.p10}
            isAnimationActive={false}
          />
          <Line
            data={chartData}
            dataKey="p50"
            stroke={C.p50}
            strokeWidth={2.5}
            dot={false}
            name={T.strategyCharts.median}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
