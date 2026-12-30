import { useEffect, useRef, useState } from "react";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import Pill from "./Pill";

const ACTION_BUTTON_GEOMETRY = {
  boxSizing: "border-box",
  minHeight: 34,
  lineHeight: "16px",
  whiteSpace: "nowrap",
};

const SECONDARY_ACTION_WIDTH = 80;
const BANNER_GAP = 16;

function useScrollPaddingBelowBanner(bannerRef) {
  useEffect(() => {
    const banner = bannerRef.current;
    let scroller = banner.parentElement;
    while (scroller && !/(auto|scroll)/.test(globalThis.getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    if (!scroller) return undefined;
    const observer = new globalThis.ResizeObserver(() => {
      scroller.style.scrollPaddingTop = `${banner.offsetHeight + BANNER_GAP}px`;
    });
    observer.observe(banner);
    return () => {
      observer.disconnect();
      scroller.style.scrollPaddingTop = "";
    };
  }, [bannerRef]);
}

function StaleIndicator({ text }) {
  const [overlay, setOverlay] = useState(null);
  const show = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const width = Math.min(360, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setOverlay({ top: r.bottom + 6, left, width });
  };
  const hide = () => setOverlay(null);
  return (
    <span
      role="status"
      aria-label={text}
      tabIndex={0}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        minWidth: 24,
        minHeight: 24,
        color: C.accent2,
        fontSize: 20,
        lineHeight: 1,
        cursor: "default",
        ...sans,
      }}
    >
      {"⚠"}
      {overlay && (
        <span
          role="tooltip"
          style={{
            position: "fixed",
            top: overlay.top,
            left: overlay.left,
            maxWidth: overlay.width,
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            padding: "8px 10px",
            fontSize: 12,
            lineHeight: 1.5,
            color: C.text,
            zIndex: 1000,
            whiteSpace: "normal",
            ...sans,
          }}
        >
          {text}
        </span>
      )}
    </span>
  );
}

export default function TabActionBanner({
  runLabel,
  onRun,
  runDisabled = false,
  runDisabledReason,
  announceRunDisabledReason = false,
  loading = false,
  loadingLabel,
  primaryWidth,
  onCancel,

  hasCached = false,
  onPurge,
  purgeLabel,

  secondaryActions,

  error,
  status,
  warning,
  staleWarning,

  metaPills,

  viewMode,
  onViewModeChange,
  viewLabel,
  viewOptions,

  rightSlot,
  children,
  footer,
}) {
  const primaryLabel = loading ? loadingLabel || `\u22EF ${T.common.running}` : runLabel;
  const errorMessage = typeof error === "string" ? error : error?.message;
  const technicalDetail = typeof error === "object" ? error?.technicalDetail : null;
  const diagnosticId = typeof error === "object" ? error?.diagnosticId : null;

  const disabled = loading || runDisabled;
  const bannerRef = useRef(null);
  useScrollPaddingBelowBanner(bannerRef);

  return (
    <div
      ref={bannerRef}
      data-testid="tab-action-banner"
      style={{
        position: "sticky",
        top: 0,
        zIndex: 10,
        background: C.bg,
        padding: "14px 0 12px",
        display: "flex",
        alignItems: "center",
        gap: 12,
        flexWrap: "wrap",
        borderBottom: `1px solid ${C.border}`,
        marginBottom: BANNER_GAP,
      }}
    >
      <button
        type="button"
        onClick={onRun}
        disabled={disabled}
        aria-busy={loading || undefined}
        aria-live={loading ? "polite" : undefined}
        title={runDisabled ? runDisabledReason : undefined}
        style={{
          ...ACTION_BUTTON_GEOMETRY,
          width: primaryWidth,
          padding: primaryWidth ? "8px 12px" : "8px 24px",
          background: runDisabled && !loading ? C.muted : C.accent,
          border: "none",
          borderRadius: 6,
          color: runDisabled && !loading ? C.textDim : C.bg,
          cursor: loading ? "progress" : disabled ? "not-allowed" : "pointer",
          fontSize: 14,
          fontWeight: 590,
          letterSpacing: "-0.13px",
          ...mono,
        }}
      >
        {primaryLabel}
      </button>

      {loading && onCancel ? (
        <button
          type="button"
          onClick={onCancel}
          style={{
            ...ACTION_BUTTON_GEOMETRY,
            width: SECONDARY_ACTION_WIDTH,
            padding: "8px 0",
            background: "transparent",
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            color: C.text,
            cursor: "pointer",
            fontSize: 13,
            fontWeight: 510,
            ...sans,
          }}
        >
          {T.common.cancel}
        </button>
      ) : null}

      {!loading && hasCached && onPurge && (
        <button
          onClick={onPurge}
          disabled={loading}
          title={purgeLabel || T.common.purgeTooltip}
          style={{
            ...ACTION_BUTTON_GEOMETRY,
            width: SECONDARY_ACTION_WIDTH,
            padding: "8px 0",
            background: "transparent",
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            color: C.textDim,
            cursor: loading ? "not-allowed" : "pointer",
            fontSize: 13,
            fontWeight: 510,
            letterSpacing: "normal",
            ...sans,
            opacity: loading ? 0.5 : 1,
          }}
        >
          {purgeLabel || T.common.purge}
        </button>
      )}

      {secondaryActions?.map((a) => (
        <button
          key={a.label}
          onClick={a.onClick}
          disabled={loading || a.disabled}
          title={a.title}
          style={{
            ...ACTION_BUTTON_GEOMETRY,
            padding: "8px 16px",
            background: "transparent",
            border: `1px solid ${a.color || C.border}`,
            borderRadius: 6,
            color: a.color || C.text,
            cursor: loading || a.disabled ? "not-allowed" : "pointer",
            fontSize: 13,
            fontWeight: 510,
            letterSpacing: "normal",
            ...sans,
            opacity: loading || a.disabled ? 0.5 : 1,
          }}
        >
          {a.label}
        </button>
      ))}

      {staleWarning && <StaleIndicator text={staleWarning} />}
      {runDisabled && runDisabledReason && (
        <span
          role={announceRunDisabledReason ? "alert" : undefined}
          style={{ fontSize: 13, color: C.danger }}
        >
          {"\u26A0"} {runDisabledReason}
        </span>
      )}
      {errorMessage && (
        <div role="alert" style={{ fontSize: 13, color: C.danger, minWidth: 0, maxWidth: "100%" }}>
          <div>
            {"\u26A0"} {errorMessage}
          </div>
          {technicalDetail && (
            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: "pointer", color: C.textDim }}>
                {T.common.technicalDetails || "Technical details"}
                {diagnosticId ? ` (${diagnosticId})` : ""}
              </summary>
              <pre
                style={{
                  margin: "6px 0 0",
                  maxWidth: "min(760px, calc(100vw - 48px))",
                  maxHeight: 240,
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  padding: 10,
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  background: C.panel,
                  color: C.textDim,
                  fontSize: 11,
                  ...mono,
                }}
              >
                {technicalDetail}
              </pre>
            </details>
          )}
        </div>
      )}
      {status && (
        <span role="status" style={{ fontSize: 13, color: C.accent3 }}>
          {status}
        </span>
      )}
      {warning && (
        <span role="status" style={{ fontSize: 13, color: C.accent2 }}>
          {"\u26A0"} {warning}
        </span>
      )}

      {children}

      <div
        style={{
          display: "flex",
          gap: 8,
          marginLeft: "auto",
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        {metaPills?.map((p, i) => (
          <Pill key={i} color={p.color || C.textDim} label={p.label} title={p.title} />
        ))}
        {viewOptions && viewOptions.length >= 2 && (
          <ViewToggle
            value={viewMode}
            onChange={onViewModeChange}
            label={viewLabel}
            options={viewOptions}
          />
        )}
        {rightSlot}
      </div>
      {footer && <div style={{ flexBasis: "100%", minWidth: 0 }}>{footer}</div>}
    </div>
  );
}

