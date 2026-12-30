import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  ComposedChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { C, mono, pct } from "../../theme";
import { T } from "../../i18n";
import { comparisonDisplayName } from "./comparisonLabels";

export default function DrawdownChart({ dates, drawdown, comparisons }) {
  const data = useMemo(() => {
    if (!dates || !drawdown) return [];
    return dates.map((d, i) => {
      const row = { date: d, year: d.slice(0, 4), portfolio: drawdown[i] };
      if (comparisons) {
        Object.entries(comparisons).forEach(([name, comp]) => {
          if (comp.drawdown) row[name] = comp.drawdown[i];
        });
      }
      return row;
    });
  }, [dates, drawdown, comparisons]);

  if (!data.length) return null;

  const compColors = { SPY: C.pine, "Equal Weight": C.iris };

  return (
    <div style={{ width: "100%", height: 220 }}>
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
            tickFormatter={(v) => `${formatFixed(v * 100, 0)}%`}
            width={50}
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
            formatter={(v, name) => [pct(v), name]}
          />
          <defs>
            <linearGradient id="ddGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={C.danger} stopOpacity={0.05} />
              <stop offset="100%" stopColor={C.danger} stopOpacity={0.35} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey="portfolio"
            stroke={C.danger}
            strokeWidth={1.5}
            fill="url(#ddGrad)"
            dot={false}
            name={T.common.portfolio}
            isAnimationActive={false}
          />
          {comparisons &&
            Object.keys(comparisons).map((name) => (
              <Area
                key={name}
                type="monotone"
                dataKey={name}
                stroke={compColors[name] || C.muted}
                strokeWidth={1}
                fill="none"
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
