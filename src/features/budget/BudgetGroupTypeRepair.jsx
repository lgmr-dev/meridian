import { useLayoutEffect, useRef, useState } from "react";
import { C, mono } from "../../theme";
import { T } from "../../i18n";
import { budgetYearIncarnationIdentity } from "./schema";

export function budgetGroupTypeRepairs(cfg, issues = []) {
  return issues.flatMap((issue) => {
    if (issue.code !== "group_type") return [];
    const match = /^years\.(\d{4})\.groups\.(\d+)\.type$/.exec(issue.path);
    if (!match) return [];
    const year = match[1];
    const yearData = cfg.years?.[year];
    const group = yearData?.groups?.[Number(match[2])];
    return group?.id
      ? [{ year, group, yearIdentity: budgetYearIncarnationIdentity(yearData) }]
      : [];
  });
}

export default function BudgetGroupTypeRepair({ repairs, onChange, onComplete }) {
  const [open, setOpen] = useState(false);
  const panelRef = useRef(null);
  const triggerRef = useRef(null);
  const moveFocusRef = useRef(false);
  const labels = T.budget.groupTypeRepair;

  useLayoutEffect(() => {
    if (!moveFocusRef.current) return;
    moveFocusRef.current = false;
    (panelRef.current?.querySelector("select") || triggerRef.current)?.focus();
  }, [repairs]);

  if (!repairs.length && !open) return null;
  return (
    <section
      aria-label={labels.title}
      style={{
        marginBottom: 12,
        padding: "8px 12px",
        border: `1px solid ${C.accent2}66`,
        borderRadius: 6,
        ...mono,
        fontSize: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <span style={{ color: repairs.length ? C.accent2 : C.accent3, flex: "1 1 220px" }}>
          {repairs.length ? labels.needed.replace("{count}", repairs.length) : labels.complete}
        </span>
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          aria-controls="budget-group-type-repairs"
          onClick={() => {
            setOpen(!open);
            if (open && !repairs.length) onComplete?.();
          }}
          style={{
            ...mono,
            fontSize: 12,
            minHeight: 32,
            padding: "4px 10px",
            border: `1px solid ${C.border}`,
            borderRadius: 4,
            background: C.inputBg,
            color: C.text,
            cursor: "pointer",
          }}
        >
          {open ? labels.close : labels.review}
        </button>
      </div>
      {open && (
        <div id="budget-group-type-repairs" ref={panelRef}>
          {repairs.length > 0 && (
            <p style={{ color: C.textDim, margin: "6px 0 10px", lineHeight: 1.5 }}>
              {labels.explanation}
            </p>
          )}
          {repairs.map(({ year, group, yearIdentity }) => (
            <label
              key={`${year}:${yearIdentity}:${group.id}`}
              style={{
                display: "flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
                marginTop: 6,
              }}
            >
              <span style={{ color: C.text, flex: "1 1 220px", overflowWrap: "anywhere" }}>
                {year} — {group.name}
              </span>
              <select
                aria-label={`${T.budget.table.groupType}: ${year} — ${group.name}`}
                value=""
                onChange={(event) => {
                  moveFocusRef.current = true;
                  onChange(Number(year), group.id, event.target.value, {
                    expectedYearIncarnation: yearIdentity,
                    expectedGroupType: group.type,
                  });
                }}
                style={{
                  ...mono,
                  fontSize: 12,
                  minHeight: 32,
                  maxWidth: "100%",
                  padding: "4px 8px",
                  color: C.text,
                  background: C.inputBg,
                  border: `1px solid ${C.border}`,
                  borderRadius: 4,
                }}
              >
                <option value="" disabled>
                  {T.budget.table.chooseGroupType}
                </option>
                <option value="income">{T.budget.table.groupTypeIncome}</option>
                <option value="expense">{T.budget.table.groupTypeExpense}</option>
                <option value="discretionary">{T.budget.table.groupTypeDiscretionary}</option>
              </select>
            </label>
          ))}
        </div>
      )}
    </section>
  );
}
