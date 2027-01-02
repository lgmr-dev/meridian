import { Component, useMemo, useRef, useState } from "react";
import ResizableSidebar from "../components/ui/ResizableSidebar";
import Section from "../components/ui/Section";
import InfoTip from "../components/ui/InfoTip";
import PeriodNavigationButton from "../components/ui/PeriodNavigationButton";
import TabActionBanner from "../components/ui/TabActionBanner";
import TypedSections from "../components/plugin/TypedSections";
import { FieldControl, buttonStyle } from "../components/plugin/InputFormSection";
import { C, mono, sans } from "../theme";
import { T } from "../i18n";
import useTaxTerritory, {
  TAX_ACTION_OPERATIONS,
  taxRequestLocale,
  taxSourceUrl,
} from "./useTaxTerritory";
import ReferenceView from "./views/ReferenceView";

const TABS = ["result", "classifications", "export", "reference"];
const CONTENT_MIN_HEIGHT = 320;
const FOCUS_RING_ROOM = 8;

function errorText(code) {
  const text = T.taxShell.errors[code] ?? T.taxShell.errors.unknown;
  return `${text} (${code})`;
}

function smallButton(color = C.accent) {
  return { ...buttonStyle(), color, padding: "2px 8px", fontSize: 12, whiteSpace: "nowrap" };
}

const inputStyle = () => ({
  ...mono,
  fontSize: 13,
  background: C.inputBg,
  border: `1px solid ${C.border}`,
  borderRadius: 6,
  color: C.text,
  padding: "4px 8px",
  minWidth: 0,
  flex: 1,
  outline: "none",
});

function InlineConfirm({ question, onConfirm, onCancel }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
      <span style={{ ...sans, fontSize: 12, color: C.danger }}>{question}</span>
      <button type="button" style={smallButton(C.danger)} onClick={onConfirm}>
        {T.taxShell.confirmYes}
      </button>
      <button type="button" style={smallButton(C.textDim)} onClick={onCancel}>
        {T.taxShell.confirmNo}
      </button>
    </span>
  );
}

function AnalysisRow({ analysis, active, available, canDelete, onSelect, onRename, onDelete }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState(false);
  const commit = () => {
    if (draft.trim()) onRename(draft.trim());
    setEditing(false);
  };
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        padding: "5px 8px",
        marginBottom: 4,
        borderRadius: 6,
        background: active ? C.accent + "18" : "transparent",
        border: `1px solid ${active ? C.accent + "44" : "transparent"}`,
        minWidth: 0,
      }}
    >
      {editing ? (
        <span
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) commit();
          }}
          style={{ display: "flex", alignItems: "center", gap: 4, flex: 1, minWidth: 0 }}
        >
          <input
            autoFocus
            aria-label={T.taxShell.analysisName}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              if (event.key === "Escape") setEditing(false);
            }}
            style={inputStyle()}
          />
          <InfoTip text={T.taxShell.analysisNameInfo} label={T.taxShell.analysisName} />
        </span>
      ) : (
        <button
          type="button"
          aria-pressed={active}
          onClick={onSelect}
          title={analysis.name || analysis.id}
          style={{
            ...sans,
            flex: 1,
            minWidth: 0,
            textAlign: "left",
            background: "transparent",
            border: "none",
            padding: 0,
            minHeight: 24,
            cursor: "pointer",
            fontSize: 13,
            color: active ? C.text : C.textDim,
            overflowWrap: "anywhere",
          }}
        >
          {analysis.name || analysis.id}
          {analysis.auto && (
            <span style={{ fontSize: 11, color: C.muted, marginLeft: 6 }}>{T.taxShell.auto}</span>
          )}
          {!available && (
            <span style={{ fontSize: 11, color: C.danger, marginLeft: 6 }}>
              {T.taxShell.analysisUnavailable}
            </span>
          )}
        </button>
      )}
      {confirming ? (
        <InlineConfirm
          question={T.taxShell.deleteAnalysisQuestion}
          onConfirm={() => {
            setConfirming(false);
            onDelete();
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : (
        !editing && (
          <span style={{ display: "inline-flex", gap: 4 }}>
            <button
              type="button"
              style={smallButton(C.textDim)}
              onClick={() => {
                setDraft(analysis.name || "");
                setEditing(true);
              }}
            >
              {T.taxShell.rename}
            </button>
            {canDelete && (
              <button
                type="button"
                style={smallButton(C.textDim)}
                onClick={() => setConfirming(true)}
              >
                {T.taxShell.delete}
              </button>
            )}
          </span>
        )
      )}
    </div>
  );
}

function AnalysisList({ tax }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const create = () => {
    if (!name.trim()) return;
    tax.createAnalysis(name.trim());
    setName("");
    setCreating(false);
  };
  return (
    <Section title={T.taxShell.analyses} info={T.taxShell.analysesInfo}>
      {tax.analyses.map((analysis) => (
        <AnalysisRow
          key={analysis.id}
          analysis={analysis}
          active={analysis.id === tax.activeId}
          available={tax.isAvailable(analysis)}
          canDelete={tax.analyses.length > 1}
          onSelect={() => tax.selectAnalysis(analysis.id)}
          onRename={(next) => tax.renameAnalysis(analysis.id, next)}
          onDelete={() => tax.deleteAnalysis(analysis.id)}
        />
      ))}
      {creating ? (
        <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
          <input
            autoFocus
            aria-label={T.taxShell.analysisName}
            placeholder={T.taxShell.analysisNamePlaceholder}
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") create();
              if (event.key === "Escape") setCreating(false);
            }}
            style={inputStyle()}
          />
          <InfoTip text={T.taxShell.analysisNameInfo} label={T.taxShell.analysisName} />
          <button type="button" style={smallButton()} onClick={create}>
            {T.taxShell.add}
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={!tax.ready || tax.flat}
          onClick={() => setCreating(true)}
          style={{
            ...buttonStyle(),
            width: "100%",
            marginTop: 4,
            border: `1px dashed ${C.border}`,
            color: C.textDim,
            cursor: tax.ready && !tax.flat ? "pointer" : "default",
          }}
        >
          {T.taxShell.newAnalysis}
        </button>
      )}
    </Section>
  );
}

