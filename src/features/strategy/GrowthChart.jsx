import { useMemo } from "react";
import {
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { C, mono, fmtCcy } from "../../theme";
import { T } from "../../i18n";
import { comparisonDisplayName } from "./comparisonLabels";

export default function GrowthChart({
  dates,
  nominal,
  real,
  comparisons,
  showReal,
  denomination = "USD",
}) {
  const data = useMemo(() => {
    if (!dates || !nominal) return [];
    const values = showReal ? real : nominal;
    return dates.map((d, i) => {
      const row = { date: d, year: d.slice(0, 4), portfolio: values[i] };
      if (comparisons) {
        Object.entries(comparisons).forEach(([name, comp]) => {
          const arr = showReal ? comp.wealth_real : comp.wealth_nominal;
          if (arr) row[name] = arr[i];
        });
      }
      return row;
    });
  }, [dates, nominal, real, comparisons, showReal]);

  if (!data.length) return null;

  const compColors = { SPY: C.pine, "Equal Weight": C.iris };

  return (
    <div style={{ width: "100%", height: 340 }}>
      <ResponsiveContainer>
        <ComposedChart
          accessibilityLayer={false}
          data={data}
          margin={{ top: 10, right: 20, bottom: 0, left: 10 }}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" />
          <XAxis
            tickMargin={8}
            dataKey="year"
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            interval={Math.max(1, Math.floor(data.length / 12))}
          />
          <YAxis
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            tickFormatter={(v) => fmtCcy(v, denomination)}
            width={60}
          />
          <Tooltip
            isAnimationActive={false}
            itemSorter={null}
            contentStyle={{
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.text,
              ...mono,
              fontSize: 14,
            }}
            labelStyle={{ color: C.textDim }}
            formatter={(v, name) => [fmtCcy(v, denomination), name]}
            labelFormatter={(l) => l}
          />
          <Line
            type="monotone"
            dataKey="portfolio"
            stroke={C.accent}
            strokeWidth={2}
            dot={false}
            name={T.common.portfolio}
            isAnimationActive={false}
          />
          {comparisons &&
            Object.keys(comparisons).map((name) => (
              <Line
                key={name}
                type="monotone"
                dataKey={name}
                stroke={compColors[name] || C.muted}
                strokeWidth={1.5}
                strokeDasharray="4 3"
                dot={false}
                name={comparisonDisplayName(name)}
                isAnimationActive={false}
              />
            ))}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
