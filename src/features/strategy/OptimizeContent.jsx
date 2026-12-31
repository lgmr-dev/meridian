import { useMemo, useState } from "react";
import { formatFixed, formatNumber, formatRounded } from "../../utils/localeNumber";
import { C, mono, fmtCcy, pct } from "../../theme";
import { T, getTranslationRevision } from "../../i18n";
import { RESULT_INFO } from "../../constants";
import IntroSurface from "../../components/ui/IntroSurface";
import StatCard from "../../components/ui/StatCard";
import Pill from "../../components/ui/Pill";
import InfoTip from "../../components/ui/InfoTip";
import TabActionBanner from "../../components/ui/TabActionBanner";
import CancelRunButton from "../../components/ui/CancelRunButton";
import usePersistedState from "../../hooks/usePersistedState";
import OptimalWeightsTable from "./OptimalWeightsTable";
import GrowthChart from "./GrowthChart";
import DrawdownChart from "./DrawdownChart";
import RollingChart from "./RollingChart";
import AnnualReturnsChart from "./AnnualReturnsChart";
import IncomeChart from "./IncomeChart";
import StatsTable from "./StatsTable";
import EfficientFrontierChart from "./EfficientFrontierChart";
import CorrelationMatrix from "./CorrelationMatrix";
import ProjectionChart from "./ProjectionChart";
import MCLeverageDriftChart from "./MCLeverageDriftChart";
import { rateStressScenarioLabel } from "./rateStressLabels";
import { drawdownPeriodLabel } from "./drawdownPeriodLabel";
import TransactionCostCard, { ProjectedTransactionCostCard } from "./TransactionCostCard";
import { simulationMetaPills } from "./strategyMetaPills";
import { formatStrategyProgress, STRATEGY_PRIMARY_ACTION_WIDTH } from "./strategyActionFeedback";
import { describeDataWindow } from "../../utils/dataWindow";
import DataWindowNote from "../../components/ui/DataWindowNote";
import "./strategy.css";

const rsThStyle = {
  textAlign: "left",
  padding: "6px 10px",
  fontSize: 12,
  letterSpacing: "normal",
  color: C.muted,
  borderBottom: `1px solid ${C.border}`,
  ...mono,
  fontWeight: 400,
};

const rsTdStyle = {
  padding: "6px 10px",
  borderBottom: `1px solid ${C.border}`,
  fontSize: 13,
  ...mono,
  color: C.textDim,
};

function cmlUnavailableMessage(reason) {
  const messages = {
    invalid_point_count: T.optimize.cmlUnavailableInvalidPointCount,
    infeasible_constraints: T.optimize.cmlUnavailableInfeasibleConstraints,
    unsupported_gross_domain: T.optimize.cmlUnavailableUnsupportedGrossDomain,
    unsupported_financing_regime: T.optimize.cmlUnavailableUnsupportedFinancingRegime,
    no_positive_net_excess_return: T.optimize.cmlUnavailableNoPositiveExcess,
    zero_risky_exposure: T.optimize.cmlUnavailableZeroRiskyExposure,
    zero_volatility: T.optimize.cmlUnavailableZeroVolatility,
    minimum_variance_unavailable: T.optimize.cmlUnavailableMinimumVariance,
    maximum_return_unavailable: T.optimize.cmlUnavailableMaximumReturn,
  };
  return messages[reason] || T.optimize.cmlUnavailable;
}

function isBootstrapProgress(progress) {
  return typeof progress?.detail === "string" && progress.detail.startsWith("Bootstrap");
}

function optimizeProgressLabel(progress) {
  const phase = progress?.phase;
  const bootstrapProgress = isBootstrapProgress(progress);
  const phaseLabels = {
    download: formatStrategyProgress(
      T.common.loadingTickerProgress || "Loading {ticker} ({current}/{total})",
      progress
    ),
    optimize: bootstrapProgress
      ? formatStrategyProgress(
          T.optimize.bootstrapProgress || "Bootstrap ({current}/{total})",
          progress
        )
      : T.optimize.hrpAllocationProgress || "HRP allocation",
    frontier: T.optimize?.computingFrontier || "Building frontier",
    backtest: T.optimize?.backtestingAllocation || "Backtesting",
    projection: T.optimize?.runningProjection || "Projecting",
  };
  return phaseLabels[phase] || T.common.optimizingPortfolio;
}

