import { useRef, useCallback, useEffect, useId, useLayoutEffect, useState } from "react";
import { C } from "../../theme";
import usePersistedState from "../../hooks/usePersistedState";
import { useConfigSync } from "../../hooks/useConfigSync";
import { T } from "../../i18n";

export default function ResizableSidebar({
  defaultWidth = 320,
  minWidth = 240,
  maxWidth = 500,
  persistKey = "meridian:sidebarWidth",
  className,
  responsive = false,
  ariaLabel,
  expandLabel,
  collapseLabel,
  resizeLabel: resizeLabelProp,
  children,
}) {
  const { syncReady } = useConfigSync();
  const [persistedWidth, setWidth] = usePersistedState(persistKey, defaultWidth, {
    mergeDefaultsOnHydrate: false,
  });
  const width = Math.min(
    maxWidth,
    Math.max(minWidth, Number.isFinite(persistedWidth) ? persistedWidth : defaultWidth)
  );
  const [collapsed, setCollapsed] = usePersistedState(persistKey + ":collapsed", false);
  const [isNarrow, setIsNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 767px)").matches
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const sidebarId = useId();
  const dragging = useRef(false);
  const startX = useRef(0);
  const startW = useRef(0);
  const boundedDefault = Math.min(maxWidth, Math.max(minWidth, defaultWidth));
  const numericWidth = Number(width);
  const effectiveWidth = Number.isFinite(numericWidth)
    ? Math.min(maxWidth, Math.max(minWidth, numericWidth))
    : boundedDefault;
  const isCollapsed = collapsed === true;
  const mobileOpenerRef = useRef(null);
  const mobileDialogRef = useRef(null);
  const mobileCloseRef = useRef(null);
  const priorBodyStylesRef = useRef(null);
  const desktopControlSize = responsive ? 44 : 24;
  const controlTop = 6;
  const regionLabel = ariaLabel || T.common.sidebar.settingsRegion;
  const mobileOpenLabel = expandLabel || T.common.sidebar.openSettings;
  const mobileCloseLabel = collapseLabel || T.common.sidebar.closeSettings;
  const desktopExpandLabel = expandLabel || T.common.sidebar.expand;
  const desktopCollapseLabel = collapseLabel || T.common.sidebar.collapse;
  const resizeLabel = resizeLabelProp || T.common.sidebar.resize;

  const restoreBodyInteractionStyles = useCallback(() => {
    if (!priorBodyStylesRef.current) return;
    document.body.style.cursor = priorBodyStylesRef.current.cursor;
    document.body.style.userSelect = priorBodyStylesRef.current.userSelect;
    priorBodyStylesRef.current = null;
    dragging.current = false;
  }, []);

  const closeMobileDrawer = useCallback(() => setMobileOpen(false), []);
  useEffect(() => {
    if (!syncReady) setMobileOpen(false);
  }, [syncReady]);

  useEffect(() => {
    if (!Object.is(persistedWidth, width)) setWidth(width);
  }, [persistedWidth, setWidth, width]);

  const onMouseDown = useCallback(
    (event) => {
      event.preventDefault();
      dragging.current = true;
      startX.current = event.clientX;
      startW.current = effectiveWidth;
      if (!priorBodyStylesRef.current) {
        priorBodyStylesRef.current = {
          cursor: document.body.style.cursor,
          userSelect: document.body.style.userSelect,
        };
      }
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    },
    [effectiveWidth]
  );

  useEffect(() => {
    const onMouseMove = (event) => {
      if (!dragging.current) return;
      const delta = event.clientX - startX.current;
      const next = Math.min(maxWidth, Math.max(minWidth, startW.current + delta));
      setWidth(next);
    };
    const onMouseUp = () => restoreBodyInteractionStyles();
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("blur", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("blur", onMouseUp);
      restoreBodyInteractionStyles();
    };
  }, [minWidth, maxWidth, restoreBodyInteractionStyles, setWidth]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia("(max-width: 767px)");
    const onChange = (event) => {
      setIsNarrow(event.matches);
      if (!event.matches) setMobileOpen(false);
    };
    setIsNarrow(media.matches);
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, []);

  useLayoutEffect(() => {
    if (!syncReady || !isNarrow || !mobileOpen || !mobileDialogRef.current) return undefined;
    const dialog = mobileDialogRef.current;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    mobileCloseRef.current?.focus();

    return () => {
      if (typeof dialog.close === "function" && dialog.open) dialog.close();
      else dialog.removeAttribute("open");
      if (mobileOpenerRef.current?.isConnected) mobileOpenerRef.current.focus();
    };
  }, [syncReady, isNarrow, mobileOpen]);

  const onMobileDialogKeyDown = useCallback(
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMobileDrawer();
        return;
      }
      if (event.key !== "Tab" || !mobileDialogRef.current) return;

      const focusable = Array.from(
        mobileDialogRef.current.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.getAttribute("aria-hidden") !== "true");
      if (focusable.length === 0) {
        event.preventDefault();
        mobileDialogRef.current.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [closeMobileDrawer]
  );

  const onDoubleClick = useCallback(() => {
    setWidth(boundedDefault);
  }, [boundedDefault, setWidth]);

  const onResizeKeyDown = useCallback(
    (event) => {
      const step = responsive ? (event.shiftKey ? 40 : 10) : 8;
      let next;
      if (event.key === "ArrowLeft") next = effectiveWidth - step;
      if (event.key === "ArrowRight") next = effectiveWidth + step;
      if (event.key === "Home") next = minWidth;
      if (event.key === "End") next = maxWidth;
      if (next === undefined) return;
      event.preventDefault();
      setWidth(Math.min(maxWidth, Math.max(minWidth, next)));
    },
    [effectiveWidth, maxWidth, minWidth, responsive, setWidth]
  );

  const mobileButtonStyle = {
    width: 44,
    minWidth: 44,
    height: 44,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    background: C.panel,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.textDim,
    cursor: "pointer",
    fontSize: 20,
    lineHeight: 1,
  };

  if (isNarrow && !className) {
    return (
      <>
        <button
          ref={mobileOpenerRef}
          type="button"
          aria-controls={sidebarId}
          aria-label={mobileOpenLabel}
          aria-expanded={mobileOpen}
          onClick={(event) => {
            mobileOpenerRef.current = event.currentTarget;
            setMobileOpen(true);
          }}
          style={{ ...mobileButtonStyle, margin: "8px 0 0 8px", flexShrink: 0 }}
        >
          {"\u2630"}
        </button>
        {mobileOpen && (
          <dialog
            ref={mobileDialogRef}
            aria-label={regionLabel}
            aria-modal="true"
            onCancel={(event) => {
              event.preventDefault();
              closeMobileDrawer();
            }}
            onClick={(event) => {
              if (event.target === event.currentTarget) closeMobileDrawer();
            }}
            onKeyDown={onMobileDialogKeyDown}
            style={{
              position: "fixed",
              inset: 0,
              width: "100vw",
              maxWidth: "none",
              height: "100vh",
              maxHeight: "none",
              margin: 0,
              padding: 0,
              border: "none",
              background: "rgba(0,0,0,0.55)",
              color: "inherit",
            }}
          >
            <aside
              id={sidebarId}
              aria-label={regionLabel}
              style={{
                position: "fixed",
                inset: "0 auto 0 0",
                zIndex: 40,
                width: "min(88vw, 360px)",
                maxWidth: "calc(100vw - 48px)",
                background: C.panel,
                borderRight: `1px solid ${C.border}`,
                overflow: "auto",
                overscrollBehavior: "contain",
                paddingTop: controlTop + mobileButtonStyle.height,
              }}
            >
              <button
                ref={mobileCloseRef}
                type="button"
                aria-label={mobileCloseLabel}
                onClick={closeMobileDrawer}
                style={{
                  ...mobileButtonStyle,
                  position: "absolute",
                  top: controlTop,
                  right: 8,
                  zIndex: 2,
                }}
              >
                {"\u00d7"}
              </button>
              {children}
            </aside>
          </dialog>
        )}
      </>
    );
  }

  if (isCollapsed && !className) {
    return (
      <button
        type="button"
        aria-label={desktopExpandLabel}
        aria-expanded={false}
        style={{
          width: desktopControlSize,
          minWidth: desktopControlSize,
          height: desktopControlSize,
          background: C.panel,
          borderRight: `1px solid ${C.border}`,
          borderTop: 0,
          borderBottom: 0,
          borderLeft: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          flexShrink: 0,
          padding: 0,
        }}
        onClick={() => setCollapsed(false)}
        title={desktopExpandLabel}
      >
        <span style={{ fontSize: 16, color: C.textDim, lineHeight: 1 }}>{"\u203A"}</span>
      </button>
    );
  }

  return (
    <div
      className={className}
      data-collapsed={isCollapsed ? "true" : "false"}
      style={{
        width: isCollapsed ? 24 : effectiveWidth,
        minWidth: isCollapsed ? 24 : minWidth,
        flexShrink: 0,
        position: "relative",
        display: "flex",
        background: C.panel,
        borderRight: isCollapsed ? `1px solid ${C.border}` : undefined,
      }}
    >
      {isCollapsed && (
        <button
          type="button"
          className="resizable-sidebar-expand"
          onClick={() => setCollapsed(false)}
          title={desktopExpandLabel}
          aria-label={desktopExpandLabel}
          aria-expanded={false}
          style={{
            width: "100%",
            border: 0,
            padding: 0,
            background: "transparent",
            color: C.textDim,
            cursor: "pointer",
            fontSize: 16,
            lineHeight: 1,
          }}
        >
          {"\u203A"}
        </button>
      )}
      <aside
        className="resizable-sidebar-content"
        id={sidebarId}
        aria-label={regionLabel}
        style={{
          flex: 1,
          display: isCollapsed ? "none" : "block",
          overflow: "auto",
          overscrollBehavior: "contain",
          paddingTop: controlTop + desktopControlSize,
          background: C.panel,
          borderRight: isCollapsed ? undefined : `1px solid ${C.border}`,
        }}
      >
        <button
          type="button"
          className="resizable-sidebar-collapse"
          onClick={() => setCollapsed(true)}
          title={desktopCollapseLabel}
          aria-label={desktopCollapseLabel}
          aria-expanded={true}
          style={{
            position: "absolute",
            top: controlTop,
            right: responsive ? 4 : 10,
            cursor: "pointer",
            zIndex: 5,
            fontSize: 14,
            color: C.muted,
            lineHeight: 1,
            padding: 0,
            width: desktopControlSize,
            height: desktopControlSize,
            borderRadius: 6,
            border: 0,
            background: "transparent",
            outlineOffset: -2,
          }}
        >
          {"\u2039"}
        </button>
        {children}
      </aside>
      {!isCollapsed && (
        <div
          className="resizable-sidebar-drag-handle"
          role="separator"
          aria-label={resizeLabel}
          aria-orientation="vertical"
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={Math.round(effectiveWidth)}
          tabIndex={0}
          onMouseDown={onMouseDown}
          onDoubleClick={onDoubleClick}
          onKeyDown={onResizeKeyDown}
          style={{
            position: "absolute",
            right: -2,
            top: 0,
            bottom: 0,
            width: 5,
            cursor: "col-resize",
            zIndex: 10,
          }}
        />
      )}
    </div>
  );
}
