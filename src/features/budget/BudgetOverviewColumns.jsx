import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_OVERVIEW_COLUMNS } from "./overviewColumns";

export default function BudgetOverviewColumns({ columns, selected, onChange, labels }) {
  const id = useId();
  const root = useRef(null);
  const trigger = useRef(null);
  const search = useRef(null);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({});
  const [query, setQuery] = useState("");
  useLayoutEffect(() => {
    if (!open) return;
    const rect = trigger.current.getBoundingClientRect();
    let top = 8;
    let bottom = window.innerHeight - 8;
    for (let parent = root.current.parentElement; parent; parent = parent.parentElement) {
      if (/(auto|scroll|hidden|clip)/.test(globalThis.getComputedStyle(parent).overflowY)) {
        const bounds = parent.getBoundingClientRect();
        top = Math.max(top, bounds.top + 8);
        bottom = Math.min(bottom, bounds.bottom - 8);
      }
    }
    const below = bottom - rect.bottom - 4;
    const above = rect.top - top - 4;
    const flip = below < Math.min(320, above);
    setPlacement({
      [flip ? "bottom" : "top"]: "calc(100% + 4px)",
      maxHeight: Math.max(0, Math.min(400, flip ? above : below)),
    });
    search.current.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event) => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    const scroll = (event) => {
      if (event.target.contains?.(root.current)) setOpen(false);
    };
    const resize = () => setOpen(false);
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", resize);
    };
  }, [open]);
  const toggle = (key) => {
    const next = selected.includes(key)
      ? selected.filter((entry) => entry !== key)
      : [...selected, key];
    if (next.length) onChange(next);
  };
  return (
    <div
      ref={root}
      className="budget-overview-column-picker"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
          trigger.current.focus({ preventScroll: true });
        }
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-options`}
        className="budget-overview-columns-trigger"
        onClick={() => setOpen((value) => !value)}
      >
        {labels.columns} ({selected.length})
      </button>
      {open && (
        <div id={`${id}-options`} className="budget-overview-column-options" style={placement}>
          <div className="budget-overview-column-tools">
            <div className="budget-overview-head">
              <label htmlFor={id}>{labels.findColumns}</label>
              <button type="button" onClick={() => onChange([...DEFAULT_OVERVIEW_COLUMNS])}>
                {labels.resetColumns}
              </button>
            </div>
            <input
              ref={search}
              id={id}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <p className="budget-overview-note">{labels.columnsHelp}</p>
          </div>
          <div className="budget-overview-column-list">
            {["metric", "type", "group", "category"].map((kind) => {
              const options = columns.filter(
                (column) =>
                  column.kind === kind &&
                  column.label.toLocaleLowerCase().includes(query.toLocaleLowerCase())
              );
              return (
                options.length > 0 && (
                  <fieldset key={kind}>
                    <legend>{labels[`${kind}Columns`]}</legend>
                    <div className="budget-overview-column-checks">
                      {options.map((column) => (
                        <label key={column.key}>
                          <input
                            type="checkbox"
                            checked={selected.includes(column.key)}
                            disabled={selected.length === 1 && selected.includes(column.key)}
                            onChange={() => toggle(column.key)}
                          />
                          <span>{column.label}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )
              );
            })}
            {!columns.some((column) =>
              column.label.toLocaleLowerCase().includes(query.toLocaleLowerCase())
            ) && <p>{labels.noColumns}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
