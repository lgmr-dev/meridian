import { useState, useMemo } from "react";
import { formatFixed, formatPlainNumber } from "../../utils/localeNumber";
import { C, mono } from "../../theme";
import { T } from "../../i18n";
import { VALUATION_INFO } from "../../constants";
import InfoTip from "../../components/ui/InfoTip";
import IntroSurface from "../../components/ui/IntroSurface";
import StatCard from "../../components/ui/StatCard";
import TabActionBanner from "../../components/ui/TabActionBanner";
import ValuationTable, {
  STOCK_VAL_COLUMNS,
  FINANCIAL_VAL_COLUMNS,
  REIT_VAL_COLUMNS,
  FII_VAL_COLUMNS,
  ETF_VAL_COLUMNS,
  ERROR_VAL_COLUMNS,
} from "./ValuationTable";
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

function getTypeTabs() {
  return [
    { key: "stocks", label: T.valuationContent.typeTabs.stocks, type: "stock" },
    { key: "financials", label: T.valuationContent.typeTabs.financials, type: "financial" },
    { key: "reits", label: T.valuationContent.typeTabs.reits, type: "reit" },
    { key: "fiis", label: T.valuationContent.typeTabs.fiis, type: "fii" },
    { key: "etfs", label: T.valuationContent.typeTabs.etfs, type: "etf" },
    { key: "errors", label: T.valuationContent.typeTabs.errors, type: "error" },
  ];
}