function YearNavigation({ tax }) {
  const { years, selectedYear, selectYear, presentation } = tax;
  if (!years.length || selectedYear === null) return null;
  const index = years.indexOf(selectedYear);
  const hasResult = Boolean(presentation?.years?.includes(selectedYear));
  return (
    <Section title={T.taxShell.taxYear} info={T.taxShell.taxYearInfo}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          marginBottom: 6,
        }}
      >
        <PeriodNavigationButton
          direction="previous"
          label={T.taxShell.previousYear}
          disabled={index <= 0}
          onClick={() => selectYear(years[index - 1])}
        />
        <span
          style={{
            ...mono,
            fontSize: 20,
            fontWeight: 590,
            color: C.accent,
            minWidth: 60,
            textAlign: "center",
          }}
        >
          {selectedYear}
        </span>
        <PeriodNavigationButton
          direction="next"
          label={T.taxShell.nextYear}
          disabled={index >= years.length - 1}
          onClick={() => selectYear(years[index + 1])}
        />
      </div>
      <div style={{ ...sans, fontSize: 12, color: C.textDim, textAlign: "center" }}>
        {hasResult ? T.taxShell.yearHasResult : T.taxShell.yearNoResult}
      </div>
    </Section>
  );
}

function FileRow({ name, missing, actions }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 4,
        padding: "3px 0",
        minWidth: 0,
      }}
    >
      <span
        title={name}
        style={{
          ...mono,
          fontSize: 12,
          color: missing ? C.danger : C.text,
          flex: "1 1 120px",
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {name}
      </span>
      {missing && (
        <span style={{ ...sans, fontSize: 11, color: C.danger }}>{T.taxShell.fileMissing}</span>
      )}
      {actions}
    </div>
  );
}

