import { Fragment, useId, useState, useMemo } from "react";
import { formatFixed, formatPlainNumber } from "../../utils/localeNumber";
import { C, mono } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "../../components/ui/InfoTip";
import IntroSurface from "../../components/ui/IntroSurface";
import StatCard from "../../components/ui/StatCard";
import TabActionBanner from "../../components/ui/TabActionBanner";
import usePersistedState, {
  PRESERVE_PERSISTED_TYPE_MISMATCHES,
} from "../../hooks/usePersistedState";
import { useFormValidity } from "../../components/ui/FormValidity";

function persistedFieldIssue(label, issue) {
  if (!issue) return null;
  return (
    issue === "malformed"
      ? T.stockSelection.persistence.malformed
      : T.stockSelection.persistence.saveFailed
  ).replace("{label}", label);
}

function invalidSavedChoice(label, expected) {
  return T.stockSelection.persistence.invalidChoice
    .replace("{label}", label)
    .replace("{expected}", expected);
}

function FIIMarketCards({ data }) {
  if (!data) return null;
  const f = (v) =>
    Number.isFinite(v) ? formatFixed(v * 100, 2) + "%" : T.stockSelection.unavailable;
  const observed = (key, value) =>
    data.provenance?.[key]?.status === "observed" && Number.isFinite(value);
  return (
    <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
      {observed("us_rf", data.us_rf) && (
        <StatCard
          label={T.stockSelection.fiiMarket.usRiskFree}
          value={f(data.us_rf)}
          sub={T.stockSelection.fiiMarket.usRiskFreeSub}
          color={C.textDim}
          info={T.stockSelection.fiiMarket.usRiskFreeInfo}
        />
      )}
      {observed("us_erp", data.us_erp) && (
        <StatCard
          label={T.stockSelection.fiiMarket.usErp}
          value={f(data.us_erp)}
          sub={T.stockSelection.fiiMarket.usErpSub}
          color={C.accent}
          info={T.stockSelection.fiiMarket.usErpInfo}
        />
      )}
      {observed("erp", data.erp) && (
        <StatCard
          label={T.stockSelection.fiiMarket.brCrp}
          value={f(data.erp)}
          sub={T.stockSelection.fiiMarket.brCrpSub}
          color={C.accent2}
          info={T.stockSelection.fiiMarket.brCrpInfo}
        />
      )}
      {observed("selic", data.selic) && (
        <StatCard
          label={T.stockSelection.fiiMarket.selic}
          value={f(data.selic)}
          sub={T.stockSelection.fiiMarket.selicSub}
          color={C.textDim}
          info={T.stockSelection.fiiMarket.selicInfo}
        />
      )}
      {Number.isFinite(data.beta_re) && (
        <StatCard
          label={T.stockSelection.fiiMarket.beta}
          value={formatFixed(data.beta_re, 2)}
          sub={T.stockSelection.fiiMarket.betaSub}
          color={C.textDim}
          info={T.stockSelection.fiiMarket.betaInfo}
        />
      )}
      <StatCard
        label={T.stockSelection.fiiMarket.growth}
        value={f(data.perpetual_growth)}
        sub={T.stockSelection.fiiMarket.growthSub}
        color={C.textDim}
        info={T.stockSelection.fiiMarket.growthInfo}
      />
      {Number.isFinite(data.beta_re) && Number.isFinite(data.coe_damo) && (
        <StatCard
          label={T.stockSelection.fiiMarket.coe}
          value={f(data.coe_damo)}
          sub={T.stockSelection.fiiMarket.coeSub}
          color={C.iris}
          info={T.stockSelection.fiiMarket.coeInfo}
        />
      )}
    </div>
  );
}
import QualityTable, {
  STOCK_COLUMNS,
  FINANCIAL_COLUMNS,
  REIT_COLUMNS,
  FII_COLUMNS,
  ETF_COLUMNS,
} from "./QualityTable";
import { computeRankings, computeFIIRankings, buildPfvLookup, attachPfv } from "./RankingEngine";

