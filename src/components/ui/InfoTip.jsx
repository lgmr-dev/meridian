import { useState, useRef, useEffect, useId, useLayoutEffect } from "react";
import { C, sans } from "../../theme";
import { T } from "../../i18n";

function tooltipMaxWidth() {
  return Math.max(0, Math.min(380, window.innerWidth - 16));
}

export default function InfoTip({ text, label, buttonClassName }) {
  const [show, setShow] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, maxWidth: tooltipMaxWidth() });
  const [measured, setMeasured] = useState(false);
  const iconRef = useRef(null);
  const tipRef = useRef(null);
  const closeTimerRef = useRef(null);
  const tooltipId = useId();
  const accessibleLabel =
    typeof label === "string" ? `${T.common.information}: ${label}` : T.common.information;

  useEffect(() => {
    if (!show) return;
    const handle = (e) => {
      if (iconRef.current && !iconRef.current.contains(e.target)) setShow(false);
    };
    const escape = (e) => {
      if (e.key === "Escape") setShow(false);
    };
    const otherOpened = (event) => {
      if (event.detail !== tooltipId) setShow(false);
    };
    document.addEventListener("mousedown", handle);
    document.addEventListener("keydown", escape);
    document.addEventListener("meridian:infotip-open", otherOpened);
    return () => {
      document.removeEventListener("mousedown", handle);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("meridian:infotip-open", otherOpened);
    };
  }, [show, tooltipId]);

  useEffect(() => {
    if (!show) return;
    const handle = (event) => {
      if (event.key === "Escape") setShow(false);
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [show]);

  useEffect(() => {
    if (!show) return;
    const close = (event) => {
      if (!tipRef.current?.contains(event.target)) setShow(false);
    };
    window.addEventListener("scroll", close, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", close, { capture: true });
  }, [show]);

  useEffect(() => () => clearTimeout(closeTimerRef.current), []);

  useLayoutEffect(() => {
    if (!show || !iconRef.current || !tipRef.current) {
      setMeasured(false);
      return;
    }

    const r = iconRef.current.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const spaceRight = vw - r.right - 20;
    const maxWidth = tooltipMaxWidth();
    const width = Math.min(tip.width, maxWidth);
    let left, top;

    if (spaceRight >= width) {
      left = r.right + 10;
      top = r.top;
    } else {
      left = r.left + r.width / 2 - width / 2;
      top = r.bottom + 8;
    }

    left = Math.max(8, Math.min(left, vw - width - 8));
    top = Math.max(8, Math.min(top, vh - tip.height - 8));

    setPos({ top, left, maxWidth });
    setMeasured(true);
  }, [show]);

  const open = () => {
    document.dispatchEvent(new window.CustomEvent("meridian:infotip-open", { detail: tooltipId }));
    clearTimeout(closeTimerRef.current);
    setMeasured(false);
    setPos((current) => ({ ...current, maxWidth: tooltipMaxWidth() }));
    setShow(true);
  };

  return (
    <span
      ref={iconRef}
      onMouseEnter={() => clearTimeout(closeTimerRef.current)}
      onMouseLeave={() => {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = setTimeout(() => setShow(false), 150);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setShow(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !show) return;
        event.preventDefault();
        event.stopPropagation();
        setShow(false);
      }}
      style={{ position: "relative", display: "inline-flex", marginLeft: 6, flexShrink: 0 }}
    >
      <button
        type="button"
        className={buttonClassName}
        aria-label={accessibleLabel}
        aria-expanded={show}
        aria-describedby={show ? tooltipId : undefined}
        onClick={() => {
          if (show) setShow(false);
          else open();
        }}
        onMouseEnter={open}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 24,
          height: 24,
          background: "transparent",
          border: "none",
          padding: 0,
          cursor: "help",
          userSelect: "none",
        }}
      >
        <span
          aria-hidden="true"
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 15,
            height: 15,
            borderRadius: "50%",
            fontSize: 12,
            fontWeight: 590,
            background: C.border,
            color: C.textDim,
            lineHeight: 1,
          }}
        >
          i
        </span>
      </button>
      {show && (
        <div
          id={tooltipId}
          role="tooltip"
          ref={tipRef}
          style={{
            position: "fixed",
            top: pos.top,
            left: pos.left,
            width: "max-content",
            maxWidth: pos.maxWidth,
            boxSizing: "border-box",
            overflowWrap: "break-word",
            maxHeight: "calc(100vh - 16px)",
            overflowY: "auto",
            padding: "10px 14px",
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            fontSize: 14,
            color: C.text,
            lineHeight: 1.55,
            zIndex: 1000,
            boxShadow:
              "rgba(0,0,0,0.08) 0px 0px 1px, rgba(0,0,0,0.07) 0px 1px 1px, rgba(0,0,0,0.04) 0px 3px 2px, rgba(0,0,0,0.4) 0px 2px 4px",
            whiteSpace: "pre-line",
            opacity: measured ? 1 : 0,
            pointerEvents: measured ? "auto" : "none",
            ...sans,
          }}
        >
          {text}
        </div>
      )}
    </span>
  );
}