function SourceFiles({ tax }) {
  const inputRef = useRef(null);
  const [confirming, setConfirming] = useState(null);
  const analysis = tax.activeAnalysis;
  if (!tax.ready || !analysis || !tax.activeAvailable) return null;
  const sources = tax.sources || [];
  const byName = new Map(sources.map((source) => [source.name, source]));
  const associated = [
    ...(Array.isArray(analysis.csvFiles) ? analysis.csvFiles : []),
    ...(Array.isArray(analysis.pwcFiles) ? analysis.pwcFiles : []),
  ];
  const unassigned = sources.filter((source) => !associated.includes(source.name));
  const deleteControl = (name) =>
    confirming === name ? (
      <InlineConfirm
        question={T.taxShell.deleteFileQuestion}
        onConfirm={() => {
          setConfirming(null);
          tax.deleteSource(name);
        }}
        onCancel={() => setConfirming(null)}
      />
    ) : (
      <button type="button" style={smallButton(C.danger)} onClick={() => setConfirming(name)}>
        {T.taxShell.delete}
      </button>
    );
  const rejected = tax.uploadResults.filter(
    (result) => result.status === "rejected" || result.warnings?.length
  );
  return (
    <Section title={T.taxShell.sourceFiles} info={T.taxShell.sourceFilesInfo}>
      <input
        ref={inputRef}
        type="file"
        multiple
        aria-label={T.taxShell.uploadFiles}
        onChange={(event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = "";
          tax.upload(files);
        }}
        style={{ display: "none" }}
      />
      <button
        type="button"
        disabled={tax.busy === "upload"}
        onClick={() => inputRef.current?.click()}
        style={{ ...buttonStyle(), width: "100%", marginBottom: 8 }}
      >
        {tax.busy === "upload" ? T.taxShell.uploading : T.taxShell.uploadFiles}
      </button>
      {associated.map((name) => (
        <FileRow
          key={name}
          name={name}
          missing={tax.sources !== null && !byName.has(name)}
          actions={
            <>
              <button
                type="button"
                style={smallButton(C.textDim)}
                onClick={() => tax.disassociateFile(name)}
              >
                {T.taxShell.unassign}
              </button>
              {byName.has(name) && deleteControl(name)}
            </>
          }
        />
      ))}
      {unassigned.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <div style={{ ...sans, fontSize: 12, color: C.muted, marginBottom: 4 }}>
            {T.taxShell.unassignedFiles}
          </div>
          {unassigned.map((source) => (
            <FileRow
              key={source.name}
              name={source.name}
              actions={
                <>
                  <button
                    type="button"
                    style={smallButton(C.accent3)}
                    disabled={tax.discoveryPending}
                    onClick={() => tax.associateFile(source)}
                  >
                    {T.taxShell.assign}
                  </button>
                  {deleteControl(source.name)}
                </>
              }
            />
          ))}
        </div>
      )}
      {tax.sources !== null && sources.length === 0 && (
        <div style={{ ...sans, fontSize: 12, color: C.textDim, lineHeight: 1.5 }}>
          {T.taxShell.noSourceFiles}
        </div>
      )}
      {rejected.map((result) => (
        <div
          key={result.name}
          role={result.status === "rejected" ? "alert" : undefined}
          style={{ ...sans, fontSize: 12, color: C.accent2, marginTop: 6, lineHeight: 1.4 }}
        >
          <span style={mono}>{result.name}</span>:{" "}
          {result.status === "rejected"
            ? `${T.taxShell.fileRejected} (${result.code ?? "unknown"})`
            : null}
          {(result.warnings || []).map((warning) => (
            <div key={warning}>{warning}</div>
          ))}
        </div>
      ))}
    </Section>
  );
}

function SettingsForm({ tax }) {
  const { form, activeAnalysis } = tax;
  if (!form || !activeAnalysis) return null;
  return (
    <Section title={T.taxShell.settings} info={T.taxShell.settingsInfo}>
      {(form.fields || []).map((field) => {
        const value = activeAnalysis[field.id];
        const outside =
          field.kind === "year_set" && Array.isArray(value)
            ? value.filter((year) => !(field.years || []).includes(year))
            : [];
        return (
          <div
            key={field.id}
            style={{
              display: "grid",
              justifyItems: "start",
              gap: 6,
              padding: "10px 0",
              borderBottom: `1px solid ${C.border}`,
              minWidth: 0,
            }}
          >
            <span
              style={{
                display: "flex",
                alignItems: "center",
                gap: 4,
                fontSize: 13,
                color: C.text,
                fontWeight: 510,
                ...sans,
              }}
            >
              {field.label}
              <InfoTip text={field.help} label={field.label} />
            </span>
            <FieldControl
              field={field}
              idPrefix={`tax-${activeAnalysis.id}`}
              value={value}
              onChange={(stored) => tax.updateField(field, stored)}
            />
            {outside.map((year) => (
              <span
                key={String(year)}
                style={{ display: "inline-flex", alignItems: "center", gap: 6, ...sans }}
              >
                <span style={{ ...mono, fontSize: 12, color: C.danger }}>{String(year)}</span>
                <span style={{ fontSize: 12, color: C.textDim }}>
                  {T.taxShell.yearOutsideRange}
                </span>
                <button
                  type="button"
                  style={smallButton(C.danger)}
                  onClick={() =>
                    tax.updateField(
                      field,
                      value.filter((item) => item !== year)
                    )
                  }
                >
                  {T.taxShell.removeYear.replace("{year}", String(year))}
                </button>
              </span>
            ))}
          </div>
        );
      })}
    </Section>
  );
}

