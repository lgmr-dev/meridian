import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_BUDGET_CFG, useBudgetConfig } from "./useBudgetConfig";
import ResizableSidebar from "../../components/ui/ResizableSidebar";
import BudgetSidebar from "./BudgetSidebar";
import BudgetLibrarySidebar from "./BudgetLibrarySidebar";
import BudgetContent from "./BudgetContent";
import BudgetDraftRecovery from "./BudgetDraftRecovery";
import usePersistedState from "../../hooks/usePersistedState";
import { useConfigSync } from "../../hooks/useConfigSync.jsx";
import { C, sans } from "../../theme";
import { API } from "../../constants";
import { useI18n } from "../../hooks/useI18n";
import { PREVIEW_BUDGET_KEY } from "./datasetIdentity";
import { getBudgetLibraryView } from "./library";
import { budgetDatasetMessages } from "./datasetMessages";
import { budgetYearIncarnationIdentity } from "./schema";
import "./BudgetCatalog.css";

export default function BudgetTab({ onDirtyChange, onRecoveryChange }) {
  const sync = useConfigSync();
  const { budgetPreview, namespaceId, syncReady, reloadSavedConfigs, budgetRetirement } = sync;
  const { lang } = useI18n();
  const labels = budgetDatasetMessages(lang);
  const [session, setSession] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const namespaceRef = useRef(namespaceId);
  namespaceRef.current = namespaceId;
  const requestRef = useRef(null);
  useEffect(() => () => requestRef.current?.abort(), []);
  const [selectedYear, setSelectedYear] = usePersistedState(
    "meridian:budget:layout:selectedYear",
    null
  );
  const [view, setView] = usePersistedState("meridian:budget:layout:view", "yearly");
  const [selectedMonth, setSelectedMonth] = usePersistedState(
    "meridian:budget:layout:selectedMonth",
    1
  );
  const retirementReady = budgetRetirement?.status === "ready";
  const ready = retirementReady && syncReady && budgetPreview?.status === "ready";
  const pinnedId = session?.id;
  const datasetId = pinnedId || (ready ? budgetPreview.datasetId : null);
  useEffect(() => {
    if (ready && !pinnedId) setSession({ namespaceId, id: budgetPreview.datasetId });
  }, [ready, pinnedId, namespaceId, budgetPreview?.datasetId]);

  const load = useCallback(
    async (create = false) => {
      if (!syncReady || !namespaceId || !retirementReady) return;
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      const ownerNamespace = namespaceId;
      setBusy(true);
      setError(false);
      try {
        if (create) {
          const body = { namespaceId: ownerNamespace };
          if (budgetPreview.source === "empty") body.initialConfig = DEFAULT_BUDGET_CFG;
          const response = await fetch(`${API}/api/config/budget-preview/create`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          if (!response.ok) throw new Error("Budget initialization failed");
          const payload = await response.json();
          if (payload.namespaceId !== ownerNamespace) throw new Error("Budget namespace changed");
        }
        if (namespaceRef.current !== ownerNamespace || controller.signal.aborted) return;
        await reloadSavedConfigs({ key: PREVIEW_BUDGET_KEY, signal: controller.signal });
      } catch (failure) {
        if (failure.name !== "AbortError" && namespaceRef.current === ownerNamespace)
          setError(true);
      } finally {
        if (requestRef.current === controller && !controller.signal.aborted) setBusy(false);
      }
    },
    [syncReady, namespaceId, retirementReady, budgetPreview?.source, reloadSavedConfigs]
  );

  const buttonStyle = {
    ...sans,
    fontSize: 12,
    padding: "7px 12px",
    border: `1px solid ${C.border}`,
    borderRadius: 4,
    background: C.inputBg,
    color: C.text,
    cursor: "pointer",
  };
  const handshakeBlocked = !retirementReady || !syncReady;
  const blocked =
    handshakeBlocked ||
    Boolean(session && session.namespaceId !== namespaceId) ||
    Boolean(pinnedId && (!ready || budgetPreview.datasetId !== pinnedId));
  const setup = (
    <section
      className="budget-catalog-controls"
      style={{ padding: 24, maxWidth: 680, color: C.text, ...sans }}
    >
      <h2 style={{ fontSize: 16 }}>{labels.title}</h2>
      <p role={blocked || error ? "alert" : "status"} style={{ lineHeight: 1.6 }}>
        {sync.namespaceBlocked && session
          ? labels.namespaceUnavailable
          : handshakeBlocked
            ? labels[
                budgetRetirement?.status === "backend-update-required"
                  ? "updateRequired"
                  : budgetRetirement?.status === "recovery-blocked"
                    ? "recoveryBlocked"
                    : "loading"
              ]
            : blocked
              ? labels.unavailable
              : error
                ? labels.failed
                : budgetPreview?.status === "missing" && budgetPreview.canCreate
                  ? labels[budgetPreview.source === "legacy" ? "upgradeHelp" : "createHelp"]
                  : labels.unavailable}
      </p>
      {!blocked && budgetPreview?.status === "missing" && budgetPreview.canCreate ? (
        <button type="button" disabled={busy} style={buttonStyle} onClick={() => load(true)}>
          {busy ? labels.loading : labels[budgetPreview.source === "legacy" ? "upgrade" : "create"]}
        </button>
      ) : !(sync.namespaceBlocked && session) ? (
        <button
          type="button"
          disabled={busy}
          style={buttonStyle}
          onClick={() => (blocked ? sync.retryHydration() : load())}
        >
          {labels.retry}
        </button>
      ) : null}
    </section>
  );
  if (!datasetId) return setup;
  return (
    <BudgetSession
      key={`${session?.namespaceId ?? namespaceId}:${datasetId}`}
      datasetId={datasetId}
      onDirtyChange={onDirtyChange}
      onRecoveryChange={onRecoveryChange}
      selectedYear={selectedYear}
      setSelectedYear={setSelectedYear}
      view={view}
      setView={setView}
      selectedMonth={selectedMonth}
      setSelectedMonth={setSelectedMonth}
      repair={setup}
      blocked={blocked}
    />
  );
}

function BudgetSession({
  datasetId,
  onDirtyChange,
  onRecoveryChange,
  selectedYear,
  setSelectedYear,
  view,
  setView,
  selectedMonth,
  setSelectedMonth,
  repair,
  blocked,
}) {
  const baseConfig = useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId);
  const { corruptConfigKeys } = useConfigSync();
  const [tableReveal, setTableReveal] = useState(null);
  const consumeTableReveal = useCallback((request) => {
    setTableReveal((previous) => (previous?.request === request ? null : previous));
  }, []);
  const requiresRepair =
    corruptConfigKeys.includes(PREVIEW_BUDGET_KEY) ||
    baseConfig.persistenceIssue === "corrupt" ||
    baseConfig.validationIssues.some((entry) => !entry.repairable);
  const libraryView = useMemo(
    () => (requiresRepair ? null : getBudgetLibraryView(baseConfig.cfg)),
    [baseConfig.cfg, requiresRepair]
  );
  const libraryHiddenByYear = useMemo(() => {
    const result = {};
    for (const entry of libraryView?.placements || []) {
      const hidden = (result[entry.year] ||= {
        groups: new Set(),
        categories: new Set(),
        items: new Set(),
      });
      if (entry.hidden)
        hidden[entry.kind === "category" ? "categories" : `${entry.kind}s`].add(entry.id);
    }
    return result;
  }, [libraryView]);
  const hidden = libraryHiddenByYear[String(selectedYear)];
  const config = {
    ...baseConfig,
    libraryView,
    libraryHiddenByYear,
    hiddenGroupIds: hidden?.groups,
    hiddenCategoryIds: hidden?.categories,
    hiddenItemIds: hidden?.items,
    tableReveal,
    consumeTableReveal,
    showLibraryPlacement: (target) => {
      if (String(target.year) !== String(selectedYear)) return;
      setTableReveal({
        ...target,
        identity: budgetYearIncarnationIdentity(baseConfig.cfg.years?.[String(selectedYear)]),
        request: crypto.randomUUID(),
      });
      setView("yearly");
    },
  };
  useEffect(() => {
    onDirtyChange?.(Boolean(config.isDirty));
  }, [config.isDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    onRecoveryChange?.(config.isDirty ? { download: config.exportJSON } : null);
    return () => onRecoveryChange?.(null);
  }, [config.isDirty, config.exportJSON, onRecoveryChange]);
  useEffect(() => {
    if (!Number.isInteger(selectedMonth) || selectedMonth < 1 || selectedMonth > 12)
      setSelectedMonth(1);
  }, [selectedMonth, setSelectedMonth]);
  if (requiresRepair) return repair;
  return (
    <div
      style={{
        display: "flex",
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        overflow: "hidden",
        position: "relative",
      }}
    >
      {blocked && (
        <div style={{ overflow: "auto" }}>
          {repair}
          {config.isDirty && <BudgetDraftRecovery download={config.exportJSON} />}
        </div>
      )}
      <div
        inert={blocked}
        style={{ display: blocked ? "none" : "flex", flex: 1, minHeight: 0, minWidth: 0 }}
      >
        <ResizableSidebar responsive>
          <BudgetSidebar config={config}>
            <BudgetLibrarySidebar config={config} year={selectedYear} />
          </BudgetSidebar>
        </ResizableSidebar>
        <div
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "auto",
            padding: "24px 28px",
            overscrollBehavior: "contain",
          }}
        >
          <BudgetContent
            config={config}
            selectedYear={selectedYear}
            setSelectedYear={setSelectedYear}
            view={view}
            setView={setView}
            selectedMonth={selectedMonth}
            setSelectedMonth={setSelectedMonth}
          />
        </div>
      </div>
    </div>
  );
}
