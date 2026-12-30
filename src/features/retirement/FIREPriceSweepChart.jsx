import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ReferenceDot,
  ResponsiveContainer,
  Line,
  ComposedChart,
} from "recharts";
import { C, mono, fmtCcy } from "../../theme";
import { getTranslationRevision, T } from "../../i18n";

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

const SCENARIO_COLORS = {
  cash: "iris",
  annuity: "accent3",
  sac: "accent",
  german_annuitat: "pine",
};

const COUNTRY_SCENARIOS = {
  de: ["cash", "german_annuitat"],
  br: ["cash", "sac", "annuity"],
};

function scenarioLabel(key, country) {
  const tt = T.retirement.realEstate.results.priceSweep;
  if (key === "cash") return tt.cash;
  const types = T.retirement.realEstate.financing.types;
  if (key === "annuity") {
    if (country === "br") return types.price;
    return types.annuity;
  }
  if (key === "sac") return types.sac;
  if (key === "german_annuitat") return types.german_annuitat;
  return key;
}

const COUNTRY_LINE_PATTERNS = [
  { scenario: undefined, renting: "6 3" },
  { scenario: "8 4", renting: "2 3" },
  { scenario: "10 3 2 3", renting: "1 3" },
];

export function buildSweepChartModel(sweepResults, countries) {
  if (!sweepResults || !countries?.length) {
    return {
      chartData: [],
      linesDef: [],
      breakevens: [],
      accessibleRows: [],
      maxMonths: 12,
      tickCount: 0,
    };
  }

  const linesDef = [];
  const breakevens = [];
  const chartPrices = new Set();
  let maxMonths = 12;
  let tickCount = 0;

  countries.forEach((country, countryIndex) => {
    const sweep = sweepResults[country];
    if (!sweep || !Array.isArray(sweep.prices) || sweep.prices.length === 0) return;
    const scenarios = COUNTRY_SCENARIOS[country] || Object.keys(SCENARIO_COLORS);
    const prices = [...sweep.prices];
    if (prices.length === 0) return;
    prices.forEach((price) => chartPrices.add(price));
    tickCount = Math.max(tickCount, prices.length);

    const countryName =
      T.retirement.realEstate.shared.countryNames[country] || country.toUpperCase();
    const prefix = countries.length > 1 ? `${countryName}: ` : "";
    const pattern = COUNTRY_LINE_PATTERNS[countryIndex % COUNTRY_LINE_PATTERNS.length];
    const rentData = prices.map((price) => ({ price, value: sweep.rent_fi_month }));
    linesDef.push({
      dataKey: `${country}_renting`,
      color: C.accent2,
      name: `${prefix}${T.retirement.realEstate.results.priceSweep.renting}`,
      strokeDasharray: pattern.renting,
      data: rentData,
    });
    if (typeof sweep.rent_fi_month === "number") {
      maxMonths = Math.max(maxMonths, sweep.rent_fi_month);
    }

    for (const scenario of scenarios) {
      const values = sweep.scenarios?.[scenario];
      if (
        !Array.isArray(values) ||
        !values.some((value, index) => value != null && sweep.prices[index] > 0)
      ) {
        continue;
      }
      const data = prices.map((price) => {
        const index = sweep.prices.indexOf(price);
        return { price, value: index >= 0 ? (values[index] ?? null) : null };
      });
      for (const point of data) {
        if (typeof point.value === "number") maxMonths = Math.max(maxMonths, point.value);
      }
      const label = `${prefix}${scenarioLabel(scenario, country)}`;
      linesDef.push({
        dataKey: `${country}_${scenario}`,
        color: C[SCENARIO_COLORS[scenario]],
        name: label,
        strokeDasharray: pattern.scenario,
        data,
      });
      const breakeven = sweep.breakeven_prices?.[scenario];
      if (breakeven != null) {
        breakevens.push({
          price: breakeven,
          color: C[SCENARIO_COLORS[scenario]],
          label,
          rentMonth: sweep.rent_fi_month,
        });
      }
    }
  });

  const chartData = [...chartPrices]
    .sort((left, right) => left - right)
    .map((price) => ({ price }));
  const accessibleRows = linesDef.flatMap((line) =>
    line.data.map((point) => ({
      series: line.name,
      price: point.price,
      value: point.value,
    }))
  );
  return { chartData, linesDef, breakevens, accessibleRows, maxMonths, tickCount };
}

export function sweepTooltipRowsAtPrice(linesDef, price) {
  return linesDef.flatMap((line) => {
    const point = line.data.find((candidate) => candidate.price === price);
    return point
      ? [{ name: line.name, color: line.color, price: point.price, value: point.value }]
      : [];
  });
}