function TaxSidebar({ tax }) {
  return (
    <div style={{ padding: "16px 14px", minWidth: 0 }}>
      <div style={{ ...sans, fontSize: 13, color: C.accent, fontWeight: 590, marginBottom: 16 }}>
        {T.taxShell.sidebarTitle}
      </div>
      <AnalysisList tax={tax} />
      <YearNavigation tax={tax} />
      <SourceFiles tax={tax} />
      <SettingsForm tax={tax} />
    </div>
  );
}

function PluginStatus({ tax }) {
  const { plugin } = tax;
  let title = T.taxShell.pluginLoading;
  let body = null;
  if (plugin.status === "not_installed") {
    title = T.taxShell.notInstalled;
    body = T.taxShell.notInstalledBody;
  } else if (plugin.status === "registry_unreadable") {
    title = T.taxShell.registryUnreadable;
    body = T.taxShell.registryUnreadableBody;
  } else if (plugin.status === "unreachable") {
    title = T.taxShell.pluginUnreachable;
  } else if (plugin.status === "state") {
    title = T.taxShell.pluginNotReady;
    body = `${T.taxShell.pluginState}: ${T.taxShell.pluginStates[plugin.state] ?? T.taxShell.pluginStates.other}`;
  }
  return (
    <div
      role="status"
      style={{
        margin: "24px 28px",
        padding: 20,
        maxWidth: 560,
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        background: C.panel,
        ...sans,
      }}
    >
      <div style={{ color: C.text, fontWeight: 590, marginBottom: 8 }}>{title}</div>
      {body && <div style={{ color: C.textDim, fontSize: 13, marginBottom: 12 }}>{body}</div>}
      {plugin.status !== "loading" && (
        <button type="button" style={buttonStyle()} onClick={tax.retry}>
          {T.taxShell.checkAgain}
        </button>
      )}
    </div>
  );
}

const TAB_KEY_TARGETS = {
  ArrowRight: (index, count) => (index + 1) % count,
  ArrowDown: (index, count) => (index + 1) % count,
  ArrowLeft: (index, count) => (index - 1 + count) % count,
  ArrowUp: (index, count) => (index - 1 + count) % count,
  Home: () => 0,
  End: (index, count) => count - 1,
};

