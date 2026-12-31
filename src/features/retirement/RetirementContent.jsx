import { useMemo, useState } from "react";
import {
  formatFixed,
  formatNumber,
  formatPlainNumber,
  formatRounded,
} from "../../utils/localeNumber";
import { C, mono, sans, fmtCcy, pct } from "../../theme";
import { getTranslationRevision, T } from "../../i18n";
import { API, INFO } from "../../constants";
import IntroSurface from "../../components/ui/IntroSurface";
import StatCard from "../../components/ui/StatCard";
import Pill from "../../components/ui/Pill";
import InfoTip from "../../components/ui/InfoTip";
import TabActionBanner from "../../components/ui/TabActionBanner";
import usePersistedState from "../../hooks/usePersistedState";
import { useTheme } from "../../hooks/useTheme.jsx";
import WealthChart from "./WealthChart";
import MilestoneAnalysis from "./MilestoneAnalysis";
import PassiveIncomeChart from "./PassiveIncomeChart";
import VulnerabilityChart from "./VulnerabilityChart";
import RealEstateSummaryCards, { formatParamAmount } from "./RealEstateSummaryCards";
import WealthComparisonChart from "./WealthComparisonChart";
import CashFlowWaterfallChart from "./CashFlowWaterfallChart";
import MonthlyCashFlowTable from "./MonthlyCashFlowTable";
import ScenarioCompare, {
  getResultTerminalIndex,
  getRetirementMetricIndex,
} from "./ScenarioCompare";
import SensitivityTable from "./SensitivityTable";
import FIREPriceSweepChart from "./FIREPriceSweepChart";
import { resolveFireCashFlowAssumptions } from "./fireAssumptions";
import { resolveIncomeYieldRate, selectedIncomeYieldModes } from "./incomeYield";
import { convertWithFxSnapshot } from "./realEstateRequestPlan";
import { NO_RETIREMENT_MONTH, RETIREMENT_RESULT_SCHEMA_VERSION } from "./resultProvenance";
import { describeDataWindow } from "../../utils/dataWindow";
import DataWindowNote from "../../components/ui/DataWindowNote";

const COUNTRY_FLAGS = { de: "\uD83C\uDDE9\uD83C\uDDEA", br: "\uD83C\uDDE7\uD83C\uDDF7" };

