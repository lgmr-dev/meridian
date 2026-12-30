import { useEffect, useId, useMemo, useRef, useState } from "react";
import { C, sans } from "../../theme";
import { useI18n } from "../../hooks/useI18n";
import InfoTip from "../../components/ui/InfoTip";
import { getBudgetCatalogLabel } from "./catalog";
import { budgetYearIncarnationIdentity } from "./schema";
import { budgetLibraryMessages } from "./libraryMessages";
import { getBudgetLibraryFinancialType, getBudgetLibraryPurposeId } from "./library";
import { getBudgetLibrarySections, libraryDefinitionContext } from "./libraryPresentation";

const initialGroupType = (definition) =>
  definition?.type === "discretionary"
    ? "discretionary"
    : getBudgetLibraryFinancialType(definition) || "expense";

const makeInputStyle = () => ({
  width: "100%",
  minWidth: 0,
  boxSizing: "border-box",
  minHeight: 30,
  padding: "5px 7px",
  border: `1px solid ${C.border}`,
  borderRadius: 4,
  background: C.inputBg,
  color: C.text,
  fontSize: 12,
  ...sans,
});
const makeButtonStyle = () => ({
  padding: "5px 10px",
  minHeight: 30,
  border: `1px solid ${C.border}`,
  borderRadius: 4,
  background: C.inputBg,
  color: C.text,
  cursor: "pointer",
  fontSize: 12,
  ...sans,
});

