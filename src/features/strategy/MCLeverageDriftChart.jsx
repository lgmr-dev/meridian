import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ReferenceLine,
  CartesianGrid,
} from "recharts";
import { C, mono } from "../../theme";
import { T } from "../../i18n";

export default function MCLeverageDriftChart({ percentiles, maintenanceMargin = 0.25 }) {
  const data = useMemo(() => {
    if (!percentiles || !percentiles.p50) return [];
    const p10 = percentiles.p10 || [];
    const p50 = percentiles.p50;
    const p90 = percentiles.p90 || [];
    return p50.map((med, i) => ({
      month: i,
      p10: p10[i],
      p50: med,
      p90: p90[i],
      band: [p10[i] ?? med, p90[i] ?? med],
    }));
  }, [percentiles]);

  if (!data.length) return null;

  const marginCallLev = maintenanceMargin > 0 ? 1.0 / maintenanceMargin : 0;
  const maxObserved = Math.max(...data.map((d) => d.p90 ?? d.p50 ?? 0));
  const maxLev = Math.max(maxObserved, 2.5, marginCallLev * 1.05);

  return (
    <ResponsiveContainer width="100%" height={240}>
      <ComposedChart
        accessibilityLayer={false}
        data={data}
        margin={{ top: 8, right: 16, bottom: 4, left: 8 }}
      >
        <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
        <XAxis
          dataKey="month"
          tick={{ fontSize: 12, fill: C.textDim, ...mono }}
          tickLine={false}
          axisLine={{ stroke: C.border }}
          interval="preserveStartEnd"
          minTickGap={60}
          tickFormatter={(m) => (m % 12 === 0 ? `${T.common.yearShort}${m / 12}` : "")}
        />
        <YAxis
          tick={{ fontSize: 12, fill: C.textDim, ...mono }}
          tickLine={false}
          axisLine={{ stroke: C.border }}
          domain={[0, Math.ceil(maxLev * 10) / 10]}
          tickFormatter={(v) => `${formatFixed(v, 1)}×`}
        />
        <Tooltip
          itemSorter={null}
          contentStyle={{
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            ...mono,
            fontSize: 13,
          }}
          isAnimationActive={false}
          formatter={(v, name) => {
            if (Array.isArray(v)) return null;
            return [`${formatFixed(v ?? 0, 2)}×`, name];
          }}
          labelFormatter={(m) => `${T.optimize?.month || "Month"} ${m}`}
        />
        {marginCallLev > 0 && marginCallLev <= maxLev && (
          <ReferenceLine
            y={marginCallLev}
            stroke={C.danger}
            strokeDasharray="4 4"
            label={{
              value: `${T.optimize?.marginCallAt || "Margin call"} ${formatFixed(marginCallLev, 1)}×`,
              position: "insideTopRight",
              fill: C.danger,
              fontSize: 12,
              ...mono,
            }}
          />
        )}
        <ReferenceLine y={1.0} stroke={C.muted} strokeDasharray="2 4" />
        <Area
          type="monotone"
          dataKey="band"
          stroke="none"
          fill={C.pine || C.accent}
          fillOpacity={0.18}
          isAnimationActive={false}
          name={T.optimize?.leverageP10P90 || "p10–p90 band"}
          activeDot={false}
          legendType="none"
          tooltipType="none"
        />
        <Line
          type="monotone"
          dataKey="p50"
          stroke={C.accent}
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
          name={T.optimize?.leverageMedian || "Median leverage"}
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
