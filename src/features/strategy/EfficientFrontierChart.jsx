import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import {
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Label,
} from "recharts";
import { C, mono } from "../../theme";
import { T } from "../../i18n";

export default function EfficientFrontierChart({
  frontier,
  individualAssets,
  portfolioStats,
  cml,
}) {
  const frontierData = useMemo(() => {
    if (!frontier) return [];
    return frontier.map((pt) => ({
      risk: pt.risk * 100,
      return: pt.return * 100,
    }));
  }, [frontier]);

  const assetData = useMemo(() => {
    if (!individualAssets) return [];
    return individualAssets.map((a) => ({
      risk: a.risk * 100,
      return: a.return * 100,
      ticker: a.ticker,
    }));
  }, [individualAssets]);

  const optimalPoint = useMemo(() => {
    if (!portfolioStats) return [];
    return [
      {
        risk: portfolioStats.expected_risk * 100,
        return: portfolioStats.expected_return * 100,
      },
    ];
  }, [portfolioStats]);

  const cmlData = useMemo(() => {
    if (!cml?.cml_points) return [];
    return cml.cml_points.map((pt) => ({
      risk: pt.risk * 100,
      return: pt.return * 100,
    }));
  }, [cml]);

  const tangencyPoint = useMemo(() => {
    if (!cml?.tangency) return [];
    return [
      {
        risk: cml.tangency.risk * 100,
        return: cml.tangency.return * 100,
      },
    ];
  }, [cml]);

  if (!frontierData.length && !assetData.length) return null;

  const CustomTooltip = ({ active, payload }) => {
    if (!active || !payload?.length) return null;
    const d = payload[0].payload;
    return (
      <div
        style={{
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          padding: "6px 10px",
          ...mono,
          fontSize: 14,
        }}
      >
        {d.ticker && <div style={{ color: C.accent, fontWeight: 590 }}>{d.ticker}</div>}
        <div style={{ color: C.text }}>
          {T.optimize.frontierReturn}: {formatFixed(d.return, 2)}%
        </div>
        <div style={{ color: C.text }}>
          {T.optimize.frontierRisk}: {formatFixed(d.risk, 2)}%
        </div>
      </div>
    );
  };

  return (
    <div style={{ width: "100%", height: 360 }}>
      <ResponsiveContainer>
        <ScatterChart
          accessibilityLayer={false}
          margin={{ top: 10, right: 20, bottom: 20, left: 10 }}
        >
          <CartesianGrid stroke={C.border} strokeDasharray="3 3" />
          <XAxis
            tickMargin={8}
            type="number"
            dataKey="risk"
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            tickFormatter={(v) => `${formatFixed(v, 0)}%`}
          >
            <Label
              value={T.optimize.frontierRiskAxis}
              position="bottom"
              offset={0}
              style={{ fill: C.textDim, fontSize: 13, ...mono }}
            />
          </XAxis>
          <YAxis
            type="number"
            dataKey="return"
            tick={{ fill: C.textDim, fontSize: 13, ...mono }}
            tickFormatter={(v) => `${formatFixed(v, 0)}%`}
            width={45}
          >
            <Label
              value={T.optimize.frontierReturn}
              angle={-90}
              position="insideLeft"
              offset={10}
              style={{ fill: C.textDim, fontSize: 13, ...mono }}
            />
          </YAxis>
          <Tooltip isAnimationActive={false} content={<CustomTooltip />} />
          {cmlData.length > 1 && (
            <Scatter
              data={cmlData}
              fill="none"
              line={{ stroke: C.iris, strokeWidth: 1.5, strokeDasharray: "6 3" }}
              shape={() => null}
              legendType="none"
              isAnimationActive={false}
            />
          )}
          <Scatter
            data={frontierData}
            fill={C.pine}
            line={{ stroke: C.pine, strokeWidth: 1.5 }}
            shape="circle"
            legendType="none"
            isAnimationActive={false}
            r={2}
          />
          <Scatter
            data={assetData}
            fill={C.accent2}
            shape="diamond"
            legendType="none"
            isAnimationActive={false}
            r={5}
          />
          {tangencyPoint.length > 0 && (
            <Scatter
              data={tangencyPoint}
              fill={C.iris}
              shape="diamond"
              legendType="none"
              isAnimationActive={false}
              r={6}
            />
          )}
          {optimalPoint.length > 0 && (
            <Scatter
              data={optimalPoint}
              fill={C.accent}
              shape="star"
              legendType="none"
              isAnimationActive={false}
              r={8}
            />
          )}
        </ScatterChart>
      </ResponsiveContainer>
      <div
        style={{
          display: "flex",
          gap: 16,
          justifyContent: "center",
          marginTop: 4,
          ...mono,
          fontSize: 13,
          flexWrap: "wrap",
        }}
      >
        <span>
          <span style={{ color: C.pine }}>{"\u25CF"}</span> {T.optimize.efficientFrontierLegend}
        </span>
        <span>
          <span style={{ color: C.accent2 }}>{"\u25C6"}</span> {T.optimize.individualAssets}
        </span>
        <span>
          <span style={{ color: C.accent }}>{"\u2605"}</span> {T.optimize.optimalPortfolio}
        </span>
        {cmlData.length > 1 && (
          <span>
            <span style={{ color: C.iris }}>{"- -"}</span> {T.optimize.capitalMarketLine}
          </span>
        )}
        {tangencyPoint.length > 0 && (
          <span>
            <span style={{ color: C.iris }}>{"\u25C6"}</span> {T.optimize.tangencyPortfolio}
          </span>
        )}
      </div>
    </div>
  );
}
