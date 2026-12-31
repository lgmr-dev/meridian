import { useState } from "react";
import { formatFixed, formatNumber } from "../../utils/localeNumber";
import { C, mono, fmtCcy, pct } from "../../theme";
import { T } from "../../i18n";
import { RESULT_INFO } from "../../constants";
import IntroSurface from "../../components/ui/IntroSurface";
import StatCard from "../../components/ui/StatCard";
import InfoTip from "../../components/ui/InfoTip";
import TabActionBanner from "../../components/ui/TabActionBanner";
import CancelRunButton from "../../components/ui/CancelRunButton";
import usePersistedState from "../../hooks/usePersistedState";
import { rateStressScenarioLabel } from "./rateStressLabels";
import { drawdownPeriodLabel } from "./drawdownPeriodLabel";
import GrowthChart from "./GrowthChart";
import DrawdownChart from "./DrawdownChart";
import RollingChart from "./RollingChart";
import AnnualReturnsChart from "./AnnualReturnsChart";
import IncomeChart from "./IncomeChart";
import StatsTable from "./StatsTable";
import MCBacktestChart from "./MCBacktestChart";
import LeverageDriftChart from "./LeverageDriftChart";
import TransactionCostCard, { ProjectedTransactionCostCard } from "./TransactionCostCard";
import { simulationMetaPills } from "./strategyMetaPills";
import { describeDataWindow } from "../../utils/dataWindow";
import DataWindowNote from "../../components/ui/DataWindowNote";
import { formatStrategyProgress, STRATEGY_PRIMARY_ACTION_WIDTH } from "./strategyActionFeedback";
import "./strategy.css";

function backtestProgressLabel(progress) {
  const phase = progress?.phase;
  const phaseLabels = {
    download: formatStrategyProgress(
      T.common.loadingTickerProgress || "Loading {ticker} ({current}/{total})",
      progress
    ),
    simulate: T.common.runningBacktest || "Simulating portfolio...",
    montecarlo: formatStrategyProgress(
      T.common.monteCarloProgress || "Simulation ({current}/{total})",
      progress
    ),
    ratestress: T.backtest.rateStressRunning,
  };
  return phaseLabels[phase] || T.common.runningBacktest;
}

