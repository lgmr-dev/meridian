import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ReferenceLine,
  CartesianGrid,
} from "recharts";
import { C, mono } from "../../theme";
import { T } from "../../i18n";

export default function LeverageDriftChart({ leverageHistory, dates, maintenanceMargin = 0.25 }) {
  const data = useMemo(() => {
    if (!leverageHistory || !dates) return [];
    const leverageAfterInitial = leverageHistory.slice(1);
    return dates.map((d, i) => ({
      date: d,
      leverage: leverageAfterInitial[i] ?? leverageHistory[i],
    }));
  }, [leverageHistory, dates]);

  if (!data.length) return null;

  const marginCallLev = maintenanceMargin > 0 ? 1.0 / maintenanceMargin : 0;
  const maxLev = Math.max(...data.map((d) => d.leverage), 2.0, marginCallLev);

  return (
    <ResponsiveContainer width="100%" height={220}>
      <LineChart
        accessibilityLayer={false}
        data={data}
        margin={{ top: 8, right: 16, bottom: 4, left: 8 }}
      >
        <CartesianGrid strokeDasharray="3 3" stroke={C.border} />
        <XAxis
          tickMargin={8}
          dataKey="date"
          tick={{ fontSize: 12, fill: C.textDim, ...mono }}
          tickLine={false}
          axisLine={{ stroke: C.border }}
          interval="preserveStartEnd"
          minTickGap={60}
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
          formatter={(v) => [`${formatFixed(v, 2)}×`, T.optimize?.leverage || "Leverage"]}
          labelFormatter={(l) => l}
          isAnimationActive={false}
        />
        {marginCallLev > 0 && (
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
        <Line
          type="monotone"
          dataKey="leverage"
          stroke={C.accent2}
          dot={false}
          strokeWidth={1.5}
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
