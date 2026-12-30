import { useEffect, useId, useRef, useState } from "react";
import ReactDOM from "react-dom";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import InfoTip from "./InfoTip";
import { API } from "../../constants";
import { isTauri, restartMeridian } from "../../lib/backend";

export default function DataDirModal({
  onClose,
  restartRequired = false,
  changeBlockedReason = "",
  prepareDataDirectoryChange = () => true,
  cancelDataDirectoryChange = () => {},
  onRestartRequired = () => true,
}) {
  const [path, setPath] = useState("");
  const [source, setSource] = useState("default");
  const [saving, setSaving] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [loading, setLoading] = useState(true);
  const [requiresRestart, setRequiresRestart] = useState(restartRequired);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const restartButtonRef = useRef(null);
  const priorFocusRef = useRef(null);
  const titleId = useId();
  const pathLabelId = useId();

  useEffect(() => setRequiresRestart(restartRequired), [restartRequired]);

  useEffect(() => {
    priorFocusRef.current = document.activeElement;
    const appRoot = document.getElementById("root");
    const hadInert = appRoot?.hasAttribute("inert") || false;
    const priorAriaHidden = appRoot?.getAttribute("aria-hidden");
    appRoot?.setAttribute("inert", "");
    appRoot?.setAttribute("aria-hidden", "true");
    dialogRef.current?.focus();
    return () => {
      if (appRoot) {
        if (!hadInert) appRoot.removeAttribute("inert");
        if (priorAriaHidden === null) appRoot.removeAttribute("aria-hidden");
        else appRoot.setAttribute("aria-hidden", priorAriaHidden);
      }
      priorFocusRef.current?.focus?.();
    };
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API}/api/config/data-dir`);
        if (res.ok) {
          const data = await res.json();
          setPath(data.configuredPath || data.path);
          setSource(data.source);
          setRequiresRestart(Boolean(data.restartRequired));
        }
      } catch {}
      setLoading(false);
    })();
  }, []);

  useEffect(() => {
    if (loading) return;
    if (requiresRestart) {
      (restartButtonRef.current || dialogRef.current)?.focus();
    } else {
      inputRef.current?.focus();
    }
  }, [loading, requiresRestart]);

  const handleBrowse = async () => {
    setBrowsing(true);
    setError(null);
    try {
      const res = await fetch(`${API}/api/config/pick-directory`, { method: "POST" });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.detail || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (data.path) setPath(data.path);
    } catch (e) {
      setError(e.message);
    } finally {
      setBrowsing(false);
    }
  };

  const handleApply = async () => {
    if (!path.trim() || changeBlockedReason) return;
    if (!prepareDataDirectoryChange()) {
      setError(T.dataDirModal.restartMarkerFailed);
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    let requestWasRejected = false;
    try {
      const res = await fetch(`${API}/api/config/data-dir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: path.trim() }),
      });
      if (!res.ok) {
        requestWasRejected = true;
        cancelDataDirectoryChange();
        const data = await res.json();
        throw new Error(data.detail || `HTTP ${res.status}`);
      }
      const data = await res.json();
      setPath(data.configuredPath || data.path);
      setSource(data.source);
      if (data.restartRequired) {
        if (!onRestartRequired()) throw new Error(T.dataDirModal.restartMarkerFailed);
        setRequiresRestart(true);
        setSuccess(T.dataDirModal.restartRequired);
      } else {
        cancelDataDirectoryChange();
        setSuccess(T.dataDirModal.saved);
      }
    } catch (e) {
      if (!requestWasRejected) onRestartRequired();
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleRestart = async () => {
    setSaving(true);
    setError(null);
    try {
      await restartMeridian();
    } catch {
      setError(T.dataDirModal.restartFailed);
      setSaving(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Escape" && !requiresRestart && !busy) {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "Enter" && e.target === inputRef.current && path.trim()) {
      e.preventDefault();
      void handleApply();
      return;
    }
    if (e.key !== "Tab") return;
    const focusable = [...dialogRef.current.querySelectorAll("input, button")].filter(
      (element) => !element.disabled
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const isEnv = source === "env";
  const busy = saving || browsing;
  const applyBlocked = busy || isEnv || !path.trim() || Boolean(changeBlockedReason);
  const canClose = !requiresRestart && !busy;

  const overlay = {
    position: "fixed",
    inset: 0,
    background: "rgba(0,0,0,0.85)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 9999,
  };

  const modal = {
    background: C.panel,
    border: `1px solid ${C.border}`,
    borderRadius: 8,
    padding: 24,
    width: 480,
    maxWidth: "90vw",
    ...sans,
  };

  const inputStyle = {
    flex: "1 1 160px",
    minWidth: 0,
    padding: "8px 10px",
    background: isEnv ? C.bg : C.inputBg,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: isEnv ? C.textDim : C.text,
    fontSize: 14,
    ...mono,
    outline: "none",
  };

  const btnBrowse = {
    padding: "8px 12px",
    background: C.accent + "22",
    border: `1px solid ${C.accent}44`,
    borderRadius: 6,
    color: C.accent,
    cursor: isEnv || browsing || requiresRestart ? "not-allowed" : "pointer",
    fontSize: 13,
    fontWeight: 510,
    letterSpacing: "normal",
    ...sans,
    opacity: isEnv || browsing || requiresRestart ? 0.5 : 1,
    whiteSpace: "nowrap",
  };

  const btnPrimary = {
    padding: "8px 16px",
    background: C.accent,
    border: "none",
    borderRadius: 6,
    color: C.bg,
    cursor: applyBlocked ? "not-allowed" : "pointer",
    fontSize: 13,
    fontWeight: 590,
    letterSpacing: "normal",
    ...sans,
    opacity: applyBlocked ? 0.5 : 1,
  };

  const btnSecondary = {
    padding: "8px 16px",
    background: "none",
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.textDim,
    cursor: "pointer",
    fontSize: 13,
    fontWeight: 510,
    ...sans,
  };

  const sourceLabel =
    source === "env"
      ? T.dataDirModal.sourceEnv
      : source === "rc"
        ? T.dataDirModal.sourceRc
        : T.dataDirModal.sourceDefault;

  return ReactDOM.createPortal(
    <div style={overlay} onClick={canClose ? onClose : undefined} onKeyDown={handleKeyDown}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        tabIndex={-1}
        style={modal}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          id={titleId}
          style={{ fontSize: 14, fontWeight: 590, color: C.text, marginBottom: 16, ...sans }}
        >
          {T.dataDirModal.title}
        </div>

        <div
          style={{
            fontSize: 13,
            color: C.textDim,
            marginBottom: 12,
            padding: "6px 10px",
            background: C.accent + "11",
            border: `1px solid ${C.accent}33`,
            borderRadius: 6,
            ...sans,
          }}
        >
          {T.dataDirModal.source}: {sourceLabel}
        </div>

        {loading ? (
          <div style={{ fontSize: 13, color: C.textDim, marginBottom: 12, ...sans }}>
            {T.dataDirModal.loading}
          </div>
        ) : (
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 4 }}>
              <label
                id={pathLabelId}
                htmlFor={`${pathLabelId}-input`}
                style={{
                  fontSize: 12,
                  color: C.textDim,
                  letterSpacing: "normal",
                  fontWeight: 510,
                  ...sans,
                }}
              >
                {T.dataDirModal.pathLabel}
              </label>
              <InfoTip text={T.dataDirModal.pathInfo} label={T.dataDirModal.pathLabel} />
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <input
                ref={inputRef}
                autoFocus={!requiresRestart}
                id={`${pathLabelId}-input`}
                aria-labelledby={pathLabelId}
                type="text"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder={T.dataDirModal.placeholder}
                style={inputStyle}
                readOnly={isEnv || requiresRestart}
              />
              <button
                onClick={handleBrowse}
                disabled={isEnv || browsing || requiresRestart}
                style={btnBrowse}
              >
                {browsing ? T.dataDirModal.browsing : T.dataDirModal.browse}
              </button>
            </div>
          </div>
        )}

        {(error || changeBlockedReason) && (
          <div
            role="alert"
            style={{ fontSize: 13, color: C.danger, marginBottom: 8, lineHeight: 1.4 }}
          >
            {"\u26A0"} {error || changeBlockedReason}
          </div>
        )}
        {success && (
          <div
            role="status"
            aria-live="polite"
            style={{ fontSize: 13, color: C.success, marginBottom: 8, lineHeight: 1.4 }}
          >
            {"\u2713"} {success}
          </div>
        )}
        {!success && restartRequired && (
          <div style={{ fontSize: 13, color: C.accent2, marginBottom: 8, lineHeight: 1.4 }}>
            {"\u26A0"} {T.dataDirModal.restartRequired}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 16 }}>
          {requiresRestart ? (
            isTauri() ? (
              <button
                ref={restartButtonRef}
                onClick={() => void handleRestart()}
                disabled={saving}
                style={{ ...btnPrimary, cursor: "pointer", opacity: 1 }}
              >
                {T.dataDirModal.restartNow}
              </button>
            ) : null
          ) : (
            <>
              <button onClick={handleApply} disabled={applyBlocked} style={btnPrimary}>
                {saving ? T.dataDirModal.applying : T.dataDirModal.apply}
              </button>
              <button onClick={onClose} disabled={busy} style={btnSecondary}>
                {T.common.close}
              </button>
            </>
          )}
        </div>

        {isEnv && (
          <div style={{ fontSize: 12, color: C.textDim, marginTop: 12, lineHeight: 1.5, ...sans }}>
            {T.dataDirModal.envHint}
          </div>
        )}

        <div style={{ fontSize: 12, color: C.textDim, marginTop: 12, lineHeight: 1.5, ...sans }}>
          {requiresRestart
            ? isTauri()
              ? T.dataDirModal.restartDescription
              : T.dataDirModal.restartBrowserDescription
            : T.dataDirModal.description}
        </div>
      </div>
    </div>,
    document.body
  );
}