export default function BudgetLibraryPicker({
  config,
  year,
  kind: initialKind,
  definitionId,
  onClose,
}) {
  const inputStyle = makeInputStyle();
  const buttonStyle = makeButtonStyle();
  const { lang } = useI18n();
  const labels = budgetLibraryMessages(lang);
  const view = config.libraryView;
  const yearData = config.cfg.years?.[String(year)];
  const identity = budgetYearIncarnationIdentity(yearData);
  const datasetId = config.datasetId || config.cfg._budgetDataset?.id;
  const opening = useRef({ year: String(year), identity, kind: initialKind, datasetId });
  const [kind, setKind] = useState(initialKind);
  const [stale, setStale] = useState(false);
  const invalidIntent =
    stale ||
    !yearData ||
    opening.current.year !== String(year) ||
    opening.current.identity !== identity ||
    opening.current.kind !== initialKind ||
    opening.current.datasetId !== datasetId;
  const [mode, setMode] = useState("existing");
  const [selected, setSelected] = useState(
    definitionId ? getBudgetLibraryPurposeId(definitionId) : ""
  );
  const [parentId, setParentId] = useState("");
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState(() => {
    const definition = view.definitions.find((entry) => entry.id === definitionId);
    return initialGroupType(definition);
  });
  const [error, setError] = useState(false);
  const submittedRef = useRef(false);
  const searchRef = useRef(null);
  const customNameRef = useRef(null);
  const openerRef = useRef(null);
  const panelRef = useRef(null);
  const titleId = useId();
  const hintId = useId();
  const selectedDefinition =
    mode === "existing"
      ? view.definitions.find(
          (entry) => entry.id === selected && !entry.retired && !entry.deletedAt
        )
      : null;
  const sections = useMemo(
    () =>
      getBudgetLibrarySections(view, lang, {
        query,
        includeLayouts: kind === "group",
        nestedDetails: false,
      }),
    [view, lang, query, kind]
  );
  const choices = sections.flatMap((section) => section.topics.flatMap((topic) => topic.entries));
  const financialType = getBudgetLibraryFinancialType(selectedDefinition);
  const destinations = useMemo(
    () =>
      view.placements.filter((entry) => {
        if (
          entry.year !== String(year) ||
          entry.kind !== (kind === "item" ? "category" : "group") ||
          entry.hidden ||
          entry.archived
        )
          return false;
        const group =
          kind === "category"
            ? entry
            : view.placements.find(
                (candidate) =>
                  candidate.year === entry.year &&
                  candidate.kind === "group" &&
                  candidate.id === entry.groupId
              );
        return (
          !financialType || (group?.node.type === "income" ? "income" : "expense") === financialType
        );
      }),
    [view.placements, year, kind, financialType]
  );
  const destination = destinations.find((entry) => entry.id === parentId);
  const validName = Boolean(name.trim()) && [...name.trim()].length <= 200;
  const canAdd =
    !invalidIntent &&
    (mode === "existing" ? Boolean(selectedDefinition) : validName) &&
    (kind === "group" || Boolean(destination));
  const title =
    labels[kind === "group" ? "addGroup" : kind === "category" ? "addCategory" : "addItem"];

  useEffect(() => {
    openerRef.current = document.activeElement;
    const panel = panelRef.current;
    searchRef.current?.focus();
    return () => {
      if (
        openerRef.current?.isConnected &&
        (document.activeElement === document.body || panel?.contains(document.activeElement))
      )
        openerRef.current.focus();
    };
  }, []);
  useEffect(() => {
    if (invalidIntent) setStale(true);
  }, [invalidIntent]);
  useEffect(() => {
    (mode === "custom" ? customNameRef : searchRef).current?.focus();
  }, [mode]);
  const close = () => onClose();
  const chooseMode = (next) => {
    setMode(next);
    setError(false);
  };
  const add = () => {
    if (!canAdd || submittedRef.current) return;
    submittedRef.current = true;
    const result = config.libraryAddPlacement(
      year,
      {
        kind,
        parentId: kind === "group" ? undefined : parentId,
        ...(kind === "group" ? { type } : {}),
        ...(mode === "custom"
          ? { customName: name.trim(), ...(kind === "group" ? { type } : {}) }
          : { definitionId: selected }),
      },
      { expectedYearIncarnation: opening.current.identity }
    );
    if (result) onClose({ added: true });
    else {
      submittedRef.current = false;
      setError(true);
    }
  };
  const fieldLabel = (text, help) => (
    <span style={{ display: "flex", alignItems: "center", color: C.textDim, fontSize: 12, gap: 4 }}>
      {text}
      <InfoTip label={text} text={help} />
    </span>
  );

  return (
    <section
      ref={panelRef}
      aria-labelledby={titleId}
      aria-describedby={hintId}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
      style={{ padding: "10px 0", minWidth: 0, maxWidth: "100%", ...sans }}
    >
      <h3 id={titleId} style={{ margin: "0 0 6px", color: C.text, fontSize: 13, fontWeight: 600 }}>
        {title}
      </h3>
      <p
        id={hintId}
        style={{ margin: "0 0 10px", color: C.textDim, fontSize: 12, overflowWrap: "anywhere" }}
      >
        {labels.addHelp}
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
        {[
          ["existing", labels.existing],
          ["custom", labels.create],
        ].map(([value, text]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => chooseMode(value)}
            style={{
              ...buttonStyle,
              color: mode === value ? C.accent : C.textDim,
              borderColor: mode === value ? C.accent : C.border,
            }}
          >
            {text}
          </button>
        ))}
      </div>
      <div style={{ display: "grid", gap: 10 }}>
        <label>
          {fieldLabel(labels.rowLevel, labels.rowLevelHelp)}
          <select
            aria-label={labels.rowLevel}
            value={kind}
            style={inputStyle}
            onChange={(event) => {
              setKind(event.target.value);
              if (selectedDefinition?.builtin && selectedDefinition.kind === "group")
                setSelected("");
              setParentId("");
              setError(false);
            }}
          >
            {["group", "category", "item"].map((value) => (
              <option key={value} value={value}>
                {labels[value]}
              </option>
            ))}
          </select>
        </label>
        {mode === "existing" ? (
          <>
            <label>
              {fieldLabel(labels.search, labels.searchHelp)}
              <input
                ref={searchRef}
                aria-label={labels.search}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelected("");
                  setError(false);
                }}
                style={inputStyle}
              />
            </label>
            <label>
              {fieldLabel(labels.definition, labels.addHelp)}
              <select
                aria-label={labels.definition}
                title={
                  selectedDefinition ? getBudgetCatalogLabel(selectedDefinition, lang) : undefined
                }
                value={selected}
                onChange={(event) => {
                  setSelected(event.target.value);
                  const definition = view.definitions.find(
                    (entry) => entry.id === event.target.value
                  );
                  setType(initialGroupType(definition));
                  setError(false);
                }}
                style={inputStyle}
              >
                <option value="">{labels.chooseDefinition}</option>
                {sections.flatMap((section) =>
                  section.topics.map((topic) => (
                    <optgroup
                      key={`${section.id}:${topic.id}`}
                      label={
                        section.topics.length > 1
                          ? `${section.label} / ${topic.label}`
                          : section.label
                      }
                    >
                      {topic.entries.map((entry) => {
                        const context = libraryDefinitionContext(
                          entry.definition,
                          view,
                          lang,
                          labels
                        );
                        return (
                          <option key={entry.id} value={entry.id}>
                            {entry.label}
                            {` (${context || (entry.definition.builtin ? labels.builtIn : labels.custom)}${entry.parentLabel ? ` · ${entry.parentLabel}` : ""})`}
                          </option>
                        );
                      })}
                    </optgroup>
                  ))
                )}
              </select>
            </label>
            {!choices.length && (
              <p role="status" style={{ margin: 0, color: C.textDim, fontSize: 12 }}>
                {labels.noDefinitions}
              </p>
            )}
          </>
        ) : (
          <>
            <label>
              {fieldLabel(labels.newName, labels.nameHelp)}
              <input
                ref={customNameRef}
                aria-label={labels.newName}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(false);
                }}
                aria-invalid={name.length > 0 && !validName}
                style={inputStyle}
              />
              {name.length > 0 && !validName && (
                <span
                  role="alert"
                  style={{ display: "block", marginTop: 5, color: C.accent, fontSize: 12 }}
                >
                  {labels.invalidName}
                </span>
              )}
            </label>
          </>
        )}
        {kind === "group" && (
          <label>
            {fieldLabel(labels.type, labels.typeHelp)}
            <select
              aria-label={labels.type}
              value={type}
              onChange={(event) => setType(event.target.value)}
              style={inputStyle}
            >
              {[
                ["income", labels.income],
                ["expense", labels.expense],
                ["discretionary", labels.discretionary],
              ]
                .filter(
                  ([value]) =>
                    !financialType || (value === "income" ? "income" : "expense") === financialType
                )
                .map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
            </select>
          </label>
        )}
        {kind !== "group" && (
          <label>
            {fieldLabel(labels.destination, labels.destinationHelp)}
            <select
              aria-label={labels.destination}
              value={destination ? parentId : ""}
              onChange={(event) => {
                setParentId(event.target.value);
                setError(false);
              }}
              style={inputStyle}
            >
              <option value="">{labels.chooseDestination}</option>
              {destinations.map((entry, index) => {
                const parent =
                  kind === "item" &&
                  view.placements.find(
                    (candidate) => candidate.year === entry.year && candidate.id === entry.groupId
                  );
                return (
                  <option key={entry.id} value={entry.id}>
                    {parent ? `${getBudgetCatalogLabel(parent.node, lang)} / ` : ""}
                    {getBudgetCatalogLabel(entry.node, lang)} ({index + 1})
                  </option>
                );
              })}
            </select>
            {!destinations.length && (
              <span
                role="status"
                style={{ display: "block", marginTop: 5, color: C.textDim, fontSize: 12 }}
              >
                {labels.noDestination}
              </span>
            )}
          </label>
        )}
        {(invalidIntent || error) && (
          <p role="alert" style={{ margin: 0, color: C.accent, fontSize: 12 }}>
            {invalidIntent ? labels.stale : labels.failed}
          </p>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <button
            type="button"
            onClick={add}
            disabled={!canAdd}
            style={{
              ...buttonStyle,
              color: C.accent,
              cursor: canAdd ? "pointer" : "not-allowed",
              opacity: canAdd ? 1 : 0.6,
            }}
          >
            {labels.add}
          </button>
          <button type="button" onClick={close} style={buttonStyle}>
            {labels.cancel}
          </button>
        </div>
      </div>
    </section>
  );
}
