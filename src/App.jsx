import { lazy, Suspense, useEffect, useState, useRef } from "react";
import { C, mono, sans, SCROLLBAR_SIZE } from "./theme";
import { T } from "./i18n";
import { API, SHARADAR_PLUGIN_ID } from "./constants";
import { isTauri } from "./lib/backend";
import usePersistedState from "./hooks/usePersistedState";
import usePluginCredentialStatus from "./hooks/usePluginCredentialStatus";
import { useConfigSync } from "./hooks/useConfigSync.jsx";
import { useTheme } from "./hooks/useTheme.jsx";
import { useI18n } from "./hooks/useI18n.jsx";
import ThemePicker from "./components/ui/ThemePicker";
import LangPicker from "./components/ui/LangPicker";
import CurrencyPicker from "./components/ui/CurrencyPicker";
import InlineSelector from "./components/ui/InlineSelector";
import ApiKeyModal from "./components/ui/ApiKeyModal";
import DataDirModal from "./components/ui/DataDirModal";
import RemoteChangesBanner from "./components/ui/RemoteChangesBanner";
import PortfolioTab from "./features/strategy/PortfolioTab";
import StockSelectionTab from "./features/stockselection/StockSelectionTab";
import TaxTab from "./tax/TaxTab";
import BudgetDraftRecovery from "./features/budget/BudgetDraftRecovery";

const RetirementTab = lazy(() => import("./features/retirement/RetirementTab"));
const NetWorthTab = lazy(() => import("./features/networth/NetWorthTab"));
const BudgetTab = lazy(() => import("./features/budget/BudgetTab"));

const DEFAULT_VISIBLE = {
  retirement: true,
  portfolio: true,
  stockselection: true,
  networth: true,
  budget: true,
  tax: true,
};

