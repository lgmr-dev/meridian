import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "../../components/ui/InfoTip";
import { isReferencePath } from "../../components/plugin/typedCells";
import { taxErrorCode, taxRequest } from "../useTaxTerritory";

function findTitle(nodes, path) {
  for (const node of nodes) {
    if (node.path === path) return node.title;
    const found = findTitle(node.children || [], path);
    if (found) return found;
  }
  return null;
}

function TreeNodes({ nodes, selectedPath, onSelect }) {
  return nodes.map((node) =>
    node.children?.length ? (
      <Section key={node.path} label={node.title}>
        <TreeNodes nodes={node.children} selectedPath={selectedPath} onSelect={onSelect} />
      </Section>
    ) : (
      <TreeLink
        key={node.path}
        active={selectedPath === node.path}
        onClick={() => onSelect(node.path)}
      >
        {node.title}
      </TreeLink>
    )
  );
}

export default function ReferenceView({ initialPath = "README.md", locale }) {
  const [tree, setTree] = useState(null);
  const [selectedPath, setSelectedPath] = useState(initialPath);
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState([]);
  const [hitsOpen, setHitsOpen] = useState(false);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (initialPath) setSelectedPath(initialPath);
  }, [initialPath]);

  useEffect(() => {
    let cancelled = false;
    taxRequest("referenceTree", { locale })
      .then((data) => {
        if (!cancelled) setTree(Array.isArray(data.nodes) ? data.nodes : []);
      })
      .catch((failure) => {
        if (!cancelled) setError(taxErrorCode(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  useEffect(() => {
    if (!isReferencePath(selectedPath)) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    taxRequest("referenceDoc", { path: selectedPath, locale })
      .then((data) => {
        if (!cancelled) setContent(typeof data.markdown === "string" ? data.markdown : "");
      })
      .catch((failure) => {
        if (cancelled) return;
        setContent("");
        setError(taxErrorCode(failure));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [locale, selectedPath]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      taxRequest("referenceSearch", { query: q.slice(0, 200), locale })
        .then((data) => {
          if (!cancelled) setHits(Array.isArray(data.results) ? data.results : []);
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [locale, query]);

  const selectedDisplayTitle = useMemo(
    () => (tree && selectedPath ? findTitle(tree, selectedPath) || selectedPath : ""),
    [tree, selectedPath]
  );

  const markdownComponents = useMemo(
    () => ({
      ...markdownStyles,
      a: ({ href, children }) =>
        isReferencePath(href) ? (
          <button
            type="button"
            onClick={() => setSelectedPath(href)}
            style={{
              background: "none",
              border: "none",
              padding: "1px 0",
              minHeight: 24,
              color: C.iris,
              textDecoration: "underline",
              cursor: "pointer",
              font: "inherit",
            }}
          >
            {children}
          </button>
        ) : (
          <span>{children}</span>
        ),
      img: () => null,
    }),
    []
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
      }}
    >
      <div
        style={{
          padding: "12px 16px",
          borderBottom: `1px solid ${C.border}`,
          background: C.panel,
          position: "relative",
          flexShrink: 0,
        }}
        onFocus={() => setHitsOpen(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setHitsOpen(false);
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <input
            type="text"
            aria-label={T.taxShell.referenceSearch}
            placeholder={T.taxShell.referenceSearchPlaceholder}
            value={query}
            maxLength={200}
            onChange={(e) => setQuery(e.target.value)}
            style={{
              flex: 1,
              minWidth: 0,
              padding: "8px 12px",
              borderRadius: 6,
              border: `1px solid ${C.border}`,
              background: C.inputBg,
              color: C.text,
              outline: "none",
              ...mono,
              fontSize: 13,
            }}
          />
          <InfoTip text={T.taxShell.referenceSearchInfo} label={T.taxShell.referenceSearch} />
        </div>
        {hitsOpen && hits.length > 0 && query.trim().length >= 2 && (
          <div
            style={{
              position: "absolute",
              top: "100%",
              left: 16,
              right: 16,
              maxHeight: 360,
              overflowY: "auto",
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderTop: "none",
              borderRadius: "0 0 6px 6px",
              zIndex: 10,
              boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
            }}
          >
            {hits.map((h, i) => (
              <button
                type="button"
                key={`${h.path}:${i}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (isReferencePath(h.path)) setSelectedPath(h.path);
                  setQuery("");
                  setHits([]);
                }}
                style={{
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  background: "transparent",
                  border: "none",
                  padding: "8px 12px",
                  outlineOffset: -2,
                  cursor: "pointer",
                  borderBottom: i < hits.length - 1 ? `1px solid ${C.border}` : "none",
                  ...mono,
                  fontSize: 14,
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = C.inputBg)}
                onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              >
                <div style={{ color: C.accent3, fontSize: 13, marginBottom: 2 }}>{h.title}</div>
                <div style={{ color: C.text }}>
                  {highlightMatch(String(h.snippet ?? ""), query.trim())}
                </div>
              </button>
            ))}
          </div>
        )}
        {searching && (
          <div
            style={{
              position: "absolute",
              top: 20,
              right: 28,
              color: C.textDim,
              fontSize: 13,
              ...mono,
            }}
          >
            {T.taxShell.referenceSearching}
          </div>
        )}
      </div>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          outlineOffset: -2,
        }}
      >
        <nav
          style={{
            flex: "0 1 280px",
            minWidth: 0,
            borderRight: `1px solid ${C.border}`,
            background: C.panel,
            overflowY: "auto",
            outlineOffset: -2,
            padding: "16px 0",
            ...sans,
          }}
        >
          {tree ? (
            <TreeNodes nodes={tree} selectedPath={selectedPath} onSelect={setSelectedPath} />
          ) : (
            <div style={{ padding: 16, color: C.textDim, fontSize: 14 }}>{T.common.loading}</div>
          )}
        </nav>

        <article
          style={{
            flex: "1 1 280px",
            overflowY: "auto",
            outlineOffset: -2,
            padding: "24px 32px",
            background: C.bg,
            ...sans,
            color: C.text,
            lineHeight: 1.6,
            fontSize: 14,
            minWidth: 0,
          }}
        >
          {error && (
            <div role="alert" style={{ color: C.danger, marginBottom: 16 }}>
              {T.taxShell.referenceError} <span style={mono}>({error})</span>
            </div>
          )}
          {loading ? (
            <div style={{ color: C.textDim }}>
              {T.taxShell.referenceLoading.replace("{title}", selectedDisplayTitle)}
            </div>
          ) : (
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={markdownComponents}>
              {content}
            </ReactMarkdown>
          )}
        </article>
      </div>
    </div>
  );
}

function Section({ label, children }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <div
        style={{
          padding: "4px 16px 8px",
          fontSize: 12,
          fontWeight: 510,
          letterSpacing: "normal",
          color: C.muted,
        }}
      >
        {label}
      </div>
      {children}
    </div>
  );
}

function TreeLink({ active, onClick, children }) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      style={{
        display: "block",
        width: "100%",
        textAlign: "left",
        border: "none",
        font: "inherit",
        padding: "6px 16px",
        outlineOffset: -2,
        cursor: "pointer",
        fontSize: 14,
        color: active ? C.accent : C.text,
        background: active ? C.inputBg : "transparent",
        borderLeft: `3px solid ${active ? C.accent : "transparent"}`,
        transition: "background 0.1s, color 0.1s",
      }}
      onMouseEnter={(e) => {
        if (!active) e.currentTarget.style.background = C.inputBg;
      }}
      onMouseLeave={(e) => {
        if (!active) e.currentTarget.style.background = "transparent";
      }}
    >
      {children}
    </button>
  );
}

function highlightMatch(text, q) {
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span style={{ background: C.accent2, color: C.bg, fontWeight: 510 }}>
        {text.slice(idx, idx + q.length)}
      </span>
      {text.slice(idx + q.length)}
    </>
  );
}

const markdownStyles = {
  h1: ({ children }) => (
    <h1
      style={{
        fontSize: 24,
        fontWeight: 590,
        color: C.text,
        marginTop: 0,
        marginBottom: 16,
        ...sans,
      }}
    >
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2
      style={{
        fontSize: 18,
        fontWeight: 510,
        color: C.accent,
        marginTop: 32,
        marginBottom: 12,
        paddingBottom: 6,
        borderBottom: `1px solid ${C.border}`,
        ...sans,
      }}
    >
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3
      style={{
        fontSize: 15,
        fontWeight: 510,
        color: C.text,
        marginTop: 20,
        marginBottom: 8,
        ...sans,
      }}
    >
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4
      style={{
        fontSize: 13,
        fontWeight: 510,
        color: C.textDim,
        marginTop: 16,
        marginBottom: 8,
        ...sans,
      }}
    >
      {children}
    </h4>
  ),
  p: ({ children }) => <p style={{ marginBottom: 8 }}>{children}</p>,
  code: ({ inline, children }) =>
    inline ? (
      <code
        style={{
          padding: "1px 5px",
          borderRadius: 6,
          background: C.inputBg,
          color: C.accent3,
          fontSize: "0.92em",
          ...mono,
        }}
      >
        {children}
      </code>
    ) : (
      <code style={{ ...mono }}>{children}</code>
    ),
  pre: ({ children }) => (
    <pre
      style={{
        padding: 12,
        borderRadius: 6,
        background: C.inputBg,
        border: `1px solid ${C.border}`,
        overflowX: "auto",
        fontSize: 14,
        marginBottom: 12,
        ...mono,
      }}
    >
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote
      style={{
        margin: "0 0 12px 0",
        padding: "8px 14px",
        borderLeft: `3px solid ${C.accent2}`,
        background: C.inputBg,
        color: C.textDim,
        fontStyle: "italic",
      }}
    >
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div style={{ overflowX: "auto", marginBottom: 16 }}>
      <table
        style={{
          borderCollapse: "collapse",
          width: "100%",
          fontSize: 14,
          ...mono,
        }}
      >
        {children}
      </table>
    </div>
  ),
  th: ({ children }) => (
    <th
      style={{
        border: `1px solid ${C.border}`,
        padding: "6px 10px",
        background: C.inputBg,
        color: C.textDim,
        textAlign: "left",
        fontWeight: 510,
        ...sans,
        fontSize: 13,
        letterSpacing: "normal",
      }}
    >
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td
      style={{
        border: `1px solid ${C.border}`,
        padding: "6px 10px",
        verticalAlign: "top",
      }}
    >
      {children}
    </td>
  ),
  ul: ({ children }) => <ul style={{ paddingLeft: 24, marginBottom: 8 }}>{children}</ul>,
  ol: ({ children }) => <ol style={{ paddingLeft: 24, marginBottom: 8 }}>{children}</ol>,
  li: ({ children }) => <li style={{ marginBottom: 4 }}>{children}</li>,
  hr: () => (
    <hr
      style={{
        border: "none",
        borderTop: `1px solid ${C.border}`,
        margin: "20px 0",
      }}
    />
  ),
  strong: ({ children }) => <strong style={{ color: C.text, fontWeight: 510 }}>{children}</strong>,
  em: ({ children }) => <em style={{ color: C.accent3 }}>{children}</em>,
};