function getTypeTabs() {
  return [
    { key: "stocks", label: T.qualityContent.typeTabs.stocks, type: "stock" },
    { key: "financials", label: T.qualityContent.typeTabs.financials, type: "financial" },
    { key: "reits", label: T.qualityContent.typeTabs.reits, type: "reit" },
    { key: "fiis", label: T.qualityContent.typeTabs.fiis, type: "fii" },
    { key: "etfs", label: T.qualityContent.typeTabs.etfs, type: "etf" },
  ];
}

function getPillarOptions() {
  return [
    { key: "quality", label: T.qualityContent.pillars.quality },
    { key: "value", label: T.qualityContent.pillars.value || "Value" },
    { key: "momentum", label: T.qualityContent.pillars.momentum },
    { key: "growth", label: T.qualityContent.pillars.growth },
  ];
}

export default function QualityContent({
  result,
  valuationResult,
  loading,
  run,
  error,
  status,
  starred,
  onToggleStar,
  onCancel,
  onPurge,
  stale = false,
  valuationStale = false,
  runDisabled = false,
  runDisabledReason,
  onRepair,
}) {
  const rankPillarDescriptionId = useId();
  const { isValid: formIsValid } = useFormValidity();
  const [search, setSearch] = useState("");
  const [fScoreFilter, setFScoreFilter] = useState("all");
  const [rawActiveTab, setActiveTab, activeTabPersistence] = usePersistedState(
    "meridian:qualityTab",
    "stocks",
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );
  const [starredOnly, setStarredOnly] = useState(false);
  const defaultPillars = {
    quality: true,
    growth: true,
    momentum: true,
    value: false,
  };
  const [rawPillars, setPillars, pillarPersistence] = usePersistedState(
    "meridian:rankPillars",
    defaultPillars,
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );
  const pillarsValid =
    rawPillars &&
    typeof rawPillars === "object" &&
    !Array.isArray(rawPillars) &&
    Object.keys(defaultPillars).every((key) => typeof rawPillars[key] === "boolean");
  const pillars = pillarsValid ? rawPillars : defaultPillars;

  const TYPE_TABS = getTypeTabs();
  const PILLAR_OPTIONS = getPillarOptions();
  const activeTabValid = TYPE_TABS.some((tab) => tab.key === rawActiveTab);
  const activeTab = activeTabValid ? rawActiveTab : "stocks";
  const supportsFScore = activeTab === "stocks" || activeTab === "financials";
  const activePillarOptions =
    activeTab === "reits" ? PILLAR_OPTIONS.filter(({ key }) => key !== "quality") : PILLAR_OPTIONS;

  const hasResults = result?.results?.length > 0;
  const [rawViewMode, setViewMode, viewPersistence] = usePersistedState(
    "meridian:stockselection:view:quality",
    "results",
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );
  const viewOptions = [
    { key: "results", label: T.common.modeLabels.quality },
    { key: "instructions", label: T.common.instructions },
  ];
  const viewModeValid = viewOptions.some((option) => option.key === rawViewMode);
  const viewMode = viewModeValid ? rawViewMode : "results";
  const localPersistenceErrors = [
    !activeTabValid
      ? invalidSavedChoice(
          T.stockSelection.stateLabels.qualityCategory,
          T.stockSelection.persistence.categoryChoices
        )
      : persistedFieldIssue(
          T.stockSelection.stateLabels.qualityCategory,
          activeTabPersistence.persistenceIssue
        ),
    !pillarsValid
      ? T.stockSelection.persistence.rankingPillarsInvalid
      : persistedFieldIssue(
          T.stockSelection.stateLabels.rankingPillars,
          pillarPersistence.persistenceIssue
        ),
    !viewModeValid
      ? invalidSavedChoice(
          T.stockSelection.stateLabels.qualityView,
          T.stockSelection.persistence.viewChoices
        )
      : persistedFieldIssue(
          T.stockSelection.stateLabels.qualityView,
          viewPersistence.persistenceIssue
        ),
  ].filter(Boolean);
  const localPersistenceError = localPersistenceErrors.length
    ? localPersistenceErrors.join(" ")
    : null;
  const repairSavedState = () => {
    onRepair?.();
    if (!activeTabValid) setActiveTab("stocks");
    else if (activeTabPersistence.persistenceIssue) activeTabPersistence.retryPersistence();
    if (!pillarsValid) setPillars(defaultPillars);
    else if (pillarPersistence.persistenceIssue) pillarPersistence.retryPersistence();
    if (!viewModeValid) setViewMode("results");
    else if (viewPersistence.persistenceIssue) viewPersistence.retryPersistence();
  };
  const disabledReason =
    runDisabledReason ||
    localPersistenceError ||
    (runDisabled
      ? T.stockSelection.repairSavedState
      : !formIsValid
        ? T.stockSelection.invalidSmaPeriod
        : undefined);
  const bannerError = [...new Set([error, localPersistenceError].filter(Boolean))]
    .filter((message) => message !== disabledReason)
    .join(" ");
  const banner = (
    <TabActionBanner
      runLabel={`\u25B6 ${T.qualityContent.runQualityScreen}`}
      onRun={() => run(false)}
      runDisabled={runDisabled || !!localPersistenceError || !formIsValid}
      runDisabledReason={disabledReason}
      announceRunDisabledReason={!!(runDisabledReason || localPersistenceError)}
      loading={loading}
      onCancel={onCancel}
      hasResult={hasResults}
      hasCached={hasResults}
      onPurge={onPurge}
      error={bannerError || null}
      staleWarning={
        stale
          ? T.stockSelection.qualityStale
          : valuationStale
            ? T.stockSelection.valuationPillarStale
            : undefined
      }
      secondaryActions={[
        ...(hasResults ? [{ label: T.common.forceRefresh, onClick: () => run(true) }] : []),
        ...(onRepair || localPersistenceError
          ? [{ label: T.stockSelection.resetSavedState, onClick: repairSavedState }]
          : []),
      ]}
      metaPills={
        hasResults
          ? [
              {
                label: `${result?.meta?.total ?? result?.results?.length ?? 0} ${T.common.symbols}`,
              },
              ...(result?.meta?.cache_hits != null
                ? [{ label: `${result.meta.cache_hits} ${T.common.cached}`, color: C.accent }]
                : []),
              ...(result?.elapsed_seconds != null
                ? [{ label: `${formatPlainNumber(result.elapsed_seconds)}s`, color: C.textDim }]
                : []),
            ]
          : undefined
      }
      viewMode={viewMode}
      onViewModeChange={setViewMode}
      viewOptions={viewOptions}
    />
  );

  const pfvLookup = useMemo(
    () => buildPfvLookup(stale || valuationStale ? null : valuationResult),
    [stale, valuationResult, valuationStale]
  );
  const hasPfvData = Object.keys(pfvLookup).length > 0;

  const effectivePillars = pillars;

  const grouped = useMemo(() => {
    const all = attachPfv(result?.results || [], pfvLookup);
    return {
      stocks: all.filter((r) => r.type === "stock"),
      financials: all.filter((r) => r.type === "financial"),
      reits: all.filter((r) => r.type === "reit"),
      fiis: all.filter((r) => r.type === "fii"),
      etfs: all.filter((r) => r.type === "etf"),
    };
  }, [result, pfvLookup]);

  const ranked = useMemo(() => {
    return {
      stocks: computeRankings(grouped.stocks, effectivePillars),
      financials: computeRankings(grouped.financials, effectivePillars),
      reits: computeRankings(grouped.reits, { ...effectivePillars, quality: false }),
      fiis: computeFIIRankings(grouped.fiis),
      etfs: grouped.etfs,
    };
  }, [grouped, effectivePillars]);

  const currentResults = useMemo(() => ranked[activeTab] || [], [activeTab, ranked]);

  const stats = useMemo(() => {
    if (!currentResults.length) return null;
    const res = { total: currentResults.length };

    if (activeTab === "fiis") {
      const withDy = currentResults.filter((r) => r.dy_12m != null);
      res.avgDy =
        withDy.length > 0 ? withDy.reduce((s, r) => s + r.dy_12m, 0) / withDy.length : null;
      res.avgDyCoverage = withDy.length;
      const withPvp = currentResults.filter((r) => r.p_vp_computed != null);
      res.avgPvp =
        withPvp.length > 0
          ? withPvp.reduce((s, r) => s + r.p_vp_computed, 0) / withPvp.length
          : null;
      res.avgPvpCoverage = withPvp.length;
    } else if (supportsFScore) {
      const valid = currentResults.filter(
        (r) => r.f_score != null && r.f_score_max != null && r.f_score_max > 0
      );
      res.highQuality = valid.filter((r) => r.f_score / r.f_score_max >= 0.75).length;
      res.highQualityCoverage = valid.length;
      const withSma = currentResults.filter((r) => r.f_score_sma != null);
      res.avgSma =
        withSma.length > 0 ? withSma.reduce((s, r) => s + r.f_score_sma, 0) / withSma.length : null;
      res.avgSmaCoverage = withSma.length;
    }
    return res;
  }, [currentResults, activeTab, supportsFScore]);

  const columns = useMemo(() => {
    let cols;
    switch (activeTab) {
      case "financials":
        cols = FINANCIAL_COLUMNS;
        break;
      case "reits":
        cols = REIT_COLUMNS;
        break;
      case "fiis":
        cols = FII_COLUMNS;
        break;
      case "etfs":
        cols = ETF_COLUMNS;
        break;
      default:
        cols = STOCK_COLUMNS;
    }
    if (activeTab === "fiis" || activeTab === "etfs") return cols;
    return cols.filter((col) => {
      if (col.key === "pe_ratio" || col.key === "peg_ratio") {
        return currentResults.some((row) => Number.isFinite(row[col.key]));
      }
      if (col.key === "rank_quality") return pillars.quality;
      if (col.key === "rank_growth") return pillars.growth;
      if (col.key === "rank_momentum") return pillars.momentum;
      if (col.key === "rank_value") return pillars.value && hasPfvData;
      return true;
    });
  }, [activeTab, pillars, hasPfvData, currentResults]);

  const togglePillar = (key) => {
    setPillars((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  if (viewMode === "instructions") {
    return (
      <>
        {banner}
        <IntroSurface title={T.stockSelection.quality} sections={T.methodology.quality} />
      </>
    );
  }

  if (!loading && !hasResults) {
    return (
      <>
        {banner}
        <IntroSurface title={T.stockSelection.quality} sections={T.methodology.quality} />
      </>
    );
  }

  if (loading && !hasResults) {
    return (
      <>
        {banner}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            height: "100%",
            minHeight: 320,
          }}
        >
          <div
            className="stock-selection-pulse"
            aria-hidden="true"
            style={{ fontSize: 14, color: C.accent, ...mono }}
          >
            {status || T.common.screeningQuality}
          </div>
        </div>
      </>
    );
  }

  const selectStyle = {
    padding: "6px 10px",
    background: C.inputBg,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.text,
    fontSize: 13,
    ...mono,
    outline: "none",
    cursor: "pointer",
  };

  const pillBtn = (isActive) => ({
    padding: "5px 12px",
    background: isActive ? C.accent + "22" : C.inputBg,
    border: `1px solid ${isActive ? C.accent + "66" : C.border}`,
    borderRadius: 12,
    color: isActive ? C.accent : C.textDim,
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 510,
    letterSpacing: "normal",
    ...mono,
  });

  return (
    <>
      {banner}

      {loading && hasResults && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            paddingBottom: 12,
            borderBottom: `1px solid ${C.border}22`,
            marginBottom: 12,
          }}
        >
          <div
            className="stock-selection-pulse"
            aria-hidden="true"
            style={{
              fontSize: 14,
              color: C.accent,
              letterSpacing: "normal",
              ...mono,
            }}
          >
            {status || T.common.screening}
          </div>
          <div style={{ fontSize: 13, color: C.textDim, ...mono }}>
            {result.results.length} {T.common.received}
          </div>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              style={{
                padding: "4px 12px",
                background: "none",
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                color: C.textDim,
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 510,
                letterSpacing: "normal",
                ...mono,
                marginLeft: "auto",
              }}
            >
              {T.common.cancel}
            </button>
          )}
        </div>
      )}

      <div
        className="stock-selection-type-filters"
        style={{
          display: "flex",
          gap: 0,
          borderBottom: `1px solid ${C.border}`,
          marginBottom: 12,
        }}
      >
        {TYPE_TABS.map(({ key, label }) => {
          const count = grouped[key]?.length || 0;
          const isActive = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={isActive}
              onClick={() => setActiveTab(key)}
              style={{
                padding: "8px 16px",
                background: isActive ? C.accent + "15" : "none",
                border: "none",
                borderBottom: `3px solid ${isActive ? C.accent : "transparent"}`,
                color: isActive ? C.accent : C.textDim,
                cursor: "pointer",
                fontSize: 13,
                fontWeight: 590,
                letterSpacing: "normal",
                ...mono,
              }}
            >
              {label} ({count})
            </button>
          );
        })}
      </div>

      {activeTab !== "fiis" && activeTab !== "etfs" && (
        <div style={{ marginBottom: 12 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
              marginBottom: 8,
            }}
          >
            <span
              style={{
                fontSize: 12,
                color: C.textDim,
                fontWeight: 510,
                letterSpacing: "normal",
                ...mono,
              }}
            >
              {T.qualityContent.rankBy}
            </span>
            {activePillarOptions.map(({ key, label }) => {
              const selected = effectivePillars[key];
              const descriptionId = `${rankPillarDescriptionId}-${key}`;
              const unavailableDetail =
                key === "value" && !hasPfvData ? ` ${T.qualityContent.valueRequiresValuation}` : "";
              const description = T.qualityContent.pillarInfo[key] + unavailableDetail;
              return (
                <Fragment key={key}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    aria-describedby={descriptionId}
                    onClick={() => togglePillar(key)}
                    style={pillBtn(selected)}
                    title={description}
                  >
                    {pillars[key] ? "\u2713 " : ""}
                    {label}
                  </button>
                  <span id={descriptionId} className="stock-selection-visually-hidden">
                    {description}
                  </span>
                </Fragment>
              );
            })}
          </div>
          <div style={{ fontSize: 12, color: C.textDim, ...mono, lineHeight: 1.5 }}>
            {(() => {
              const enabled = activePillarOptions.filter(({ key }) => effectivePillars[key]);
              const labels = {
                quality: T.stockSelection.qualityTable.columns.rank_quality,
                value: T.stockSelection.qualityTable.columns.rank_value,
                growth: T.stockSelection.qualityTable.columns.rank_growth,
                momentum: T.stockSelection.qualityTable.columns.rank_momentum,
              };
              if (enabled.length === 0) return T.qualityContent.noPillars;
              const hint =
                pillars.value && !hasPfvData ? " " + T.qualityContent.valueMissingHint : "";
              return (
                <>
                  <strong style={{ color: C.text }}>{T.qualityContent.rankExplain}</strong> ={" "}
                  {T.qualityContent.rankFormula}{" "}
                  {enabled.map(({ key }, i) => (
                    <span key={key}>
                      {i > 0 && " + "}
                      <span style={{ color: C.accent }}>{labels[key]}</span>
                    </span>
                  ))}{" "}
                  {T.qualityContent.positions}
                  {hint && <span style={{ color: C.accent2 }}>{hint}</span>}
                </>
              );
            })()}
          </div>
        </div>
      )}

      {stats && (
        <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
          {activeTab === "fiis" ? (
            <>
              {stats.avgDy != null && (
                <StatCard
                  label={T.qualityContent.avgDy}
                  value={formatFixed(stats.avgDy * 100, 1) + "%"}
                  sub={T.qualityContent.coverage
                    .replace("{n}", stats.avgDyCoverage)
                    .replace("{total}", stats.total)}
                  info={T.qualityContent.avgDyInfo}
                />
              )}
              {stats.avgPvp != null && (
                <StatCard
                  label={T.qualityContent.avgPvp}
                  value={formatFixed(stats.avgPvp, 2)}
                  sub={T.qualityContent.coverage
                    .replace("{n}", stats.avgPvpCoverage)
                    .replace("{total}", stats.total)}
                  info={T.qualityContent.avgPvpInfo}
                />
              )}
            </>
          ) : activeTab === "etfs" || activeTab === "reits" ? null : (
            <>
              {stats.avgSma != null && (
                <StatCard
                  label={T.qualityContent.avgFSma}
                  value={formatFixed(stats.avgSma, 1)}
                  sub={T.qualityContent.coverage
                    .replace("{n}", stats.avgSmaCoverage)
                    .replace("{total}", stats.total)}
                  info={T.qualityContent.avgFSmaInfo}
                />
              )}
              <StatCard
                label={T.qualityContent.highQuality}
                value={String(stats.highQuality)}
                sub={T.qualityContent.coverage
                  .replace("{n}", stats.highQualityCoverage)
                  .replace("{total}", stats.total)}
                info={T.qualityContent.highQualityInfo}
              />
            </>
          )}
          <StatCard
            label={T.qualityContent.total}
            value={String(stats.total)}
            info={T.qualityContent.totalInfo}
          />
        </div>
      )}

      {activeTab === "fiis" && result?.fii_market_data && (
        <FIIMarketCards data={result.fii_market_data} />
      )}

      <div
        style={{
          display: "flex",
          gap: 8,
          marginBottom: 12,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        <input
          type="text"
          aria-label={T.common.searchTicker}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={T.common.searchTicker}
          style={{
            ...selectStyle,
            flex: 1,
            minWidth: 140,
            maxWidth: 220,
          }}
        />
        <InfoTip text={T.stockSelection.searchInfo} />
        {supportsFScore && (
          <select
            aria-label={T.qualityContent.allFScores}
            value={fScoreFilter}
            onChange={(e) => setFScoreFilter(e.target.value)}
            style={selectStyle}
          >
            <option value="all">{T.qualityContent.allFScores}</option>
            <option value="high">{T.qualityContent.highFScore}</option>
            <option value="mid">{T.qualityContent.midFScore}</option>
            <option value="low">{T.qualityContent.lowFScore}</option>
          </select>
        )}
        {supportsFScore && <InfoTip text={T.qualityContent.fScoreFilterInfo} />}
        <button
          type="button"
          aria-pressed={starredOnly}
          onClick={() => setStarredOnly(!starredOnly)}
          style={{
            ...selectStyle,
            background: starredOnly ? C.accent + "22" : C.inputBg,
            color: starredOnly ? C.accent : C.textDim,
            border: `1px solid ${starredOnly ? C.accent + "44" : C.border}`,
          }}
        >
          {starredOnly ? T.qualityContent.watchlist : T.qualityContent.showAll}
        </button>
      </div>

      <QualityTable
        columns={columns}
        results={currentResults}
        starred={starred}
        onToggleStar={onToggleStar}
        search={search}
        fScoreFilter={supportsFScore ? fScoreFilter : "all"}
        starredOnly={starredOnly}
        defaultSort={activeTab === "fiis" ? "total_rank" : activeTab === "etfs" ? "ticker" : "rank"}
      />
    </>
  );
}