export default function OptimizeContent({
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
  dataSource = "yfinance",
  denomination = "USD",
  runDisabled = false,
  runDisabledReason,
  cacheWarning,
}) {
  const [showReal, setShowReal] = useState(false);
  const [viewMode, setViewMode] = usePersistedState("meridian:portfolio:view:optimize", "results");
  const translationRevision = getTranslationRevision();
  const viewOptions = [
    { key: "results", label: T.common.modeLabels.optimize },
    { key: "instructions", label: T.common.instructions },
  ];
  const objectiveLabel = useMemo(() => {
    void translationRevision;
    return result
      ? result.objective === "sharpe"
        ? T.optimize.maxSharpeLabel
        : result.objective === "kelly"
          ? T.optimize.maxKellyLabel
          : result.objective === "cvar"
            ? T.optimize.minCVaR
            : result.objective === "hrp"
              ? result.hrp_kappa > 0
                ? `HRP (\u03BA=${result.hrp_kappa})`
                : "HRP"
              : T.optimize.maxSortinoLabel
      : null;
  }, [result, translationRevision]);
  const isDeterministic =
    result?.error == null && result?.objective === "hrp" && Number(result?.hrp_kappa ?? 0) === 0;
  const usesBlackLitterman = result?.return_model === "black_litterman";
  const blackLittermanViewsLabel = usesBlackLitterman
    ? T.optimize.blViewsApplied
        .replace("{applied}", result.bl_applied_view_count)
        .replace("{requested}", result.bl_requested_view_count)
    : null;
  const forwardEstimateLabel = usesBlackLitterman
    ? T.optimize.blPosteriorEstimate
    : T.common.bootstrapMean;
  const weightUncertainty = result?.weight_uncertainty;
  const hasJointWeightScenarios =
    weightUncertainty?.method === "observed_bootstrap_portfolios_by_pc1_score";
  const pc1ExplainedVarianceRatio = weightUncertainty?.pc1_explained_variance_ratio;
  const hasWeightScenarioExplanation =
    hasJointWeightScenarios &&
    typeof pc1ExplainedVarianceRatio === "number" &&
    Number.isFinite(pc1ExplainedVarianceRatio);
  const rebalanceLabel = useMemo(() => {
    void translationRevision;
    return result?.rebalance === "annual"
      ? T.backtest.rebalanceAnnual
      : result?.rebalance === "quarterly"
        ? T.backtest.rebalanceQuarterly
        : result?.rebalance === "threshold"
          ? T.backtest.rebalanceThreshold
          : T.backtest.rebalanceNone;
  }, [result?.rebalance, translationRevision]);
  const banner = (
    <>
      <TabActionBanner
        runLabel={`\u25B6 ${T.optimize.runOptimizer}`}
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
        loadingLabel={optimizeProgressLabel(progress)}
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
                  nSimulations: result.projection?.n_simulations,
                  elapsedSeconds: result.elapsed_seconds,
                }),
                ...(usesBlackLitterman
                  ? [
                      { color: C.iris, label: T.optimize.blPosterior },
                      { color: C.iris, label: blackLittermanViewsLabel },
                    ]
                  : []),
                ...(isDeterministic
                  ? [{ color: C.success, label: T.optimize.deterministic || "Deterministic" }]
                  : result.error == null
                    ? [{ color: C.success, label: T.optimize.bootstrapMethod || "Bootstrap" }]
                    : []),
                { color: C.accent, label: objectiveLabel },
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
          const label = optimizeProgressLabel(progress);
          const showBar = phase === "download" || phase === "optimize";
          return (
            <>
              <div
                style={{
                  fontSize: 14,
                  color: C.accent,
                  letterSpacing: "normal",
                  whiteSpace: "nowrap",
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
                      transformOrigin: "left",
                      transition: "transform 0.2s",
                    }}
                  />
                </div>
              )}
              {phase === "optimize" && isBootstrapProgress(progress) && (
                <div style={{ fontSize: 12, color: C.textDim, ...mono }}>
                  {T.common.bootstrapHint}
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
          title={T.optimize.title}
          sections={[...T.methodology.optimize, T.methodology.eurInvestor]}
        />
      </>
    );
  }

  if (!result) {
    return (
      <>
        {banner}
        <IntroSurface
          title={T.optimize.title}
          sections={[...T.methodology.optimize, T.methodology.eurInvestor]}
        />
      </>
    );
  }

  if (result.error) {
    return (
      <>
        {banner}
        <div
          style={{
            border: `1px solid ${C.danger}`,
            color: C.danger,
            background: C.panel,
            borderRadius: 6,
            padding: 12,
            ...mono,
            fontSize: 13,
          }}
        >
          {result.error}
        </div>
      </>
    );
  }

  const s = result.stats;
  const hasBacktest = s && Array.isArray(result.dates) && result.dates.length > 0;
  const dataWindow = describeDataWindow({
    start: result.history_start,
    end: result.history_end,
    completedAt: result._completed_at,
    endYear: result.provenance?.request?.end_year,
    estimatedCpiMonths: result.estimated_cpi_months,
  });

  return (
    <>
      {banner}
      <DataWindowNote dataWindow={dataWindow} />

      <div style={{ marginBottom: 24 }}>
        <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
          {T.optimize.recommendedAllocation}
        </div>
        <OptimalWeightsTable
          optimalWeights={result.optimal_weights}
          weightUncertainty={weightUncertainty}
          dataSource={dataSource}
        />
      </div>

      {hasBacktest && (
        <>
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
          </div>

          <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
            <Pill color={C.textDim} label={T.optimize.historicalBacktest} />
            <Pill
              color={C.textDim}
              label={`${result.history_start} \u2192 ${result.history_end}`}
            />
            <Pill
              color={C.textDim}
              label={`${result.history_months} ${result.history_months === 1 ? T.common.monthAbbrev : T.common.months} ${T.common.history}`}
            />
            <Pill color={C.textDim} label={rebalanceLabel} />
            <TransactionCostCard result={result} denomination={denomination} />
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
                <InfoTip
                  label={T.backtest.inflationAdjusted}
                  text={T.backtest.inflationAdjustedInfo}
                />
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
            <div
              style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}
            >
              {T.backtest.drawdown}
            </div>
            <DrawdownChart
              dates={result.dates}
              drawdown={result.drawdown}
              comparisons={result.comparisons}
            />
          </div>

          <div style={{ marginBottom: 24 }}>
            <div
              style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}
            >
              {T.backtest.annualReturns}
            </div>
            <AnnualReturnsChart annualReturns={result.annual_returns} />
          </div>

          <div style={{ marginBottom: 24 }}>
            <div
              style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}
            >
              {T.backtest.annualDividendIncome}
            </div>
            <IncomeChart annualIncome={result.annual_income} denomination={denomination} />
          </div>

          <div style={{ marginBottom: 24 }}>
            <div
              style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}
            >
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
        </>
      )}

      {result.portfolio_stats?.expected_return != null && (
        <div style={{ display: "flex", gap: 8, marginBottom: 24, flexWrap: "wrap" }}>
          <StatCard
            label={T.optimize.expectedReturn}
            value={pct(result.portfolio_stats.expected_return)}
            sub={forwardEstimateLabel}
            color={C.accent}
            info={RESULT_INFO.expectedReturn}
          />
          <StatCard
            label={T.optimize.expectedRisk}
            value={pct(result.portfolio_stats.expected_risk)}
            sub={forwardEstimateLabel}
            color={C.textDim}
            info={RESULT_INFO.expectedRisk}
          />
          <StatCard
            label={T.optimize.optSharpe}
            value={
              result.portfolio_stats.sharpe == null
                ? "\u2014"
                : formatFixed(result.portfolio_stats.sharpe, 2)
            }
            sub={forwardEstimateLabel}
            color={C.accent}
            info={RESULT_INFO.sharpe}
          />
          <StatCard
            label={T.optimize.optSortino}
            value={
              result.portfolio_stats.sortino == null
                ? "\u2014"
                : formatFixed(result.portfolio_stats.sortino, 2)
            }
            sub={forwardEstimateLabel}
            color={C.accent}
            info={RESULT_INFO.sortino}
          />
          {result.portfolio_stats.cvar_monthly != null && (
            <StatCard
              label={`CVaR ${formatRounded((result.portfolio_stats.cvar_alpha ?? 0.05) * 100, 10)}%`}
              value={pct(result.portfolio_stats.cvar_monthly)}
              sub={T.optimize.cvarSub || "monthly tail loss"}
              color={C.danger}
              info={RESULT_INFO.optCvar}
            />
          )}
          {result.portfolio_stats.var_monthly != null && (
            <StatCard
              label={`VaR ${formatRounded((result.portfolio_stats.cvar_alpha ?? 0.05) * 100, 10)}%`}
              value={pct(result.portfolio_stats.var_monthly)}
              sub={T.optimize.varSub || "monthly quantile"}
              color={C.textDim}
              info={RESULT_INFO.optVar}
            />
          )}
          <StatCard
            label={T.optimize.convergedLabel}
            value={`${result.converged}/${result.n_bootstrap}`}
            color={result.converged / result.n_bootstrap > 0.8 ? C.success : C.accent2}
            info={T.optimize.convergedInfo}
          />
        </div>
      )}

      {result.leverage_stats && (
        <div style={{ display: "flex", gap: 8, marginBottom: 24, flexWrap: "wrap" }}>
          <StatCard
            label={T.optimize.leverageRatio || "Leverage"}
            value={`${formatFixed(result.leverage_stats.leverage_ratio, 2)}×`}
            color={C.accent2}
            info={T.optimize.leverageRatioInfo}
          />
          <StatCard
            label={T.optimize.borrowCost || "Borrow Cost"}
            value={pct(result.leverage_stats.annual_borrow_cost)}
            sub={T.common.perAnnum}
            color={C.accent2}
            info={T.optimize.borrowCostInfo}
          />
          {result.leverage_stats.fallback_count > 0 && (
            <StatCard
              label={T.optimize.leverageFallbacks || "Fallbacks"}
              value={result.leverage_stats.fallback_count}
              color={C.danger}
              info={T.optimize.leverageFallbacksInfo}
            />
          )}
        </div>
      )}

      {result.projection?.mc_leverage_stats && (
        <div style={{ display: "flex", gap: 8, marginBottom: 24, flexWrap: "wrap" }}>
          <StatCard
            label={T.optimize.marginCallProb || "Margin Call Prob."}
            value={pct(result.projection.mc_leverage_stats.margin_call_probability)}
            color={
              result.projection.mc_leverage_stats.margin_call_probability > 0.5
                ? C.danger
                : result.projection.mc_leverage_stats.margin_call_probability > 0.1
                  ? C.accent2
                  : C.success
            }
            info={T.optimize.marginCallProbInfo}
          />
          <StatCard
            label={T.optimize.marginCallCount || "Mean Margin Calls"}
            value={formatFixed(result.projection.mc_leverage_stats.mean_margin_calls, 1)}
            color={C.accent2}
            info={T.optimize.meanMarginCallsInfo}
          />
          {result.projection.mc_leverage_stats.leverage_history_percentiles?.max_observed !=
            null && (
            <StatCard
              label={T.optimize.maxLeverageReached || "Max Leverage Reached"}
              value={`${formatFixed(result.projection.mc_leverage_stats.leverage_history_percentiles.max_observed, 2)}\u00D7`}
              color={C.iris}
              info={
                T.optimize.maxLeverageReachedInfo ||
                "Highest realised leverage (gross/equity) observed across all simulated months and paths. Above 1/maintenance_margin a margin call fires."
              }
            />
          )}
        </div>
      )}

      {result.projection?.mc_leverage_stats?.leverage_history_percentiles && (
        <div style={{ marginBottom: 24 }}>
          <div
            style={{
              fontSize: 13,
              color: C.textDim,
              letterSpacing: "normal",
              marginBottom: 8,
            }}
          >
            {T.optimize.mcLeverageDrift || "MC LEVERAGE DRIFT (p10–p90 BAND)"}
          </div>
          <MCLeverageDriftChart
            percentiles={result.projection.mc_leverage_stats.leverage_history_percentiles}
            maintenanceMargin={result.leverage_stats?.maintenance_margin || 0.25}
          />
        </div>
      )}

      {result.projection?.rate_stress && (
        <div style={{ marginBottom: 24 }}>
          <div
            style={{
              fontSize: 13,
              color: C.textDim,
              letterSpacing: "normal",
              marginBottom: 8,
            }}
          >
            {T.optimize.rateStress || "RATE STRESS SCENARIOS"}
          </div>
          <div
            style={{
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: 12,
              overflowX: "auto",
            }}
          >
            <table style={{ width: "100%", borderCollapse: "collapse", ...mono, fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={rsThStyle}>{T.optimize.rateStressScenario || "Scenario"}</th>
                  <th style={{ ...rsThStyle, textAlign: "right" }}>
                    {T.optimize.rateStressRate || "Borrow Rate"}
                  </th>
                  <th style={{ ...rsThStyle, textAlign: "right" }}>
                    {T.optimize.rateStressP10 || "P10 Final"}
                  </th>
                  <th style={{ ...rsThStyle, textAlign: "right" }}>
                    {T.optimize.rateStressP50 || "P50 Final"}
                  </th>
                  <th style={{ ...rsThStyle, textAlign: "right" }}>
                    {T.optimize.rateStressP90 || "P90 Final"}
                  </th>
                  <th style={{ ...rsThStyle, textAlign: "right" }}>{T.optimize.rateStressCost}</th>
                  <th style={{ ...rsThStyle, textAlign: "right" }}>
                    {T.optimize.rateStressRuin || "Ruin"}
                  </th>
                  <th style={{ ...rsThStyle, textAlign: "right" }}>
                    {T.optimize.rateStressMargin || "Margin Call"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(result.projection.rate_stress).map(([label, data]) => (
                  <tr key={label}>
                    <td style={{ ...rsTdStyle, color: C.text, fontWeight: 510 }}>
                      {rateStressScenarioLabel(label)}
                    </td>
                    <td style={{ ...rsTdStyle, textAlign: "right" }}>{pct(data.rate)}</td>
                    <td style={{ ...rsTdStyle, textAlign: "right" }}>
                      {fmtCcy(data.p10_final, denomination)}
                    </td>
                    <td style={{ ...rsTdStyle, textAlign: "right", color: C.text }}>
                      {fmtCcy(data.p50_final, denomination)}
                    </td>
                    <td style={{ ...rsTdStyle, textAlign: "right" }}>
                      {fmtCcy(data.p90_final, denomination)}
                    </td>
                    <td style={{ ...rsTdStyle, textAlign: "right" }}>
                      {fmtCcy(data.transaction_cost_p50, denomination)}
                    </td>
                    <td
                      style={{
                        ...rsTdStyle,
                        textAlign: "right",
                        color:
                          data.ruin_rate > 0.1
                            ? C.danger
                            : data.ruin_rate > 0
                              ? C.accent2
                              : C.textDim,
                      }}
                    >
                      {pct(data.ruin_rate)}
                    </td>
                    <td
                      style={{
                        ...rsTdStyle,
                        textAlign: "right",
                        color:
                          data.margin_call_probability > 0.3
                            ? C.danger
                            : data.margin_call_probability > 0.05
                              ? C.accent2
                              : C.textDim,
                      }}
                    >
                      {pct(data.margin_call_probability)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {result.objective !== "hrp" && (
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
            {T.optimize.efficientFrontier}
            {usesBlackLitterman ? ` — ${T.optimize.blPosterior}` : ""}
          </div>
          {result.cml_status?.available === false && (
            <div
              role="status"
              style={{
                marginBottom: 12,
                padding: "9px 12px",
                borderRadius: 6,
                border: `1px solid ${C.accent2}66`,
                background: C.accent2 + "12",
                color: C.accent2,
                fontSize: 12,
                lineHeight: 1.5,
                ...mono,
              }}
            >
              {cmlUnavailableMessage(result.cml_status.reason)}
            </div>
          )}
          <EfficientFrontierChart
            frontier={result.frontier}
            individualAssets={result.individual_assets}
            portfolioStats={result.portfolio_stats}
            cml={result.cml}
          />
        </div>
      )}

      {result.correlation_matrix && (
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
            {result.objective === "hrp" ? T.optimize.correlationHRP : T.optimize.correlationMVO}
          </div>
          <CorrelationMatrix
            correlationMatrix={result.correlation_matrix}
            tickers={result.tickers}
            clusterOrder={result.cluster_order}
          />
        </div>
      )}

      {(result.objective !== "hrp" || result.hrp_kappa > 0) && (
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
            {hasJointWeightScenarios ? T.optimize.weightScenarios : T.optimize.weightCI}
          </div>
          {hasWeightScenarioExplanation && (
            <div style={{ fontSize: 12, color: C.muted, marginBottom: 8, ...mono }}>
              {T.optimize.weightScenarioExplanation.replace(
                "{variance}",
                formatFixed(pc1ExplainedVarianceRatio * 100, 1)
              )}
            </div>
          )}
          <WeightScenarioTable
            optimalWeights={result.optimal_weights}
            weightUncertainty={weightUncertainty}
          />
        </div>
      )}

      {result.projection && (
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 13, color: C.textDim, letterSpacing: "normal", marginBottom: 8 }}>
            {T.optimize.forwardProjection}
            {usesBlackLitterman ? ` — ${T.optimize.blPosterior}` : ""} (
            {T.optimize.forwardProjectionSub
              .replace("{n}", formatNumber(result.projection.n_simulations))
              .replace("{yr}", Math.round(result.projection.projection_months / 12))}
            )
          </div>
          {result.projection.ruin_rate != null && (
            <div style={{ display: "flex", marginBottom: 8 }}>
              <div style={{ width: "100%", maxWidth: 220 }}>
                <StatCard
                  label={T.optimize.projRuinRate || "Ruin Rate"}
                  value={pct(result.projection.ruin_rate)}
                  sub={T.optimize.forwardProjectionMetric || "Forward projection"}
                  info={
                    T.optimize.projRuinSub || "Projected paths that fell below one currency unit."
                  }
                  color={
                    result.projection.ruin_rate === 0
                      ? C.success
                      : result.projection.ruin_rate < 0.1
                        ? C.accent2
                        : C.danger
                  }
                />
              </div>
            </div>
          )}
          <ProjectionChart projection={result.projection} denomination={denomination} />
          <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <ProjectedTransactionCostCard
              summary={result.projection.transaction_cost_summary}
              denomination={denomination}
              years={result.projection.projection_months / 12}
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

function WeightScenarioTable({ optimalWeights, weightUncertainty }) {
  const sorted = useMemo(() => {
    if (!optimalWeights) return [];
    return Object.entries(optimalWeights)
      .map(([ticker, w]) => ({ ticker, ...w }))
      .sort((a, b) => (b.weight ?? b.median) - (a.weight ?? a.median));
  }, [optimalWeights]);

  const cellStyle = {
    padding: "6px 8px",
    borderBottom: `1px solid ${C.border}`,
    ...mono,
    fontSize: 14,
    color: C.text,
  };

  const hasJointScenarios =
    weightUncertainty?.method === "observed_bootstrap_portfolios_by_pc1_score";
  const headers = hasJointScenarios
    ? [
        { label: T.optimize.weightsTableTicker, align: "left" },
        { label: T.optimize.weightsTableRecommended, align: "right" },
        { label: T.optimize.weightsTableJointLow, align: "right" },
        { label: T.optimize.weightsTableJointMedian, align: "right" },
        { label: T.optimize.weightsTableJointHigh, align: "right" },
      ]
    : [
        { label: T.optimize.weightsTableTicker, align: "left" },
        { label: T.optimize.weightsTableRecommended, align: "right" },
        { label: T.optimize.weightsTableMedian, align: "right" },
        { label: T.optimize.weightsTableP10, align: "right" },
        { label: T.optimize.weightsTableP90, align: "right" },
        { label: T.optimize.weightsTableSpread, align: "right" },
      ];

  if (!sorted.length) return null;

  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            {headers.map((h) => (
              <th
                key={h.label}
                style={{
                  ...cellStyle,
                  color: C.accent,
                  fontWeight: 590,
                  borderBottom: `2px solid ${C.border}`,
                  textAlign: h.align,
                }}
              >
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((w) => {
            const weight = w.weight ?? w.median;
            const spread = (w.p90 ?? weight) - (w.p10 ?? weight);
            return (
              <tr key={w.ticker}>
                <td style={{ ...cellStyle, color: C.accent, fontWeight: 510 }}>{w.ticker}</td>
                <td style={{ ...cellStyle, textAlign: "right", fontWeight: 510 }}>
                  {formatFixed(weight * 100, 1)}%
                </td>
                {hasJointScenarios ? (
                  <>
                    <td style={{ ...cellStyle, textAlign: "right", color: C.textDim }}>
                      {formatFixed((w.p10 ?? weight) * 100, 1)}%
                    </td>
                    <td style={{ ...cellStyle, textAlign: "right" }}>
                      {formatFixed((w.median ?? weight) * 100, 1)}%
                    </td>
                    <td style={{ ...cellStyle, textAlign: "right", color: C.accent2 }}>
                      {formatFixed((w.p90 ?? weight) * 100, 1)}%
                    </td>
                  </>
                ) : (
                  <>
                    <td style={{ ...cellStyle, textAlign: "right" }}>
                      {formatFixed((w.median ?? weight) * 100, 1)}%
                    </td>
                    <td style={{ ...cellStyle, textAlign: "right", color: C.textDim }}>
                      {formatFixed((w.p10 ?? weight) * 100, 1)}%
                    </td>
                    <td style={{ ...cellStyle, textAlign: "right", color: C.textDim }}>
                      {formatFixed((w.p90 ?? weight) * 100, 1)}%
                    </td>
                  </>
                )}
                {!hasJointScenarios && (
                  <td
                    style={{
                      ...cellStyle,
                      textAlign: "right",
                      color: spread > 0.1 ? C.accent2 : spread > 0.05 ? C.textDim : C.success,
                    }}
                  >
                    {formatFixed(spread * 100, 1)}pp
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