export default function FIREPriceSweepChart({ sweepResults, countries, baseCurrency }) {
  const tt = T.retirement.realEstate.results.priceSweep;
  const translationRevision = getTranslationRevision();

  const { chartData, linesDef, breakevens, accessibleRows, maxMonths, tickCount } = useMemo(() => {
    void translationRevision;
    return buildSweepChartModel(sweepResults, countries);
  }, [sweepResults, countries, translationRevision]);

  if (!chartData.length) return null;

  const fmtPrice = (v) => {
    if (baseCurrency) return fmtCcy(v, baseCurrency);
    return fmtCcy(v, "USD");
  };
  const fmtYears = (v) => `${formatFixed(v / 12, 1)} ${T.common.years}`;

  const pills = breakevens.map((be) => ({
    color: be.color,
    text: `${be.label} ${tt.breakEven}: ${fmtPrice(be.price)}`,
  }));

  return (
    <div style={{ marginBottom: 32 }}>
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
          {tt.title}
        </div>
        {linesDef.map((x) => (
          <div key={x.dataKey} style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span
              style={{
                width: 18,
                height: 3,
                background: x.color,
                display: "inline-block",
                borderRadius: 1,
                borderTop: x.strokeDasharray ? `2px dashed ${x.color}` : "none",
              }}
            />
            <span style={{ fontSize: 13, color: C.textDim, ...mono }}>{x.name}</span>
          </div>
        ))}
      </div>

      {pills.length > 0 && (
        <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
          {pills.map((p, i) => (
            <div
              key={i}
              style={{
                fontSize: 12,
                color: p.color,
                ...mono,
                background: p.color + "18",
                border: `1px solid ${p.color}44`,
                borderRadius: 9999,
                padding: "2px 10px",
              }}
            >
              {p.text}
            </div>
          ))}
        </div>
      )}

      <ResponsiveContainer width="100%" height={300}>
        <ComposedChart
          accessibilityLayer
          role="application"
          aria-label={tt.title}
          title={tt.title}
          desc={tt.chartDescription.replace(
            "{keyboardHint}",
            T.retirement.realEstate.results.chartKeyboardHint
          )}
          data={chartData}
          margin={{ top: 8, right: 16, bottom: 40, left: 0 }}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" strokeOpacity={0.4} />
          <XAxis
            dataKey="price"
            type="number"
            allowDuplicatedCategory={false}
            tickFormatter={fmtPrice}
            tick={{ fill: C.textDim, fontSize: 12, ...mono }}
            stroke={C.border}
            angle={-45}
            textAnchor="end"
            dy={8}
            interval={Math.max(0, Math.ceil(tickCount / 12) - 1)}
          />
          <YAxis
            tickFormatter={fmtYears}
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            stroke={C.border}
            width={56}
            domain={[0, maxMonths * 1.1]}
          />
          <Tooltip
            isAnimationActive={false}
            content={({ active, label }) => {
              const rows = sweepTooltipRowsAtPrice(linesDef, label);
              if (!active || rows.length === 0) return null;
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
                    {tt.propertyPrice}: {fmtPrice(label)}
                  </div>
                  {rows.map((row) => (
                    <div key={row.name} style={{ color: row.color || C.text, marginBottom: 2 }}>
                      {row.name}: {row.value != null ? fmtYears(row.value) : "\u2014"}
                    </div>
                  ))}
                </div>
              );
            }}
          />

          {breakevens.map((be, i) => (
            <ReferenceLine
              key={`be-${i}`}
              x={be.price}
              stroke={be.color}
              strokeDasharray="4 2"
              strokeOpacity={0.4}
            />
          ))}

          {breakevens.map((be, i) => (
            <ReferenceDot
              key={`dot-${i}`}
              x={be.price}
              y={be.rentMonth}
              r={4}
              fill={be.color}
              stroke={C.panel}
              strokeWidth={2}
            />
          ))}

          {linesDef.map((line) => (
            <Line
              key={line.dataKey}
              data={line.data}
              dataKey="value"
              stroke={line.color}
              strokeWidth={2}
              strokeDasharray={line.strokeDasharray}
              dot={false}
              name={line.name}
              isAnimationActive={false}
              connectNulls={false}
            />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
      <table style={SR_ONLY} aria-label={tt.summaryTitle}>
        <thead>
          <tr>
            <th>{tt.series}</th>
            <th>{tt.propertyPrice}</th>
            <th>{tt.yearsToFI}</th>
          </tr>
        </thead>
        <tbody>
          {accessibleRows.map((row, index) => (
            <tr key={`${row.series}-${row.price}-${index}`}>
              <td>{row.series}</td>
              <td>{fmtPrice(row.price)}</td>
              <td>{row.value == null ? "—" : fmtYears(row.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 11, color: C.muted, marginTop: 8, ...mono }}>{tt.footnote}</div>
    </div>
  );
}
