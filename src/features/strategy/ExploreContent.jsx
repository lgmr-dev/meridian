import React, { lazy, Suspense, useMemo, useState, useCallback } from "react";
import { formatFixed, formatNumber } from "../../utils/localeNumber";
import { C, mono, sans, pct, hexToRgb } from "../../theme";
import { T, getTranslationRevision } from "../../i18n";
import IntroSurface from "../../components/ui/IntroSurface";
import StatCard from "../../components/ui/StatCard";
import InfoTip from "../../components/ui/InfoTip";
import ExploreCutControl from "./ExploreCutControl";
import TabActionBanner from "../../components/ui/TabActionBanner";
import CancelRunButton from "../../components/ui/CancelRunButton";
import usePersistedState from "../../hooks/usePersistedState";
import DendrogramChart from "./DendrogramChart";
import CorrelationMatrix from "./CorrelationMatrix";
import MatrixGrid from "./MatrixGrid";
import { finiteElbowEvidence } from "./hierarchyValidationEvidence";
import { cachedEtfAssets, projectExploreRepresentatives } from "./etfRepresentative";
import { formatStrategyProgress, STRATEGY_PRIMARY_ACTION_WIDTH } from "./strategyActionFeedback";
import { describeDataWindow } from "../../utils/dataWindow";
import DataWindowNote from "../../components/ui/DataWindowNote";
import { exploreCategoryLabel } from "./exploreCategoryLabels";
import "./strategy.css";

const ElbowValidationChart = lazy(() => import("./ElbowValidationChart"));

function corrRgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function exploreProgressLabel(progress, tt) {
  const phase = progress?.phase;
  if (phase === "download") {
    return formatStrategyProgress(
      T.common.loadingTickerProgress || "Loading {ticker} ({current}/{total})",
      progress
    );
  }
  if (phase === "download_done") return tt.downloadDone || "All data cached";
  if (phase === "filtering") return tt.loadingTickers || "Loading tickers...";
  if (phase === "hierarchy_bootstrap") {
    return formatStrategyProgress(
      tt.hierarchyBootstrapProgress || "Hierarchy ({current}/{total})",
      progress
    );
  }
  if (phase === "stability") {
    return formatStrategyProgress(
      tt.stabilityProgress || "Stability ({current}/{total})",
      progress
    );
  }
  return tt.clustering || "Building clusters...";
}

function automaticSelectionStatus(result) {
  const selection = result?.cluster_count_selection;
  const isCurrentAutomatic = selection?.mode === "hierarchy_bootstrap";
  const isLegacyAutomatic =
    selection?.mode === "gap_statistic" || (!selection && !!result?.gap_statistics);
  if (!isCurrentAutomatic) return isLegacyAutomatic ? "unverified" : null;
  if (selection?.selection_status === "elbow_selected") {
    const validation = selection?.elbow_validation;
    const diagnostic = result?.hierarchy_diagnostic?.elbow_diagnostic;
    const evidence = finiteElbowEvidence(result?.hierarchy_diagnostic, validation);
    if (
      evidence &&
      selection?.selection_method === "bootstrap_validated_elbow" &&
      validation?.status === "selected" &&
      Number.isInteger(validation?.selected_k) &&
      validation.selected_k === selection?.target &&
      Number.isInteger(validation?.bootstrap_samples) &&
      validation.bootstrap_samples > 0 &&
      Number.isFinite(validation?.support_confidence_lower) &&
      Number.isFinite(validation?.required_support_probability) &&
      validation.support_confidence_lower > validation.required_support_probability &&
      diagnostic?.eligible_for_bootstrap === true &&
      diagnostic?.candidate_k === validation.selected_k
    ) {
      return "elbow_selected";
    }
    return "unverified";
  }
  return selection?.selection_status === "inconclusive" ? "inconclusive" : "unverified";
}

function AutomaticSelectionNotice({ result, status }) {
  if (!status || status === "elbow_selected") return null;
  const tt = T.explore || {};
  const selection = result.cluster_count_selection || {};
  const unavailable = tt.unavailable || "unavailable";
  const actual = Number.isInteger(result.n_clusters) ? result.n_clusters : unavailable;
  const elbowValidation = selection.elbow_validation;
  const elbowReason =
    elbowValidation?.status === "no_observed_elbow"
      ? tt.elbowStatusNoObserved || "no positive observed elbow was present"
      : elbowValidation?.status === "cap_unstable"
        ? tt.elbowStatusCapUnstable || "the elbow moved when the search bound changed"
        : elbowValidation?.status === "bootstrap_unavailable"
          ? tt.elbowStatusBootstrapUnavailable || "dependent-history Monte Carlo was unavailable"
          : elbowValidation?.status === "bootstrap_unstable"
            ? tt.elbowStatusBootstrapUnstable || "dependent-history support was insufficient"
            : null;
  const title =
    status === "unverified"
      ? tt.automaticSelectionUnverified || "Automatic cluster count is unverified"
      : tt.automaticSelectionInconclusive || "Automatic cluster count is inconclusive";
  const message =
    status === "unverified"
      ? (
          tt.automaticUnverified ||
          "This saved result predates the current automatic-selection evidence. Run Explore again before relying on its {actual}-cluster cut."
        ).replace("{actual}", actual)
      : (
          tt.automaticElbowRejected ||
          "Original run: Auto could not certify a cluster count because {reason}. Its {actual}-cluster cut is not a certified optimum; inspecting another cut does not change this evidence."
        )
          .replace(
            "{reason}",
            elbowReason || tt.elbowStatusUnverified || "the validation evidence was incomplete"
          )
          .replace("{actual}", actual);

  return (
    <div
      role="status"
      aria-label={title}
      style={{
        marginBottom: 16,
        padding: "11px 13px",
        borderRadius: 6,
        border: `1px solid ${C.accent2}66`,
        background: C.accent2 + "12",
        color: C.accent2,
        fontSize: 12,
        lineHeight: 1.55,
        overflowWrap: "anywhere",
      }}
    >
      <div style={{ fontWeight: 590, marginBottom: 2 }}>{title}</div>
      <div style={{ maxWidth: "75ch" }}>{message}</div>
    </div>
  );
}

