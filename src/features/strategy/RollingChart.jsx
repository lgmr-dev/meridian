import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
} from "recharts";
import { C, mono, sans, pct } from "../../theme";
import InfoTip from "../../components/ui/InfoTip";
import { T } from "../../i18n";

export default function RollingChart({ rolling }) {
  const series = useMemo(() => {
    if (!Array.isArray(rolling) || rolling.length === 0) return [];
    return rolling
      .filter((r) => r && Array.isArray(r.dates) && r.dates.length > 0)
      .map((r) => ({
        window: r.window_months,
        years: Math.round(r.window_months / 12),
        data: r.dates.map((d, i) => ({
          date: d,
          year: d.slice(0, 4),
          sharpe: r.sharpe[i],
          real_cagr: r.real_cagr[i],
          max_drawdown: r.max_drawdown[i],
        })),
      }));
  }, [rolling]);

  if (series.length === 0) return null;

  return (
    <div style={{ marginTop: 16 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 12,
          color: C.textDim,
          fontSize: 12,
          fontWeight: 510,
          letterSpacing: "normal",
          ...sans,
        }}
      >
        {T.rolling?.title || "ROLLING-WINDOW ANALYSIS"}
        <InfoTip
          text={
            T.rolling?.titleInfo ||
            "Rolling stats over trailing windows. Reveals regime shifts the lifetime stats hide — e.g. a flat lifetime Sharpe can mask a 2008–10 drag followed by a 2010s lift. Each row shows one window length."
          }
        />
      </div>
      {series.map((s) => (
        <RollingRow key={s.window} window={s.window} years={s.years} data={s.data} />
      ))}
    </div>
  );
}

function RollingRow({ window, years, data }) {
  return (
    <div style={{ marginBottom: 20 }}>
      <div
        style={{
          color: C.textDim,
          fontSize: 11,
          marginBottom: 6,
          ...mono,
          letterSpacing: "normal",
        }}
      >
        {(T.rolling?.windowLabel || "{years}-year window ({months} months)")
          .replace("{years}", years)
          .replace("{months}", window)}
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
          gap: 12,
        }}
      >
        <Panel
          data={data}
          dataKey="sharpe"
          label={T.rolling?.sharpe || "Sharpe"}
          color={C.accent3}
          tooltipFmt={(v) => (v == null ? "—" : formatFixed(v, 2))}
          tickFmt={(v) => formatFixed(v, 1)}
          info={
            T.rolling?.sharpeInfo ||
            "Trailing Sharpe ratio — annualized excess-return / volatility over the window."
          }
          referenceY={0}
        />
        <Panel
          data={data}
          dataKey="real_cagr"
          label={T.rolling?.realCagr || "Real CAGR"}
          color={C.iris}
          tooltipFmt={(v) => pct(v)}
          tickFmt={(v) => `${formatFixed(v * 100, 0)}%`}
          info={
            T.rolling?.realCagrInfo ||
            "Trailing real CAGR — annualized inflation-adjusted growth over the window."
          }
          referenceY={0}
        />
        <Panel
          data={data}
          dataKey="max_drawdown"
          label={T.rolling?.maxDrawdown || "Max DD"}
          color={C.danger}
          tooltipFmt={(v) => pct(v)}
          tickFmt={(v) => `${formatFixed(v * 100, 0)}%`}
          info={
            T.rolling?.maxDrawdownInfo ||
            "Trailing max drawdown — deepest peak-to-trough loss inside the window."
          }
          referenceY={0}
        />
      </div>
    </div>
  );
}

function Panel({ data, dataKey, label, color, tooltipFmt, tickFmt, info, referenceY }) {
  const tickStep = Math.max(1, Math.floor(data.length / 8));
  return (
    <div
      style={{
        background: C.panel,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        padding: 12,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          marginBottom: 8,
          fontSize: 11,
          color: C.textDim,
          ...sans,
          letterSpacing: "normal",
        }}
      >
        {label}
        <InfoTip text={info} />
      </div>
      <div style={{ width: "100%", height: 140 }}>
        <ResponsiveContainer>
          <LineChart
            accessibilityLayer={false}
            data={data}
            margin={{ top: 4, right: 6, bottom: 0, left: 0 }}
          >
            <CartesianGrid stroke={C.border} strokeDasharray="3 3" />
            <XAxis
              tickMargin={8}
              dataKey="year"
              tick={{ fill: C.textDim, fontSize: 11, ...mono }}
              interval={tickStep}
              minTickGap={20}
            />
            <YAxis
              tick={{ fill: C.textDim, fontSize: 11, ...mono }}
              tickFormatter={tickFmt}
              width={44}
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
                fontSize: 12,
              }}
              labelStyle={{ color: C.textDim }}
              formatter={(v) => [tooltipFmt(v), label]}
            />
            {referenceY != null && (
              <ReferenceLine y={referenceY} stroke={C.muted} strokeDasharray="2 4" />
            )}
            <Line
              type="monotone"
              dataKey={dataKey}
              stroke={color}
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