function TabStrip({ items, selected, onSelect, label }) {
  const tabRefs = useRef([]);
  return (
    <div
      role="tablist"
      aria-label={label}
      style={{ display: "flex", flexWrap: "wrap", gap: 4, minWidth: 0 }}
    >
      {items.map((item, index) => (
        <button
          ref={(element) => {
            tabRefs.current[index] = element;
          }}
          key={item.key}
          type="button"
          role="tab"
          aria-selected={item.key === selected}
          tabIndex={item.key === selected ? 0 : -1}
          onClick={() => onSelect(item.key)}
          onKeyDown={(event) => {
            const target = TAB_KEY_TARGETS[event.key];
            if (!target) return;
            event.preventDefault();
            const next = target(index, items.length);
            tabRefs.current[next]?.focus();
            onSelect(items[next].key);
          }}
          style={{
            padding: "6px 12px",
            background: item.key === selected ? C.accent + "22" : "transparent",
            border: `1px solid ${item.key === selected ? C.accent + "44" : C.border}`,
            borderRadius: 6,
            color: item.key === selected ? C.accent : C.textDim,
            ...sans,
            fontSize: 13,
            fontWeight: 590,
            cursor: "pointer",
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function Empty({ text }) {
  return <p style={{ ...sans, color: C.textDim, fontSize: 13, margin: 0 }}>{text}</p>;
}

function ResultView({ tax, onReference }) {
  const { presentation, selectedYear } = tax;
  const [variantChoice, setVariantChoice] = useState(null);
  const [viewChoice, setViewChoice] = useState(null);
  const yearViews = useMemo(
    () =>
      (Array.isArray(presentation?.views) ? presentation.views : []).filter(
        (view) => view.year === undefined || view.year === selectedYear
      ),
    [presentation, selectedYear]
  );
  const variants = useMemo(
    () =>
      (Array.isArray(presentation?.variants) ? presentation.variants : []).filter((item) =>
        yearViews.some((view) => view.variant === item.id)
      ),
    [presentation, yearViews]
  );
  const variant = variants.some((item) => item.id === variantChoice)
    ? variantChoice
    : (variants[0]?.id ?? null);
  const views = yearViews.filter((view) => view.variant === undefined || view.variant === variant);
  if (!presentation) return <Empty text={T.taxShell.noResult} />;
  if (!views.length) return <Empty text={T.taxShell.noViewsForYear} />;
  const view =
    views.find((item) => item.id === viewChoice?.id) || views[viewChoice?.index] || views[0];
  return (
    <div style={{ display: "grid", gap: 16, minWidth: 0 }}>
      {variants.length > 1 && (
        <div
          role="group"
          aria-label={T.taxShell.variant}
          style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}
        >
          <span style={{ ...sans, fontSize: 12, color: C.textDim, marginRight: 4 }}>
            {T.taxShell.variant}
          </span>
          {variants.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.id === variant}
              onClick={() => {
                setVariantChoice(item.id);
                if (view.variant === undefined) return;
                const position = views
                  .filter((candidate) => candidate.variant !== undefined)
                  .indexOf(view);
                const next = yearViews.filter((candidate) => candidate.variant === item.id)[
                  position
                ];
                if (next) setViewChoice({ id: next.id, index: -1 });
              }}
              style={{
                ...smallButton(item.id === variant ? C.accent : C.textDim),
                background: item.id === variant ? C.accent + "22" : "transparent",
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      <TabStrip
        label={T.taxShell.views}
        items={views.map((item) => ({ key: item.id, label: item.label }))}
        selected={view.id}
        onSelect={(id) => setViewChoice({ id, index: views.findIndex((item) => item.id === id) })}
      />
      <TypedSections
        sections={view.sections}
        actions={presentation.actions}
        formatLocale={presentation.format_locale}
        allowedOperations={TAX_ACTION_OPERATIONS}
        onAction={tax.runAction}
        onReference={onReference}
        sourceUrl={taxSourceUrl}
      />
    </div>
  );
}

function ExportView({ tax, onReference }) {
  const { selectedYear, exportResult } = tax;
  if (!tax.activeAvailable || selectedYear === null) return <Empty text={T.taxShell.noYear} />;
  return (
    <div style={{ display: "grid", gap: 16, minWidth: 0 }}>
      <div>
        <button
          type="button"
          style={buttonStyle()}
          disabled={
            tax.busy === "export" ||
            !tax.canCompute ||
            !tax.presentation?.years?.includes(selectedYear)
          }
          onClick={() => tax.runExport(selectedYear)}
        >
          {tax.busy === "export"
            ? T.taxShell.exporting
            : T.taxShell.exportYear.replace("{year}", String(selectedYear))}
        </button>
      </div>
      {exportResult && (
        <TypedSections
          sections={exportResult.sections}
          formatLocale={exportResult.formatLocale}
          allowedOperations={TAX_ACTION_OPERATIONS}
          onAction={tax.runAction}
          onReference={onReference}
          sourceUrl={taxSourceUrl}
        />
      )}
    </div>
  );
}

function ClassificationsView({ tax }) {
  if (!tax.recordEditor) return <Empty text={T.taxShell.classificationsUnavailable} />;
  return (
    <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
      {!tax.classificationKnown && (
        <p role="status" style={{ ...sans, fontSize: 13, color: C.accent2, margin: 0 }}>
          {T.taxShell.classificationRefreshing}
        </p>
      )}
      <TypedSections
        sections={[tax.recordEditor]}
        allowedOperations={TAX_ACTION_OPERATIONS}
        onAction={tax.runAction}
      />
    </div>
  );
}

function TaxContent({ tax }) {
  const [tab, setTab] = useState("result");
  const [referencePath, setReferencePath] = useState("README.md");
  const locale = taxRequestLocale();
  const openReference = (path) => {
    setReferencePath(path);
    setTab("reference");
  };
  const busyCompute = tax.busy === "compute";
  const banner = (
    <TabActionBanner
      runLabel={`▶ ${T.taxShell.compute}`}
      onRun={() => tax.compute(false)}
      loading={busyCompute}
      runDisabled={!tax.canCompute}
      runDisabledReason={
        tax.canCompute
          ? undefined
          : tax.initialized && !tax.discoveryPending
            ? T.taxShell.computeDisabledReason
            : T.taxShell.loadIncomplete
      }
      hasCached={Boolean(tax.presentation)}
      onPurge={tax.clearActivePresentation}
      error={tax.failure ? errorText(tax.failure) : undefined}
      secondaryActions={
        tax.canBatch
          ? [{ label: T.taxShell.batchAll, onClick: () => tax.compute(true), color: C.pine }]
          : undefined
      }
    />
  );
  if (!tax.ready) {
    return (
      <main style={{ flex: 1, minWidth: 0, overflow: "auto" }}>
        <PluginStatus tax={tax} />
      </main>
    );
  }
  const items = TABS.map((key) => ({ key, label: T.taxShell.tabs[key] }));
  return (
    <main
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "auto",
        overscrollBehavior: "contain",
        scrollPaddingBottom: FOCUS_RING_ROOM,
      }}
    >
      <div style={{ padding: "0 28px", flexShrink: 0 }}>{banner}</div>
      {((tax.failure && !tax.initialized) ||
        tax.formFailed ||
        (tax.discoveryPending && tax.busy !== "upload")) && (
        <div style={{ padding: "0 28px 12px", flexShrink: 0 }}>
          <button type="button" style={buttonStyle()} onClick={tax.retry}>
            {T.taxShell.retryLoad}
          </button>
        </div>
      )}
      <div
        style={{
          padding: "12px 28px",
          borderBottom: `1px solid ${C.border}`,
          flexShrink: 0,
        }}
      >
        <TabStrip label={T.taxShell.sections} items={items} selected={tab} onSelect={setTab} />
      </div>
      {tab === "reference" ? (
        <div style={{ flex: 1, minHeight: CONTENT_MIN_HEIGHT }}>
          <ReferenceView initialPath={referencePath} locale={locale} />
        </div>
      ) : (
        <div
          style={{
            flex: 1,
            minHeight: CONTENT_MIN_HEIGHT,
            overflow: "auto",
            padding: "20px 28px",
            minWidth: 0,
            outlineOffset: -2,
            scrollPaddingBottom: FOCUS_RING_ROOM,
          }}
        >
          {tab === "result" &&
            (tax.activeAvailable ? (
              <ResultView key={tax.activeId} tax={tax} onReference={openReference} />
            ) : (
              <Empty
                text={
                  tax.activeAnalysis ? T.taxShell.analysisUnavailableBody : T.taxShell.noAnalysis
                }
              />
            ))}
          {tab === "classifications" && <ClassificationsView tax={tax} />}
          {tab === "export" && <ExportView tax={tax} onReference={openReference} />}
        </div>
      )}
    </main>
  );
}

function TaxTabBody() {
  const tax = useTaxTerritory();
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
      <ResizableSidebar responsive ariaLabel={T.taxShell.sidebarTitle}>
        <TaxSidebar tax={tax} />
      </ResizableSidebar>
      <TaxContent tax={tax} />
    </div>
  );
}

export class TaxTabErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failure: null };
  }

  static getDerivedStateFromError(failure) {
    return { failure };
  }

  render() {
    if (!this.state.failure) return this.props.children;
    const message =
      this.state.failure instanceof Error
        ? this.state.failure.message
        : T.taxShell.tabUnexpectedRenderError;
    return (
      <div
        role="alert"
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
        }}
      >
        <div
          style={{
            maxWidth: 560,
            padding: 20,
            background: C.danger + "11",
            border: `1px solid ${C.danger}44`,
            borderRadius: 8,
          }}
        >
          <div style={{ ...sans, color: C.danger, fontWeight: 590, marginBottom: 8 }}>
            {T.taxShell.tabStoppedSafely}
          </div>
          <div style={{ ...mono, color: C.text, fontSize: 13, marginBottom: 12 }}>{message}</div>
          <button
            type="button"
            onClick={() => this.setState({ failure: null })}
            style={{
              ...sans,
              color: C.text,
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: "6px 12px",
              cursor: "pointer",
            }}
          >
            {T.taxShell.tabRetry}
          </button>
        </div>
      </div>
    );
  }
}

export default function TaxTab() {
  return (
    <TaxTabErrorBoundary>
      <TaxTabBody />
    </TaxTabErrorBoundary>
  );
}