function exploreUniverseSummary(result, tt) {
  const used = Array.isArray(result?.tickers) ? result.tickers.length : 0;
  const hasReasonedDrops =
    Array.isArray(result?.tickers_download_failed) &&
    Array.isArray(result?.tickers_history_dropped);
  const unavailable = hasReasonedDrops ? result.tickers_download_failed.length : 0;
  const history = hasReasonedDrops ? result.tickers_history_dropped.length : 0;
  const legacyExcluded =
    !hasReasonedDrops && Array.isArray(result?.tickers_dropped) ? result.tickers_dropped.length : 0;
  const excluded = unavailable + history + legacyExcluded;
  const total = used + excluded;
  let sub = tt.universeAllClustered || "All clustered";
  let info = (tt.universeAllUsed || "All {used} eligible ETFs were clustered.").replace(
    "{used}",
    used
  );
  if (history > 0 && unavailable > 0) {
    sub = (tt.universeExcludedMixed || "{count} excluded · multiple reasons").replace(
      "{count}",
      excluded
    );
    info = (
      tt.universeHistoryAndUnavailable ||
      "{used} clustered from {total}: {history} lacked history; {unavailable} were unavailable."
    )
      .replace("{used}", used)
      .replace("{total}", total)
      .replace("{history}", history)
      .replace("{unavailable}", unavailable);
  } else if (history > 0) {
    sub = (tt.universeExcludedHistory || "{count} excluded · insufficient history").replace(
      "{count}",
      history
    );
    info = (
      tt.universeHistoryExcluded || "{used} clustered from {total}; {history} lacked history."
    )
      .replace("{used}", used)
      .replace("{total}", total)
      .replace("{history}", history);
  } else if (unavailable > 0) {
    sub = (tt.universeExcludedUnavailable || "{count} excluded · unavailable").replace(
      "{count}",
      unavailable
    );
    info = (
      tt.universeUnavailable || "{used} clustered from {total}; {unavailable} were unavailable."
    )
      .replace("{used}", used)
      .replace("{total}", total)
      .replace("{unavailable}", unavailable);
  } else if (legacyExcluded > 0) {
    sub = (tt.universeExcluded || "{count} excluded").replace("{count}", legacyExcluded);
    info = (tt.universeLegacyExcluded || "{used} clustered from {total}; {excluded} were excluded.")
      .replace("{used}", used)
      .replace("{total}", total)
      .replace("{excluded}", legacyExcluded);
  }
  return { used, total, excluded, sub, info };
}

