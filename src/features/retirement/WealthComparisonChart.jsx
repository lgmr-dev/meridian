import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
  Line,
  ComposedChart,
} from "recharts";
import { C, mono, sans, fmt, fmtCcy } from "../../theme";
import { T } from "../../i18n";

const SR_ONLY = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

export function buildWealthComparisonChartData(buyPath, rentPath) {
  if (!buyPath || !rentPath) return [];
  const data = [];
  for (let i = 0; i < buyPath.length; i += 12) {
    const b = buyPath[i];
    const r = rentPath[i];
    if (!b || !r) continue;
    const buyNW = b.total_net_worth_after_sale ?? b.total_net_worth;
    data.push({
      year: b.month / 12,
      buyNW,
      rentNW: r.total_net_worth,
      diff: buyNW - r.total_net_worth,
    });
  }
  const last = buyPath.length - 1;
  if (buyPath[last] && rentPath[last]) {
    const buyNW = buyPath[last].total_net_worth_after_sale ?? buyPath[last].total_net_worth;
    const rentNW = rentPath[last].total_net_worth;
    const finalPoint = {
      year: buyPath[last].month / 12,
      buyNW,
      rentNW,
      diff: buyNW - rentNW,
    };
    if (last % 12 === 0 && data.length > 0) {
      data[data.length - 1] = finalPoint;
    } else {
      data.push(finalPoint);
    }
  }
  return data;
}

export default function WealthComparisonChart({ buyPath, rentPath, breakevenMonth, baseCurrency }) {
  const chartData = useMemo(() => {
    return buildWealthComparisonChartData(buyPath, rentPath);
  }, [buyPath, rentPath]);

  if (!chartData.length) return null;

  const beYear = breakevenMonth != null ? breakevenMonth / 12 : null;
  const f = (v) => (baseCurrency ? fmtCcy(v, baseCurrency) : fmt(v));

  const tt = T.retirement.realEstate.results;

  return (
    <div style={{ marginBottom: 32 }}>
      <div
        style={{
          fontSize: 13,
          color: C.textDim,
          ...mono,
          letterSpacing: "normal",
          marginBottom: 8,
        }}
      >
        {tt.wealthComparison}
      </div>
      <div style={{ display: "flex", gap: 16, marginBottom: 8 }}>
        {[
          { color: C.accent3, label: tt.buyNetWorth },
          { color: C.accent2, label: tt.rentNetWorth },
        ].map((x) => (
          <div key={x.label} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span
              style={{
                width: 18,
                height: 3,
                background: x.color,
                display: "inline-block",
                borderRadius: 1,
              }}
            />
            <span style={{ fontSize: 13, color: C.textDim, ...mono }}>{x.label}</span>
          </div>
        ))}
      </div>
      <ResponsiveContainer width="100%" height={300}>
        <ComposedChart
          accessibilityLayer
          role="application"
          aria-label={tt.wealthComparison}
          title={tt.wealthComparison}
          desc={tt.wealthComparisonDescription.replace("{keyboardHint}", tt.chartKeyboardHint)}
          data={chartData}
          margin={{ top: 8, right: 16, bottom: 0, left: 0 }}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" strokeOpacity={0.4} />
          <XAxis
            dataKey="year"
            tickFormatter={(v) => `${T.common.yearShort}${Math.round(v)}`}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
          />
          <YAxis
            tickFormatter={(v) => f(v)}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
            width={70}
          />
          <Tooltip
            isAnimationActive={false}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const d = payload[0]?.payload;
              if (!d) return null;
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
                    {tt.year} {formatFixed(d.year, 1)}
                  </div>
                  <div style={{ color: C.accent3, marginBottom: 2 }}>
                    {tt.buyNetWorth}: {f(d.buyNW)}
                  </div>
                  <div style={{ color: C.accent2, marginBottom: 2 }}>
                    {tt.rentNetWorth}: {f(d.rentNW)}
                  </div>
                  <div style={{ color: d.diff >= 0 ? C.accent3 : C.danger }}>
                    {tt.delta}: {f(d.diff)}
                  </div>
                </div>
              );
            }}
          />
          {beYear != null && (
            <ReferenceLine
              x={beYear}
              stroke={C.accent}
              strokeDasharray="4 2"
              strokeOpacity={0.6}
              label={{
                value: tt.breakEven,
                position: "top",
                fill: C.accent,
                fontSize: 12,
                fontFamily: sans.fontFamily,
              }}
            />
          )}
          <Line
            dataKey="rentNW"
            stroke={C.accent2}
            strokeWidth={2}
            dot={false}
            name={tt.rentNetWorth}
            isAnimationActive={false}
          />
          <Line
            dataKey="buyNW"
            stroke={C.accent3}
            strokeWidth={2}
            dot={false}
            name={tt.buyNetWorth}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
      <table style={SR_ONLY} aria-label={tt.wealthComparisonSummary}>
        <thead>
          <tr>
            <th>{tt.year}</th>
            <th>{tt.buyNetWorth}</th>
            <th>{tt.rentNetWorth}</th>
            <th>{tt.delta}</th>
          </tr>
        </thead>
        <tbody>
          {chartData.map((row) => (
            <tr key={row.year}>
              <td>{formatFixed(row.year, 1)}</td>
              <td>{f(row.buyNW)}</td>
              <td>{f(row.rentNW)}</td>
              <td>{f(row.diff)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
