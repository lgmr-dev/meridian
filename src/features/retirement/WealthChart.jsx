import { useMemo } from "react";
import { formatFixed, formatPlainValue } from "../../utils/localeNumber";
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
  Area,
  ComposedChart,
  Line,
} from "recharts";
import { C, mono, fmtCcy } from "../../theme";
import { T } from "../../i18n";
import {
  RETIREMENT_CHART_MARGIN,
  RETIREMENT_CHART_Y_AXIS_WIDTH,
  sortChartTooltipEntries,
} from "./chartLayout";

const TOOLTIP_KEYS = new Set(["best", "p90", "p50", "p10", "worst"]);

const CustomTooltip = ({ active, payload, label, denomination }) => {
  if (!active || !payload?.length) return null;
  const yr = formatFixed(label / 12, 1);
  const nameMap = {
    p50: T.wealthChart.tooltipMedian,
    p90: T.wealthChart.tooltip90,
    p10: T.wealthChart.tooltip10,
    best: T.wealthChart.tooltipBest,
    worst: T.wealthChart.tooltipWorst,
  };
  const visible = sortChartTooltipEntries(payload.filter((p) => TOOLTIP_KEYS.has(p.dataKey)));
  if (!visible.length) return null;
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
        {T.common.yearShort}
        {yr}
      </div>
      {visible.map((p, i) => (
        <div
          key={i}
          data-chart-tooltip-value={p.value}
          style={{ color: p.color || C.text, marginBottom: 2 }}
        >
          {nameMap[p.dataKey] || p.name}: {fmtCcy(p.value, denomination)}
        </div>
      ))}
    </div>
  );
};