export default function ExploreContent({
  result: runResult,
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
  representativeMethod,
}) {
  const tt = T.explore || {};
  const translationRevision = getTranslationRevision();
  const [inspection, setInspection] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const [selection, setSelection] = useState(null);
  const runSource = runResult?.cluster_cuts || runResult?.clusters;
  const target =
    inspection && inspection.source === runSource
      ? inspection.target
      : runResult?.cluster_count_selection?.target;
  const result = useMemo(() => {
    const cut = runResult?.cluster_cuts?.[target];
    const view = cut ? { ...runResult, ...cut } : runResult;
    return projectExploreRepresentatives(view, representativeMethod);
  }, [runResult, target, representativeMethod]);
  const hasEtfAssets = Boolean(cachedEtfAssets(runResult));
  const mostTraded = result?.representative_selection?.method === "median_daily_dollar_volume";
  const representativePlaceholder = mostTraded
    ? "—"
    : result?.representative_selection?.method === "largest_etf_share_class_assets"
      ? hasEtfAssets
        ? tt.etfAumMissing
        : "—"
      : tt.fundAssetsMissing;
  const partialAumNote = mostTraded ? T.exploreInfo.tradingPartial : T.exploreInfo.etfAumPartial;
  const tiedAumNote = mostTraded ? T.exploreInfo.tradingTie : T.exploreInfo.etfAumTie;
  const unavailableTradingNote = T.exploreInfo.tradingUnavailable;
  const representativeNotes = useMemo(() => {
    const evidence = result?.representative_selection;
    if (
      !["largest_etf_share_class_assets", "median_daily_dollar_volume"].includes(evidence?.method)
    )
      return {};
    return Object.fromEntries(
      result.clusters.map((cluster) => {
        if (!cluster.representative)
          return [
            cluster.id,
            mostTraded && runResult?.representative_volume ? unavailableTradingNote : "",
          ];
        const rows = cluster.tickers.map((ticker) => evidence.observations[ticker]);
        const value = evidence.observations[cluster.representative].value;
        return [
          cluster.id,
          [
            rows.some((row) => row.status !== "available") ? partialAumNote : "",
            rows.filter((row) => row.status === "available" && row.value === value).length > 1
              ? tiedAumNote
              : "",
          ]
            .filter(Boolean)
            .join(" "),
        ];
      })
    );
  }, [result, partialAumNote, tiedAumNote, mostTraded, runResult, unavailableTradingNote]);
  const inspected = Boolean(
    runResult?.cluster_cuts?.[target] && target !== runResult?.cluster_count_selection?.target
  );
  const selectedBranch = selection && selection.source === runSource ? selection.branch : null;
  const highlightedTickers =
    selectedBranch?.tickers ||
    (highlight && highlight.source === result ? highlight.tickers : null);
  const selectBranch = useCallback(
    (branch) =>
      setSelection((previous) =>
        branch && !(previous?.source === runSource && previous.branch.id === branch.id)
          ? { source: runSource, branch }
          : null
      ),
    [runSource]
  );
  const highlightMembers = useCallback(
    (tickers) => setHighlight({ source: result, tickers }),
    [result]
  );
  const [viewMode, setViewMode] = usePersistedState("meridian:portfolio:view:explore", "results");
  const viewOptions = [
    { key: "results", label: T.common.modeLabels.explore },
    { key: "instructions", label: T.common.instructions },
  ];
  const resultDenomination = result?.denomination || denomination;
  const clusterCountSelection = result?.cluster_count_selection;
  const autoSelectionStatus = automaticSelectionStatus(runResult);
  const autoSelectionEstimated = autoSelectionStatus === "elbow_selected";
  const autoSelectionInconclusive =
    autoSelectionStatus != null && autoSelectionStatus !== "elbow_selected";
  const hasCurrentAutomaticEvidence = clusterCountSelection?.mode === "hierarchy_bootstrap";
  const isAutomaticSelection = autoSelectionStatus != null || hasCurrentAutomaticEvidence;
  const universeSummary = exploreUniverseSummary(result, tt);
  const methodologySections = useMemo(() => {
    void translationRevision;
    const base = T.methodology?.explore || [];
    const denominationMethodology = T.methodology?.eurInvestor || T.methodology?.ucits;
    return resultDenomination === "EUR" && denominationMethodology
      ? [...base, denominationMethodology]
      : base;
  }, [resultDenomination, translationRevision]);

  const coAssocOrdered = useMemo(() => {
    if (!result?.stability?.co_association_matrix || !result?.tickers_original_order) return null;
    const origTickers = result.tickers_original_order;
    const leafTickers = result.tickers;
    const leafIndices = leafTickers.map((t) => origTickers.indexOf(t));
    if (leafIndices.some((index) => index < 0)) return null;
    const raw = result.stability.co_association_matrix;
    const n = leafIndices.length;
    const ordered = [];
    for (let i = 0; i < n; i++) {
      const row = [];
      for (let j = 0; j < n; j++) {
        row.push(raw[leafIndices[i]][leafIndices[j]]);
      }
      ordered.push(row);
    }
    return ordered;
  }, [result]);

  if (loading && !result) {
    const phase = progress?.phase;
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
        {phase === "download" ? (
          <>
            <div
              style={{
                fontSize: 14,
                color: C.accent,
                letterSpacing: "normal",
                ...mono,
              }}
            >
              {exploreProgressLabel(progress, tt)}
            </div>
            <div style={{ width: 280, height: 4, background: C.border, borderRadius: 2 }}>
              <div
                className="strategy-progress-fill"
                style={{
                  width: "100%",
                  height: 4,
                  background: C.accent,
                  borderRadius: 2,
                  transform: `scaleX(${progress.current / Math.max(progress.total, 1)})`,
                  transformOrigin: "left",
                  transition: "transform 0.2s",
                }}
              />
            </div>
            <div style={{ fontSize: 12, color: C.textDim, ...mono }}>
              {tt.downloadHint ||
                "First run downloads ETF price histories. This may take 2-3 minutes."}
            </div>
          </>
        ) : phase === "download_done" ? (
          <div
            style={{
              fontSize: 14,
              color: C.accent3,
              letterSpacing: "normal",
              ...mono,
            }}
          >
            {exploreProgressLabel(progress, tt)}
          </div>
        ) : phase === "filtering" ? (
          <div
            style={{
              fontSize: 14,
              color: C.accent2,
              letterSpacing: "normal",
              animation: "pulse 1.4s ease-in-out infinite",
              ...mono,
            }}
          >
            {exploreProgressLabel(progress, tt)}
          </div>
        ) : phase === "stability" || phase === "hierarchy_bootstrap" ? (
          <>
            <div
              style={{
                fontSize: 14,
                color: C.iris,
                letterSpacing: "normal",
                ...mono,
              }}
            >
              {exploreProgressLabel(progress, tt)}
            </div>
            <div style={{ width: 280, height: 4, background: C.border, borderRadius: 2 }}>
              <div
                className="strategy-progress-fill"
                style={{
                  width: "100%",
                  height: 4,
                  background: C.iris,
                  borderRadius: 2,
                  transform: `scaleX(${progress.current / Math.max(progress.total, 1)})`,
                  transformOrigin: "left",
                  transition: "transform 0.2s",
                }}
              />
            </div>
          </>
        ) : (
          <div
            style={{
              fontSize: 14,
              color: C.accent,
              letterSpacing: "normal",
              animation: "pulse 1.4s ease-in-out infinite",
              ...mono,
            }}
          >
            {exploreProgressLabel(progress, tt)}
          </div>
        )}
        {onCancel && <CancelRunButton onClick={onCancel} />}
      </div>
    );
  }

  const banner = (
    <>
      <TabActionBanner
        footer={
          viewMode === "results" &&
          runResult?.cluster_cuts && (
            <ExploreCutControl
              target={target}
              actual={result.n_clusters}
              inspected={inspected}
              maximum={Object.keys(runResult.cluster_cuts).length}
              autoSelected={autoSelectionEstimated}
              onChange={(next) => setInspection({ source: runSource, target: next })}
              onRestore={() => setInspection(null)}
            />
          )
        }
        runLabel={`\u25B6 ${tt.runClustering || "RUN CLUSTERING"}`}
        onRun={run}
        loading={loading}
        loadingLabel={exploreProgressLabel(progress, tt)}
        primaryWidth={STRATEGY_PRIMARY_ACTION_WIDTH}
        onCancel={onCancel}
        runDisabled={runDisabled}
        runDisabledReason={
          runDisabled
            ? runDisabledReason || tt.selectCategoryToRun || "Select at least one asset class."
            : undefined
        }
        warning={cacheWarning}
        staleWarning={
          unverifiableResult
            ? T.common.strategyResultUnverifiable
            : staleResult
              ? T.common.strategyResultStale || "Results are stale. Run again."
              : undefined
        }
        hasResult={!!result}
        hasCached={hasCachedResult}
        onPurge={onPurge}
        error={error}
        metaPills={
          result
            ? [
                {
                  color: C.accent2,
                  label: resultDenomination === "EUR" ? "EUR" : "USD",
                  title: T.common.denomination,
                },
                {
                  color: autoSelectionInconclusive
                    ? C.accent2
                    : isAutomaticSelection
                      ? C.iris
                      : C.pine,
                  label: isAutomaticSelection
                    ? tt.autoClustering || "Auto-clustering"
                    : tt.fixedClustering || "Fixed clustering",
                },
                ...(Number.isInteger(result.stability?.n_bootstrap) &&
                result.stability.n_bootstrap > 0
                  ? [
                      {
                        color: C.success,
                        label: (tt.bootstrapHistories || "{count} histories").replace(
                          "{count}",
                          formatNumber(result.stability.n_bootstrap)
                        ),
                      },
                    ]
                  : []),
                { color: C.textDim, label: `${formatFixed(result.elapsed_seconds || 0, 1)}s` },
              ]
            : undefined
        }
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        viewOptions={viewOptions}
      />
    </>
  );

  const introTitle = tt.title || "ETF UNIVERSE CLUSTERING";

  if (viewMode === "instructions") {
    return (
      <>
        {banner}
        <IntroSurface title={introTitle} titleStyle={mono} sections={methodologySections} />
      </>
    );
  }

  if (!result) {
    return (
      <>
        {banner}
        <IntroSurface title={introTitle} titleStyle={mono} sections={methodologySections} />
      </>
    );
  }

  const {
    clusters,
    n_clusters,
    silhouette_score,
    history_months,
    history_start,
    history_end,
    stability,
  } = result;

  const orderedTickers = result.tickers;
  const hasStability = !!stability;
  const coAssociationIsSessionOnly = result._persistence?.omitted_fields?.includes(
    "stability.co_association_matrix"
  );
  const fixedClusterCountAdjusted =
    clusterCountSelection?.mode === "fixed" &&
    Number.isInteger(clusterCountSelection.requested) &&
    Number.isInteger(clusterCountSelection.target) &&
    Number.isInteger(clusterCountSelection.actual) &&
    (clusterCountSelection.clamped ||
      clusterCountSelection.target !== clusterCountSelection.requested ||
      clusterCountSelection.actual !== clusterCountSelection.requested);
  const automaticHierarchyCollapsed =
    clusterCountSelection?.mode === "hierarchy_bootstrap" &&
    Number.isInteger(clusterCountSelection.target) &&
    Number.isInteger(clusterCountSelection.actual) &&
    clusterCountSelection.target !== clusterCountSelection.actual;

  return (
    <>
      {banner}
      <DataWindowNote
        dataWindow={describeDataWindow({
          start: runResult.history_start,
          end: runResult.history_end,
          completedAt: runResult._completed_at,
        })}
      />

      <AutomaticSelectionNotice result={runResult} status={autoSelectionStatus} />

      {fixedClusterCountAdjusted && (
        <div
          role="status"
          style={{
            marginBottom: 16,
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
          {tt.clusterCountAdjusted
            .replace("{requested}", clusterCountSelection.requested)
            .replace("{target}", clusterCountSelection.target)
            .replace("{actual}", clusterCountSelection.actual)}
        </div>
      )}

      {automaticHierarchyCollapsed && (
        <div
          role="status"
          style={{
            marginBottom: 16,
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
          {tt.clusterCountHierarchyCollapsed
            .replace("{target}", clusterCountSelection.target)
            .replace("{actual}", clusterCountSelection.actual)}
        </div>
      )}

      <div style={{ display: "flex", gap: 12, marginBottom: 24, flexWrap: "wrap" }}>
        <StatCard
          label={tt.tickersUsed || "ETF universe"}
          value={`${universeSummary.used} / ${universeSummary.total}`}
          sub={universeSummary.sub}
          color={C.accent3}
          info={universeSummary.info}
        />
        <StatCard
          label={
            inspected
              ? tt.clustersShown
              : autoSelectionInconclusive
                ? tt.clustersShown || "Clusters shown"
                : autoSelectionEstimated
                  ? tt.clustersEstimated || "Auto-selected clusters"
                  : tt.clustersFound || "Clusters"
          }
          value={n_clusters}
          info={T.exploreInfo.inspectClusters}
          color={autoSelectionInconclusive ? C.accent2 : autoSelectionEstimated ? C.iris : C.pine}
        />
        <StatCard
          label={tt.silhouetteLabel || "Silhouette"}
          value={
            n_clusters > 1
              ? silhouette_score == null
                ? undefined
                : formatFixed(silhouette_score, 3)
              : "—"
          }
          sub={
            n_clusters === 1
              ? tt.oneGroup
              : silhouette_score >= 0.5
                ? tt.strongSeparation || "Strong separation"
                : silhouette_score >= 0.25
                  ? tt.reasonable || "Reasonable"
                  : tt.weakStructure || "Weak structure"
          }
          color={
            n_clusters === 1
              ? C.textDim
              : silhouette_score >= 0.5
                ? C.accent3
                : silhouette_score >= 0.25
                  ? C.accent2
                  : C.danger
          }
          info={
            (T.exploreInfo || {}).silhouette ||
            "Cluster quality metric (-1 to 1). \u22650.5 = strong separation, 0.25-0.5 = reasonable, <0.25 = weak or overlapping structure."
          }
        />
        <StatCard
          label={tt.historyLabel || "History"}
          value={`${Math.round(history_months / 12)}${T.common.yearShort || "Y"}`}
          sub={`${history_start} \u2192 ${history_end}`}
          color={C.textDim}
          info={T.exploreInfo.history}
        />
        {hasStability && n_clusters > 1 && (
          <>
            <StatCard
              label="ARI"
              value={stability.ari_mean == null ? undefined : formatFixed(stability.ari_mean, 3)}
              sub={
                stability.ari_mean >= 0.8
                  ? tt.stable || "Stable"
                  : stability.ari_mean >= 0.6
                    ? tt.moderate || "Moderate"
                    : tt.unstable || "Unstable"
              }
              color={
                stability.ari_mean >= 0.8
                  ? C.accent3
                  : stability.ari_mean >= 0.6
                    ? C.accent2
                    : C.danger
              }
              info={
                (T.exploreInfo || {}).ari ||
                "Adjusted Rand Index: measures how consistently bootstrapped alternate histories reproduce the same cluster assignments. \u22650.8 = stable, 0.6-0.8 = moderate, <0.6 = unstable boundaries."
              }
            />
            <StatCard
              label={tt.stabilityQuality || "Stability Quality"}
              value={
                stability.silhouette_distribution?.mean == null
                  ? undefined
                  : formatFixed(stability.silhouette_distribution?.mean, 3)
              }
              sub={
                stability.silhouette_distribution?.mean >= 0.4
                  ? tt.robust || "Robust"
                  : stability.silhouette_distribution?.mean >= 0.2
                    ? tt.acceptable || "Acceptable"
                    : tt.fragile || "Fragile"
              }
              color={
                stability.silhouette_distribution?.mean >= 0.4
                  ? C.accent3
                  : stability.silhouette_distribution?.mean >= 0.2
                    ? C.accent2
                    : C.danger
              }
              info={
                (T.exploreInfo || {}).stabilityQuality ||
                "Average silhouette score across bootstrap alternate histories. Shows how robust cluster separation is to different market regimes. \u22650.4 = robust, 0.2-0.4 = acceptable, <0.2 = fragile."
              }
            />
          </>
        )}
      </div>

      {hasCurrentAutomaticEvidence && (
        <Suspense
          fallback={
            <div
              role="status"
              aria-label={tt.elbowDiagnosticLoading || "Loading hierarchy validation"}
              style={{
                marginBottom: 24,
                padding: 16,
                border: `1px solid ${C.border}`,
                borderRadius: 8,
                color: C.textDim,
                fontSize: 12,
                lineHeight: 1.55,
                ...mono,
              }}
            >
              {tt.elbowDiagnosticLoading || "Loading hierarchy validation..."}
            </div>
          }
        >
          <ElbowValidationChart
            hierarchyDiagnostic={result.hierarchy_diagnostic}
            elbowValidation={clusterCountSelection?.elbow_validation}
          />
        </Suspense>
      )}

      <DendrogramChart
        linkageMatrix={result.linkage_matrix}
        tickers={result.tickers_original_order || orderedTickers}
        clusterLabels={result.cluster_labels}
        categories={
          result.categories &&
          Object.fromEntries(
            Object.entries(result.categories).map(([ticker, category]) => [
              ticker,
              exploreCategoryLabel(category),
            ])
          )
        }
        highlightedTickers={highlightedTickers}
        onHighlight={highlightMembers}
        selectedBranch={selectedBranch}
        onSelectBranch={selectBranch}
      />

      <div style={{ marginBottom: 24 }}>
        <div
          style={{
            fontSize: 13,
            color: C.textDim,
            ...mono,
            letterSpacing: "normal",
            marginBottom: 8,
          }}
        >
          {tt.clusterSummary || "CLUSTER SUMMARY"}
        </div>
        <p
          style={{
            ...mono,
            fontSize: 12,
            color: C.textDim,
            lineHeight: 1.5,
            maxWidth: "80ch",
            margin: "0 0 12px",
          }}
        >
          {tt.summaryContext.replace("{currency}", resultDenomination)}
        </p>

        {mostTraded && !runResult?.representative_volume && (
          <p
            role="status"
            style={{
              ...sans,
              fontSize: 12,
              color: C.textDim,
              margin: "0 0 12px",
            }}
          >
            {tt.tradingLegacy}
          </p>
        )}
        <div style={{ overflowX: "auto" }}>
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              fontSize: 13,
              ...mono,
            }}
          >
            <thead>
              <tr>
                {[
                  ["#", null],
                  result.representative_selection
                    ? mostTraded
                      ? [tt.mostTraded, "mostTraded"]
                      : result.representative_selection.method === "largest_etf_share_class_assets"
                        ? [tt.etfAum, "etfAum"]
                        : [tt.largestFundProxy, "largestFundProxy"]
                    : [tt.representative, "representative"],
                  [tt.categoriesHeader, "categories"],
                  [tt.members, "members"],
                  [tt.avgCorrelation, "avgCorrelation"],
                  [tt.avgReturn, "avgReturn"],
                  [tt.avgVolatility, "avgVolatility"],
                  ...(hasStability ? [[tt.stability, "clusterStability"]] : []),
                ].map(([h, info]) => (
                  <th
                    key={h}
                    style={{
                      textAlign: "left",
                      padding: "6px 8px",
                      borderBottom: `1px solid ${C.border}`,
                      color: C.textDim,
                      fontWeight: 510,
                      fontSize: 12,
                      letterSpacing: "normal",
                    }}
                  >
                    <span
                      style={{ display: "inline-flex", alignItems: "center", whiteSpace: "nowrap" }}
                    >
                      <span>{h}</span>
                      {info && <InfoTip label={h} text={T.exploreInfo[info]} />}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(clusters || []).map((cl) => (
                <tr
                  key={cl.id}
                  onMouseEnter={() => highlightMembers(cl.tickers)}
                  onMouseLeave={() => highlightMembers(null)}
                  style={{
                    background: cl.tickers.some((ticker) => highlightedTickers?.includes(ticker))
                      ? C.accent + "12"
                      : undefined,
                  }}
                >
                  <td
                    style={{
                      padding: "5px 8px",
                      borderBottom: `1px solid ${C.border}22`,
                      color: C.text,
                      fontWeight: 590,
                    }}
                  >
                    <button
                      type="button"
                      aria-label={tt.highlightCluster.replace("{id}", cl.id)}
                      onFocus={() => highlightMembers(cl.tickers)}
                      onBlur={() => highlightMembers(null)}
                      onClick={() => highlightMembers(cl.tickers)}
                      style={{
                        ...mono,
                        color: C.text,
                        background: "none",
                        border: 0,
                        cursor: "pointer",
                        minWidth: 24,
                        minHeight: 24,
                        padding: 0,
                      }}
                    >
                      {cl.id}
                    </button>
                  </td>
                  <td
                    style={{
                      padding: "5px 8px",
                      borderBottom: `1px solid ${C.border}22`,
                      color: C.accent,
                    }}
                  >
                    <span
                      style={{ display: "inline-flex", alignItems: "center", whiteSpace: "nowrap" }}
                    >
                      {cl.representative || representativePlaceholder}
                      {representativeNotes[cl.id] && (
                        <InfoTip
                          label={cl.representative || tt.mostTraded}
                          text={representativeNotes[cl.id]}
                        />
                      )}
                    </span>
                    <span style={{ color: C.textDim, marginLeft: 6, fontSize: 11 }}>
                      {result.names?.[cl.representative] || ""}
                    </span>
                  </td>
                  <td
                    style={{
                      padding: "5px 8px",
                      borderBottom: `1px solid ${C.border}22`,
                      color: C.textDim,
                      fontSize: 11,
                      maxWidth: 180,
                    }}
                  >
                    {cl.categories?.map(exploreCategoryLabel).join(", ")}
                  </td>
                  <td
                    style={{
                      padding: "5px 8px",
                      borderBottom: `1px solid ${C.border}22`,
                      color: C.text,
                    }}
                  >
                    {cl.tickers?.length}
                  </td>
                  <td
                    style={{
                      padding: "5px 8px",
                      borderBottom: `1px solid ${C.border}22`,
                      color:
                        cl.avg_intra_corr > 0.7
                          ? C.danger
                          : cl.avg_intra_corr > 0.4
                            ? C.accent2
                            : C.accent3,
                    }}
                  >
                    {cl.tickers.length > 1
                      ? cl.avg_intra_corr == null
                        ? undefined
                        : formatFixed(cl.avg_intra_corr, 2)
                      : "—"}
                  </td>
                  <td
                    style={{
                      padding: "5px 8px",
                      borderBottom: `1px solid ${C.border}22`,
                      color: cl.avg_return >= 0 ? C.accent3 : C.danger,
                    }}
                  >
                    {pct(cl.avg_return)}
                  </td>
                  <td
                    style={{
                      padding: "5px 8px",
                      borderBottom: `1px solid ${C.border}22`,
                      color: C.text,
                    }}
                  >
                    {pct(cl.avg_volatility)}
                  </td>
                  {hasStability && (
                    <td
                      style={{
                        padding: "5px 8px",
                        borderBottom: `1px solid ${C.border}22`,
                        color:
                          cl.stability >= 0.8
                            ? C.accent3
                            : cl.stability >= 0.6
                              ? C.accent2
                              : C.danger,
                        fontWeight: 510,
                      }}
                      title={
                        (T.exploreInfo || {}).clusterStability ||
                        "Avg co-association within cluster (1.0 = always cluster together)"
                      }
                    >
                      {cl.tickers.length > 1 && cl.stability != null
                        ? formatFixed(cl.stability, 2)
                        : "—"}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <ClusterDetails
        representativePlaceholder={representativePlaceholder}
        key={target}
        clusters={clusters}
        result={result}
        onHighlight={highlightMembers}
        highlightedTickers={highlightedTickers}
      />

      {hasStability && coAssocOrdered && (
        <div style={{ marginBottom: 24 }}>
          <div
            style={{
              fontSize: 13,
              color: C.textDim,
              ...mono,
              letterSpacing: "normal",
              marginBottom: 4,
            }}
          >
            {tt.coAssociationMatrix || "CO-ASSOCIATION MATRIX"}
          </div>
          <div style={{ fontSize: 11, color: C.muted, ...mono, marginBottom: 8 }}>
            {(
              tt.coAssociationDescription ||
              "How often each pair clusters together across {count} bootstrap alternate histories. 1.0 = always together, 0.0 = never."
            ).replace("{count}", stability.n_bootstrap)}
          </div>
          <CoAssociationMatrix matrix={coAssocOrdered} tickers={orderedTickers} />
        </div>
      )}
      {hasStability && !coAssocOrdered && coAssociationIsSessionOnly && (
        <div
          role="status"
          style={{
            marginBottom: 24,
            padding: "9px 12px",
            borderRadius: 6,
            border: `1px solid ${C.muted}66`,
            color: C.textDim,
            fontSize: 12,
            lineHeight: 1.5,
            ...mono,
          }}
        >
          {tt.coAssociationSessionOnly}
        </div>
      )}

      <div style={{ marginBottom: 24 }}>
        <div
          style={{
            fontSize: 13,
            color: C.textDim,
            ...mono,
            letterSpacing: "normal",
            marginBottom: 8,
          }}
        >
          {tt.correlationClustered || "CLUSTERED CORRELATION MATRIX"}
        </div>
        <CorrelationMatrix correlationMatrix={result.correlation_matrix} tickers={orderedTickers} />
      </div>

      {error && (
        <div
          style={{
            padding: "8px 12px",
            background: C.danger + "18",
            border: `1px solid ${C.danger}44`,
            borderRadius: 6,
            fontSize: 14,
            color: C.danger,
            lineHeight: 1.4,
            marginBottom: 16,
          }}
        >
          {"\u26A0"} {error}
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

function CoAssociationMatrix({ matrix, tickers }) {
  if (!matrix || !tickers || tickers.length === 0) return null;

  return (
    <div>
      <MatrixGrid
        matrix={matrix}
        tickers={tickers}
        label={T.explore.coAssociationMatrix}
        testId="co-association-matrix"
        blankDiagonal
        cellStyle={(value, isDiag) => ({
          background: isDiag
            ? C.border
            : value >= 0.8
              ? corrRgba(C.accent3, value * 0.7)
              : value >= 0.5
                ? corrRgba(C.accent2, (1 - value) * 0.8)
                : corrRgba(C.danger, (1 - value) * 0.6),
          color: isDiag ? C.textDim : value > 0.6 ? C.text : C.textDim,
        })}
      />
      <div
        style={{
          display: "flex",
          gap: 16,
          marginTop: 8,
          fontSize: 12,
          color: C.textDim,
          ...mono,
          alignItems: "center",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <div
            style={{
              width: 12,
              height: 12,
              borderRadius: 2,
              background: corrRgba(C.danger, 0.6),
            }}
          />
          <span>{(T.explore || {}).rarelyTogether || "rarely together"}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <div
            style={{
              width: 12,
              height: 12,
              borderRadius: 2,
              background: corrRgba(C.accent2, 0.4),
            }}
          />
          <span>{(T.explore || {}).sometimes || "sometimes"}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <div
            style={{
              width: 12,
              height: 12,
              borderRadius: 2,
              background: corrRgba(C.accent3, 0.7),
            }}
          />
          <span>{(T.explore || {}).alwaysTogether || "always together"}</span>
        </div>
      </div>
    </div>
  );
}

function ClusterDetails({
  clusters,
  result,
  onHighlight,
  highlightedTickers,
  representativePlaceholder,
}) {
  const [expanded, setExpanded] = React.useState({});
  const [showNames, setShowNames] = usePersistedState(
    "meridian:portfolio:explore:showNames",
    false
  );
  const tt = T.explore || {};

  if (!clusters?.length) return null;
  const allExpanded = clusters.every((cl) => expanded[cl.id]);

  return (
    <section aria-label={tt.clusterDetails} style={{ marginBottom: 24 }}>
      <div
        style={{
          fontSize: 13,
          color: C.textDim,
          ...mono,
          letterSpacing: "normal",
          marginBottom: 8,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        <span>{tt.clusterDetails || "CLUSTER DETAILS"}</span>
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 16 }}>
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={showNames === true}
              onChange={(event) => setShowNames(event.target.checked)}
              style={{ accentColor: C.accent, width: 24, height: 24 }}
            />
            {tt.showEtfNames}
          </label>
          <InfoTip label={tt.showEtfNames} text={T.exploreInfo.showEtfNames} />
          <button
            type="button"
            onClick={() =>
              setExpanded(
                allExpanded ? {} : Object.fromEntries(clusters.map((cl) => [cl.id, true]))
              )
            }
            style={{
              background: "none",
              border: "none",
              color: C.muted,
              cursor: "pointer",
              fontSize: 12,
              ...mono,
            }}
          >
            {allExpanded ? tt.collapseAll : tt.expandAll}
          </button>
        </div>
      </div>
      {clusters.map((cl) => {
        const isOpen = expanded[cl.id];
        return (
          <div
            key={cl.id}
            style={{
              marginBottom: 4,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              overflow: "hidden",
            }}
          >
            <button
              type="button"
              onClick={() => setExpanded((p) => ({ ...p, [cl.id]: !p[cl.id] }))}
              aria-expanded={isOpen === true}
              onMouseEnter={() => onHighlight(cl.tickers)}
              onMouseLeave={() => onHighlight(null)}
              onFocus={() => onHighlight(cl.tickers)}
              onBlur={() => onHighlight(null)}
              style={{
                width: "100%",
                padding: "8px 12px",
                background:
                  isOpen || cl.tickers.some((ticker) => highlightedTickers?.includes(ticker))
                    ? C.accent + "10"
                    : C.panel,
                border: "none",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: 8,
                ...mono,
                fontSize: 13,
                color: C.text,
                textAlign: "left",
                outlineOffset: -2,
              }}
            >
              <span style={{ color: C.muted, fontSize: 11 }}>{isOpen ? "\u25BC" : "\u25B6"}</span>
              <span style={{ fontWeight: 590 }}>
                {(tt.clusterLabel || "Cluster {id}").replace("{id}", cl.id)}
              </span>
              <span style={{ color: C.accent }}>
                {cl.representative || representativePlaceholder}
              </span>
              <span style={{ color: C.textDim, fontSize: 11 }}>
                {(tt.etfCount || "{count} ETFs").replace("{count}", cl.tickers?.length)} ·{" "}
                {cl.categories?.map(exploreCategoryLabel).join(", ")}
              </span>
            </button>
            {isOpen && (
              <div style={{ padding: "6px 12px 10px", background: C.panel }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                  {cl.tickers?.map((t) => (
                    <span
                      key={t}
                      style={{
                        padding: "2px 8px",
                        background:
                          t === cl.representative || highlightedTickers?.includes(t)
                            ? C.accent + "20"
                            : C.bg,
                        border: `1px solid ${t === cl.representative || highlightedTickers?.includes(t) ? C.accent + "55" : C.border}`,
                        borderRadius: 6,
                        fontSize: 12,
                        color: t === cl.representative ? C.accent : C.text,
                        ...mono,
                        minWidth: 0,
                        maxWidth: "100%",
                      }}
                      title={result.names?.[t] || ""}
                    >
                      {t}
                      <span style={{ color: C.muted, marginLeft: 4, fontSize: 8 }}>
                        {exploreCategoryLabel(result.categories?.[t] || "")}
                      </span>
                      {showNames === true && result.names?.[t] && result.names[t] !== t && (
                        <span
                          style={{
                            display: "block",
                            maxWidth: "30ch",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            fontSize: 11,
                            color: C.textDim,
                            marginTop: 2,
                          }}
                        >
                          {result.names[t]}
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
