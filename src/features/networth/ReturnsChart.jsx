import { useMemo } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from "recharts";
import { C, mono } from "../../theme";
import { formatPercent } from "./formatPercent";
import { finiteAdd, finiteMultiply, finiteSubtract } from "../../utils/finiteMath";

export function buildReturnsChartData(perPeriod, privacy = false) {
  if (!perPeriod || perPeriod.length === 0) return [];
  const rows = [];
  const first = perPeriod[0];
  rows.push({ label: labelOf(first.openDate), twr: 0, simple: 0 });

  let twrProduct = 1;
  let simpleProduct = 1;
  let twrAvailable = true;
  let simpleAvailable = true;
  for (const p of perPeriod) {
    let twr = null;
    let simple = null;
    if (p.r != null && Number.isFinite(p.r) && twrAvailable) {
      const nextProduct = finiteMultiply(twrProduct, finiteAdd(1, p.r));
      if (nextProduct === null || !(nextProduct > 0)) {
        twrAvailable = false;
      } else {
        const nextValue = finiteSubtract(nextProduct, 1);
        if (nextValue === null) {
          twrAvailable = false;
        } else {
          twrProduct = nextProduct;
          twr = nextValue;
        }
      }
    } else {
      twrAvailable = false;
    }
    if (p.simpleReturn != null && Number.isFinite(p.simpleReturn) && simpleAvailable) {
      const nextProduct = finiteMultiply(simpleProduct, finiteAdd(1, p.simpleReturn));
      const nextValue = finiteSubtract(nextProduct, 1);
      if (nextProduct === null || nextValue === null) {
        simpleAvailable = false;
      } else {
        simpleProduct = nextProduct;
        simple = nextValue;
      }
    } else {
      simpleAvailable = false;
    }
    rows.push({
      label: labelOf(p.closeDate),
      twr,
      simple,
    });
  }

  if (!privacy) return rows;
  return rows.map((row) => ({
    ...row,
    twr: row.twr == null ? null : 0,
    simple: row.simple == null ? null : 0,
  }));
}

export default function ReturnsChart({
  perPeriod,
  privacy,
  compact = false,
  ariaLabel = "Cumulative time-weighted and simple returns",
}) {
  const data = useMemo(() => buildReturnsChartData(perPeriod, privacy), [perPeriod, privacy]);

  if (!data.length) return null;

  const fmt = (v) => (privacy ? "•••" : formatPercent(v));
  const accessibleData = data
    .map(
      (row) =>
        `${row.label}: TWR ${row.twr == null ? "—" : fmt(row.twr)}, Simple ${
          row.simple == null ? "—" : fmt(row.simple)
        }`
    )
    .join("; ");
  const xInterval = Math.max(0, Math.floor(data.length / (compact ? 3 : 8)) - 1);

  return (
    <div
      role="img"
      aria-label={ariaLabel}
      aria-description={accessibleData}
      style={{ width: "100%", height: compact ? 170 : 260 }}
    >
      <ResponsiveContainer>
        <LineChart
          accessibilityLayer={false}
          data={data}
          margin={
            compact
              ? { top: 6, right: 12, bottom: 0, left: 0 }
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
            interval={xInterval}
            angle={compact ? 0 : -30}
            textAnchor={compact ? "middle" : "end"}
            height={compact ? 24 : 55}
          />
          <YAxis
            tick={{ fill: C.textDim, fontSize: compact ? 10 : 13, ...mono }}
            tickFormatter={(v) => (privacy ? "•••" : formatPercent(v, { fractionDigits: 0 }))}
            tickCount={compact ? 3 : 5}
            width={compact ? 44 : 60}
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
            formatter={(v, name) => [fmt(v), name]}
          />
          <ReferenceLine y={0} stroke={compact ? C.muted + "88" : C.muted} strokeDasharray="3 3" />
          <Line
            type="monotone"
            dataKey="twr"
            name="TWR"
            stroke={C.accent3}
            strokeWidth={2}
            dot={compact ? false : { r: 3, fill: C.accent3 }}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="simple"
            name="Simple"
            stroke={C.muted}
            strokeWidth={1}
            strokeDasharray="3 3"
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function labelOf(d) {
  if (!d) return "";
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return "";
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${dt.getUTCFullYear()}`;
}