function WealthChart({
  data,
  retireMonth,
  displayMonths,
  denomination = "USD",
  inflationIndex,
  summaryId,
}) {
  const percentiles = data?.percentiles;
  const survival = data?.survival;
  const sample_paths = data?.sample_paths;
  const extremePaths = data?.extreme_paths;
  const eurMode = denomination === "EUR";
  const coneColors = eurMode
    ? {
        p5_95: C.accent2 + "1a",
        p10_90: C.accent2 + "33",
        p25_75: C.accent2 + "55",
        p50: C.accent2,
        edge: C.accent2,
        edgeDim: C.accent2 + "88",
      }
    : {
        p5_95: C.p5_95,
        p10_90: C.p10_90,
        p25_75: C.p25_75,
        p50: C.p50,
        edge: C.pine,
        edgeDim: C.pine + "88",
      };

  const chartData = useMemo(
    () =>
      percentiles
        ? percentiles.p50.map((_, i) => ({
            month: i,
            p50: percentiles.p50[i],
            p90: percentiles.p90[i],
            p10: percentiles.p10[i],
            p5_95: [percentiles.p5[i], percentiles.p95[i]],
            p10_90: [percentiles.p10[i], percentiles.p90[i]],
            p25_75: [percentiles.p25[i], percentiles.p75[i]],
            best: extremePaths?.best?.[i],
            worst: extremePaths?.worst?.[i],
          }))
        : [],
    [extremePaths, percentiles]
  );

  const survData = useMemo(
    () => (survival ? survival.map((s, i) => ({ month: i, surv: s * 100 })) : []),
    [survival]
  );

  const samplePathData = useMemo(
    () => (sample_paths || []).map((path) => path.map((v, m) => ({ month: m, v }))),
    [sample_paths]
  );
  const hasSamplePaths = samplePathData.length > 0;

  if (!data) return null;

  const fmtY = (v) => fmtCcy(v, denomination);
  const resolvedInflationIndex =
    inflationIndex ||
    (denomination === "EUR" ? T.retirement.inflation.euroAreaHicp : T.retirement.inflation.usCpi);
  const chartTitle = `${T.wealthChart.title} · ${resolvedInflationIndex}`;
  const chartDescription = (
    hasSamplePaths ? T.wealthChart.description : T.wealthChart.descriptionWithoutSamplePaths
  ).replace("{inflationIndex}", resolvedInflationIndex);

  return (
    <div>
      <div
        style={{
          display: "flex",
          gap: 16,
          marginBottom: 8,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        <div
          style={{
            fontSize: 13,
            color: C.textDim,
            ...mono,
            letterSpacing: "normal",
            marginRight: 4,
          }}
        >
          {chartTitle}
        </div>
        {[
          ...(hasSamplePaths
            ? [{ color: C.text + "18", label: T.wealthChart.legend.alternateHistories }]
            : []),
          { color: C.success, label: T.wealthChart.legend.bestObserved },
          { color: coneColors.p5_95, label: T.wealthChart.legend.p5_95 },
          { color: coneColors.p10_90, label: T.wealthChart.legend.p10_90 },
          { color: coneColors.p25_75, label: T.wealthChart.legend.p25_75 },
          { color: coneColors.p50, label: T.wealthChart.legend.median },
          { color: C.danger, label: T.wealthChart.legend.worstObserved },
        ].map((x) => (
          <div key={x.label} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span
              style={{
                width: 18,
                height: 10,
                background: x.color,
                border: `1px solid ${x.color}88`,
                display: "inline-block",
                borderRadius: 2,
              }}
            />
            <span style={{ fontSize: 13, color: C.textDim, ...mono }}>{x.label}</span>
          </div>
        ))}
      </div>

      <ResponsiveContainer width="100%" height={340}>
        <ComposedChart
          accessibilityLayer
          role="application"
          aria-label={chartTitle}
          aria-describedby={summaryId}
          title={chartTitle}
          desc={chartDescription}
          data={chartData}
          margin={RETIREMENT_CHART_MARGIN}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" strokeOpacity={0.4} />
          <XAxis
            dataKey="month"
            type="number"
            domain={[0, displayMonths - 1]}
            tickFormatter={(v) => `${T.common.yearShort}${Math.round(v / 12)}`}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
          />
          <YAxis
            tickFormatter={fmtY}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
            width={RETIREMENT_CHART_Y_AXIS_WIDTH}
          />
          <Tooltip
            isAnimationActive={false}
            content={<CustomTooltip denomination={denomination} />}
          />

          {samplePathData.map((data, i) => (
            <Line
              key={`sp_${i}`}
              data={data}
              dataKey="v"
              dot={false}
              activeDot={false}
              stroke={C.text}
              strokeWidth={0.5}
              strokeOpacity={0.07}
              isAnimationActive={false}
              legendType="none"
            />
          ))}

          <Area
            data={chartData}
            dataKey="p5_95"
            stroke="none"
            fill={coneColors.p5_95}
            fillOpacity={1}
            dot={false}
            activeDot={false}
            legendType="none"
            name="_p5_95"
            isAnimationActive={false}
          />
          <Area
            data={chartData}
            dataKey="p10_90"
            stroke="none"
            fill={coneColors.p10_90}
            fillOpacity={1}
            dot={false}
            activeDot={false}
            legendType="none"
            name="_p10_90"
            isAnimationActive={false}
          />
          <Area
            data={chartData}
            dataKey="p25_75"
            stroke="none"
            fill={coneColors.p25_75}
            fillOpacity={1}
            dot={false}
            activeDot={false}
            legendType="none"
            name="_p25_75"
            isAnimationActive={false}
          />

          <Line
            data={chartData}
            dataKey="best"
            stroke={C.success}
            strokeWidth={1.2}
            strokeDasharray="2 3"
            dot={false}
            activeDot={{ r: 3, fill: C.success, stroke: C.success }}
            name={T.wealthChart.tooltipBest}
            isAnimationActive={false}
          />
          <Line
            data={chartData}
            dataKey="p90"
            stroke={coneColors.edge}
            strokeWidth={1.2}
            strokeDasharray="4 2"
            dot={false}
            activeDot={{ r: 3, fill: coneColors.edge, stroke: coneColors.edge }}
            name={T.wealthChart.tooltip90}
            isAnimationActive={false}
          />
          <Line
            data={chartData}
            dataKey="p10"
            stroke={coneColors.edgeDim}
            strokeWidth={1.2}
            strokeDasharray="4 2"
            dot={false}
            activeDot={{ r: 3, fill: coneColors.edge, stroke: coneColors.edge }}
            name={T.wealthChart.tooltip10}
            isAnimationActive={false}
          />
          <Line
            data={chartData}
            dataKey="p50"
            stroke={coneColors.p50}
            strokeWidth={2.5}
            dot={false}
            activeDot={{ r: 4, fill: coneColors.p50, stroke: coneColors.p50 }}
            name={T.wealthChart.tooltipMedian}
            isAnimationActive={false}
          />
          <Line
            data={chartData}
            dataKey="worst"
            stroke={C.danger}
            strokeWidth={1.2}
            strokeDasharray="2 3"
            dot={false}
            activeDot={{ r: 3, fill: C.danger, stroke: C.danger }}
            name={T.wealthChart.tooltipWorst}
            isAnimationActive={false}
          />
          {retireMonth != null && retireMonth < displayMonths && (
            <ReferenceLine
              x={retireMonth}
              stroke={C.accent2}
              strokeDasharray="6 3"
              label={{
                value: T.common.retireLabel,
                fill: C.accent2,
                fontSize: 12,
                ...mono,
                position: "insideTopRight",
              }}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>

      <div style={{ marginTop: 22 }}>
        <div
          style={{
            fontSize: 13,
            color: C.textDim,
            ...mono,
            letterSpacing: "normal",
            marginBottom: 8,
          }}
        >
          {T.wealthChart.survivalTitle}
        </div>
        <ResponsiveContainer width="100%" height={110}>
          <ComposedChart
            accessibilityLayer
            role="application"
            aria-label={T.wealthChart.survivalTitle}
            aria-describedby={summaryId}
            title={T.wealthChart.survivalTitle}
            desc={T.wealthChart.survivalDescription}
            data={survData}
            margin={RETIREMENT_CHART_MARGIN}
          >
            <defs>
              <linearGradient id="survGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={C.success} stopOpacity={0.25} />
                <stop offset="95%" stopColor={C.success} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={C.border} strokeDasharray="3 3" strokeOpacity={0.3} />
            <XAxis
              dataKey="month"
              type="number"
              domain={[0, displayMonths - 1]}
              tickFormatter={(v) => `${T.common.yearShort}${Math.round(v / 12)}`}
              tick={{ fill: C.textDim, fontSize: 12, ...mono }}
              stroke={C.border}
            />
            <YAxis
              domain={[0, 100]}
              tickFormatter={(v) => `${formatPlainValue(v)}%`}
              tick={{ fill: C.textDim, fontSize: 12, ...mono }}
              stroke={C.border}
              width={RETIREMENT_CHART_Y_AXIS_WIDTH}
            />
            <ReferenceLine y={90} stroke={C.success} strokeDasharray="3 3" strokeOpacity={0.35} />
            <Area
              dataKey="surv"
              stroke={C.success}
              fill="url(#survGrad)"
              strokeWidth={1.5}
              dot={false}
              activeDot={false}
              name={T.wealthChart.survivalPct}
              isAnimationActive={false}
            />
            {retireMonth != null && retireMonth < displayMonths && (
              <ReferenceLine x={retireMonth} stroke={C.accent2} strokeDasharray="4 2" />
            )}
            <Tooltip
              isAnimationActive={false}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                return (
                  <div
                    style={{
                      background: C.panel,
                      border: `1px solid ${C.border}`,
                      borderRadius: 6,
                      padding: "6px 10px",
                      ...mono,
                      fontSize: 13,
                    }}
                  >
                    <div style={{ color: C.textDim }}>
                      {T.common.yearShort}
                      {formatFixed(label / 12, 1)}
                    </div>
                    <div style={{ color: C.success }}>
                      {payload[0]?.value == null ? undefined : formatFixed(payload[0]?.value, 1)}%
                    </div>
                  </div>
                );
              }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export default WealthChart;
