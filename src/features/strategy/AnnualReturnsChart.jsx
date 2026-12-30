import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ReferenceLine,
} from "recharts";
import { C, mono, pct } from "../../theme";
import { T } from "../../i18n";

export default function AnnualReturnsChart({ annualReturns }) {
  const data = useMemo(() => {
    if (!annualReturns) return [];
    return annualReturns.map((r) => ({
      year: String(r.year),
      displayYear: `${r.year}${r.is_partial ? "*" : ""}`,
      return: r.return,
      months: r.months,
      isPartial: r.is_partial,
    }));
  }, [annualReturns]);

  if (!data.length) return null;

  return (
    <div style={{ width: "100%", height: 220 }}>
      <ResponsiveContainer>
        <BarChart
          accessibilityLayer={false}
          data={data}
          margin={{ top: 10, right: 20, bottom: 0, left: 10 }}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" />
          <XAxis
            tickMargin={8}
            dataKey="displayYear"
            tick={{ fill: C.textDim, fontSize: 12, ...mono }}
            interval={Math.max(0, Math.floor(data.length / 15))}
          />
          <YAxis
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            tickFormatter={(v) => `${formatFixed(v * 100, 0)}%`}
            width={45}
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
            formatter={(v, _name, item) => [
              pct(v),
              item?.payload?.isPartial
                ? `${T.backtest.returnLabel} (${T.backtest.partialYear}, ${item.payload.months} ${item.payload.months === 1 ? T.common.month : T.common.months})`
                : T.backtest.returnLabel,
            ]}
          />
          <ReferenceLine y={0} stroke={C.muted} strokeWidth={1} />
          <Bar dataKey="return" isAnimationActive={false} radius={[2, 2, 0, 0]}>
            {data.map((entry, i) => (
              <Cell
                key={i}
                fill={entry.return >= 0 ? C.success : C.danger}
                fillOpacity={entry.isPartial ? 0.55 : 1}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
