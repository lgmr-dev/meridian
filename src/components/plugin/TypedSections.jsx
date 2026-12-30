import { Fragment, useState } from "react";
import ReactMarkdown from "react-markdown";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "../ui/InfoTip";
import StatCard from "../ui/StatCard";
import InputFormSection, { buttonStyle } from "./InputFormSection";
import RecordEditorSection from "./RecordEditorSection";
import {
  DOWNLOAD_LIMIT_CHARACTERS,
  DOWNLOAD_NAME,
  DOWNLOAD_TYPES,
  exceedsCodePoints,
  SECTION_KINDS,
  TABLE_PAGE_ROWS,
  formatCell,
  isNumericCell,
  isReferencePath,
} from "./typedCells";

const SOURCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const titleStyle = () => ({
  display: "flex",
  alignItems: "center",
  fontSize: 13,
  color: C.text,
  fontWeight: 510,
  borderBottom: `1px solid ${C.border}`,
  paddingBottom: 6,
  marginBottom: 12,
  ...sans,
});

const cellStyle = () => ({
  padding: "6px 10px",
  borderBottom: `1px solid ${C.border}`,
  fontSize: 13,
  color: C.text,
  verticalAlign: "middle",
});

const headerStyle = () => ({
  ...cellStyle(),
  color: C.textDim,
  fontWeight: 510,
  textAlign: "left",
  whiteSpace: "nowrap",
  ...sans,
});

function CellValue({ cell, formatLocale }) {
  const text = formatCell(cell, formatLocale);
  if (text === null) {
    return (
      <span style={{ color: C.muted, fontStyle: "italic", ...sans }}>
        {T.pluginSections.unavailable}
      </span>
    );
  }
  return <span style={isNumericCell(cell) ? { ...mono, whiteSpace: "nowrap" } : sans}>{text}</span>;
}

function ReferenceLink({ reference, onReference }) {
  if (!reference || !isReferencePath(reference.path)) return null;
  return (
    <button
      type="button"
      onClick={() => onReference?.(reference.path)}
      style={{ ...buttonStyle(), border: "none", padding: 0, textDecoration: "underline" }}
    >
      {reference.label}
    </button>
  );
}

function SectionTitle({ title }) {
  if (!title) return null;
  return <div style={titleStyle()}>{title}</div>;
}

function ScrollTable({ label, children }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      style={{ overflowX: "auto", maxWidth: "100%" }}
    >
      <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 0 }}>{children}</table>
    </div>
  );
}

function Metrics({ section, formatLocale }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
      {(section.items || []).map((item) => (
        <StatCard
          key={item.id}
          label={item.label}
          info={item.help}
          value={<CellValue cell={item.cell} formatLocale={formatLocale} />}
          minWidth={160}
        />
      ))}
    </div>
  );
}

