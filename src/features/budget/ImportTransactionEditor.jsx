import { useId } from "react";
import { C, mono } from "../../theme";
import { T } from "../../i18n";
import { formatBudgetNumber } from "./format";
import { formatPlainNumber, parseLocaleNumber } from "../../utils/localeNumber";
import {
  applyBudgetTransactionReview,
  budgetCurrencyMinorDigits,
  budgetImportSource,
  budgetImportSourceSnapshots,
} from "./importAdjustments";

export function importReviewDraft(tx, lang) {
  return {
    lang,
    payee: tx.payee || "",
    note: tx.note || "",
    amount: formatPlainNumber(tx.amount, lang),
  };
}

export function evaluateImportReview(tx, draft) {
  const patch = {};
  if (draft.payee !== (tx.payee || "")) patch.payee = draft.payee;
  if (draft.note !== (tx.note || "")) patch.note = draft.note;
  const amount = parseLocaleNumber(draft.amount, draft.lang);
  if (amount === null) return { error: "invalidAmount" };
  if (amount !== tx.amount) patch.amount = amount;
  try {
    const preview = applyBudgetTransactionReview(tx, patch);
    return { patch, preview, error: null };
  } catch {
    return { error: "invalidAmount" };
  }
}

export default function ImportTransactionEditor({
  tx,
  entry,
  onChange,
  onUndo,
  lang,
  onApply,
  onCancel,
}) {
  const id = useId();
  const labels = T.budget.importReview;
  const baseline = entry?.baseline || tx;
  const draft = entry?.draft || importReviewDraft(baseline, lang);
  const source = budgetImportSource(baseline);
  const sources = budgetImportSourceSnapshots(baseline);
  const update = (change) => {
    const nextDraft = { ...draft, ...change };
    onChange({ baseline, draft: nextDraft, ...evaluateImportReview(baseline, nextDraft) });
  };
  return (
    <div
      className="budget-import-editor"
      style={{
        borderTop: `1px solid ${C.border}`,
        color: C.textDim,
        ...mono,
        "--review-input-bg": C.inputBg,
        "--review-border": C.border,
        "--review-text": C.text,
        "--review-placeholder": C.muted,
      }}
    >
      <div className="budget-import-editor-source">
        {sources.length > 1 ? (
          <details>
            <summary style={{ color: C.accent2, cursor: "pointer" }}>
              {labels.sourceConflict.replace("{count}", sources.length)}
            </summary>
            <p style={{ margin: "4px 0" }}>{labels.sourceConflictHelp}</p>
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {sources.map((snapshot, index) => (
                <li key={index}>
                  {snapshot.date} · {snapshot.bank} · {snapshot.payee} · {snapshot.currency}{" "}
                  {formatBudgetNumber(
                    snapshot.amount,
                    lang,
                    budgetCurrencyMinorDigits(snapshot.currency)
                  )}
                  {snapshot.description && ` — ${snapshot.description}`}
                  {snapshot.note && ` (${snapshot.note})`}
                </li>
              ))}
            </ul>
          </details>
        ) : (
          <>
            {labels.original}: <strong>{source.payee || source.description}</strong>
            {" · "}
            {source.currency}{" "}
            {formatBudgetNumber(source.amount, lang, budgetCurrencyMinorDigits(source.currency))}
            <span> — {labels.originalHelp}</span>
          </>
        )}
      </div>
      <label>
        {labels.name}
        <input value={draft.payee} onChange={(event) => update({ payee: event.target.value })} />
      </label>
      <label>
        {labels.amount} ({baseline.currency})
        <input
          inputMode="decimal"
          value={draft.amount}
          aria-invalid={entry?.error === "invalidAmount"}
          aria-describedby={`${id}-help${entry?.error ? ` ${id}-error` : ""}`}
          onChange={(event) => update({ amount: event.target.value })}
        />
      </label>
      <label className="budget-import-editor-note">
        {labels.note}
        <textarea
          rows={2}
          value={draft.note}
          placeholder={labels.notePlaceholder}
          onChange={(event) => update({ note: event.target.value })}
        />
      </label>
      <p id={`${id}-help`} className="budget-import-editor-help">
        {labels.amountHelp}
      </p>
      {entry?.error && (
        <p
          role="alert"
          id={`${id}-error`}
          className="budget-import-editor-help"
          style={{ color: C.danger }}
        >
          {labels[entry.error]}
        </p>
      )}
      <div className="budget-import-editor-footer">
        <span>{onApply ? labels.tableDraftHelp : labels.draftHelp}</span>
        <button type="button" onClick={onUndo} disabled={!entry}>
          {labels.undo}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            {T.common?.cancel || "Cancel"}
          </button>
        )}
        {onApply && (
          <button type="button" onClick={onApply} disabled={!!entry?.error}>
            {labels.applyEdits}
          </button>
        )}
      </div>
    </div>
  );
}
