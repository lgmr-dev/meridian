import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { C, sans } from "../../theme";
import { useI18n } from "../../hooks/useI18n";
import Section from "../../components/ui/Section";
import InfoTip from "../../components/ui/InfoTip";
import { budgetYearIncarnationIdentity } from "./schema";
import { getBudgetCatalogLabel } from "./catalog";
import {
  getBudgetLibraryDefinitionImpact,
  getBudgetLibraryDefinitionUsesImpact,
  getBudgetLibraryUsageSignature,
} from "./library";
import { budgetLibraryMessages, libraryText } from "./libraryMessages";
import {
  getBudgetLibrarySections,
  getBudgetYearLibraryView,
  getBudgetLibraryEntryUses,
  getBudgetLibraryVisibleUses,
  libraryDefinitionContext,
} from "./libraryPresentation";
import BudgetLibraryPicker from "./BudgetLibraryPicker";
import usePersistedState from "../../hooks/usePersistedState";
import { useConfigSync } from "../../hooks/useConfigSync";

const DEFAULT_PREFERENCES = {
  query: "",
  expanded: { income: true, expense: true },
  manageLibrary: false,
};
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const PREFERENCE_OPTIONS = {
  maxSerializedCharacters: 1048576,
  validatePersistedValue: (value) =>
    isRecord(value) &&
    Object.keys(value).every((key) => Object.hasOwn(DEFAULT_PREFERENCES, key)) &&
    (value.query === undefined || (typeof value.query === "string" && value.query.length <= 500)) &&
    (value.manageLibrary === undefined || typeof value.manageLibrary === "boolean") &&
    (value.expanded === undefined ||
      (isRecord(value.expanded) &&
        Object.values(value.expanded).every((open) => typeof open === "boolean"))),
};

const recordedEntries = (impact) =>
  impact.transactionCount + impact.manualEntryCount + impact.staticCellCount;

export default function BudgetLibrarySidebar({ config, year }) {
  const { namespaceId } = useConfigSync();
  const datasetId = config.datasetId || config.cfg._budgetDataset?.id;
  const preferencesKey = `meridian:budget:layout:sidebar:${namespaceId ?? "local"}:${datasetId ?? "unbound"}`;
  return (
    <BudgetLibrarySidebarContent
      key={preferencesKey}
      config={config}
      year={year}
      preferencesKey={preferencesKey}
    />
  );
}