function DataTable({ section, formatLocale }) {
  const rows = section.rows || [];
  const columns = section.columns || [];
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(() => new Set());
  const pages = Math.max(1, Math.ceil(rows.length / TABLE_PAGE_ROWS));
  const current = Math.min(page, pages - 1);
  const first = current * TABLE_PAGE_ROWS;
  const shown = rows.slice(first, first + TABLE_PAGE_ROWS);
  const hasDetail = rows.some((row) => Array.isArray(row.detail) && row.detail.length);
  const toggle = (id) =>
    setOpen((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <>
      <ScrollTable label={section.title || section.id}>
        <thead>
          <tr>
            {hasDetail && <th style={headerStyle()} aria-hidden="true" />}
            {columns.map((column, index) => (
              <th
                key={column.id}
                scope="col"
                style={{
                  ...headerStyle(),
                  textAlign: isNumericCell(rows[0]?.cells?.[index]) ? "right" : "left",
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center" }}>
                  {column.label}
                  {column.help && <InfoTip text={column.help} label={column.label} />}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => {
            const expanded = open.has(row.id);
            const detail = Array.isArray(row.detail) ? row.detail : [];
            return (
              <Fragment key={row.id}>
                <tr>
                  {hasDetail && (
                    <td style={cellStyle()}>
                      {detail.length > 0 && (
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => toggle(row.id)}
                          style={{ ...buttonStyle(), padding: "2px 8px", whiteSpace: "nowrap" }}
                        >
                          {expanded ? T.pluginSections.hideDetails : T.pluginSections.showDetails}
                        </button>
                      )}
                    </td>
                  )}
                  {columns.map((column, index) => {
                    const cell = row.cells?.[index];
                    return (
                      <td
                        key={column.id}
                        style={{
                          ...cellStyle(),
                          textAlign: isNumericCell(cell) ? "right" : "left",
                        }}
                      >
                        <CellValue cell={cell} formatLocale={formatLocale} />
                      </td>
                    );
                  })}
                </tr>
                {expanded && (
                  <tr>
                    <td
                      colSpan={columns.length + 1}
                      style={{ ...cellStyle(), background: C.panel }}
                    >
                      <dl
                        style={{
                          display: "grid",
                          gridTemplateColumns: "max-content 1fr",
                          gap: "4px 16px",
                          margin: 0,
                        }}
                      >
                        {detail.map((item) => (
                          <Fragment key={item.label}>
                            <dt style={{ color: C.textDim, ...sans }}>{item.label}</dt>
                            <dd style={{ margin: 0 }}>
                              <CellValue cell={item.cell} formatLocale={formatLocale} />
                            </dd>
                          </Fragment>
                        ))}
                      </dl>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </ScrollTable>
      {pages > 1 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "center",
            marginTop: 8,
            ...sans,
          }}
        >
          <button
            type="button"
            style={buttonStyle()}
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
          >
            {T.pluginSections.previousPage}
          </button>
          <span style={{ color: C.textDim, fontSize: 13, ...mono }}>
            {T.pluginSections.rowRange
              .replace("{from}", String(first + 1))
              .replace("{to}", String(first + shown.length))
              .replace("{total}", String(rows.length))}
          </span>
          <button
            type="button"
            style={buttonStyle()}
            disabled={current === pages - 1}
            onClick={() => setPage(current + 1)}
          >
            {T.pluginSections.nextPage}
          </button>
        </div>
      )}
    </>
  );
}

function FormLines({ section, formatLocale, onReference }) {
  return (
    <ScrollTable label={section.title || section.id}>
      <tbody>
        {(section.lines || []).map((line) => (
          <tr key={line.line}>
            <td style={{ ...cellStyle(), color: C.textDim, width: 56, ...mono }}>
              <span aria-label={`${T.pluginSections.line} ${line.line}`}>{line.line}</span>
            </td>
            <td style={{ ...cellStyle(), ...sans }}>
              <span
                style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}
              >
                {line.label}
                <InfoTip text={line.help} label={line.label} />
                <ReferenceLink reference={line.reference} onReference={onReference} />
              </span>
            </td>
            <td style={{ ...cellStyle(), textAlign: "right" }}>
              <CellValue cell={line.cell} formatLocale={formatLocale} />
            </td>
          </tr>
        ))}
      </tbody>
    </ScrollTable>
  );
}

const NOTICE_LEVELS = {
  info: { color: () => C.accent3, label: () => T.pluginSections.noticeInfo },
  warning: { color: () => C.accent2, label: () => T.pluginSections.noticeWarning },
  error: { color: () => C.danger, label: () => T.pluginSections.noticeError },
};

function Notices({ section, onReference }) {
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
      {(section.items || []).map((item, index) => {
        const level = NOTICE_LEVELS[item.level] || NOTICE_LEVELS.info;
        return (
          <li
            key={index}
            style={{
              borderLeft: `3px solid ${level.color()}`,
              padding: "6px 10px",
              background: C.panel,
              color: C.text,
              fontSize: 13,
              ...sans,
            }}
          >
            <span style={{ color: level.color(), fontWeight: 590, marginRight: 8 }}>
              {level.label()}
            </span>
            {item.text} <ReferenceLink reference={item.reference} onReference={onReference} />
          </li>
        );
      })}
    </ul>
  );
}

function Comparison({ section, formatLocale }) {
  return (
    <ScrollTable label={section.title || section.id}>
      <thead>
        <tr>
          <th scope="col" style={headerStyle()} />
          <th scope="col" style={{ ...headerStyle(), textAlign: "right" }}>
            {section.left_label}
          </th>
          <th scope="col" style={{ ...headerStyle(), textAlign: "right" }}>
            {section.right_label}
          </th>
          <th scope="col" style={{ ...headerStyle(), textAlign: "right" }}>
            {T.pluginSections.difference}
          </th>
        </tr>
      </thead>
      <tbody>
        {(section.rows || []).map((row) => (
          <tr key={row.id}>
            <th scope="row" style={{ ...headerStyle(), color: C.text, fontWeight: 400 }}>
              <span style={{ display: "inline-flex", alignItems: "center" }}>
                {row.label}
                {row.help && <InfoTip text={row.help} label={row.label} />}
              </span>
            </th>
            {["left", "right", "difference"].map((side) => (
              <td key={side} style={{ ...cellStyle(), textAlign: "right" }}>
                <CellValue cell={row[side]} formatLocale={formatLocale} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </ScrollTable>
  );
}

function SourceViewer({ section, sourceUrl }) {
  const url = SOURCE_NAME.test(section.source || "") ? sourceUrl?.(section.source) : null;
  if (!url) {
    return (
      <p style={{ color: C.textDim, fontSize: 13, margin: 0, ...sans }}>
        {T.pluginSections.sourceUnavailable}
      </p>
    );
  }
  return (
    <iframe
      title={section.title || section.source}
      src={url}
      style={{ width: "100%", height: 480, border: `1px solid ${C.border}`, borderRadius: 6 }}
    />
  );
}

function MarkdownSection({ section, onReference }) {
  const heading =
    (Tag) =>
    ({ children }) => (
      <Tag style={{ fontSize: 14, fontWeight: 590, color: C.text, margin: "12px 0 6px", ...sans }}>
        {children}
      </Tag>
    );
  const components = {
    h1: heading("h4"),
    h2: heading("h4"),
    h3: heading("h5"),
    h4: heading("h6"),
    h5: heading("h6"),
    h6: heading("h6"),
    a: ({ href, children }) =>
      isReferencePath(href) ? (
        <button
          type="button"
          onClick={() => onReference?.(href)}
          style={{ ...buttonStyle(), border: "none", padding: 0, textDecoration: "underline" }}
        >
          {children}
        </button>
      ) : (
        <span>{children}</span>
      ),
    img: () => null,
  };
  return (
    <div style={{ color: C.text, fontSize: 14, lineHeight: 1.55, ...sans }}>
      <ReactMarkdown skipHtml components={components}>
        {typeof section.text === "string" ? section.text : ""}
      </ReactMarkdown>
    </div>
  );
}

function Download({ section }) {
  const [state, setState] = useState("");
  const content = typeof section.content === "string" ? section.content : "";
  const declared =
    DOWNLOAD_TYPES.includes(section.content_type) && DOWNLOAD_NAME.test(section.filename || "");
  if (!declared) {
    return (
      <p style={{ color: C.muted, fontSize: 13, margin: 0, ...sans }}>
        {T.pluginSections.unavailable}
      </p>
    );
  }
  const tooLarge = exceedsCodePoints(content, DOWNLOAD_LIMIT_CHARACTERS);
  if (tooLarge) {
    return (
      <p style={{ color: C.danger, fontSize: 13, margin: 0, ...sans }}>
        {T.pluginSections.downloadTooLarge}
      </p>
    );
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([content], { type: section.content_type }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = section.filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setState("copied");
    } catch {
      setState("failed");
    }
  };
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", ...sans }}>
      <span style={{ color: C.text, fontSize: 13 }}>{section.label}</span>
      <span style={{ color: C.textDim, fontSize: 12, ...mono }}>{section.filename}</span>
      <button type="button" style={buttonStyle()} onClick={download}>
        {T.pluginSections.download}
      </button>
      <button type="button" style={buttonStyle()} onClick={copy}>
        {state === "copied" ? T.pluginSections.copied : T.pluginSections.copy}
      </button>
      {state === "failed" && (
        <span role="alert" style={{ color: C.danger, fontSize: 12 }}>
          {T.pluginSections.copyFailed}
        </span>
      )}
    </div>
  );
}

function SectionBody(props) {
  const { section } = props;
  switch (section.kind) {
    case "metrics":
      return <Metrics {...props} />;
    case "table":
      return <DataTable {...props} />;
    case "form_lines":
      return <FormLines {...props} />;
    case "notices":
      return <Notices {...props} />;
    case "comparison":
      return <Comparison {...props} />;
    case "source_viewer":
      return <SourceViewer {...props} />;
    case "markdown":
      return <MarkdownSection {...props} />;
    case "record_editor":
      return <RecordEditorSection {...props} />;
    case "input_form":
      return <InputFormSection {...props} />;
    case "download":
      return <Download {...props} />;
    default:
      return null;
  }
}

export default function TypedSections({
  sections,
  actions,
  formatLocale = "en",
  values,
  allowedOperations,
  onFieldChange,
  onAction,
  onReference,
  sourceUrl,
}) {
  const allowed = new Set(allowedOperations || []);
  const runnable = (actions || []).filter((action) => allowed.has(action.operation));
  return (
    <div style={{ display: "grid", gap: 24, minWidth: 0 }}>
      {runnable.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {runnable.map((action) => (
            <button
              key={action.id}
              type="button"
              style={buttonStyle()}
              onClick={() => onAction?.(action)}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
      {(sections || []).map((section, index) => (
        <section key={`${section?.id}-${index}`} style={{ minWidth: 0 }}>
          {SECTION_KINDS.includes(section?.kind) ? (
            <>
              {section.kind !== "download" && <SectionTitle title={section.title} />}
              <SectionBody
                section={section}
                formatLocale={formatLocale}
                values={values}
                allowedOperations={allowedOperations}
                onFieldChange={onFieldChange}
                onAction={onAction}
                onReference={onReference}
                sourceUrl={sourceUrl}
              />
            </>
          ) : (
            <p style={{ color: C.textDim, fontSize: 13, margin: 0, ...sans }}>
              {T.pluginSections.unsupportedSection}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
