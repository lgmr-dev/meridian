import { useState, useRef, useEffect, useId, useLayoutEffect } from "react";
import { C, sans } from "../../theme";
import { T } from "../../i18n";
import { F_SCORE_CRITERIA } from "../../constants";

export default function FScoreTooltip({ type, breakdown, children }) {
  const [show, setShow] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 280 });
  const [measured, setMeasured] = useState(false);
  const anchorRef = useRef(null);
  const tipRef = useRef(null);
  const tipId = useId();

  useEffect(() => {
    if (!show) return;
    const close = () => setShow(false);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", close, { capture: true });
  }, [show]);

  useLayoutEffect(() => {
    if (!show || !anchorRef.current || !tipRef.current) {
      setMeasured(false);
      return;
    }
    const r = anchorRef.current.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const width = 280;
    let left = r.left + r.width / 2 - width / 2;
    let top = r.bottom + 6;

    if (top + tip.height > vh - 8) {
      top = r.top - tip.height - 6;
    }

    left = Math.max(8, Math.min(left, vw - width - 8));
    top = Math.max(8, Math.min(top, vh - tip.height - 8));

    setPos({ top, left, width });
    setMeasured(true);
  }, [show]);

  if (!breakdown || !type) return children;

  const criteriaKey =
    type === "financial"
      ? "financial"
      : type === "reit" || type === "fii"
        ? "reit"
        : "nonfinancial";
  const criteria = F_SCORE_CRITERIA[criteriaKey];
  if (!criteria) return children;

  const groups = [];
  let lastGroup = null;
  for (const c of criteria) {
    if (c.group !== lastGroup) {
      groups.push({
        name: T.stockSelection.fScoreCriteria.groups[c.group] ?? c.group,
        items: [],
      });
      lastGroup = c.group;
    }
    groups[groups.length - 1].items.push(c);
  }

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        aria-describedby={show ? tipId : undefined}
        onMouseEnter={() => {
          setMeasured(false);
          setShow(true);
        }}
        onMouseLeave={() => {
          if (document.activeElement !== anchorRef.current) setShow(false);
        }}
        onFocus={() => {
          setMeasured(false);
          setShow(true);
        }}
        onBlur={() => setShow(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setShow(false);
        }}
        style={{
          display: "inline-flex",
          alignItems: "center",
          minHeight: 24,
          padding: 0,
          border: 0,
          background: "none",
          color: "inherit",
          font: "inherit",
          lineHeight: "inherit",
          cursor: "help",
        }}
      >
        {children}
      </button>
      {show && (
        <div
          id={tipId}
          role="tooltip"
          ref={tipRef}
          style={{
            position: "fixed",
            top: pos.top,
            left: pos.left,
            width: pos.width,
            maxHeight: "calc(100vh - 16px)",
            overflowY: "auto",
            padding: "10px 12px",
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            fontSize: 13,
            color: C.text,
            lineHeight: 1.5,
            zIndex: 1000,
            boxShadow:
              "rgba(0,0,0,0.08) 0px 0px 1px, rgba(0,0,0,0.07) 0px 1px 1px, rgba(0,0,0,0.04) 0px 3px 2px, rgba(0,0,0,0.4) 0px 2px 4px",
            opacity: measured ? 1 : 0,
            pointerEvents: "none",
            ...sans,
          }}
        >
          {groups.map((g) => (
            <div key={g.name} style={{ marginBottom: 8 }}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 590,
                  letterSpacing: "normal",
                  color: C.textDim,
                  marginBottom: 2,
                }}
              >
                {g.name}
              </div>
              {g.items.map((item) => {
                const val = breakdown[item.key];
                const pass = val === 1;
                return (
                  <div
                    key={item.key}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "1px 0",
                    }}
                  >
                    <span
                      style={{
                        color: pass ? C.success : C.danger,
                        fontSize: 14,
                        width: 14,
                        textAlign: "center",
                      }}
                    >
                      {pass ? "\u2713" : "\u2717"}
                    </span>
                    <span style={{ color: pass ? C.text : C.textDim }}>
                      {T.stockSelection.fScoreCriteria.labels[item.key] ?? item.label}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
