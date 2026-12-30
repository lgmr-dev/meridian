import React, { useMemo } from "react";
import { formatFixed, formatPlainNumber } from "../../utils/localeNumber";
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
import { INFO } from "../../constants";
import { useTheme } from "../../hooks/useTheme.jsx";
import InfoTip from "../../components/ui/InfoTip";
import {
  RETIREMENT_CHART_MARGIN,
  RETIREMENT_CHART_Y_AXIS_WIDTH,
  sortChartTooltipEntries,
} from "./chartLayout";

const seriesKey = (mode) => `yield_${mode}`;

function firstCrossover(data, key, target) {
  if (!(target > 0)) return null;
  const point = data.find((entry) => entry[key] >= target);
  return point?.month ?? null;
}

function EventReferenceLabel({ viewBox, value, color }) {
  if (!Number.isFinite(viewBox?.x) || !Number.isFinite(viewBox?.y)) return null;
  const x = viewBox.x - 8;
  const y = viewBox.y + 8;
  return (
    <text
      data-event-reference-label={value}
      x={x}
      y={y}
      fill={color}
      fontSize={11}
      textAnchor="end"
      dominantBaseline="central"
      pointerEvents="none"
      transform={`rotate(-90 ${x} ${y})`}
      style={mono}
    >
      {value}
    </text>
  );
}

