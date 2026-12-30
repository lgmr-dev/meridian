import { useEffect, useRef, useState } from "react";
import { C, mono, sans } from "../../theme.js";
import { T } from "../../i18n";
import { useConfigSync } from "../../hooks/useConfigSync.jsx";

export default function RemoteChangesBanner({
  hasUnsavedChanges = false,
  onReload = () => window.location.reload(),
}) {
  const {
    hasRemoteChanges,
    dismissRemoteChanges,
    pendingConflictKeys,
    pendingOutboxCorrupt,
    keepPendingChanges,
    useSavedConfigs,
  } = useConfigSync();
  const [confirmReload, setConfirmReload] = useState(false);
  const allowReloadRef = useRef(false);
  const reloadButtonRef = useRef(null);
  const cancelButtonRef = useRef(null);

  useEffect(() => {
    if (!hasUnsavedChanges) return undefined;
    const preventUnsavedUnload = (event) => {
      if (allowReloadRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnsavedUnload);
    return () => window.removeEventListener("beforeunload", preventUnsavedUnload);
  }, [hasUnsavedChanges]);

  useEffect(() => {
    if (!hasRemoteChanges || !hasUnsavedChanges || pendingConflictKeys.length > 0) {
      setConfirmReload(false);
    }
  }, [hasRemoteChanges, hasUnsavedChanges, pendingConflictKeys.length]);

  useEffect(() => {
    if (confirmReload) cancelButtonRef.current?.focus();
  }, [confirmReload]);

  const cancelReload = () => {
    setConfirmReload(false);
    window.setTimeout(() => reloadButtonRef.current?.focus(), 0);
  };

  const reload = () => {
    allowReloadRef.current = true;
    try {
      onReload();
    } finally {
      window.setTimeout(() => {
        allowReloadRef.current = false;
      }, 0);
    }
  };

  if (pendingConflictKeys.length > 0) {
    return (
      <div
        role="alert"
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 1001,
          background: C.panel,
          borderBottom: `1px solid ${C.danger}`,
          color: C.text,
          boxShadow: "0 8px 24px rgba(0,0,0,0.28)",
          padding: "10px 16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          ...sans,
        }}
      >
        <span style={{ fontSize: 13, color: C.text, fontWeight: 560 }}>
          {(pendingOutboxCorrupt
            ? T.configSync.corruptQueueMessage
            : T.configSync.conflictMessage
          ).replace("{count}", pendingConflictKeys.length)}
        </span>
        <button
          type="button"
          onClick={keepPendingChanges}
          title={T.configSync.keepLocalHelp}
          style={{
            border: "none",
            borderRadius: 6,
            background: C.accent,
            color: C.bg,
            cursor: "pointer",
            fontSize: 12,
            fontWeight: 650,
            padding: "7px 12px",
            ...mono,
          }}
        >
          {T.configSync.keepLocal}
        </button>
        <button
          type="button"
          onClick={useSavedConfigs}
          title={T.configSync.useSavedHelp}
          style={{
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            background: "transparent",
            color: C.textDim,
            cursor: "pointer",
            fontSize: 12,
            fontWeight: 560,
            padding: "6px 11px",
            ...mono,
          }}
        >
          {T.configSync.useSaved}
        </button>
      </div>
    );
  }

  if (!hasRemoteChanges) return null;

  return (
    <div
      role={confirmReload ? "alert" : "status"}
      onKeyDown={(event) => {
        if (confirmReload && event.key === "Escape") cancelReload();
      }}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 1000,
        background: C.panel,
        borderBottom: `1px solid ${C.border}`,
        color: C.text,
        boxShadow: "0 8px 24px rgba(0,0,0,0.28)",
        padding: "10px 16px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 12,
        ...sans,
      }}
    >
      {confirmReload ? (
        <>
          <span style={{ fontSize: 13, color: C.text, fontWeight: 560 }}>
            {T.configSync.reloadDiscardMessage}
          </span>
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={cancelReload}
            style={{
              border: "none",
              borderRadius: 6,
              background: C.accent,
              color: C.bg,
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 650,
              padding: "7px 12px",
              ...mono,
            }}
          >
            {T.configSync.cancelReload}
          </button>
          <button
            type="button"
            onClick={reload}
            style={{
              border: `1px solid ${C.danger}`,
              borderRadius: 6,
              background: "transparent",
              color: C.danger,
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 560,
              padding: "6px 11px",
              ...mono,
            }}
          >
            {T.configSync.discardAndReload}
          </button>
        </>
      ) : (
        <>
          <span style={{ fontSize: 13, color: C.text, fontWeight: 560 }}>
            {T.configSync.remoteChangesMessage}
          </span>
          <button
            ref={reloadButtonRef}
            type="button"
            onClick={() => (hasUnsavedChanges ? setConfirmReload(true) : reload())}
            style={{
              border: "none",
              borderRadius: 6,
              background: C.accent,
              color: C.bg,
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 650,
              padding: "7px 12px",
              ...mono,
            }}
          >
            {T.configSync.reload}
          </button>
          <button
            type="button"
            onClick={dismissRemoteChanges}
            style={{
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              background: "transparent",
              color: C.textDim,
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 560,
              padding: "6px 11px",
              ...mono,
            }}
          >
            {T.configSync.dismiss}
          </button>
        </>
      )}
    </div>
  );
}
