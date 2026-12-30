import { useMemo } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  Cell,
} from "recharts";
import { C, mono } from "../../theme";
import { getActiveLocale } from "../../i18n";
import { formatPercent } from "./formatPercent";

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

export default function VariationChart({
  variations,
  currency,
  privacy,
  compact = false,
  ariaLabel = "Net worth change by period",
}) {
  const data = useMemo(() => {
    if (!variations || !variations.length) return [];
    return variations.map((v) => ({
      label: v.label,
      value: Number.isFinite(v.deltas?.[currency]) ? (privacy ? 1 : v.deltas[currency]) : null,
      pct: Number.isFinite(v.pctChanges?.[currency]) ? v.pctChanges[currency] : null,
    }));
  }, [variations, currency, privacy]);

  const fmt = (v, cur) => (privacy ? "\u2022\u2022\u2022" : fmtCur(v, cur));
  const accessibleData = data
    .map(
      (row) =>
        `${row.label}: ${row.value == null ? "—" : fmt(row.value, currency)} ${currency}; ${
          privacy || row.pct == null ? (privacy ? "•••" : "—") : formatPercent(row.pct)
        }`
    )
    .join("; ");

  if (!data.length) return null;

  return (
    <div
      role="img"
      aria-label={ariaLabel}
      aria-description={accessibleData}
      style={{ width: "100%", height: compact ? 170 : 260 }}
    >
      <ResponsiveContainer>
        <BarChart
          accessibilityLayer={false}
          data={data}
          margin={
            compact
              ? { top: 6, right: 32, bottom: 0, left: 0 }
              : { top: 10, right: 20, bottom: 5, left: 10 }
          }
        >
          <CartesianGrid
            stroke={compact ? C.border + "66" : C.border}
            strokeDasharray="3 3"
            vertical={!compact}
          />
          <XAxis
            dataKey="label"
            tick={{ fill: C.textDim, fontSize: compact ? 10 : 12, ...mono }}
            interval={Math.max(0, Math.floor(data.length / (compact ? 3 : 10)) - 1)}
            angle={compact ? 0 : -30}
            textAnchor={compact ? "middle" : "end"}
            height={compact ? 24 : 55}
          />
          <YAxis
            tick={{ fill: C.textDim, fontSize: compact ? 10 : 13, ...mono }}
            tickFormatter={(v) => fmt(v, currency)}
            tickCount={compact ? 3 : 5}
            width="auto"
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
              color: C.text,
            }}
            labelStyle={{ color: C.textDim }}
            itemStyle={{ color: C.text }}
            formatter={(v, _name, item) => [
              `${fmt(v, currency)}${
                privacy || item?.payload?.pct == null ? "" : ` · ${formatPercent(item.payload.pct)}`
              }`,
              currency,
            ]}
          />
          <ReferenceLine y={0} stroke={C.muted} strokeDasharray="3 3" />
          <Bar dataKey="value" name={currency} isAnimationActive={false} radius={[2, 2, 0, 0]}>
            {data.map((entry, i) => (
              <Cell
                key={i}
                fill={
                  entry.value == null
                    ? C.muted
                    : privacy
                      ? C.textDim
                      : entry.value >= 0
                        ? C.success
                        : C.danger
                }
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