export default function RetirementContent({
  cfg,
  result,
  resultCompletedAt = null,
  loading,
  run,
  cancel,
  error,
  status,
  weightsValid,
  formIsValid = true,
  invalidReason = null,
  allocationValid = weightsValid,
  startSum,
  endSum,
  mode,
  setMode,
  resultsByCountry,
  sweepResults,
  reCfg,
  baseCurrency,
  resultCurrency,
  convert,
  dataSource,
  denomination = "USD",
  resultConfig,
  resultDenomination,
  staleResult = false,
  realEstateResultConfig,
  realEstateRequestPlan,
  realEstateResultCurrency,
  staleRealEstateResult = false,
  persistenceIssue = null,
  onLoadScenario,
  onPurge,
}) {
  const translationRevision = getTranslationRevision();
  const { themeName } = useTheme();
  const effectiveMode = mode === "fire" ? "simulation" : mode;
  const isSimFamily = effectiveMode === "simulation" || effectiveMode === "compare";

  const displayCfg = resultConfig || cfg;
  const displayDenomination = resultDenomination || denomination;
  const inflationIndexLabel =
    displayDenomination === "EUR"
      ? T.retirement.inflation.euroAreaHicp
      : T.retirement.inflation.usCpi;
  const realValuesBasisLabel = T.retirement.inflation.realValuesBasis.replace(
    "{index}",
    inflationIndexLabel
  );
  const incomeSnapshotTitle = `${T.retirement.incomeSnapshot.title} · ${inflationIndexLabel}`;
  const portfolioSnapshotTitle = `${T.retirement.snapshot.title} · ${inflationIndexLabel}`;
  const displayReCfg = realEstateResultConfig || reCfg;
  const displayBaseCurrency = realEstateResultCurrency || resultCurrency || baseCurrency;
  const resultAssumptionConvert = useMemo(() => {
    if (!realEstateResultConfig || !realEstateRequestPlan) return convert;
    const rates = realEstateRequestPlan.fx?.rates;
    return (amount, fromCurrency, toCurrency) =>
      convertWithFxSnapshot(amount, fromCurrency, toCurrency, rates);
  }, [convert, realEstateRequestPlan, realEstateResultConfig]);
  const formatResultCurrency = (value) => fmtCcy(value, displayDenomination);

  const displayTransitions = useMemo(
    () => Math.min(displayCfg.displayYears * 12, displayCfg.simulationYears * 12),
    [displayCfg.displayYears, displayCfg.simulationYears]
  );
  const retireMonth = useMemo(() => resolveRetireMonth(result, displayCfg), [result, displayCfg]);
  const retireYear = retireMonth / 12;
  const retireYearLabel = formatYear(retireYear);

  const resolvedYield = useMemo(() => resolveIncomeYieldRate(displayCfg), [displayCfg]);
  const yieldSeries = useMemo(() => {
    void translationRevision;
    void themeName;
    const colors = [C.p50, C.iris, C.accent3, C.accent2];
    return selectedIncomeYieldModes(displayCfg).map((mode, index) => ({
      mode,
      rate: resolveIncomeYieldRate(displayCfg, mode),
      label: T.retirement.fire.yieldPresets[mode],
      color: colors[index],
    }));
  }, [displayCfg, translationRevision, themeName]);

  const allocationFrac = (displayCfg.fire?.incomeAllocation ?? 100) / 100;
  const targetExpenseCoverage = displayCfg.fire?.targetExpenseCoverage ?? 1.5;
  const { monthlyExpenses } = resolveFireCashFlowAssumptions(displayCfg);
  const fiMultiple = displayCfg.fire?.fiMultiple ?? 30;
  const fiNumber = Math.round(monthlyExpenses * 12 * fiMultiple);
  const p = result?.percentiles;
  const last = p ? getResultTerminalIndex(result, p.p50) : null;
  const retireIdx = p ? getRetirementMetricIndex(retireMonth, p.p50) : null;
  const retirementMetricsAvailable = retireIdx != null;
  const withdrawalPhaseExists = retireMonth !== NO_RETIREMENT_MONTH;
  const displayPointCount =
    result?.schema_version === RETIREMENT_RESULT_SCHEMA_VERSION &&
    Number.isSafeInteger(result?.display_months)
      ? result.display_months + 1
      : displayTransitions;
  const activeResult = effectiveMode === "realestate" ? resultsByCountry : result;
  const hasResult = useMemo(
    () =>
      effectiveMode === "realestate"
        ? !!(resultsByCountry && Object.keys(resultsByCountry).length)
        : !!result,
    [effectiveMode, result, resultsByCountry]
  );
  const snapshotYears = useMemo(() => {
    if (!p?.p50?.length) return [];
    const baseYears = [1, 2, 5, 8, 10, 15, 20, 25, 30, 40, 50];
    const retirementYears = retirementMetricsAvailable ? [retireYear] : [];
    return [...new Set([...baseYears, ...retirementYears])]
      .sort((a, b) => a - b)
      .filter((yr) => yr > 0 && yr * 12 < p.p50.length);
  }, [p, retireYear, retirementMetricsAvailable]);
  const simulationsLabel = T.common.sims;
  const metaPills = useMemo(() => {
    void themeName;
    const pills = [{ color: C.accent2, label: displayDenomination, title: T.common.denomination }];
    if (activeResult?.n_simulations) {
      pills.push({
        color: C.success,
        label: `${formatNumber(activeResult.n_simulations)} ${simulationsLabel}`,
      });
    }
    if (activeResult?.elapsed_seconds != null) {
      pills.push({
        color: C.textDim,
        label: `${formatPlainNumber(activeResult.elapsed_seconds)}s`,
      });
    }
    if (effectiveMode !== "realestate" && result) {
      pills.push({ color: C.textDim, label: realValuesBasisLabel });
    }
    return pills;
  }, [
    activeResult,
    displayDenomination,
    effectiveMode,
    realValuesBasisLabel,
    result,
    simulationsLabel,
    themeName,
  ]);

  const [showInstructions, setShowInstructions] = usePersistedState(
    "meridian:retirement:instructions",
    false
  );

  const runLabel = `\u25B6 ${T.retirement.runSimulation}`;
  const simulationWorkloadLabel = T.common.yrTimesNPaths
    .replace("{yr}", cfg.simulationYears)
    .replace("{n}", formatNumber(cfg.nSims));

  const viewOptions = isSimFamily
    ? [
        {
          key: "chart",
          label: T.common.modeLabels.chart,
          tabId: "retirement-view-tab-chart",
          panelId: "retirement-view-panel-chart",
        },
        {
          key: "compare",
          label: T.common.modeLabels.compare,
          tabId: "retirement-view-tab-compare",
          panelId: "retirement-view-panel-compare",
        },
        {
          key: "instructions",
          label: T.common.instructions,
          tabId: "retirement-view-tab-instructions",
          panelId: "retirement-view-panel-instructions",
        },
      ]
    : [
        {
          key: "chart",
          label: T.common.modeLabels.chart,
          tabId: "retirement-view-tab-chart",
          panelId: "retirement-view-panel-chart",
        },
        {
          key: "instructions",
          label: T.common.instructions,
          tabId: "retirement-view-tab-instructions",
          panelId: "retirement-view-panel-instructions",
        },
      ];

  const currentViewKey = showInstructions
    ? "instructions"
    : mode === "compare"
      ? "compare"
      : "chart";
  const currentView = viewOptions.find((option) => option.key === currentViewKey);
  const activeViewPanelProps = {
    id: currentView.panelId,
    role: "tabpanel",
    "aria-labelledby": currentView.tabId,
    tabIndex: 0,
  };

  const handleViewChange = (next) => {
    if (next === "instructions") {
      setShowInstructions(true);
      return;
    }
    setShowInstructions(false);
    if (next === "compare" && mode !== "compare") setMode && setMode("compare");
    if (next === "chart" && mode === "compare") setMode && setMode("simulation");
  };

  const hasCached = !!(
    result ||
    (resultsByCountry && Object.keys(resultsByCountry).length) ||
    sweepResults
  );

  const staleWarning =
    effectiveMode === "realestate"
      ? staleRealEstateResult
        ? T.retirement.realEstateResultStale
        : undefined
      : staleResult
        ? T.retirement.resultStale
        : undefined;
  const persistenceWarning =
    persistenceIssue === "size"
      ? T.retirement.resultCacheSizeWarning
      : persistenceIssue === "storage"
        ? T.retirement.resultCacheStorageWarning
        : persistenceIssue
          ? T.retirement.resultCacheWarning
          : undefined;
  const runDisabled = !formIsValid || (isSimFamily && !allocationValid);
  const runDisabledReason = !formIsValid
    ? invalidReason || T.retirement.invalidInputsReason
    : isSimFamily && !allocationValid
      ? T.retirement.weightsInvalidReason
          .replace("{start}", formatRounded(startSum, 4))
          .replace("{end}", formatRounded(endSum, 4))
      : undefined;

  const rerunBar = (
    <TabActionBanner
      runLabel={runLabel}
      onRun={run}
      onCancel={cancel}
      runDisabled={runDisabled}
      runDisabledReason={runDisabledReason}
      loading={loading}
      hasResult={hasResult}
      hasCached={hasCached}
      onPurge={onPurge}
      error={error}
      status={status}
      warning={persistenceWarning}
      staleWarning={staleWarning}
      metaPills={metaPills}
      viewMode={currentViewKey}
      onViewModeChange={handleViewChange}
      viewLabel={T.common.viewSelector}
      viewOptions={viewOptions}
      rightSlot={
        effectiveMode === "simulation" && result ? (
          <SaveScenarioButton
            cfg={displayCfg}
            result={result}
            p={result.percentiles}
            last={getResultTerminalIndex(result, result.percentiles?.p50)}
            dataSource={displayCfg.dataSource || dataSource}
            denomination={displayDenomination}
          />
        ) : null
      }
    >
      {isSimFamily && (
        <span
          role={loading ? "status" : undefined}
          aria-hidden={!loading}
          style={{
            color: C.textDim,
            fontSize: 13,
            visibility: loading ? "visible" : "hidden",
            whiteSpace: "nowrap",
          }}
        >
          {simulationWorkloadLabel}
        </span>
      )}
    </TabActionBanner>
  );

  const introSections =
    effectiveMode === "realestate"
      ? T.methodology.realEstate
      : [...T.methodology.retirement, T.methodology.eurInvestor];
  const introTitle =
    effectiveMode === "realestate" ? T.retirement.realEstate.title : T.retirement.title;

  if (showInstructions) {
    return (
      <>
        {rerunBar}
        <div {...activeViewPanelProps}>
          <IntroSurface
            title={introTitle}
            titleStyle={{ letterSpacing: "-0.13px" }}
            sections={introSections}
          />
        </div>
      </>
    );
  }

  if (mode === "compare") {
    return (
      <>
        {rerunBar}
        <div {...activeViewPanelProps}>
          <ScenarioCompare onLoadScenario={onLoadScenario} />
        </div>
      </>
    );
  }

  if (!hasResult) {
    return (
      <>
        {rerunBar}
        <div {...activeViewPanelProps}>
          <IntroSurface
            title={introTitle}
            titleStyle={{ letterSpacing: "-0.13px" }}
            sections={introSections}
          />
        </div>
      </>
    );
  }

  if (effectiveMode === "simulation") {
    const hasSurvivalRetire30 = Object.prototype.hasOwnProperty.call(
      result,
      "survival_retire_plus_30_month"
    );
    const survivalIdx = hasSurvivalRetire30
      ? result.survival_retire_plus_30_month
      : Math.min(retireMonth + 360, result.survival.length - 1);
    const survAtRetirePlus30 = result.cumulative_survival_retire_plus_30;
    const retireYr = retireYear;
    const historyStartYear = Number.parseInt(String(result.history_start || "").slice(0, 4), 10);
    const showUcitsTruncationBanner =
      displayDenomination === "EUR" &&
      Number.isFinite(historyStartYear) &&
      historyStartYear <= 1996;

    const nowWealth = p.p50[0];
    const nowPassiveIncome = (nowWealth * allocationFrac * resolvedYield) / 12;
    const expensesAvailable = monthlyExpenses > 0;
    const nowFIRatio = expensesAvailable && fiNumber > 0 ? nowWealth / fiNumber : null;
    const nowExpCoverage = expensesAvailable ? nowPassiveIncome / monthlyExpenses : null;

    const retireWealth = retirementMetricsAvailable ? p.p50[retireIdx] : null;
    const fiRatio =
      retireWealth == null || !expensesAvailable || fiNumber <= 0 ? null : retireWealth / fiNumber;
    const passiveIncomeP50 =
      retireWealth == null ? null : (retireWealth * allocationFrac * resolvedYield) / 12;
    const expenseCoverage =
      passiveIncomeP50 == null || !expensesAvailable ? null : passiveIncomeP50 / monthlyExpenses;

    return (
      <>
        {rerunBar}
        <div {...activeViewPanelProps}>
          <DataWindowNote
            dataWindow={describeDataWindow({
              start: result.history_start,
              end: result.history_end,
              completedAt: resultCompletedAt,
              estimatedCpiMonths: result.estimated_cpi_months,
            })}
          />
          <div style={{ display: "flex", gap: 12, marginBottom: 24, flexWrap: "wrap" }}>
            <StatCard
              label={T.retirement.stats.medianFinal}
              value={formatResultCurrency(p.p50[last])}
              sub={`${T.common.year} ${displayCfg.displayYears}`}
              color={C.accent}
              info={INFO.medianFinal}
            />
            <StatCard
              label={T.retirement.stats.ruinRate}
              value={pct(result.ruin_rate)}
              sub={T.common.hitZeroRetirement.replace("{zero}", formatResultCurrency(0))}
              color={
                result.ruin_rate > 0.15 ? C.danger : result.ruin_rate > 0.05 ? C.accent2 : C.success
              }
              info={INFO.ruinRate.replace("{zero}", formatResultCurrency(0))}
            />
            <StatCard
              label={T.retirement.stats.p10Final}
              value={formatResultCurrency(p.p10[last])}
              sub={T.common.pessimistic}
              color={C.accent2}
              info={INFO.p10Final}
            />
            <StatCard
              label={T.retirement.stats.p90Final}
              value={formatResultCurrency(p.p90[last])}
              sub={T.common.optimistic}
              color={C.success}
              info={INFO.p90Final}
            />
            <StatCard
              label={T.retirement.stats.survivalRetire30}
              value={pct(survAtRetirePlus30)}
              sub={
                !retirementMetricsAvailable
                  ? withdrawalPhaseExists
                    ? T.retirement.fire.retirementMetricsUnavailable
                    : T.retirement.fire.noRetirementPlanned
                  : result.survival_retire_plus_30_clipped
                    ? `${T.common.year} ${formatYear(survivalIdx / 12)}`
                    : `${T.common.year} ${formatYear(retireYear + 30)}`
              }
              color={C.accent}
              info={INFO.survivalRetire30}
            />
            {result.vulnerability_score != null && (
              <StatCard
                label={T.retirement.stats.vulnerability}
                value={pct(result.vulnerability_score)}
                sub={
                  result.vulnerability_horizon_clipped
                    ? T.retirement.stats.vulnerabilitySubClipped.replace(
                        "{years}",
                        formatYear((result.vulnerability_horizon_months_actual ?? 0) / 12)
                      )
                    : T.retirement.stats.vulnerabilitySub
                }
                color={
                  result.vulnerability_score > 0.5
                    ? C.danger
                    : result.vulnerability_score > 0.25
                      ? C.accent2
                      : C.success
                }
                info={INFO.vulnerability}
              />
            )}
          </div>

          <div
            style={{
              fontSize: 12,
              letterSpacing: "-0.13px",
              color: C.accent2,
              ...mono,
              marginBottom: 8,
            }}
          >
            {T.retirement.fire.retireNow}
          </div>
          <div style={{ display: "flex", gap: 12, marginBottom: 32, flexWrap: "wrap" }}>
            <StatCard
              label={T.retirement.fire.fiRatio}
              value={pct(nowFIRatio)}
              sub={
                expensesAvailable
                  ? `${formatResultCurrency(nowWealth)} / ${formatResultCurrency(fiNumber)}`
                  : T.retirement.fire.zeroExpensesUnavailable
              }
              color={
                nowFIRatio == null
                  ? C.muted
                  : nowFIRatio >= 1
                    ? C.accent3
                    : nowFIRatio >= 0.75
                      ? C.accent2
                      : C.danger
              }
              info={INFO.fireFIRatio}
            />
            <StatCard
              label={T.retirement.fire.passiveIncome}
              value={`${formatResultCurrency(nowPassiveIncome)}${T.retirement.scenarios.comparison.perMonth}`}
              sub={T.retirement.fire.yieldStatus.replace(
                "{yield}",
                formatFixed(resolvedYield * 100, 1)
              )}
              color={C.accent3}
              info={INFO.firePassiveIncome}
            />
            <StatCard
              label={T.retirement.fire.expenseCoverage}
              value={pct(nowExpCoverage)}
              sub={
                expensesAvailable
                  ? T.retirement.fire.expenseCoverageStatus.replace(
                      "{expenses}",
                      formatResultCurrency(monthlyExpenses)
                    )
                  : T.retirement.fire.zeroExpensesUnavailable
              }
              color={
                nowExpCoverage == null
                  ? C.muted
                  : nowExpCoverage >= 1
                    ? C.accent3
                    : nowExpCoverage >= 0.75
                      ? C.accent2
                      : C.danger
              }
              info={INFO.fireExpenseCoverage}
            />
          </div>

          <div
            style={{
              fontSize: 12,
              letterSpacing: "-0.13px",
              color: C.iris,
              ...mono,
              marginBottom: 8,
            }}
          >
            {T.retirement.fire.atRetirement}{" "}
            {retirementMetricsAvailable
              ? `(${T.retirement.fire.atYearStatus.replace("{year}", retireYearLabel)})`
              : ""}
          </div>
          <div style={{ display: "flex", gap: 12, marginBottom: 24, flexWrap: "wrap" }}>
            <StatCard
              label={T.retirement.fire.fiNumber}
              value={formatResultCurrency(fiNumber)}
              sub={T.retirement.fire.fiMultipleStatus.replace("{multiple}", fiMultiple)}
              color={C.iris}
              info={INFO.fireFIMultiple}
            />
            <StatCard
              label={T.retirement.fire.fiRatio}
              value={pct(fiRatio)}
              sub={
                retirementMetricsAvailable
                  ? expensesAvailable
                    ? T.retirement.fire.atYearStatus.replace("{year}", retireYearLabel)
                    : T.retirement.fire.zeroExpensesUnavailable
                  : T.retirement.fire.retirementMetricsUnavailable
              }
              color={
                fiRatio == null
                  ? C.muted
                  : fiRatio >= 1
                    ? C.accent3
                    : fiRatio >= 0.75
                      ? C.accent2
                      : C.danger
              }
              info={INFO.fireFIRatio}
            />
            <StatCard
              label={T.retirement.fire.passiveIncome}
              value={
                passiveIncomeP50 == null
                  ? "—"
                  : `${formatResultCurrency(passiveIncomeP50)}${T.retirement.scenarios.comparison.perMonth}`
              }
              sub={
                passiveIncomeP50 == null
                  ? T.retirement.fire.retirementMetricsUnavailable
                  : T.retirement.fire.yieldStatus.replace(
                      "{yield}",
                      formatFixed(resolvedYield * 100, 1)
                    )
              }
              color={passiveIncomeP50 == null ? C.muted : C.accent3}
              info={INFO.firePassiveIncome}
            />
            <StatCard
              label={T.retirement.fire.expenseCoverage}
              value={pct(expenseCoverage)}
              sub={
                expenseCoverage == null
                  ? expensesAvailable
                    ? T.retirement.fire.retirementMetricsUnavailable
                    : T.retirement.fire.zeroExpensesUnavailable
                  : T.retirement.fire.expenseCoverageStatus.replace(
                      "{expenses}",
                      formatResultCurrency(monthlyExpenses)
                    )
              }
              color={
                expenseCoverage == null
                  ? C.muted
                  : expenseCoverage >= 1
                    ? C.accent3
                    : expenseCoverage >= 0.75
                      ? C.accent2
                      : C.danger
              }
              info={INFO.fireExpenseCoverage}
            />
          </div>

          <div style={{ display: "flex", gap: 8, marginBottom: 24, flexWrap: "wrap" }}>
            <Pill
              color={C.textDim}
              label={T.retirement.fire.historyStatus.replace("{months}", result.history_months)}
            />
            <Pill
              color={C.textDim}
              label={T.retirement.fire.blockStatus
                .replace("{min}", displayCfg.blockMin)
                .replace("{max}", displayCfg.blockMax)}
            />
            <Pill
              color={C.accent2}
              label={
                retirementMetricsAvailable
                  ? T.retirement.fire.retireYearStatus.replace("{year}", retireYearLabel)
                  : withdrawalPhaseExists
                    ? T.retirement.fire.retirementMetricsUnavailable
                    : T.retirement.fire.noRetirementPlanned
              }
            />
            <Pill
              color={C.accent}
              label={
                (displayCfg.phases || []).length > 0
                  ? `${displayCfg.phases.length} ${T.retirement.cashFlowPlan.modeMultiPhase}`
                  : displayCfg.retirement.method === "fixed_real"
                    ? `${formatResultCurrency(displayCfg.retirement.monthlyWithdrawal)}${T.common.moReal}`
                    : displayCfg.retirement.method === "pct_portfolio"
                      ? `${formatPlainNumber(displayCfg.retirement.withdrawalRate)}% ${T.common.swr}`
                      : displayCfg.retirement.method === "guyton_klinger"
                        ? `${formatPlainNumber(displayCfg.retirement.guardrails.initialRate)}% ${T.retirement.retirementPhase.guytonKlinger}`
                        : "—"
              }
            />
            <Pill
              color={C.textDim}
              label={T.retirement.fire.capitalGainsStatus.replace(
                "{rate}",
                formatPlainNumber(displayCfg.tax.capitalGains)
              )}
            />
            {displayCfg.glide.glideYears === 0 ? (
              <Pill color={C.textDim} label={T.common.noGlide} />
            ) : (
              <Pill
                color={C.textDim}
                label={`${displayCfg.glide.glideYears}${T.common.glideYears}`}
              />
            )}
          </div>

          {showUcitsTruncationBanner && (
            <div
              style={{
                border: `1px solid ${C.accent2}55`,
                background: C.accent2 + "14",
                color: C.accent2,
                borderRadius: 6,
                padding: "10px 12px",
                marginBottom: 18,
                fontSize: 13,
                lineHeight: 1.45,
                ...mono,
              }}
            >
              {T.common.ucitsBannerText}
            </div>
          )}

          <WealthChart
            data={result}
            retireMonth={retireMonth < displayPointCount ? retireMonth : null}
            displayMonths={displayPointCount}
            denomination={displayDenomination}
            inflationIndex={inflationIndexLabel}
            summaryId="retirement-portfolio-summary"
          />

          <VulnerabilityChart
            progression={result.vulnerability_progression}
            inflationIndex={inflationIndexLabel}
            summaryId="retirement-portfolio-summary"
          />

          {result.milestones && (
            <MilestoneAnalysis
              milestones={result.milestones}
              fiNumber={fiNumber}
              initialWealth={displayCfg.initialWealth}
              fiMultiple={fiMultiple}
              denomination={displayDenomination}
            />
          )}

          <PassiveIncomeChart
            percentiles={result.percentiles}
            displayMonths={displayPointCount}
            retireMonth={retireMonth < displayPointCount ? retireMonth : null}
            yieldSeries={yieldSeries}
            allocation={allocationFrac}
            monthlyExpenses={monthlyExpenses}
            targetCoverage={targetExpenseCoverage}
            denomination={displayDenomination}
            inflationIndex={inflationIndexLabel}
            summaryId="retirement-passive-income-summary"
            translationRevision={translationRevision}
          />

          <div style={{ marginTop: 32 }}>
            <div
              style={{
                fontSize: 13,
                color: C.textDim,
                letterSpacing: "normal",
                marginBottom: 4,
                display: "flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              {incomeSnapshotTitle}
              <InfoTip
                text={INFO.incomeSnapshotInfo.replace("{inflationIndex}", inflationIndexLabel)}
              />
            </div>
            <div style={{ fontSize: 12, color: C.muted, marginBottom: 8, ...mono }}>
              {"\u2605"} = {T.retirement.retirementPhase.retirementStart}
            </div>
            <div style={{ overflowX: "auto" }}>
              <table
                id="retirement-passive-income-summary"
                aria-label={incomeSnapshotTitle}
                style={{ width: "100%", borderCollapse: "collapse", ...mono, fontSize: 14 }}
              >
                <thead>
                  <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                    {T.retirement.incomeSnapshot.headers.map((h) => (
                      <th
                        key={h}
                        style={{
                          padding: "6px 10px",
                          color: C.textDim,
                          textAlign: "right",
                          whiteSpace: "nowrap",
                          fontWeight: 510,
                        }}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {snapshotYears.map((yr) => {
                    const m = Math.min(yr * 12, p.p50.length - 1);
                    const isRetire = yr === retireYr;
                    const yieldMul = (allocationFrac * resolvedYield) / 12;
                    const incP10 = p.p10[m] * yieldMul;
                    const incP25 = p.p25[m] * yieldMul;
                    const incP50 = p.p50[m] * yieldMul;
                    const incP75 = p.p75[m] * yieldMul;
                    const incP90 = p.p90[m] * yieldMul;
                    const coverage = monthlyExpenses > 0 ? incP50 / monthlyExpenses : null;
                    return (
                      <tr
                        key={yr}
                        style={{
                          borderBottom: `1px solid ${C.border}22`,
                          background: isRetire ? C.accent2 + "0a" : "none",
                        }}
                      >
                        <td
                          style={{
                            padding: "5px 10px",
                            color: isRetire ? C.accent2 : C.textDim,
                            textAlign: "right",
                          }}
                        >
                          {formatYear(yr)}
                          {isRetire ? " \u2605" : ""}
                        </td>
                        <td style={{ padding: "5px 10px", textAlign: "right", color: C.textDim }}>
                          {formatResultCurrency(p.p50[m])}
                        </td>
                        {[incP10, incP25, incP50, incP75, incP90].map((v, i) => (
                          <td
                            key={i}
                            style={{
                              padding: "5px 10px",
                              textAlign: "right",
                              color: i === 2 ? C.text : i >= 3 ? C.success : C.accent2,
                            }}
                          >
                            {formatResultCurrency(v)}
                            {T.retirement.scenarios.comparison.perMonth}
                          </td>
                        ))}
                        <td
                          style={{
                            padding: "5px 10px",
                            textAlign: "right",
                            color:
                              coverage == null
                                ? C.muted
                                : coverage >= 1
                                  ? C.accent3
                                  : coverage >= 0.75
                                    ? C.accent2
                                    : C.danger,
                          }}
                        >
                          {pct(coverage)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ marginTop: 32 }}>
            <div
              style={{
                fontSize: 13,
                color: C.textDim,
                letterSpacing: "normal",
                marginBottom: 4,
                display: "flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              {portfolioSnapshotTitle}
              <InfoTip
                text={INFO.portfolioSnapshot.replace("{inflationIndex}", inflationIndexLabel)}
              />
            </div>
            <div style={{ fontSize: 12, color: C.muted, marginBottom: 8, ...mono }}>
              {"\u2605"} = {T.retirement.retirementPhase.retirementStart}
            </div>
            <div style={{ overflowX: "auto" }}>
              <table
                id="retirement-portfolio-summary"
                aria-label={portfolioSnapshotTitle}
                style={{ width: "100%", borderCollapse: "collapse", ...mono, fontSize: 14 }}
              >
                <thead>
                  <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                    {T.retirement.snapshot.headers.map((h) => (
                      <th
                        key={h}
                        style={{
                          padding: "6px 10px",
                          color: C.textDim,
                          textAlign: "right",
                          whiteSpace: "nowrap",
                          fontWeight: 510,
                        }}
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {snapshotYears.map((yr) => {
                    const m = Math.min(yr * 12, p.p50.length - 1);
                    const isRetire = yr === retireYr;
                    return (
                      <tr
                        key={yr}
                        style={{
                          borderBottom: `1px solid ${C.border}22`,
                          background: isRetire ? C.accent2 + "0a" : "none",
                        }}
                      >
                        <td
                          style={{
                            padding: "5px 10px",
                            color: isRetire ? C.accent2 : C.textDim,
                            textAlign: "right",
                          }}
                        >
                          {formatYear(yr)}
                          {isRetire ? " \u2605" : ""}
                        </td>
                        {["p5", "p10", "p25", "p50", "p75", "p90", "p95"].map((k) => (
                          <td
                            key={k}
                            style={{
                              padding: "5px 10px",
                              textAlign: "right",
                              color:
                                k === "p50"
                                  ? C.text
                                  : ["p90", "p95"].includes(k)
                                    ? C.success
                                    : ["p5", "p10"].includes(k)
                                      ? C.accent2
                                      : C.textDim,
                            }}
                          >
                            {formatResultCurrency(p[k][m])}
                          </td>
                        ))}
                        <td style={{ padding: "5px 10px", color: C.success, textAlign: "right" }}>
                          {pct(result.survival[m])}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (effectiveMode === "realestate") {
    const countries = displayReCfg?.countries || ["de"];
    const hasResults = resultsByCountry && Object.keys(resultsByCountry).length > 0;

    return (
      <>
        {rerunBar}
        <div {...activeViewPanelProps}>
          {hasResults && (
            <>
              <div
                style={{
                  fontSize: 13,
                  color: C.textDim,
                  ...mono,
                  letterSpacing: "normal",
                  marginBottom: 12,
                }}
              >
                {T.retirement.realEstate.results.overviewTitle}
              </div>

              <RealEstateSummaryCards
                resultsByCountry={resultsByCountry}
                countries={countries}
                reCfg={displayReCfg}
                baseCurrency={displayBaseCurrency}
                convert={resultAssumptionConvert}
              />

              {sweepResults && (
                <FIREPriceSweepChart
                  sweepResults={sweepResults}
                  countries={countries}
                  baseCurrency={displayBaseCurrency}
                />
              )}

              {countries.map((country) => {
                const res = resultsByCountry[country];
                if (!res) return null;
                const countryParams = displayReCfg?.[country];
                const countryName =
                  T.retirement.realEstate.shared.countryNames[country] || country.toUpperCase();
                const label = `${COUNTRY_FLAGS[country] || ""} ${countryName}`;
                const priceLabel = countryParams
                  ? ` \u2014 ${formatParamAmount(
                      countryParams,
                      "propertyPrice",
                      displayBaseCurrency,
                      resultAssumptionConvert
                    )}`
                  : "";

                return (
                  <div key={country} style={{ marginTop: 32 }}>
                    <div
                      style={{
                        fontSize: 13,
                        color: C.accent,
                        ...mono,
                        letterSpacing: "normal",
                        marginBottom: 12,
                      }}
                    >
                      {label}
                      {priceLabel}
                    </div>

                    <WealthComparisonChart
                      buyPath={res.buy_path}
                      rentPath={res.rent_path}
                      breakevenMonth={res.breakeven_month}
                      baseCurrency={displayBaseCurrency}
                    />
                    <CashFlowWaterfallChart
                      buyPath={res.buy_path}
                      rentPath={res.rent_path}
                      baseCurrency={displayBaseCurrency}
                    />
                    <MonthlyCashFlowTable
                      cashflows={res.monthly_cashflows}
                      baseCurrency={displayBaseCurrency}
                      usage={res.summary?.usage || "primary"}
                    />
                    <SensitivityTable sensitivity={res.sensitivity} reCfg={countryParams} />
                  </div>
                );
              })}
            </>
          )}
        </div>
      </>
    );
  }

  return null;
}

export function formatYear(value) {
  if (!Number.isFinite(value)) return "\u2014";
  return Number.isInteger(value) ? String(value) : formatRounded(value, 1);
}

export function buildScenarioSummary(cfg, result, p, _last) {
  const yieldMode = cfg.fire?.yieldMode ?? "portfolio";
  const resolvedYield =
    yieldMode === "portfolio"
      ? (cfg.tax?.divYield ?? 2) / 100
      : yieldMode === "fii"
        ? 0.09
        : yieldMode === "reit"
          ? 0.04
          : (cfg.fire?.customYield ?? 5) / 100;
  const allocationFrac = (cfg.fire?.incomeAllocation ?? 100) / 100;
  const { monthlyExpenses } = resolveFireCashFlowAssumptions(cfg);
  const fiMultiple = cfg.fire?.fiMultiple ?? 30;
  const fiNumber = Math.round(monthlyExpenses * 12 * fiMultiple);
  const last = getResultTerminalIndex(result, p?.p50);
  if (last == null) throw new TypeError(T.retirement.scenarios.noResult);
  const retireIdx = getRetirementMetricIndex(resolveRetireMonth(result, cfg), p.p50);
  const nowWealth = p.p50[0];
  const retireWealth = retireIdx == null ? null : p.p50[retireIdx];
  const nowPassiveIncome = Math.round((nowWealth * allocationFrac * resolvedYield) / 12);
  const retirePassiveIncome =
    retireWealth == null ? null : Math.round((retireWealth * allocationFrac * resolvedYield) / 12);
  const retireExpCoverage =
    retirePassiveIncome == null || monthlyExpenses <= 0
      ? null
      : retirePassiveIncome / monthlyExpenses;
  const retireFiRatio =
    retireWealth == null || monthlyExpenses <= 0 || fiNumber <= 0 ? null : retireWealth / fiNumber;
  return {
    medianFinal: p.p50[last],
    ruinRate: result.ruin_rate,
    p10Final: p.p10[last],
    p90Final: p.p90[last],
    retireMonth: result.retire_month,
    nPhases: (cfg.phases || []).length,
    nowPassiveIncome,
    retirePassiveIncome,
    retireExpCoverage,
    retireFiRatio,
    fiNumber,
    monthlyExpenses,
    resolvedYield,
  };
}

export function resolveRetireMonth(result, cfg) {
  return result?.retire_month ?? cfg.retirement.startYear * 12;
}

export function SaveScenarioButton({ cfg, result, p, last, dataSource, denomination }) {
  const [status, setStatus] = useState("idle");
  const [saveError, setSaveError] = useState(null);

  const save = async () => {
    const comparisonText = T.retirement.scenarios.comparison;
    const phaseLabel =
      (cfg.phases || []).length > 0
        ? comparisonText.phaseCount.replace("{count}", cfg.phases.length)
        : comparisonText.twoPhaseName;
    const name = `${new Date().toLocaleDateString(comparisonText.dateLocale)} · ${phaseLabel}`;
    setStatus("saving");
    setSaveError(null);
    try {
      const response = await fetch(`${API}/api/scenarios`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          config: {
            ...cfg,
            denomination: denomination || "USD",
            dataSource: dataSource || "yfinance",
          },
          data_source: dataSource || "yfinance",
          summary: buildScenarioSummary(cfg, result, p, last),
        }),
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        throw new Error(detail?.detail || `HTTP ${response.status}`);
      }
      setStatus("saved");
      setTimeout(() => setStatus("idle"), 2000);
    } catch (saveFailure) {
      setStatus("error");
      setSaveError(saveFailure?.message || T.retirement.scenarios.saveFailed);
    }
  };

  const saved = status === "saved";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <button
        type="button"
        onClick={save}
        disabled={status === "saving"}
        style={{
          ...sans,
          fontSize: 13,
          fontWeight: 510,
          letterSpacing: "normal",
          padding: "2px 8px",
          minHeight: 24,
          borderRadius: 9999,
          cursor: status === "saving" ? "wait" : "pointer",
          background: saved ? C.accent3 + "22" : C.textDim + "22",
          border: `1px solid ${saved ? C.accent3 + "44" : C.textDim + "44"}`,
          color: saved ? C.accent3 : C.textDim,
          transition: "color 0.15s, background 0.15s, border-color 0.15s",
          whiteSpace: "nowrap",
        }}
      >
        {status === "saving"
          ? T.retirement.scenarios.saving
          : saved
            ? T.retirement.scenarios.saved
            : T.retirement.scenarios.save}
      </button>
      {saveError && (
        <span role="alert" style={{ ...sans, color: C.danger, fontSize: 12, maxWidth: 260 }}>
          {T.retirement.scenarios.saveFailed}: {saveError}
        </span>
      )}
    </span>
  );
}
