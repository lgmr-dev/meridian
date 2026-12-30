import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Area,
  Line,
  ComposedChart,
} from "recharts";
import { C, mono, fmt, fmtCcy } from "../../theme";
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

export default function CashFlowWaterfallChart({ buyPath, rentPath, baseCurrency }) {
  const chartData = useMemo(() => {
    if (!buyPath || !rentPath) return [];
    const data = [];
    for (let i = 0; i < buyPath.length; i += 12) {
      const b = buyPath[i];
      const r = rentPath[i];
      if (!b || !r) continue;
      data.push({
        year: b.month / 12,
        equity: b.property_equity,
        portfolio: b.investment_portfolio,
        mortgageDebt: -Math.max(b.mortgage_balance, 0),
        rentNW: r.total_net_worth,
      });
    }
    return data;
  }, [buyPath, rentPath]);

  if (!chartData.length) return null;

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
        {tt.cashFlowWaterfall}
      </div>
      <div style={{ display: "flex", gap: 16, marginBottom: 8, flexWrap: "wrap" }}>
        {[
          { color: C.accent3, label: tt.propertyEquity },
          { color: C.iris, label: tt.investmentPortfolio },
          { color: C.accent2, label: tt.rentNetWorth, dashed: true },
        ].map((x) => (
          <div key={x.label} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span
              style={{
                width: 18,
                height: 3,
                background: x.color,
                display: "inline-block",
                borderRadius: 1,
                borderTop: x.dashed ? `2px dashed ${x.color}` : "none",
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
          aria-label={tt.cashFlowWaterfall}
          title={tt.cashFlowWaterfall}
          desc={tt.cashFlowWaterfallDescription.replace("{keyboardHint}", tt.chartKeyboardHint)}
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
                    {tt.year} {formatFixed(d.year, 0)}
                  </div>
                  <div style={{ color: C.accent3, marginBottom: 2 }}>
                    {tt.propertyEquity}: {f(d.equity)}
                  </div>
                  <div style={{ color: C.iris, marginBottom: 2 }}>
                    {tt.investmentPortfolio}: {f(d.portfolio)}
                  </div>
                  <div style={{ color: C.danger, marginBottom: 2 }}>
                    {tt.mortgageBalance}: {f(d.mortgageDebt)}
                  </div>
                  <div style={{ color: C.accent2 }}>
                    {tt.rentNetWorth}: {f(d.rentNW)}
                  </div>
                </div>
              );
            }}
          />
          <Area
            dataKey="equity"
            stackId="buy"
            fill={C.accent3}
            fillOpacity={0.3}
            stroke={C.accent3}
            strokeWidth={1}
            isAnimationActive={false}
            name={tt.propertyEquity}
          />
          <Area
            dataKey="portfolio"
            stackId="buy"
            fill={C.iris}
            fillOpacity={0.3}
            stroke={C.iris}
            strokeWidth={1}
            isAnimationActive={false}
            name={tt.investmentPortfolio}
          />
          <Line
            dataKey="rentNW"
            stroke={C.accent2}
            strokeWidth={2}
            strokeDasharray="6 3"
            dot={false}
            isAnimationActive={false}
            name={tt.rentNetWorth}
          />
        </ComposedChart>
      </ResponsiveContainer>
      <table style={SR_ONLY} aria-label={tt.cashFlowWaterfallSummary}>
        <thead>
          <tr>
            <th>{tt.year}</th>
            <th>{tt.propertyEquity}</th>
            <th>{tt.investmentPortfolio}</th>
            <th>{tt.mortgageBalance}</th>
            <th>{tt.rentNetWorth}</th>
          </tr>
        </thead>
        <tbody>
          {chartData.map((row) => (
            <tr key={row.year}>
              <td>{formatFixed(row.year, 0)}</td>
              <td>{f(row.equity)}</td>
              <td>{f(row.portfolio)}</td>
              <td>{f(row.mortgageDebt)}</td>
              <td>{f(row.rentNW)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
