import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { C, sans } from "../../theme";

export default function InlineSelector({ value, options, onChange, renderSelected, renderOption }) {
  const [open, setOpen] = useState(false);
  const [alignStart, setAlignStart] = useState(false);
  const ref = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const closeAndFocusTrigger = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!open) return undefined;
    if (menuRef.current.getBoundingClientRect().left < 0) setAlignStart(true);
    return () => setAlignStart(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") closeAndFocusTrigger();
    };
    const onClick = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open, closeAndFocusTrigger]);

  const selected = options.find((o) => o.value === value);

  return (
    <div
      ref={ref}
      onBlur={(e) => {
        if (e.relatedTarget && !ref.current.contains(e.relatedTarget)) setOpen(false);
      }}
      style={{ position: "relative", display: "inline-flex", alignItems: "center" }}
    >
      <button
        ref={triggerRef}
        className="inline-selector-trigger"
        onClick={() => setOpen((v) => !v)}
        style={{
          padding: "3px 7px",
          background: open ? C.accent + "22" : "transparent",
          border: `1px solid ${open ? C.accent + "44" : "transparent"}`,
          borderRadius: 6,
          color: C.accent,
          cursor: "pointer",
          fontSize: 13,
          fontWeight: 510,
          letterSpacing: "normal",
          ...sans,
        }}
      >
        {renderSelected ? renderSelected(selected) : selected?.label || value}
      </button>

      {open && (
        <div
          ref={menuRef}
          style={{
            position: "absolute",
            top: "100%",
            ...(alignStart ? { left: 0 } : { right: 0 }),
            marginTop: 2,
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            padding: "2px 0",
            zIndex: 1000,
            minWidth: 90,
            boxShadow: `0 4px 12px rgba(0,0,0,0.3)`,
          }}
        >
          {options.map((opt) => (
            <button
              key={opt.value}
              className="inline-selector-option"
              onClick={() => {
                onChange(opt.value);
                closeAndFocusTrigger();
              }}
              style={{
                display: "flex",
                alignItems: "center",
                width: "100%",
                padding: "5px 10px",
                background: opt.value === value ? C.accent + "18" : "transparent",
                border: "none",
                color: opt.value === value ? C.accent : C.text,
                cursor: "pointer",
                fontSize: 13,
                textAlign: "left",
                whiteSpace: "nowrap",
                ...sans,
              }}
              onMouseEnter={(e) => {
                if (opt.value !== value) e.currentTarget.style.background = C.accent + "0C";
              }}
              onMouseLeave={(e) => {
                if (opt.value !== value) e.currentTarget.style.background = "transparent";
              }}
            >
              {renderOption ? renderOption(opt) : opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
