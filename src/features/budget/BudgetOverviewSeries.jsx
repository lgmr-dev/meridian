import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export default function BudgetOverviewSeries({ series, onChange, labels }) {
  const id = useId();
  const root = useRef(null);
  const trigger = useRef(null);
  const all = useRef(null);
  const focusChoice = useRef(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    if (open) root.current.querySelector("input:not(:disabled)").focus({ preventScroll: true });
  }, [open]);
  useLayoutEffect(() => {
    if (all.current) all.current.indeterminate = series !== "both";
    if (open && focusChoice.current) {
      root.current.querySelector("input:not(:disabled)").focus({ preventScroll: true });
      focusChoice.current = false;
    }
  }, [series, open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event) => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    const resize = () => setOpen(false);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="budget-overview-series"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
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
      <span id={`${id}-label`}>{labels.show}</span>
      <div className="budget-overview-series-picker">
        <button
          ref={trigger}
          type="button"
          className="budget-overview-series-trigger"
          aria-labelledby={`${id}-label ${id}-selection`}
          aria-expanded={open}
          aria-controls={`${id}-options`}
          onClick={() => setOpen((value) => !value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setOpen(true);
            }
          }}
        >
          <span id={`${id}-selection`}>
            {series === "both" ? labels.allSelected : labels[series]}
          </span>
        </button>
        {open && (
          <fieldset
            id={`${id}-options`}
            className="budget-overview-series-options"
            aria-labelledby={`${id}-label`}
          >
            <label className="budget-overview-series-all">
              <input
                ref={all}
                type="checkbox"
                checked={series === "both"}
                disabled={series === "both"}
                onChange={() => {
                  focusChoice.current = true;
                  onChange("both");
                }}
              />
              {labels.selectAll}
            </label>
            {["income", "expenses"].map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={series === "both" || series === key}
                  disabled={series === key}
                  onChange={() =>
                    onChange(
                      series === "both" ? (key === "income" ? "expenses" : "income") : "both"
                    )
                  }
                />
                {labels[key]}
              </label>
            ))}
          </fieldset>
        )}
      </div>
    </div>
  );
}
