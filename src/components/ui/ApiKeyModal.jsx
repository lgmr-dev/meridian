import { useId, useState } from "react";
import ReactDOM from "react-dom";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import { API, SHARADAR_PLUGIN_ID } from "../../constants";
import useModalFocus from "./useModalFocus";

const CREDENTIALS_URL = `${API}/api/plugins/${SHARADAR_PLUGIN_ID}/credentials`;

const CREDENTIAL_ERROR_TEXT_KEYS = {
  "404:plugin_not_registered": "pluginNotInstalled",
  "401:key_rejected": "keyRejected",
  "401:credential_rejected": "keyRejected",
  "401:key_invalid_or_expired": "keyInvalidOrExpired",
  "401:no_subscription_data": "noSubscriptionData",
  "409:credential_from_environment": "credentialFromEnvironment",
};

async function credentialErrorText(res) {
  const data = await res.json().catch(() => null);
  const textKey = CREDENTIAL_ERROR_TEXT_KEYS[`${res.status}:${data?.detail}`];
  return T.apiKeyModal[textKey ?? "requestFailed"];
}

export default function ApiKeyModal({ onClose, onSaved, configured, source, pluginState }) {
  const developer = source === "developer";
  const titleId = useId();
  const dialogRef = useModalFocus({ onClose });
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const handleSave = async () => {
    if (!key.trim()) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(CREDENTIALS_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: key.trim() }),
      });
      if (!res.ok) {
        setError(await credentialErrorText(res));
        return;
      }
      setSuccess(T.apiKeyModal.saved);
      setKey("");
      if (onSaved) onSaved("saved");
    } catch {
      setError(T.apiKeyModal.requestFailed);
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(CREDENTIALS_URL, { method: "DELETE" });
      if (!res.ok) {
        setError(await credentialErrorText(res));
        return;
      }
      setSuccess(T.apiKeyModal.removed);
      if (onSaved) onSaved("removed");
    } catch {
      setError(T.apiKeyModal.requestFailed);
    } finally {
      setRemoving(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && key.trim()) handleSave();
  };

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
    width: 400,
    maxWidth: "90vw",
    ...sans,
  };

  const inputStyle = {
    width: "100%",
    padding: "8px 10px",
    background: C.inputBg,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.text,
    fontSize: 14,
    ...mono,
    outline: "none",
  };

  const btnPrimary = {
    padding: "8px 16px",
    background: C.accent,
    border: "none",
    borderRadius: 6,
    color: C.bg,
    cursor: saving ? "not-allowed" : "pointer",
    fontSize: 13,
    fontWeight: 590,
    letterSpacing: "normal",
    ...sans,
    opacity: saving || !key.trim() ? 0.5 : 1,
  };

  const btnDanger = {
    padding: "8px 16px",
    background: "none",
    border: `1px solid ${C.danger}44`,
    borderRadius: 6,
    color: C.danger,
    cursor: source === "env" || removing ? "not-allowed" : "pointer",
    fontSize: 13,
    fontWeight: 510,
    letterSpacing: "normal",
    ...sans,
    opacity: source === "env" || removing ? 0.4 : 1,
  };

  const btnCancel = {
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

  return ReactDOM.createPortal(
    <div style={overlay} onClick={onClose} onKeyDown={handleKeyDown}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={modal}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          id={titleId}
          style={{ fontSize: 14, fontWeight: 590, color: C.text, marginBottom: 16, ...sans }}
        >
          {T.apiKeyModal.title}
        </div>

        {configured && (
          <div
            style={{
              fontSize: 13,
              color: C.success,
              marginBottom: 12,
              padding: "6px 10px",
              background: C.success + "11",
              border: `1px solid ${C.success}33`,
              borderRadius: 6,
              ...sans,
            }}
          >
            {"\u2713"} {T.apiKeyModal.configuredPrefix}{" "}
            {source === "env"
              ? T.apiKeyModal.configuredViaEnv
              : source === "developer"
                ? T.apiKeyModal.configuredViaDeveloper
                : T.apiKeyModal.configuredViaSaved}
          </div>
        )}

        {!developer && (
          <div style={{ marginBottom: 12 }}>
            <div
              style={{
                fontSize: 12,
                color: C.textDim,
                marginBottom: 4,
                letterSpacing: "normal",
                fontWeight: 510,
                ...sans,
              }}
            >
              {configured ? T.apiKeyModal.updateKey : T.apiKeyModal.enterKey}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <div style={{ flex: 1, position: "relative" }}>
                <input
                  type={show ? "text" : "password"}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder={T.apiKeyModal.placeholder}
                  style={inputStyle}
                  autoFocus
                />
                <button
                  onClick={() => setShow(!show)}
                  style={{
                    position: "absolute",
                    right: 6,
                    top: "50%",
                    transform: "translateY(-50%)",
                    background: "none",
                    border: "none",
                    color: C.textDim,
                    cursor: "pointer",
                    fontSize: 12,
                    ...mono,
                    padding: "2px 4px",
                  }}
                >
                  {show ? T.apiKeyModal.hide : T.apiKeyModal.show}
                </button>
              </div>
            </div>
          </div>
        )}

        {error && (
          <div style={{ fontSize: 13, color: C.danger, marginBottom: 8, lineHeight: 1.4 }}>
            {"\u26A0"} {error}
          </div>
        )}
        {success && (
          <div style={{ fontSize: 13, color: C.success, marginBottom: 8, lineHeight: 1.4 }}>
            {"\u2713"} {success}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 16 }}>
          {!developer && (
            <button onClick={handleSave} disabled={saving || !key.trim()} style={btnPrimary}>
              {saving ? T.apiKeyModal.validating : T.apiKeyModal.saveKey}
            </button>
          )}
          {configured && source !== "env" && !developer && (
            <button
              onClick={handleRemove}
              disabled={removing || source === "env"}
              style={btnDanger}
            >
              {removing ? T.apiKeyModal.removing : T.apiKeyModal.removeKey}
            </button>
          )}
          <button onClick={onClose} style={btnCancel}>
            {T.common.close}
          </button>
          <div style={{ flex: 1 }} />
          <a
            href="https://data.nasdaq.com/sign-up"
            target="_blank"
            rel="noopener noreferrer"
            style={{ fontSize: 12, color: C.accent, textDecoration: "none", ...sans }}
          >
            {T.apiKeyModal.getKey} {"\u2197"}
          </a>
        </div>

        {source === "env" && (
          <div style={{ fontSize: 12, color: C.textDim, marginTop: 12, lineHeight: 1.5, ...sans }}>
            {T.apiKeyModal.envHint}
          </div>
        )}
        {developer && (
          <div style={{ fontSize: 12, color: C.textDim, marginTop: 12, lineHeight: 1.5, ...sans }}>
            {T.apiKeyModal.developerHint}
          </div>
        )}
        {pluginState === "unconfirmed" && (
          <div style={{ fontSize: 12, color: C.textDim, marginTop: 12, lineHeight: 1.5, ...sans }}>
            {T.apiKeyModal.unconfirmedHint}{" "}
            <code style={{ ...mono }}>meridian-backend plugin confirm {SHARADAR_PLUGIN_ID}</code>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