export default function App() {
  const [activeTab, setActiveTab] = usePersistedState("meridian:activeTab", "retirement");
  const [dataSource, setDataSource] = usePersistedState("meridian:dataSource", "yfinance");
  const [visibleTabs, setVisibleTabs] = usePersistedState("meridian:visibleTabs", DEFAULT_VISIBLE);
  const [privacy, setPrivacy] = usePersistedState("meridian:nwPrivacy", false);
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [showDataDirModal, setShowDataDirModal] = useState(false);
  const [showTabMenu, setShowTabMenu] = useState(false);
  const [budgetDraftDirty, setBudgetDraftDirty] = useState(false);
  const [budgetDraftRecovery, setBudgetDraftRecovery] = useState(null);
  const [hasHydrated, setHasHydrated] = useState(false);
  const [netWorthDraftDirty, setNetWorthDraftDirty] = useState(false);
  const tabMenuRef = useRef(null);
  const tabMenuTriggerRef = useRef(null);
  const sharadar = usePluginCredentialStatus(SHARADAR_PLUGIN_ID);
  const refreshSharadar = sharadar.refresh;
  const {
    syncReady,
    syncStatus,
    syncError,
    namespaceBlocked,
    retryHydration,
    dataDirectoryRestartRequired,
    prepareDataDirectoryChange,
    cancelDataDirectoryChange,
    requireDataDirectoryRestart,
  } = useConfigSync();
  const activeDataSource =
    sharadar.configured === false && dataSource === "sharadar" ? "yfinance" : dataSource;
  useTheme();
  useI18n();
  useEffect(() => {
    if (syncReady) setHasHydrated(true);
  }, [syncReady]);
  useEffect(() => {
    if (showKeyModal) refreshSharadar();
  }, [showKeyModal, refreshSharadar]);

  const ALL_TABS = [
    { key: "retirement", label: T.topTabs.retirement },
    { key: "portfolio", label: T.topTabs.portfolio },
    { key: "stockselection", label: T.topTabs.stockSelection },
    { key: "networth", label: T.topTabs.netWorth },
    { key: "budget", label: T.topTabs.budget },
    { key: "tax", label: T.topTabs.tax },
  ];

  const savedVisibleTabs = ALL_TABS.filter((t) => visibleTabs[t.key]);
  const visibleTabList = savedVisibleTabs.length > 0 ? savedVisibleTabs : ALL_TABS.slice(0, 1);

  useEffect(() => {
    const requestedTab = activeTab === "valuation" ? "stockselection" : activeTab;
    const nextTab = visibleTabList.some((t) => t.key === requestedTab)
      ? requestedTab
      : visibleTabList[0].key;
    if (nextTab !== activeTab) setActiveTab(nextTab);
  }, [visibleTabs, activeTab]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!syncReady) return;
    (async () => {
      try {
        const res = await fetch(`${API}/api/config/data-dir`);
        if (res.ok) {
          const data = await res.json();
          if (data.source === "default") setShowDataDirModal(true);
        }
      } catch {}
    })();
  }, [syncReady]);

  useEffect(() => {
    if (!showTabMenu) return;
    const handleClick = (e) => {
      if (tabMenuRef.current && !tabMenuRef.current.contains(e.target)) {
        setShowTabMenu(false);
      }
    };
    const handleKey = (e) => {
      if (e.key !== "Escape") return;
      setShowTabMenu(false);
      tabMenuTriggerRef.current?.focus();
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [showTabMenu]);

  const toggleTab = (key) => {
    setVisibleTabs((prev) => {
      const next = { ...prev };
      const currentVisible = ALL_TABS.filter((t) => next[t.key]).length;
      if (next[key] && currentVisible <= 1) return prev;
      next[key] = !next[key];
      return next;
    });
  };

  if (dataDirectoryRestartRequired) {
    return (
      <DataDirModal
        onClose={() => {}}
        restartRequired
        prepareDataDirectoryChange={prepareDataDirectoryChange}
        cancelDataDirectoryChange={cancelDataDirectoryChange}
        onRestartRequired={requireDataDirectoryRestart}
      />
    );
  }

  const hydrationFailed = syncStatus === "error" && Boolean(syncError);
  const hydrationNotice = !syncReady ? (
    <div
      role={hydrationFailed ? "alert" : "status"}
      style={{
        background: C.bg,
        height: "100vh",
        color: C.textDim,
        ...mono,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 14,
        flexDirection: "column",
        gap: 12,
      }}
    >
      <span title={hydrationFailed ? syncError : undefined}>
        {namespaceBlocked && hasHydrated
          ? T.configSync.namespaceLoadError
          : hydrationFailed
            ? T.configSync.hydrationFailed
            : T.configSync.hydrating}
      </span>
      {hydrationFailed && !(namespaceBlocked && hasHydrated) && (
        <button
          type="button"
          onClick={retryHydration}
          style={{
            ...mono,
            color: C.text,
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 4,
            padding: "8px 12px",
            cursor: "pointer",
          }}
        >
          {T.configSync.retryHydration}
        </button>
      )}
      {budgetDraftRecovery && <BudgetDraftRecovery download={budgetDraftRecovery.download} />}
    </div>
  ) : null;
  if (!syncReady && !hasHydrated) return hydrationNotice;

  const application = (
    <div
      inert={!syncReady}
      style={{
        background: C.bg,
        height: "100vh",
        color: C.text,
        ...mono,
        display: syncReady ? "flex" : "none",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      <style>{`
        * { box-sizing: border-box; font-feature-settings: 'cv01', 'ss03'; }
        button, input, select, textarea { font-family: inherit; font-variant-numeric: inherit; }
        ::-webkit-scrollbar { width: ${SCROLLBAR_SIZE}px; height: ${SCROLLBAR_SIZE}px; }
        ::-webkit-scrollbar-track { background: ${C.bg}; }
        ::-webkit-scrollbar-thumb { background: ${C.muted}; border-radius: 3px; }
        input:focus, textarea:focus, select:focus { outline: none; box-shadow: 0 0 0 2px ${C.accent}44 !important; border-color: ${C.accent} !important; }
        button:focus-visible, [role="button"]:focus-visible, [role="separator"]:focus-visible, input[type="checkbox"]:focus-visible, input[type="radio"]:focus-visible { outline: 2px solid ${C.accent} !important; outline-offset: 2px; }
        .app-header { flex-wrap: wrap; }
        .app-navigation > button { white-space: nowrap; }
        .app-header button:focus-visible, .resizable-sidebar-drag-handle:focus-visible { outline-offset: -2px; }
        @media (min-width: 1401px) and (max-width: 1700px) {
          .app-navigation > button { padding: 10px 12px !important; }
        }
        @media (min-width: 721px) and (pointer: fine) {
          .app-header .theme-option { width: 14px !important; height: 14px !important; margin: 4px 0; }
          .app-header .theme-option:focus-visible { outline-offset: 2px; }
        }
        @media (max-width: 1400px) {
          .app-header { flex-wrap: wrap; }
          .app-navigation { min-width: 0; flex: 1 1 calc(100% - 60px) !important; flex-wrap: wrap; }
          .app-header-controls { flex: 1 1 auto; flex-wrap: wrap; justify-content: flex-start; padding: 4px 8px !important; }
          .app-header-controls > * { flex-shrink: 0; }
        }
        @media (max-width: 720px) {
          .app-navigation > button { min-height: 44px; }
          .networth-main { padding: 64px 12px 20px !important; }
          .networth-shell button, .networth-shell [role="button"] { min-width: 44px; min-height: 44px; }
          .app-header-utility, .app-header .inline-selector-trigger { min-width: 44px; min-height: 44px; justify-content: center; }
          .app-header .inline-selector-option, .app-tab-menu-item { min-height: 44px; }
        }
        tr:hover .drag-handle { opacity: 0.6 !important; }
        .drag-handle:hover { opacity: 1 !important; cursor: grab; }
        .drag-handle:focus-visible { opacity: 1 !important; }
      `}</style>
      <RemoteChangesBanner hasUnsavedChanges={budgetDraftDirty || netWorthDraftDirty} />

      <div
        className="app-header"
        data-testid="app-header"
        data-tauri-drag-region
        style={{
          borderBottom: `1px solid ${C.border}`,
          background: C.panel,
          display: "flex",
          alignItems: "stretch",
          flexShrink: 0,
          paddingLeft: isTauri() ? 70 : 0,
        }}
      >
        <div
          data-tauri-drag-region
          style={{
            padding: "10px 20px",
            borderRight: `1px solid ${C.border}`,
            display: "flex",
            alignItems: "center",
          }}
        >
          <span
            style={{
              fontSize: 14,
              ...sans,
              fontWeight: 590,
              color: C.accent,
              letterSpacing: "-0.182px",
            }}
          >
            M
          </span>
        </div>

        <nav
          className="app-navigation"
          aria-label={T.common.mainNavigation}
          style={{ display: "flex", flex: 1 }}
        >
          {visibleTabList.map((t) => (
            <button
              key={t.key}
              aria-current={activeTab === t.key ? "page" : undefined}
              onClick={() => setActiveTab(t.key)}
              style={{
                padding: "10px 20px",
                background: activeTab === t.key ? C.bg : "transparent",
                border: "none",
                borderBottom: `2px solid ${activeTab === t.key ? C.accent : "transparent"}`,
                color: activeTab === t.key ? C.accent : C.textDim,
                cursor: "pointer",
                fontSize: 13,
                letterSpacing: "normal",
                ...sans,
                fontWeight: 510,
                transition: "color 0.15s",
              }}
            >
              {t.label}
            </button>
          ))}

          <div data-tauri-drag-region style={{ flex: 1, minWidth: 0 }} />

          <div
            data-testid="app-tab-menu"
            style={{
              position: "relative",
              display: "flex",
              alignItems: "center",
              marginLeft: "auto",
            }}
            ref={tabMenuRef}
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
                setShowTabMenu(false);
              }
            }}
          >
            <button
              ref={tabMenuTriggerRef}
              className="app-header-utility"
              onClick={() => setShowTabMenu((v) => !v)}
              title={T.tabVisibility.title}
              aria-label={T.tabVisibility.title}
              style={{
                padding: "10px 12px",
                background: showTabMenu ? C.bg : "transparent",
                border: "none",
                borderBottom: `2px solid transparent`,
                color: C.textDim,
                cursor: "pointer",
                lineHeight: 1,
                display: "flex",
                alignItems: "center",
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>

            {showTabMenu && (
              <div
                style={{
                  position: "absolute",
                  top: "100%",
                  right: 0,
                  background: C.panel,
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  padding: "4px 0",
                  zIndex: 1000,
                  minWidth: 180,
                  boxShadow: `0 4px 12px rgba(0,0,0,0.3)`,
                }}
              >
                <div
                  style={{
                    padding: "4px 12px 6px",
                    fontSize: 12,
                    color: C.muted,
                    letterSpacing: "normal",
                    ...sans,
                    fontWeight: 510,
                    borderBottom: `1px solid ${C.border}`,
                  }}
                >
                  {T.tabVisibility.title}
                </div>
                {ALL_TABS.map((t) => {
                  const visible = visibleTabList.some((shown) => shown.key === t.key);
                  const isLastVisible = visible && visibleTabList.length <= 1;
                  return (
                    <button
                      key={t.key}
                      className="app-tab-menu-item"
                      onClick={() => toggleTab(t.key)}
                      disabled={isLastVisible}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        width: "100%",
                        padding: "6px 12px",
                        background: "transparent",
                        border: "none",
                        color: isLastVisible ? C.muted : visible ? C.text : C.textDim,
                        cursor: isLastVisible ? "not-allowed" : "pointer",
                        fontSize: 13,
                        textAlign: "left",
                        ...sans,
                        opacity: isLastVisible ? 0.5 : 1,
                      }}
                    >
                      <span style={{ width: 14, color: visible ? C.accent : C.muted }}>
                        {visible ? "\u2713" : ""}
                      </span>
                      {t.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </nav>

        <div
          className="app-header-controls"
          data-testid="app-header-controls"
          style={{ display: "flex", alignItems: "center", gap: 4, padding: "0 12px" }}
        >
          <div
            role={syncStatus === "error" || syncStatus === "conflict" ? "alert" : "status"}
            aria-live="polite"
            title={syncStatus === "idle" ? undefined : syncError || T.configSync[syncStatus]}
            style={{
              color:
                syncStatus === "error" || syncStatus === "conflict"
                  ? C.danger
                  : syncStatus === "saved"
                    ? C.success
                    : C.textDim,
              fontSize: 10,
              fontWeight: 590,
              letterSpacing: "0.04em",
              whiteSpace: "nowrap",
              width: `${
                Math.max(
                  T.configSync.pending.length,
                  T.configSync.saving.length,
                  T.configSync.saved.length
                ) + 2
              }ch`,
              overflow: "hidden",
              textOverflow: "ellipsis",
              textAlign: "right",
              ...sans,
            }}
          >
            {syncStatus === "idle" ? "" : T.configSync[syncStatus]}
          </div>
          <button
            className="app-header-utility"
            onClick={() => setShowDataDirModal(true)}
            title={T.dataDirModal.title}
            style={{
              padding: "4px 8px",
              background: "none",
              border: "none",
              color: C.textDim,
              cursor: "pointer",
              lineHeight: 1,
              display: "flex",
              alignItems: "center",
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          <InlineSelector
            value={activeDataSource}
            options={[
              { value: "yfinance", label: "yfinance" },
              { value: "sharadar", label: "Sharadar" },
            ]}
            onChange={(v) => {
              if (v === "sharadar" && !sharadar.configured) {
                setShowKeyModal(true);
              } else {
                setDataSource(v);
              }
            }}
          />
          {sharadar.configured && (
            <button
              onClick={() => setShowKeyModal(true)}
              title="Manage API key"
              style={{
                padding: "4px 8px",
                background: "none",
                border: "none",
                color: C.textDim,
                cursor: "pointer",
                lineHeight: 1,
                display: "flex",
                alignItems: "center",
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
              </svg>
            </button>
          )}
        </div>
        {activeTab === "networth" && (
          <button
            className="app-header-utility"
            onClick={() => setPrivacy((p) => !p)}
            title={privacy ? T.netWorth.privacy.show : T.netWorth.privacy.hide}
            style={{
              padding: "4px 8px",
              background: "none",
              border: "none",
              color: privacy ? C.accent : C.muted,
              cursor: "pointer",
              lineHeight: 1,
              display: "flex",
              alignItems: "center",
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z" />
              <circle cx="12" cy="12" r="3" />
              {privacy && <line x1="1" y1="1" x2="23" y2="23" />}
            </svg>
          </button>
        )}
        <CurrencyPicker />
        <LangPicker />
        <ThemePicker />
      </div>

      <div style={{ flex: 1, display: activeTab === "retirement" ? "flex" : "none", minHeight: 0 }}>
        <Suspense
          fallback={
            <div
              role="status"
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: C.textDim,
                ...mono,
              }}
            >
              Loading...
            </div>
          }
        >
          <RetirementTab dataSource={activeDataSource} setDataSource={setDataSource} />
        </Suspense>
      </div>
      <div style={{ flex: 1, display: activeTab === "portfolio" ? "flex" : "none", minHeight: 0 }}>
        <PortfolioTab dataSource={activeDataSource} />
      </div>
      <div
        style={{ flex: 1, display: activeTab === "stockselection" ? "flex" : "none", minHeight: 0 }}
      >
        <StockSelectionTab dataSource={activeDataSource} />
      </div>
      <div style={{ flex: 1, display: activeTab === "networth" ? "flex" : "none", minHeight: 0 }}>
        <Suspense
          fallback={
            <div
              role="status"
              style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}
            >
              {T.common.loading}
            </div>
          }
        >
          <NetWorthTab privacy={privacy} onDirtyChange={setNetWorthDraftDirty} />
        </Suspense>
      </div>
      <div style={{ flex: 1, display: activeTab === "budget" ? "flex" : "none", minHeight: 0 }}>
        <Suspense
          fallback={
            <div
              role="status"
              aria-live="polite"
              style={{ padding: 28, color: C.textDim, fontFamily: sans }}
            >
              {T.common.loading}
            </div>
          }
        >
          <BudgetTab
            onDirtyChange={setBudgetDraftDirty}
            onRecoveryChange={setBudgetDraftRecovery}
          />
        </Suspense>
      </div>
      <div style={{ flex: 1, display: activeTab === "tax" ? "flex" : "none", minHeight: 0 }}>
        <TaxTab />
      </div>

      {showKeyModal && (
        <ApiKeyModal
          configured={sharadar.configured}
          source={sharadar.source}
          pluginState={sharadar.state}
          onClose={() => setShowKeyModal(false)}
          onSaved={async (action) => {
            await sharadar.refresh();
            if (action === "saved") {
              setDataSource("sharadar");
            } else if (action === "removed") {
              setDataSource("yfinance");
            }
          }}
        />
      )}

      {showDataDirModal && (
        <DataDirModal
          onClose={() => setShowDataDirModal(false)}
          changeBlockedReason={
            budgetDraftDirty || netWorthDraftDirty
              ? T.dataDirModal.changeBlockedDirty
              : syncStatus !== "idle" && syncStatus !== "saved"
                ? T.dataDirModal.changeBlockedSync
                : ""
          }
          prepareDataDirectoryChange={prepareDataDirectoryChange}
          cancelDataDirectoryChange={cancelDataDirectoryChange}
          onRestartRequired={requireDataDirectoryRestart}
        />
      )}
    </div>
  );
  return (
    <>
      {hydrationNotice}
      {application}
    </>
  );
}