export default function BacktestContent({
  result,
  loading,
  run,
  error,
  progress,
  onPurge,
  onCancel,
  hasCachedResult = false,
  staleResult = false,
  unverifiableResult = false,
  denomination = "USD",
  runDisabled = false,
  runDisabledReason,
  cacheWarning,
}) {
  const [showReal, setShowReal] = useState(false);
  const [viewMode, setViewMode] = usePersistedState("meridian:portfolio:view:backtest", "results");
  const viewOptions = [
    { key: "results", label: T.common.modeLabels.backtest },
    { key: "instructions", label: T.common.instructions },
  ];
  const banner = (
    <>
      <TabActionBanner
        runLabel={`\u25B6 ${T.backtest.runBacktest}`}
        onRun={run}
        runDisabled={runDisabled}
        runDisabledReason={runDisabledReason}
        warning={cacheWarning}
        staleWarning={
          unverifiableResult
            ? T.common.strategyResultUnverifiable
            : staleResult
              ? T.common.strategyResultStale
              : undefined
        }
        loading={loading}
        loadingLabel={backtestProgressLabel(progress)}
        primaryWidth={STRATEGY_PRIMARY_ACTION_WIDTH}
        onCancel={onCancel}
        hasResult={!!result}
        hasCached={hasCachedResult}
        onPurge={onPurge}
        error={error}
        metaPills={
          result
            ? [
                ...simulationMetaPills({
                  denomination,
                  nSimulations: result.mc_result?.n_simulations,
                  elapsedSeconds: result.elapsed_seconds,
                }),
                ...(result.leverage_warning
                  ? [
                      {
                        color: C.accent2,
                        label: result.leverage_stats
                          ? `${T.common.leveraged} ${formatFixed(result.leverage_stats.leverage_ratio, 2)}×`
                          : T.common.leveraged,
                      },
                    ]
                  : []),
              ]
            : undefined
        }
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        viewOptions={viewOptions}
      />
    </>
  );

  if (loading && !result) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100%",
          minHeight: 400,
          flexDirection: "column",
          gap: 12,
        }}
      >
        <style>{`@keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.35} }`}</style>
        {(() => {
          const phase = progress?.phase;
          const pctDone = progress?.total > 0 ? (progress.current / progress.total) * 100 : 0;
          const label = backtestProgressLabel(progress);
          const showBar = phase === "download" || phase === "montecarlo";
          return (
            <>
              <div
                style={{
                  fontSize: 14,
                  color: C.accent,
                  letterSpacing: "normal",
                  ...mono,
                  ...(showBar ? {} : { animation: "pulse 1.4s ease-in-out infinite" }),
                }}
              >
                {label}
              </div>
              {showBar && (
                <div
                  style={{
                    width: 280,
                    height: 4,
                    background: C.border,
                    borderRadius: 2,
                  }}
                >
                  <div
                    className="strategy-progress-fill"
                    style={{
                      width: "100%",
                      height: 4,
                      background: C.accent,
                      borderRadius: 2,
                      transform: `scaleX(${pctDone / 100})`,
                      transformOrigin: "left center",
                      transition: "transform 0.2s",
                    }}
                  />
                </div>
              )}
            </>
          );
        })()}
        <CancelRunButton onClick={onCancel} />
      </div>
    );
  }

  if (viewMode === "instructions") {
    return (
      <>
        {banner}
        <IntroSurface
          title={T.backtest.title}
          sections={[...T.methodology.backtest, T.methodology.eurInvestor]}
        />
      </>
    );
  }

  if (!result) {
    return (
      <>
        {banner}
        <IntroSurface
          title={T.backtest.title}
          sections={[...T.methodology.backtest, T.methodology.eurInvestor]}
        />
      </>
    );
  }

  const s = result.stats;
  const dataWindow = describeDataWindow({
    start: result.dates?.[0],
    end: result.dates?.at(-1),
    completedAt: result._completed_at,
    endYear: result.provenance?.request?.end_year,
    estimatedCpiMonths: result.estimated_cpi_months,
  });

  return (
    <>
      {banner}
      <DataWindowNote dataWindow={dataWindow} />

      {result.leverage_stats && (
        <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
          <StatCard
            label={T.optimize?.leverageRatio || "Leverage"}
            value={`${formatFixed(result.leverage_stats.leverage_ratio, 2)}×`}
            color={C.accent2}
            info={T.optimize.leverageRatioInfo}
          />
          <StatCard
            label={T.optimize?.cumInterest || "Cum. Interest"}
            value={fmtCcy(result.leverage_stats.cumulative_interest, denomination)}
            color={C.accent2}
            info={T.optimize.cumInterestInfo}
          />
          <StatCard
            label={T.optimize?.annualDrag || "Annual Drag"}
            value={pct(result.leverage_stats.annualized_drag)}
            sub={T.common?.ofInitial || "of initial"}
            color={C.accent2}
            info={T.optimize.annualDragInfo}
          />
          {result.leverage_stats.margin_call_count > 0 && (
            <StatCard
              label={T.optimize?.marginCallCount || "Margin Calls"}
              value={result.leverage_stats.margin_call_count}
              color={C.danger}
              info={T.optimize.marginCallCountInfo}
            />
          )}
          {result.leverage_stats.total_liquidated > 0 && (
            <StatCard
              label={T.optimize?.totalLiquidated || "Forced Liquidation"}
              value={fmtCcy(result.leverage_stats.total_liquidated, denomination)}
              color={C.danger}
              info={T.optimize.totalLiquidatedInfo}
            />
          )}
          <StatCard
            label={T.optimize?.maxLeverageReached || "Max Leverage"}
            value={`${formatFixed(
              result.leverage_stats.max_month_end_leverage_reached ??
                result.leverage_stats.max_leverage_reached,
              2
            )}×`}
            color={C.accent2}
            info={T.optimize.backtestMaxLeverageInfo}
          />
        </div>
      )}

      {result.mc_result?.mc_leverage_stats && (
        <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
          <StatCard
            label={T.optimize?.marginCallProb || "Margin Call Prob."}
            value={pct(result.mc_result.mc_leverage_stats.margin_call_probability)}
            color={
              result.mc_result.mc_leverage_stats.margin_call_probability > 0.5
                ? C.danger
                : result.mc_result.mc_leverage_stats.margin_call_probability > 0.1
                  ? C.accent2
                  : C.success
            }
            info={T.optimize.marginCallProbInfo}
          />
          <StatCard
            label={T.optimize?.marginCallCount || "Mean Margin Calls"}
            value={formatFixed(result.mc_result.mc_leverage_stats.mean_margin_calls, 1)}
            color={C.accent2}
            info={T.optimize.meanMarginCallsInfo}
          />
        </div>
      )}

      {result.rate_stress && (
        <div style={{ marginBottom: 24 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              fontSize: 13,
              color: C.textDim,
              letterSpacing: "normal",
              marginBottom: 8,
            }}
          >
            {T.optimize?.rateStress || "RATE STRESS SCENARIOS"}
            <InfoTip text={T.optInfo.rateStress} />
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {Object.entries(result.rate_stress).map(([label, data]) => (
              <div
                key={label}
                style={{
                  flex: "1 1 120px",
                  background: C.panel,
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  padding: "10px 12px",
                }}
              >
                <div
                  style={{
                    fontSize: 12,
                    color: C.accent,
                    letterSpacing: "normal",
                    marginBottom: 8,
                    ...mono,
                  }}
                >
                  {rateStressScenarioLabel(label)} ({formatFixed(data.rate * 100, 1)}%)
                </div>
                <div style={{ fontSize: 14, color: C.text, ...mono }}>
                  {fmtCcy(data.final, denomination)}
                </div>
                <div style={{ fontSize: 12, color: C.textDim, ...mono }}>
                  {T.optimize.rateStressCagr}: {pct(data.stats.cagr)} |{" "}
                  {T.optimize.rateStressDrawdown}: {pct(data.stats.max_drawdown)}
                </div>
                <div style={{ fontSize: 12, color: C.textDim, ...mono }}>
                  {T.optimize.transactionCosts}: {fmtCcy(data.transaction_costs, denomination)}
                </div>
                {data.margin_calls > 0 && (
                  <div style={{ fontSize: 12, color: C.danger, ...mono }}>
                    {data.margin_calls}{" "}
                    {data.margin_calls === 1
                      ? T.optimize.rateStressMarginCall
                      : T.optimize.rateStressMarginCalls}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {result.leverage_stats?.month_end_leverage_history && (
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
            {T.optimize?.leverageDrift || "MONTH-END LEVERAGE"}
          </div>
          <LeverageDriftChart
            leverageHistory={result.leverage_stats.month_end_leverage_history}
            dates={result.dates}
            maintenanceMargin={result.leverage_stats.maintenance_margin || 0.25}
          />
        </div>
      )}

      <div style={{ marginBottom: 24 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <StatCard
            label={T.statsTable.cagr}
            value={pct(s.cagr)}
            color={C.accent}
            info={RESULT_INFO.cagr}
          />
          <StatCard
            label={T.statsTable.realCagr}
            value={pct(s.real_cagr)}
            sub={T.common.inflationAdj}
            color={C.success}
            info={RESULT_INFO.realCagr}
          />
          <StatCard
            label={T.statsTable.stdDev}
            value={pct(s.std_dev)}
            sub={T.common.annualised}
            color={C.textDim}
            info={RESULT_INFO.stdDev}
          />
          <StatCard
            label={T.statsTable.sharpe}
            value={s.sharpe == null ? "\u2014" : formatFixed(s.sharpe, 2)}
            color={C.accent}
            info={RESULT_INFO.sharpe}
          />
          <StatCard
            label={T.statsTable.sortino}
            value={s.sortino == null ? "\u2014" : formatFixed(s.sortino, 2)}
            color={C.accent}
            info={RESULT_INFO.sortino}
          />
          <StatCard
            label={T.statsTable.maxDrawdown}
            value={pct(s.max_drawdown)}
            sub={drawdownPeriodLabel(s.max_dd_start, s.max_dd_end)}
            color={C.danger}
            info={RESULT_INFO.maxDD}
            minWidth="max-content"
          />
          <StatCard
            label={T.statsTable.calmar}
            value={s.calmar == null ? "\u2014" : formatFixed(s.calmar, 2)}
            color={C.accent}
            info={RESULT_INFO.calmar}
          />
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <TransactionCostCard result={result} denomination={denomination} />
        </div>
      </div>

      <div style={{ marginBottom: 24 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            marginBottom: 8,
          }}
        >
          <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal" }}>
            {T.backtest.growthOf} {fmtCcy(result.initial_amount, denomination)}
          </div>
          <div style={{ display: "flex", alignItems: "center" }}>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                cursor: "pointer",
                ...mono,
                fontSize: 13,
                color: C.textDim,
              }}
            >
              <input
                type="checkbox"
                checked={showReal}
                onChange={(e) => setShowReal(e.target.checked)}
                style={{ accentColor: C.accent, width: 24, height: 24, flexShrink: 0 }}
              />
              {T.backtest.inflationAdjusted}
            </label>
            <InfoTip label={T.backtest.inflationAdjusted} text={T.backtest.inflationAdjustedInfo} />
          </div>
        </div>
        <GrowthChart
          dates={result.dates}
          nominal={result.wealth_nominal}
          real={result.wealth_real}
          comparisons={result.comparisons}
          showReal={showReal}
          denomination={denomination}
        />
      </div>

      <div style={{ marginBottom: 24 }}>
        <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
          {T.backtest.drawdown}
        </div>
        <DrawdownChart
          dates={result.dates}
          drawdown={result.drawdown}
          comparisons={result.comparisons}
        />
      </div>

      <div style={{ marginBottom: 24 }}>
        <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
          {T.backtest.annualReturns}
        </div>
        <AnnualReturnsChart annualReturns={result.annual_returns} />
      </div>

      <div style={{ marginBottom: 24 }}>
        <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
          {T.backtest.annualDividendIncome}
        </div>
        <IncomeChart annualIncome={result.annual_income} denomination={denomination} />
      </div>

      <div style={{ marginBottom: 24 }}>
        <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
          {T.backtest.statistics}
        </div>
        <StatsTable
          stats={result.stats}
          comparisons={result.comparisons}
          denomination={denomination}
          transactionCosts={result.transaction_costs}
          transactionCostBreakdown={result.transaction_cost_breakdown}
        />
      </div>

      {result.rolling && result.rolling.length > 0 && <RollingChart rolling={result.rolling} />}

      {result.mc_result && (
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
            {T.backtest.monteCarloTitle} (
            {T.backtest.monteCarloSub
              .replace("{n}", formatNumber(result.mc_result.n_simulations))
              .replace("{yr}", Math.round(result.mc_result.simulation_months / 12))}
            )
          </div>
          <MCBacktestChart mcResult={result.mc_result} denomination={denomination} />
          <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <ProjectedTransactionCostCard
              summary={result.mc_result.transaction_cost_summary}
              denomination={denomination}
              years={result.mc_result.simulation_months / 12}
              initialAmount={result.initial_amount}
              hasCostModel={!!result.transaction_cost_assumptions}
              assumptions={result.transaction_cost_assumptions}
            />
          </div>
        </div>
      )}
      {result.provenance?.request_sha256 && (
        <div
          style={{
            textAlign: "right",
            fontSize: 11,
            color: C.muted,
            letterSpacing: "normal",
            ...mono,
            marginBottom: 8,
          }}
        >
          {T.common.runDigest.replace("{digest}", result.provenance.request_sha256.slice(0, 8))}
        </div>
      )}
    </>
  );
}