function PassiveIncomeChart({
  percentiles,
  displayMonths,
  retireMonth,
  yieldSeries,
  allocation,
  monthlyExpenses,
  targetCoverage,
  denomination = "USD",
  inflationIndex,
  summaryId,
}) {
  useTheme();
  const primary = yieldSeries?.[0];
  const targetIncome = monthlyExpenses * targetCoverage;
  const targetLabel = formatPlainNumber(targetCoverage);
  const chartData = useMemo(() => {
    if (!percentiles?.p50 || !primary) return [];
    const primaryMultiplier = (allocation * primary.rate) / 12;
    return percentiles.p50.map((_, month) => {
      const entry = {
        month,
        primaryP90: percentiles.p90[month] * primaryMultiplier,
        primaryP10: percentiles.p10[month] * primaryMultiplier,
        primaryP25_75: [
          percentiles.p25[month] * primaryMultiplier,
          percentiles.p75[month] * primaryMultiplier,
        ],
        expenses: monthlyExpenses,
        target: targetIncome,
      };
      for (const series of yieldSeries) {
        entry[seriesKey(series.mode)] = (percentiles.p50[month] * allocation * series.rate) / 12;
      }
      return entry;
    });
  }, [allocation, monthlyExpenses, percentiles, primary, targetIncome, yieldSeries]);

  const crossovers = useMemo(() => {
    if (!chartData.length || !primary) return null;
    return {
      optimistic: firstCrossover(chartData, "primaryP90", targetIncome),
      median: firstCrossover(chartData, seriesKey(primary.mode), targetIncome),
      conservative: firstCrossover(chartData, "primaryP10", targetIncome),
    };
  }, [chartData, primary, targetIncome]);

  if (!chartData.length || !primary) return null;

  const maxIncome = Math.max(
    ...chartData.map((entry) => entry.primaryP90),
    ...yieldSeries.flatMap((series) => chartData.map((entry) => entry[seriesKey(series.mode)])),
    monthlyExpenses * 1.2,
    targetIncome * 1.1
  );
  const fmtY = (value) => fmtCcy(value, denomination);
  const resolvedInflationIndex =
    inflationIndex ||
    (denomination === "EUR" ? T.retirement.inflation.euroAreaHicp : T.retirement.inflation.usCpi);
  const chartTitle = `${T.retirement.fire.passiveIncomeChart} · ${resolvedInflationIndex}`;
  const displayEndYear = Math.round((displayMonths - 1) / 12);
  const tooltipNames = new Map([
    ["primaryP90", T.wealthChart.tooltip90],
    ["primaryP10", T.wealthChart.tooltip10],
    ["expenses", T.retirement.fire.monthlyExpensesLine],
    ["target", T.retirement.fire.targetCoverageLine.replace("{target}", targetLabel)],
    ...yieldSeries.map((series) => [seriesKey(series.mode), series.label]),
  ]);

  const ChartTooltip = ({ active, payload, label }) => {
    if (!active || !payload?.length) return null;
    const visible = sortChartTooltipEntries(
      payload.filter((entry) => tooltipNames.has(entry.dataKey))
    );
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
          {T.common.year} {formatFixed(label / 12, 1)}
        </div>
        {visible.map((entry) => (
          <div
            key={entry.dataKey}
            data-chart-tooltip-value={entry.value}
            style={{ color: entry.color || C.text, marginBottom: 2 }}
          >
            {tooltipNames.get(entry.dataKey)}: {fmtCcy(entry.value, denomination)}
            {T.retirement.scenarios.comparison.perMonth}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div style={{ marginTop: 32 }}>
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
            display: "flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          {chartTitle}
          <InfoTip
            text={INFO.passiveIncomeProjection.replace("{inflationIndex}", resolvedInflationIndex)}
          />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span
            style={{
              width: 18,
              height: 10,
              background: C.p25_75,
              border: `1px solid ${C.p25_75}88`,
              display: "inline-block",
              borderRadius: 2,
            }}
          />
          <span style={{ fontSize: 13, color: C.textDim, ...mono }}>
            {primary.label} {T.strategyCharts.p25_75}
          </span>
        </div>
        {yieldSeries.map((series) => (
          <div key={series.mode} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span
              style={{
                width: 18,
                height: 3,
                background: series.color,
                display: "inline-block",
                borderRadius: 2,
              }}
            />
            <span style={{ fontSize: 13, color: C.textDim, ...mono }}>
              {series.label} {formatFixed(series.rate * 100, 1)}%
            </span>
          </div>
        ))}
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span
            style={{
              width: 18,
              height: 3,
              background: C.accent3,
              display: "inline-block",
              borderRadius: 2,
            }}
          />
          <span style={{ fontSize: 13, color: C.textDim, ...mono }}>
            {T.retirement.fire.targetCoverageLine.replace("{target}", targetLabel)}
          </span>
        </div>
      </div>

      <div
        aria-label={T.retirement.fire.coverageCrossoverSummary.replace("{target}", targetLabel)}
        style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}
      >
        {[
          [T.retirement.fire.optimisticPath, crossovers.optimistic],
          [T.retirement.fire.expectedPath, crossovers.median],
          [T.retirement.fire.pessimisticPath, crossovers.conservative],
        ].map(([label, month]) => (
          <div
            key={label}
            style={{
              color: month == null ? C.muted : C.accent3,
              background: (month == null ? C.muted : C.accent3) + "12",
              border: `1px solid ${month == null ? C.muted : C.accent3}44`,
              borderRadius: 9999,
              padding: "3px 9px",
              fontSize: 12,
              ...mono,
            }}
          >
            {label}:{" "}
            {month == null
              ? targetIncome > 0
                ? T.retirement.fire.notReachedByYear.replace("{year}", displayEndYear)
                : T.retirement.fire.zeroExpensesUnavailable
              : `${T.common.yearShort}${formatFixed(month / 12, 1)}`}
          </div>
        ))}
      </div>
      <p
        style={{
          margin: "-2px 0 8px",
          color: C.muted,
          fontSize: 12,
          lineHeight: 1.45,
          ...mono,
        }}
      >
        {T.retirement.fire.coverageCrossoverHelp}
      </p>

      <ResponsiveContainer width="100%" height={280}>
        <ComposedChart
          accessibilityLayer
          role="application"
          aria-label={chartTitle}
          aria-describedby={summaryId}
          title={chartTitle}
          desc={T.retirement.fire.passiveIncomeChartDescription
            .replace("{target}", targetLabel)
            .replace("{keyboardHint}", T.retirement.fire.chartKeyboardHint)
            .replace("{inflationIndex}", resolvedInflationIndex)}
          data={chartData}
          margin={RETIREMENT_CHART_MARGIN}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" strokeOpacity={0.4} />
          <XAxis
            dataKey="month"
            type="number"
            domain={[0, displayMonths - 1]}
            tickFormatter={(value) => `${T.common.yearShort}${Math.round(value / 12)}`}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
          />
          <YAxis
            tickFormatter={fmtY}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
            width={RETIREMENT_CHART_Y_AXIS_WIDTH}
            domain={[0, maxIncome]}
          />
          <Tooltip isAnimationActive={false} content={<ChartTooltip />} />
          <Area
            dataKey="primaryP25_75"
            stroke="none"
            fill={C.p25_75}
            fillOpacity={1}
            dot={false}
            activeDot={false}
            legendType="none"
            name="_primaryP25_75"
            isAnimationActive={false}
          />
          <Line
            dataKey="expenses"
            stroke={C.danger}
            strokeWidth={1}
            strokeDasharray="6 3"
            strokeOpacity={0.55}
            dot={false}
            activeDot={false}
            name={T.retirement.fire.monthlyExpensesLine}
            isAnimationActive={false}
          />
          <Line
            dataKey="target"
            stroke={C.accent3}
            strokeWidth={1.5}
            strokeDasharray="6 3"
            dot={false}
            activeDot={{ r: 3, fill: C.accent3, stroke: C.accent3 }}
            name={T.retirement.fire.targetCoverageLine.replace("{target}", targetLabel)}
            isAnimationActive={false}
          />
          <Line
            dataKey="primaryP90"
            stroke={C.pine}
            strokeWidth={1}
            strokeDasharray="4 2"
            dot={false}
            activeDot={{ r: 3, fill: C.pine, stroke: C.pine }}
            name={T.wealthChart.tooltip90}
            isAnimationActive={false}
          />
          <Line
            dataKey="primaryP10"
            stroke={C.pine + "88"}
            strokeWidth={1}
            strokeDasharray="4 2"
            dot={false}
            activeDot={{ r: 3, fill: C.pine, stroke: C.pine }}
            name={T.wealthChart.tooltip10}
            isAnimationActive={false}
          />
          {yieldSeries.map((series, index) => (
            <Line
              key={series.mode}
              dataKey={seriesKey(series.mode)}
              stroke={series.color}
              strokeWidth={index === 0 ? 2.5 : 1.8}
              strokeDasharray={index === 0 ? undefined : "5 3"}
              dot={false}
              activeDot={{ r: 4, fill: series.color, stroke: series.color }}
              name={series.label}
              isAnimationActive={false}
            />
          ))}
          {crossovers.median != null && (
            <ReferenceLine
              x={crossovers.median}
              stroke={C.accent3}
              strokeDasharray="4 2"
              strokeOpacity={0.8}
              label={
                <EventReferenceLabel
                  value={T.retirement.fire.expectedCoverageLine.replace("{target}", targetLabel)}
                  color={C.accent3}
                />
              }
            />
          )}
          {retireMonth != null && retireMonth < displayMonths && (
            <ReferenceLine
              x={retireMonth}
              stroke={C.accent2}
              strokeDasharray="6 3"
              label={<EventReferenceLabel value={T.common.retireLabel} color={C.accent2} />}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export default React.memo(PassiveIncomeChart, (previous, next) => {
  const previousSeries = previous.yieldSeries || [];
  const nextSeries = next.yieldSeries || [];
  return (
    previous.percentiles === next.percentiles &&
    previous.displayMonths === next.displayMonths &&
    previous.retireMonth === next.retireMonth &&
    previous.allocation === next.allocation &&
    previous.monthlyExpenses === next.monthlyExpenses &&
    previous.targetCoverage === next.targetCoverage &&
    previous.denomination === next.denomination &&
    previous.inflationIndex === next.inflationIndex &&
    previous.summaryId === next.summaryId &&
    previous.translationRevision === next.translationRevision &&
    previousSeries.length === nextSeries.length &&
    previousSeries.every(
      (series, index) =>
        series.mode === nextSeries[index]?.mode &&
        series.rate === nextSeries[index]?.rate &&
        series.label === nextSeries[index]?.label &&
        series.color === nextSeries[index]?.color
    )
  );
});