export default function ValuationContent({
  result,
  loading,
  run,
  error,
  starred,
  onToggleStar,
  onCancel,
  onPurge,
  stale = false,
  runDisabled = false,
  runDisabledReason,
  onRepair,
}) {
  const { isValid: formIsValid } = useFormValidity();
  const [signalFilter, setSignalFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [starredOnly, setStarredOnly] = useState(false);
  const [rawActiveTab, setActiveTab, activeTabPersistence] = usePersistedState(
    "meridian:valuationTab",
    "stocks",
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );
  const [rawViewMode, setViewMode, viewPersistence] = usePersistedState(
    "meridian:stockselection:view:valuation",
    "results",
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );

  const hasResults = (result?.results?.length || 0) > 0;
  const md = result?.market_data?.status === "observed" ? result.market_data : {};
  const results = useMemo(() => result?.results || [], [result?.results]);
  const activeTabKeys = ["stocks", "financials", "reits", "fiis", "etfs", "errors"];
  const activeTabValid = activeTabKeys.includes(rawActiveTab);
  const activeTab = activeTabValid ? rawActiveTab : "stocks";
  const stats = useMemo(
    () => ({
      undervalued: results.filter((r) => r.signal === "undervalued").length,
      fair: results.filter((r) => r.signal === "fair").length,
      overvalued: results.filter((r) => r.signal === "overvalued").length,
      errors: results.filter((r) => r.error).length,
    }),
    [results]
  );

  const grouped = useMemo(
    () => ({
      stocks: results.filter((r) => !r.error && r.type === "stock"),
      financials: results.filter((r) => !r.error && r.type === "financial"),
      reits: results.filter((r) => !r.error && r.type === "reit"),
      fiis: results.filter((r) => !r.error && r.type === "fii"),
      etfs: results.filter((r) => !r.error && r.type === "etf"),
      errors: results.filter((r) => r.error),
    }),
    [results]
  );

  const columns = useMemo(() => {
    switch (activeTab) {
      case "financials":
        return FINANCIAL_VAL_COLUMNS;
      case "reits":
        return REIT_VAL_COLUMNS;
      case "fiis":
        return FII_VAL_COLUMNS;
      case "etfs":
        return ETF_VAL_COLUMNS;
      case "errors":
        return ERROR_VAL_COLUMNS;
      default:
        return STOCK_VAL_COLUMNS;
    }
  }, [activeTab]);

  const viewOptions = [
    { key: "results", label: T.common.modeLabels.valuation },
    { key: "instructions", label: T.common.instructions },
  ];
  const viewModeValid = viewOptions.some((option) => option.key === rawViewMode);
  const viewMode = viewModeValid ? rawViewMode : "results";
  const localPersistenceErrors = [
    !activeTabValid
      ? invalidSavedChoice(
          T.stockSelection.stateLabels.valuationCategory,
          T.stockSelection.persistence.categoryChoices
        )
      : persistedFieldIssue(
          T.stockSelection.stateLabels.valuationCategory,
          activeTabPersistence.persistenceIssue
        ),
    !viewModeValid
      ? invalidSavedChoice(
          T.stockSelection.stateLabels.valuationView,
          T.stockSelection.persistence.viewChoices
        )
      : persistedFieldIssue(
          T.stockSelection.stateLabels.valuationView,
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
    if (!viewModeValid) setViewMode("results");
    else if (viewPersistence.persistenceIssue) viewPersistence.retryPersistence();
  };

  const disabledReason =
    runDisabledReason ||
    localPersistenceError ||
    (runDisabled
      ? T.stockSelection.repairSavedState
      : !formIsValid
        ? T.stockSelection.invalidValuationParameter
        : undefined);
  const bannerError = [...new Set([error, localPersistenceError].filter(Boolean))]
    .filter((message) => message !== disabledReason)
    .join(" ");
  const banner = (
    <TabActionBanner
      runLabel={`\u25B6 ${T.valuationContent.runValuation}`}
      onRun={run}
      runDisabled={runDisabled || !!localPersistenceError || !formIsValid}
      runDisabledReason={disabledReason}
      announceRunDisabledReason={!!(runDisabledReason || localPersistenceError)}
      loading={loading}
      onCancel={onCancel}
      hasResult={hasResults}
      hasCached={hasResults}
      onPurge={onPurge}
      error={bannerError || null}
      staleWarning={stale ? T.stockSelection.valuationStale : undefined}
      secondaryActions={
        onRepair || localPersistenceError
          ? [{ label: T.stockSelection.resetSavedState, onClick: repairSavedState }]
          : undefined
      }
      metaPills={
        hasResults
          ? [
              { label: `${results.length} ${T.common.tickers}` },
              ...(result?.elapsed_seconds != null
                ? [{ label: `${formatPlainNumber(result.elapsed_seconds)}s`, color: C.textDim }]
                : []),
              ...(stats.undervalued > 0
                ? [
                    {
                      label: `${stats.undervalued} ${T.qualityContent.undervaluedLabel}`,
                      color: C.success,
                    },
                  ]
                : []),
              ...(stats.overvalued > 0
                ? [
                    {
                      label: `${stats.overvalued} ${T.qualityContent.overvaluedLabel}`,
                      color: C.danger,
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
  );

  if (viewMode === "instructions") {
    return (
      <>
        {banner}
        <IntroSurface title={T.valuationContent.title} sections={T.methodology.valuation} />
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
            {T.common.runningValuation}
          </div>
        </div>
      </>
    );
  }

  if (!hasResults) {
    return (
      <>
        {banner}
        <IntroSurface title={T.valuationContent.title} sections={T.methodology.valuation} />
      </>
    );
  }

  const TYPE_TABS = getTypeTabs();

  const currentResults = grouped[activeTab] || [];

  const selectStyle = {
    padding: "4px 8px",
    background: C.inputBg,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.text,
    fontSize: 13,
    ...mono,
    outline: "none",
  };

  return (
    <>
      {banner}

      <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
        {Number.isFinite(md.us_risk_free_rate) && (
          <StatCard
            label={T.valuationContent.usRiskFree}
            value={formatFixed(md.us_risk_free_rate * 100, 2) + "%"}
            sub={T.valuationContent.usRiskFreeSub}
            color={C.textDim}
            info={T.valuationContent.usRiskFreeInfo}
          />
        )}
        {Number.isFinite(md.us_erp) && (
          <StatCard
            label={T.valuationContent.usErp}
            value={formatFixed(md.us_erp * 100, 2) + "%"}
            sub={T.valuationContent.usErpSub}
            color={C.accent}
            info={T.valuationContent.usErpInfo}
          />
        )}
        {md.provenance?.br_country_risk?.status === "observed" &&
          Number.isFinite(md.br_country_risk) && (
            <StatCard
              label={T.valuationContent.brCountryRisk}
              value={formatFixed(md.br_country_risk * 100, 2) + "%"}
              sub={T.valuationContent.brCountryRiskSub}
              color={C.accent2 || C.pine}
              info={T.valuationContent.brCountryRiskInfo}
            />
          )}
        {md.provenance?.br_risk_free_rate?.status === "observed" &&
          Number.isFinite(md.br_risk_free_rate) && (
            <StatCard
              label={T.valuationContent.brRiskFree}
              value={formatFixed(md.br_risk_free_rate * 100, 2) + "%"}
              sub={T.valuationContent.brRiskFreeSub}
              color={C.accent2 || C.pine}
              info={T.valuationContent.brRiskFreeInfo}
            />
          )}
        <StatCard
          label={T.valuationContent.summary}
          value={`${stats.undervalued}/${stats.fair}/${stats.overvalued}`}
          sub={T.valuationContent.summaryUnderFairOver}
          color={stats.undervalued > stats.overvalued ? C.success : C.danger}
          info={VALUATION_INFO.summary}
        />
      </div>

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

      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          marginBottom: 12,
          flexWrap: "wrap",
        }}
      >
        <input
          type="text"
          aria-label={T.common.searchTickers}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={T.common.searchTickers}
          style={{
            ...selectStyle,
            flex: 1,
            minWidth: 120,
            maxWidth: 200,
          }}
        />
        <InfoTip text={T.stockSelection.searchInfo} />
        <select
          aria-label={T.qualityContent.allSignals}
          value={signalFilter}
          onChange={(e) => setSignalFilter(e.target.value)}
          style={selectStyle}
        >
          <option value="all">{T.qualityContent.allSignals}</option>
          <option value="undervalued">{T.qualityContent.undervalued}</option>
          <option value="fair">{T.qualityContent.fair}</option>
          <option value="overvalued">{T.qualityContent.overvalued}</option>
        </select>
        <InfoTip text={T.valuationContent.signalFilterInfo} />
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
          {starredOnly ? T.qualityContent.watchlist : T.qualityContent.showAllVal}
        </button>
        {stats.errors > 0 && (
          <span style={{ fontSize: 13, color: C.danger, ...mono }}>
            {(stats.errors === 1
              ? T.qualityContent.oneTickerHadErrors
              : T.qualityContent.manyTickersHadErrors
            ).replace("{n}", stats.errors)}
          </span>
        )}
      </div>

      <ValuationTable
        columns={columns}
        results={currentResults}
        starred={starred}
        onToggleStar={onToggleStar}
        signalFilter={signalFilter}
        search={search}
        starredOnly={starredOnly}
      />
    </>
  );
}