function BudgetLibrarySidebarContent({ config, year, preferencesKey }) {
  const { lang } = useI18n();
  const labels = budgetLibraryMessages(lang);
  const view = config.libraryView;
  const yearView = useMemo(() => getBudgetYearLibraryView(view, year), [view, year]);
  const descriptionPrefix = useId();
  const yearData = config.cfg.years?.[String(year)];
  const identity = budgetYearIncarnationIdentity(yearData);
  const datasetId = config.datasetId || config.cfg._budgetDataset?.id;
  const [
    { query, expanded, manageLibrary },
    setPreferences,
    { persistenceIssue, retryPersistence },
  ] = usePersistedState(preferencesKey, DEFAULT_PREFERENCES, PREFERENCE_OPTIONS);
  const updatePreference = useCallback(
    (key, updater) => {
      setPreferences((previous) => {
        const next = typeof updater === "function" ? updater(previous[key]) : updater;
        return Object.is(next, previous[key]) ? previous : { ...previous, [key]: next };
      });
    },
    [setPreferences]
  );
  const [picker, setPicker] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    setPicker(null);
  }, [year, identity, datasetId]);
  const searchRef = useRef(null);
  const triggerRef = useRef(null);
  const cancelRef = useRef(null);
  const commitRef = useRef(false);
  const sections = useMemo(
    () => getBudgetLibrarySections(yearView, lang, { query }),
    [yearView, lang, query]
  );
  const legacyEntries = useMemo(
    () =>
      getBudgetLibrarySections(yearView, lang, { query, legacy: true, nestedDetails: false })
        .flatMap((section) => section.topics.flatMap((topic) => topic.entries))
        .filter((entry) => entry.definition.retired),
    [yearView, lang, query]
  );
  const managedEntries = useMemo(
    () =>
      getBudgetLibrarySections(view, lang, { query, nestedDetails: false })
        .flatMap((section) => section.topics.flatMap((topic) => topic.entries))
        .filter((entry) => !entry.definition.builtin),
    [view, lang, query]
  );
  const currentPlacements = useMemo(
    () => view.placements.filter((entry) => entry.year === String(year)),
    [view.placements, year]
  );
  const impact = confirmation
    ? confirmation.scope === "library"
      ? getBudgetLibraryDefinitionImpact(config.cfg, confirmation.id)
      : getBudgetLibraryDefinitionUsesImpact(config.cfg, year, confirmation.id)
    : null;
  const confirmationValid = Boolean(
    confirmation &&
    impact &&
    confirmation.signature === impact.signature &&
    confirmation.year === String(year) &&
    confirmation.identity === identity &&
    confirmation.datasetId === datasetId
  );
  const count = (value) => new Intl.NumberFormat(lang).format(value);
  const actionStyle = {
    background: "transparent",
    border: `1px solid ${C.border}`,
    borderRadius: 4,
    color: C.textDim,
    padding: "3px 7px",
    minHeight: 28,
    fontSize: 11,
    cursor: "pointer",
    ...sans,
  };
  const returnFocus = () => {
    if (triggerRef.current?.isConnected) triggerRef.current.focus();
    else searchRef.current?.focus();
  };
  const cancel = () => {
    setConfirmation(null);
    commitRef.current = false;
    returnFocus();
  };
  useEffect(() => {
    if (confirmation && !confirmationValid) {
      setConfirmation(null);
      commitRef.current = false;
      setNotice({ text: labels.stale, error: true });
      if (document.activeElement === document.body) {
        if (triggerRef.current?.isConnected) triggerRef.current.focus();
        else searchRef.current?.focus();
      }
    }
  }, [confirmation, confirmationValid, labels.stale]);
  useEffect(() => {
    if (confirmationValid) cancelRef.current?.focus();
  }, [confirmationValid, confirmation?.stage]);

  const startDelete = (entry, scope, event) => {
    const nextImpact =
      scope === "library"
        ? getBudgetLibraryDefinitionImpact(config.cfg, entry.id)
        : getBudgetLibraryDefinitionUsesImpact(config.cfg, year, entry.id);
    if (!nextImpact) {
      setNotice({ text: labels.failed, error: true });
      return;
    }
    triggerRef.current = event.currentTarget;
    const topic = sections
      .find((section) => section.id === "expense")
      ?.topics.find((candidate) =>
        candidate.entries.some((candidateEntry) => candidateEntry.id === entry.id)
      );
    if (topic)
      updatePreference("expanded", (previous) => ({ ...previous, [`topic:${topic.id}`]: true }));
    setNotice(null);
    commitRef.current = false;
    setPicker(null);
    setConfirmation({
      id: entry.id,
      scope,
      stage: 1,
      signature: nextImpact.signature,
      year: String(year),
      identity,
      datasetId,
    });
  };
  const deleteConfirmed = () => {
    if (!confirmationValid || commitRef.current) return;
    commitRef.current = true;
    const result =
      confirmation.scope === "library"
        ? config.libraryDeleteDefinition(confirmation.id, {
            expectedImpact: confirmation.signature,
          })
        : config.libraryDeleteDefinitionUses(year, confirmation.id, {
            expectedImpact: confirmation.signature,
            expectedYearIncarnation: identity,
          });
    setConfirmation(null);
    setNotice({
      text: result.deleted
        ? confirmation.scope === "library"
          ? labels.deleted
          : labels.deleteDone
        : labels.stale,
      error: !result.deleted,
    });
    returnFocus();
  };
  const showExisting = (entry) => {
    let ok = true;
    if (entry.definition.retired)
      ok = config.libraryRetireDefinition(entry.id, false, {
        expectedUsage: getBudgetLibraryUsageSignature(config.cfg, entry.id),
      });
    if (ok)
      for (const id of entry.definitionIds) {
        if (
          currentPlacements.some((placement) => placement.definitionId === id && placement.hidden)
        )
          ok =
            config.librarySetDefinitionVisible(year, id, true, {
              expectedYearIncarnation: identity,
            }) && ok;
      }
    setNotice({ text: ok ? labels.restored : labels.failed, error: !ok });
  };
  const select = (entry, event) => {
    if (getBudgetLibraryEntryUses(entry, currentPlacements).length) {
      startDelete(entry, "year", event);
      return;
    }
    triggerRef.current = event.currentTarget;
    setNotice(null);
    setConfirmation(null);
    setPicker({
      kind: entry.definition.builtin && entry.definition.kind === "group" ? "group" : "category",
      definitionId: entry.id,
      year: String(year),
      identity,
    });
  };

  const renderConfirmation = (entry) => {
    if (confirmation?.id !== entry.id || !confirmationValid) return null;
    const global = confirmation.scope === "library";
    const question = libraryText(global ? labels.deleteLibrary : labels.deleteSelected, {
      name: entry.label,
      year,
    });
    const twoSteps = global && impact.rowCount > 0;
    return (
      <div
        role="group"
        aria-label={question}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
        style={{ padding: "8px 0", fontSize: 12, color: C.text, overflowWrap: "anywhere" }}
      >
        <p style={{ margin: "0 0 6px" }}>{question}</p>
        <p style={{ margin: "0 0 8px", color: C.textDim }}>
          {global && !impact.rowCount
            ? labels.deleteLibraryUnused
            : libraryText(global ? labels.deleteLibraryUsed : labels.deleteImpact, {
                rows: count(impact.rowCount),
                entries: count(recordedEntries(impact)),
                year,
                years: count(impact.years.length),
                yearList: impact.years.join(", "),
              })}
        </p>
        {confirmation.stage === 2 && (
          <p style={{ color: C.accent, margin: "0 0 8px" }}>{labels.deleteFinal}</p>
        )}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            style={actionStyle}
            onClick={(event) => {
              if (event.detail > 1) return;
              if (twoSteps && confirmation.stage === 1)
                setConfirmation((previous) => ({ ...previous, stage: 2 }));
              else deleteConfirmed();
            }}
          >
            {twoSteps && confirmation.stage === 1
              ? labels.continue
              : global
                ? labels.confirmLibraryDelete
                : labels.confirmDelete}
          </button>
          <button ref={cancelRef} type="button" style={actionStyle} onClick={cancel}>
            {labels.cancel}
          </button>
        </div>
      </div>
    );
  };
  const renderEntry = (entry) => {
    const uses = getBudgetLibraryEntryUses(entry, currentPlacements);
    const locations = getBudgetLibraryVisibleUses(entry, currentPlacements);
    const hidden = locations.some((placement) => placement.hidden);
    const context = libraryDefinitionContext(
      entry.definition,
      manageLibrary ? view : yearView,
      lang,
      labels
    );
    const label = context ? `${entry.label} (${context})` : entry.label;
    const descriptionId = `${descriptionPrefix}-${entry.id}`;
    return (
      <div key={entry.id} style={{ minWidth: 0 }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "flex-start",
            gap: 6,
            minWidth: 0,
          }}
        >
          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              flex: "1 1 120px",
              minWidth: 0,
              gap: 6,
              fontSize: 12,
              color: C.text,
            }}
          >
            {!manageLibrary && (
              <input
                type="checkbox"
                checked={uses.length > 0}
                disabled={!yearData || Boolean(entry.definition.retired)}
                aria-label={label}
                aria-describedby={descriptionId}
                onChange={(event) => select(entry, event)}
                style={{ width: 24, height: 24, margin: 0, flexShrink: 0 }}
              />
            )}
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
              {entry.label}
              <span id={descriptionId} style={{ display: "block", color: C.textDim, fontSize: 10 }}>
                {context || (entry.definition.builtin ? labels.builtIn : labels.custom)}
                {hidden ? ` · ${libraryText(labels.hiddenInYear, { year })}` : ""}
              </span>
            </span>
          </label>
          {!manageLibrary && yearData && (
            <InfoTip label={label} text={libraryText(labels.selectHelp, { year })} />
          )}
          {!entry.definition.builtin && (
            <button
              type="button"
              style={actionStyle}
              aria-label={libraryText(labels.deleteLibraryNamed, { name: label })}
              onClick={(event) => startDelete(entry, "library", event)}
            >
              {labels.confirmLibraryDelete}
            </button>
          )}
        </div>
        {!manageLibrary && (hidden || entry.definition.retired) && (
          <button
            type="button"
            style={{ ...actionStyle, margin: "5px 0 0 20px" }}
            aria-label={libraryText(labels.showExistingNamed, { name: label })}
            onClick={() => showExisting(entry)}
          >
            {labels.showExisting}
          </button>
        )}
        {!manageLibrary &&
          locations.some((placement) => !placement.hidden) &&
          config.showLibraryPlacement && (
            <details
              open={expanded[`locations:${entry.id}`] === true}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                const key = `locations:${entry.id}`;
                updatePreference("expanded", (previous) =>
                  previous[key] === open ? previous : { ...previous, [key]: open }
                );
              }}
              style={{ margin: "4px 0 0 20px", color: C.textDim, fontSize: 11 }}
            >
              <summary
                style={{ cursor: "pointer", minHeight: 24, lineHeight: "24px" }}
                onClick={(event) => {
                  event.preventDefault();
                  updatePreference("expanded", (previous) => ({
                    ...previous,
                    [`locations:${entry.id}`]: previous[`locations:${entry.id}`] !== true,
                  }));
                }}
              >
                {labels.showInTable}
              </summary>
              {locations
                .filter((placement) => !placement.hidden)
                .map((placement, index) => {
                  const parent = currentPlacements.find(
                    (candidate) =>
                      candidate.id ===
                      (placement.kind === "item" ? placement.categoryId : placement.groupId)
                  );
                  return (
                    <button
                      key={placement.id}
                      type="button"
                      style={{ ...actionStyle, display: "block", marginTop: 4 }}
                      onClick={() =>
                        config.showLibraryPlacement({
                          year: String(year),
                          kind: placement.kind,
                          id: placement.id,
                        })
                      }
                    >
                      {[
                        parent &&
                          parent.id !== placement.id &&
                          getBudgetCatalogLabel(parent.node, lang),
                        getBudgetCatalogLabel(placement.node, lang),
                      ]
                        .filter(Boolean)
                        .join(" / ")}
                      {locations.length > 1
                        ? ` · ${libraryText(labels.locationNumber, { number: count(index + 1) })}`
                        : ""}
                    </button>
                  );
                })}
            </details>
          )}
        {renderConfirmation(entry)}
        {entry.details?.length > 0 &&
          folder(
            `details:${entry.id}`,
            libraryText(labels.categoryDetails, { name: entry.label }),
            entry.details.map(renderEntry)
          )}
      </div>
    );
  };
  const folder = (id, label, contents, initiallyOpen = false, help) => {
    const open = Boolean(query.trim()) || (expanded[id] ?? initiallyOpen);
    return (
      <div key={id} role="group" aria-label={label} style={{ padding: "4px 0", minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            aria-expanded={open}
            onClick={() =>
              updatePreference("expanded", (previous) => ({ ...previous, [id]: !open }))
            }
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              flex: 1,
              minWidth: 0,
              minHeight: 30,
              background: "transparent",
              border: 0,
              padding: 0,
              textAlign: "left",
              color: C.text,
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 600,
              ...sans,
            }}
          >
            <svg
              aria-hidden="true"
              width="12"
              height="12"
              viewBox="0 0 12 12"
              style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : undefined }}
            >
              <path d="m4 2 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            <span style={{ overflowWrap: "anywhere" }}>{label}</span>
          </button>
          {help && <InfoTip label={label} text={help} />}
        </div>
        {open && (
          <div style={{ display: "grid", gap: 8, padding: "4px 0 4px 18px", minWidth: 0 }}>
            {contents}
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={{ minWidth: 0, ...sans }}>
      <Section title={labels.title} info={labels.help}>
        {persistenceIssue && (
          <div role="alert" style={{ color: C.textDim, fontSize: 12, marginBottom: 8 }}>
            <p>{labels.preferencesUnavailable}</p>
            <button type="button" style={actionStyle} onClick={retryPersistence}>
              {labels.retryPreferences}
            </button>
          </div>
        )}
        <label style={{ display: "block", marginBottom: 8 }}>
          <span
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              fontSize: 12,
              color: C.textDim,
            }}
          >
            {labels.search}
            <InfoTip label={labels.search} text={labels.searchHelp} />
          </span>
          <input
            ref={searchRef}
            aria-label={labels.search}
            value={query}
            maxLength={500}
            onChange={(event) => {
              updatePreference("query", event.target.value);
              setConfirmation(null);
            }}
            style={{
              width: "100%",
              minWidth: 0,
              boxSizing: "border-box",
              padding: "5px 7px",
              minHeight: 30,
              border: `1px solid ${C.border}`,
              borderRadius: 4,
              background: C.inputBg,
              color: C.text,
              fontSize: 12,
              ...sans,
            }}
          />
        </label>
        {yearData && (
          <p style={{ margin: "0 0 10px", color: C.textDim, fontSize: 11 }}>
            {libraryText(labels.selectedHelp, { year })}
          </p>
        )}
        {!yearData && (
          <p role="status" style={{ color: C.textDim, fontSize: 12 }}>
            {labels.noYear}
          </p>
        )}
        {notice && (
          <p
            role={notice.error ? "alert" : "status"}
            style={{
              color: notice.error ? C.accent : C.textDim,
              fontSize: 12,
              overflowWrap: "anywhere",
            }}
          >
            {notice.text}
          </p>
        )}
        {picker && (
          <BudgetLibraryPicker
            key={`${picker.year}:${picker.identity}:${picker.definitionId}`}
            config={config}
            year={year}
            kind={picker.kind}
            definitionId={picker.definitionId}
            onClose={(result) => {
              setPicker(null);
              if (result?.added) setNotice({ text: labels.added });
              returnFocus();
            }}
          />
        )}
        {(manageLibrary ? !managedEntries.length : !sections.length && !legacyEntries.length) && (
          <p role="status" style={{ color: C.textDim, fontSize: 12 }}>
            {labels.empty}
          </p>
        )}
        {manageLibrary && <p style={{ color: C.textDim, fontSize: 11 }}>{labels.manageHelp}</p>}
        {manageLibrary
          ? managedEntries.map(renderEntry)
          : sections.map((section) =>
              folder(
                section.id,
                section.label,
                section.id === "expense"
                  ? section.topics.map((topic) =>
                      folder(
                        `topic:${topic.id}`,
                        topic.label,
                        topic.entries.map(renderEntry),
                        topic.entries.some(
                          (entry) => getBudgetLibraryEntryUses(entry, currentPlacements).length
                        )
                      )
                    )
                  : section.topics.flatMap((topic) => topic.entries.map(renderEntry)),
                false,
                section.help
              )
            )}
        {!manageLibrary &&
          legacyEntries.length > 0 &&
          folder("legacy", labels.legacy, legacyEntries.map(renderEntry), false, labels.legacyHelp)}
        <button
          type="button"
          style={{ ...actionStyle, marginTop: 12 }}
          onClick={() => {
            updatePreference("manageLibrary", (previous) => !previous);
            setConfirmation(null);
            setPicker(null);
          }}
        >
          {!manageLibrary
            ? labels.manageLibrary
            : yearData
              ? libraryText(labels.backToYear, { year })
              : labels.back}
        </button>
      </Section>
    </div>
  );
}
