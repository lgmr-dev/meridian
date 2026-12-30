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
import { C, mono } from "../../theme";
import { getActiveLocale } from "../../i18n";
import { finiteAdd, finiteMultiply, finiteSubtract } from "../../utils/finiteMath";

const CURRENCY_COLOR_TOKENS = {
  EUR: "accent",
  BRL: "accent3",
  USD: "iris",
};

function fmtCur(v, currency) {
  if (!Number.isFinite(Number(v))) return "\u2014";
  const compact = Math.abs(Number(v)) >= 1000;
  return new Intl.NumberFormat(getActiveLocale(), {
    style: "currency",
    currency,
    notation: compact ? "compact" : "standard",
    minimumFractionDigits: compact ? 1 : 0,
    maximumFractionDigits: compact ? 1 : 0,
  }).format(Number(v));
}

export function computePaddedDomain(values) {
  const finite = (values || []).filter(Number.isFinite);
  if (!finite.length) return undefined;

  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const scaledMax = finiteMultiply(Math.abs(max), min === max ? 0.08 : 0.01);
  const span = min === max ? 0 : finiteSubtract(max, min);
  const scaledSpan = min === max ? 0 : finiteMultiply(span, 0.08);
  if (scaledMax === null || scaledSpan === null) return undefined;
  const pad = Math.max(scaledSpan, scaledMax, 1);
  const lower = finiteSubtract(min, pad);
  const upper = finiteAdd(max, pad);
  if (lower === null || upper === null) return undefined;

  return [lower, upper];
}

export default function NetWorthChart({
  snapshots,
  displayCurrencies,
  privacy,
  compact = false,
  ariaLabel = "Net worth over time",
}) {
  const chartCurrencies = useMemo(() => {
    const currencies = displayCurrencies || [];
    if (!compact) return currencies;
    return currencies[0] ? [currencies[0]] : [];
  }, [compact, displayCurrencies]);

  const data = useMemo(() => {
    if (!snapshots || !snapshots.length || !chartCurrencies.length) return [];
    return snapshots.map((s) => {
      const row = { label: s.label, date: s.date };
      for (const cur of chartCurrencies) {
        const value = s.totals?.[cur];
        row[cur] = typeof value === "number" && Number.isFinite(value) ? value : null;
      }
      return row;
    });
  }, [snapshots, chartCurrencies]);

  if (!data.length) return null;

  const fmt = (v, cur) => (privacy ? "\u2022\u2022\u2022" : fmtCur(v, cur));
  const accessibleData = data
    .map(
      (row) =>
        `${row.label}: ${chartCurrencies
          .map(
            (currency) =>
              `${currency} ${row[currency] == null ? "—" : fmt(row[currency], currency)}`
          )
          .join(", ")}`
    )
    .join("; ");
  const xInterval = Math.max(0, Math.floor(data.length / (compact ? 3 : 8)) - 1);

  return (
    <div
      role="img"
      aria-label={ariaLabel}
      aria-description={accessibleData}
      style={{
        width: "100%",
        height: compact ? 170 : Math.max(220, chartCurrencies.length * 220),
        display: "grid",
        gridTemplateRows: `repeat(${chartCurrencies.length}, minmax(0, 1fr))`,
      }}
    >
      {chartCurrencies.map((currency) => (
        <ResponsiveContainer key={currency}>
          <ComposedChart
            accessibilityLayer={false}
            data={data}
            margin={
              compact
                ? { top: 6, right: 32, bottom: 0, left: 0 }
                : { top: 10, right: 20, bottom: 5, left: 20 }
            }
          >
            <CartesianGrid
              yAxisId={currency}
              stroke={compact ? C.border + "66" : C.border}
              strokeDasharray="3 3"
              vertical={!compact}
            />
            <XAxis
              dataKey="label"
              tick={{ fill: C.textDim, fontSize: compact ? 10 : 12, ...mono }}
              interval={xInterval}
              angle={compact ? 0 : -30}
              textAnchor={compact ? "middle" : "end"}
              height={compact ? 24 : 55}
            />
            <YAxis
              yAxisId={currency}
              tick={{ fill: C.textDim, fontSize: compact ? 10 : 13, ...mono }}
              tickFormatter={(v) => fmt(v, currency)}
              tickCount={compact ? 3 : 5}
              width="auto"
              domain={computePaddedDomain(data.map((row) => row[currency]))}
            />
            <Tooltip
              isAnimationActive={false}
              itemSorter={null}
              contentStyle={{
                background: C.panel,
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                ...mono,
                fontSize: 14,
              }}
              labelStyle={{ color: C.textDim }}
              formatter={(v) => [fmt(v, currency), currency]}
            />
            <Line
              yAxisId={currency}
              type="monotone"
              dataKey={currency}
              stroke={C[CURRENCY_COLOR_TOKENS[currency]] || C.accent}
              strokeWidth={2}
              dot={{ r: compact ? 2 : 3, fill: C[CURRENCY_COLOR_TOKENS[currency]] || C.accent }}
              activeDot={{ r: 3 }}
              name={currency}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      ))}
    </div>
  );
}