function ViewToggle({ value, onChange, label, options }) {
  const tabRefs = useRef([]);
  const lastIdx = options.length - 1;
  const baseCell = {
    ...sans,
    fontSize: 13,
    fontWeight: 510,
    letterSpacing: "normal",
    padding: "2px 10px",
    minHeight: 24,
    cursor: "pointer",
    userSelect: "none",
    whiteSpace: "nowrap",
  };
  const activate = (opt, active) => !active && onChange && onChange(opt.key);
  const moveTo = (index) => {
    const next = options[index];
    tabRefs.current[index]?.focus();
    if (next.key !== value) onChange?.(next.key);
  };
  return (
    <span
      role="tablist"
      aria-label={label}
      style={{
        display: "inline-flex",
        borderRadius: 9999,
        border: `1px solid ${C.textDim}44`,
        background: C.textDim + "11",
        overflow: "hidden",
      }}
    >
      {options.map((opt, i) => {
        const active = value === opt.key;
        const leftRadius = i === 0 ? 20 : 0;
        const rightRadius = i === lastIdx ? 20 : 0;
        return (
          <button
            ref={(element) => {
              tabRefs.current[i] = element;
            }}
            key={opt.key}
            type="button"
            id={opt.tabId}
            role="tab"
            aria-selected={active}
            aria-controls={opt.panelId}
            tabIndex={active ? 0 : -1}
            onClick={() => activate(opt, active)}
            onKeyDown={(e) => {
              let nextIndex = null;
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                nextIndex = (i + 1) % options.length;
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                nextIndex = (i - 1 + options.length) % options.length;
              } else if (e.key === "Home") {
                nextIndex = 0;
              } else if (e.key === "End") {
                nextIndex = lastIdx;
              }
              if (nextIndex != null) {
                e.preventDefault();
                moveTo(nextIndex);
                return;
              }
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                activate(opt, active);
              }
            }}
            style={{
              ...baseCell,
              border: "none",
              borderRadius: `${leftRadius}px ${rightRadius}px ${rightRadius}px ${leftRadius}px`,
              background: active ? C.accent + "22" : "transparent",
              color: active ? C.accent : C.textDim,
              outlineOffset: -2,
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </span>
  );
}
