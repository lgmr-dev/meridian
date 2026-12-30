import { useEffect, useMemo, useRef, useState } from "react";
import { getRecordValue } from "../../utils/safeRecord";
import { C, mono, sans } from "../../theme";
import { T } from "../../i18n";
import { matchImportedTransactionsDetailed } from "./importHash";
import { useI18n } from "../../hooks/useI18n";
import { formatBudgetDate, formatBudgetNumber } from "./format";
import ImportTransactionEditor from "./ImportTransactionEditor";
import { applyBudgetTransactionReview, budgetCurrencyMinorDigits } from "./importAdjustments";
import { sortTagOptions } from "./tagOptions";
import "./ImportReviewModal.css";

const EMPTY_SUGGESTIONS = new Map();
const EMPTY_TAGS = [];
const EMPTY_TRANSACTIONS = [];
const EMPTY_TAG_ITEM_IDS = {};

function txLabel(tx) {
  return tx?.payee || tx?.description || tx?.id || "transaction";
}

function identityCandidateLabel(tx) {
  const details = [tx?.description, tx?.note, tx?.tag].filter(Boolean);
  if (tx?.__budgetPeriod) details.push(tx.__budgetPeriod);
  return [txLabel(tx), ...details].join(" · ");
}

function formatTxDate(value, lang) {
  return formatBudgetDate(value, lang);
}

function suggestionFor(suggestions, txId) {
  if (!suggestions) return null;
  if (suggestions instanceof Map) return suggestions.get(txId) || null;
  return getRecordValue(suggestions, txId) || null;
}

function ruleFor(ruleMatches, txId) {
  if (!ruleMatches) return null;
  if (ruleMatches instanceof Map) return ruleMatches.get(txId) || null;
  return getRecordValue(ruleMatches, txId) || null;
}

function initialTagChoices(transactions, suggestions) {
  const choices = new Map();
  for (const tx of transactions || []) {
    const suggestion = suggestionFor(suggestions, tx.id);
    if (suggestion) choices.set(tx.id, suggestion.tag);
  }
  return choices;
}

function existingMatchAction(transactionId) {
  return `existing:${transactionId}`;
}

function existingMatchId(action, fallback = null) {
  if (action === "existing") return fallback?.id || null;
  return typeof action === "string" && action.startsWith("existing:")
    ? action.slice("existing:".length)
    : null;
}

function applyTemplate(template, values) {
  return String(template || "").replace(/\{(\w+)\}/g, (_, key) =>
    String(getRecordValue(values, key) ?? "")
  );
}

function RemoveRowButton({ label, onClick }) {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        width: 28,
        height: 28,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: hover ? C.danger + "12" : "transparent",
        border: "none",
        borderRadius: 4,
        color: hover ? C.danger : C.muted,
        cursor: "pointer",
        ...mono,
        fontSize: 14,
        lineHeight: 1,
        padding: 0,
      }}
    >
      {"\u00D7"}
    </button>
  );
}

function RowShell({ tx, children, editor, onRemove, removeLabel, lang }) {
  return (
    <div
      className="budget-import-row"
      style={{
        padding: "8px 10px",
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        marginBottom: 6,
        background: C.panel,
      }}
    >
      <RemoveRowButton label={removeLabel} onClick={onRemove} />
      <div
        className="budget-import-date"
        style={{
          width: 80,
          color: C.textDim,
          ...mono,
          fontSize: 11,
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
        }}
      >
        {formatTxDate(tx?.date, lang)}
      </div>
      <div className="budget-import-description" style={{ minWidth: 0 }}>
        <div style={{ color: C.text, fontWeight: 590, ...mono, fontSize: 13 }}>{txLabel(tx)}</div>
        <div style={{ color: C.textDim, ...mono, fontSize: 11 }}>
          {[tx?.bank, tx?.description].filter(Boolean).join(" · ")}
        </div>
      </div>
      <div
        className="budget-import-amount"
        style={{
          color: Number(tx?.amount || 0) >= 0 ? C.accent3 : C.text,
          ...mono,
          whiteSpace: "nowrap",
        }}
      >
        {`${tx?.currency || ""} ${formatBudgetNumber(Number(tx?.amount || 0), lang, budgetCurrencyMinorDigits(tx?.currency))}`.trim()}
      </div>
      <div className="budget-import-controls">{children}</div>
      {editor}
    </div>
  );
}

function Section({ id, title, count, expanded, onToggle, action, children }) {
  const regionId = `budget-import-section-${id.replace(/[^a-z0-9_-]/gi, "-")}`;
  return (
    <div className="budget-import-section" style={{ borderTop: `1px solid ${C.border}` }}>
      <div
        className="budget-import-section-heading"
        style={{ display: "flex", alignItems: "center", gap: 8 }}
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={() => onToggle(id)}
          style={{
            flex: 1,
            padding: "10px 0",
            background: "transparent",
            border: "none",
            color: C.text,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            cursor: "pointer",
            ...sans,
            fontSize: 13,
            fontWeight: 510,
            letterSpacing: "normal",
          }}
        >
          <span>
            {title} ({count})
          </span>
          <span style={{ color: C.textDim, ...mono }}>{expanded ? "-" : "+"}</span>
        </button>
        {action}
      </div>
      {expanded && (
        <div
          className="budget-import-region"
          id={regionId}
          role="region"
          aria-label={title}
          style={{ paddingBottom: 10 }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function EmptyLine({ label }) {
  return (
    <div style={{ color: C.textDim, ...mono, fontSize: 12, padding: "4px 0 10px" }}>{label}</div>
  );
}

export default function ImportReviewModal({
  open,
  onClose,
  transactions = EMPTY_TRANSACTIONS,
  suggestions = EMPTY_SUGGESTIONS,
  ruleMatches = EMPTY_SUGGESTIONS,
  availableTags = EMPTY_TAGS,
  availableTagItemIds = EMPTY_TAG_ITEM_IDS,
  tagDisplayNames = EMPTY_TAG_ITEM_IDS,
  existingTransactions = EMPTY_TRANSACTIONS,
  currentTransactions = existingTransactions,
  duplicateBatch = null,
  warnings = EMPTY_TRANSACTIONS,
  onApply,
}) {
  const { lang } = useI18n();
  const labels = T.budget.autoTag || {};
  const displayTag = (tag) => getRecordValue(tagDisplayNames, tag) || tag;
  const dialogTitle = labels.modalTitle || "Review imported transactions";
  const [expanded, setExpanded] = useState({
    "existing:confident": true,
    "existing:ambiguous": true,
    "existing:new": true,
    "additions:confident": true,
    "additions:ambiguous": true,
    "additions:new": true,
  });
  const [choices, setChoices] = useState(() => initialTagChoices(transactions, suggestions));
  const [identityChoices, setIdentityChoices] = useState(new Map());
  const [removedIndices, setRemovedIndices] = useState(new Set());
  const [applyError, setApplyError] = useState(null);
  const [reviews, setReviews] = useState(new Map());
  const [openEditors, setOpenEditors] = useState(new Set());
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);

  const sortedTags = useMemo(
    () => sortTagOptions(availableTags, lang, tagDisplayNames),
    [availableTags, lang, tagDisplayNames]
  );
  const currentById = useMemo(
    () => new Map(currentTransactions.map((transaction) => [transaction.id, transaction])),
    [currentTransactions]
  );

  const partitions = useMemo(() => {
    const matches = matchImportedTransactionsDetailed(
      transactions || [],
      existingTransactions || []
    );
    const classified = {
      existing: { confident: [], ambiguous: [], new: [] },
      additions: { confident: [], ambiguous: [], new: [] },
    };
    for (const [index, tx] of (transactions || []).entries()) {
      if (removedIndices.has(index)) continue;
      const suggestion = suggestionFor(suggestions, tx.id);
      const importRule = ruleFor(ruleMatches, tx.id);
      const matchDetail = matches[index] || { match: null, candidates: [], ambiguous: false };
      const matchCandidates = (matchDetail.candidates || []).map((candidate) => {
        const current = currentById.get(candidate.id);
        return current
          ? {
              ...candidate,
              tag: current.tag,
              tagItemId: current.tagItemId,
              payee: current.payee,
              amount: current.amount,
              currency: current.currency,
              date: current.date,
              description: current.description,
              note: current.note,
              importSource: current.importSource,
              importSourceEvidence: current.importSourceEvidence,
              householdShare: current.householdShare,
              householdShareIntent: current.householdShareIntent,
            }
          : candidate;
      });
      const matchAction = identityChoices.get(tx.id) || null;
      const selectedMatchId = existingMatchId(matchAction, matchDetail.match);
      const matchedTransaction = matchCandidates.find(
        (candidate) => candidate?.id === selectedMatchId
      );
      const row = {
        index,
        tx,
        suggestion,
        importRule,
        matchedTransaction: matchedTransaction || null,
        matchCandidates,
        identityAmbiguous: matchDetail.ambiguous,
        matchAction,
      };
      const bucket =
        matchDetail.match && matchAction !== "new" ? classified.existing : classified.additions;
      if (!suggestion) bucket.new.push(row);
      else if (suggestion.confidence >= 0.8) bucket.confident.push(row);
      else bucket.ambiguous.push(row);
    }
    return classified;
  }, [
    existingTransactions,
    currentById,
    identityChoices,
    removedIndices,
    ruleMatches,
    suggestions,
    transactions,
  ]);

  const flatRows = useMemo(
    () => [
      ...partitions.existing.confident,
      ...partitions.existing.ambiguous,
      ...partitions.existing.new,
      ...partitions.additions.confident,
      ...partitions.additions.ambiguous,
      ...partitions.additions.new,
    ],
    [partitions]
  );

  const existingCount =
    partitions.existing.confident.length +
    partitions.existing.ambiguous.length +
    partitions.existing.new.length;
  const additionsCount =
    partitions.additions.confident.length +
    partitions.additions.ambiguous.length +
    partitions.additions.new.length;

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement;
    const dialog = dialogRef.current;
    const focusableSelector =
      'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    dialog?.querySelector("[data-autofocus]")?.focus();
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = [...dialog.querySelectorAll(focusableSelector)];
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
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
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const previous = previousFocusRef.current;
      if (previous && typeof previous.focus === "function" && previous.isConnected)
        previous.focus();
    };
  }, [onClose, open]);

  if (!open) return null;

  const toggleSection = (id) =>
    setExpanded((prev) => ({ ...prev, [id]: !getRecordValue(prev, id) }));
  const setReview = (txId, entry) => {
    setReviews((previous) => {
      const next = new Map(previous);
      if (entry) next.set(txId, entry);
      else next.delete(txId);
      return next;
    });
    setApplyError(null);
  };
  const setChoice = (txId, tag) => {
    setChoices((prev) => {
      const next = new Map(prev);
      next.set(txId, tag);
      return next;
    });
  };
  const removeRow = (index) => {
    setRemovedIndices((prev) => {
      const next = new Set(prev);
      next.add(index);
      return next;
    });
    const tx = transactions[index];
    if (tx?.id) {
      setChoices((prev) => {
        const next = new Map(prev);
        next.delete(tx.id);
        return next;
      });
    }
  };
  const keptIndices = transactions
    .map((_, index) => index)
    .filter((index) => !removedIndices.has(index));
  const ambiguousIdentityIds = new Set(
    flatRows.filter((row) => row.identityAmbiguous).map((row) => row.tx.id)
  );
  const resolved = keptIndices.map((index) => {
    const tx = transactions[index];
    const row = flatRows.find((candidate) => candidate.tx.id === tx.id);
    const tag = choices.has(tx.id)
      ? choices.get(tx.id) || null
      : row?.matchedTransaction?.tag || null;
    const matchedTransactionId = row?.matchedTransaction?.id || null;
    const reviewedTagItemIds = row?.matchedTransaction?.__budgetTagItemIds || availableTagItemIds;
    const tagItemIds = choices.has(tx.id)
      ? reviewedTagItemIds
      : currentById.get(matchedTransactionId)?.__budgetTagItemIds || reviewedTagItemIds;
    return {
      txId: tx.id,
      tag,
      tagItemId: tag ? getRecordValue(tagItemIds, tag) || null : null,
      tagAction: choices.has(tx.id) ? (choices.get(tx.id) ? "set" : "clear") : "keep",
      matchAction:
        identityChoices.get(tx.id) ||
        (matchedTransactionId ? existingMatchAction(matchedTransactionId) : null),
      identityAmbiguous: ambiguousIdentityIds.has(tx.id),
      reviewPatch: reviews.get(tx.id)?.patch,
      reviewCurrency: reviews.get(tx.id)?.baseline?.currency,
      index,
    };
  });
  const unresolvedIdentityCount = flatRows.filter(
    ({ tx, identityAmbiguous }) => identityAmbiguous && !identityChoices.get(tx.id)
  ).length;
  const invalidReviewCount = flatRows.filter(({ tx, matchedTransaction }) => {
    const entry = reviews.get(tx.id);
    return (
      entry?.error ||
      (entry?.baseline && entry.baseline.currency !== (matchedTransaction || tx).currency)
    );
  }).length;
  const applyBlocked = unresolvedIdentityCount > 0 || invalidReviewCount > 0;
  const visibleCount = keptIndices.length;
  const importWarnings = Array.isArray(warnings) ? warnings.filter(Boolean) : [];
  const importingLabel = applyTemplate(labels.importingN || "Importing {n} transactions", {
    n: visibleCount,
  });
  const applyLabel = (() => {
    if (existingCount > 0 && additionsCount > 0) {
      return applyTemplate(
        labels.applyUpdatesAdditions || "Apply {updates} updates + {additions} additions",
        {
          updates: existingCount,
          additions: additionsCount,
        }
      );
    }
    if (existingCount > 0) {
      return applyTemplate(labels.applyUpdates || "Apply {updates} updates", {
        updates: existingCount,
      });
    }
    return applyTemplate(labels.applyAdditions || "Apply {additions} additions", {
      additions: additionsCount,
    });
  })();
  const removeLabelFor = (tx) =>
    applyTemplate(labels.removeRowFor || "Remove imported row for {tx}", { tx: txLabel(tx) });

  const closeWithApply = (rowsToApply = resolved, indicesToKeep = keptIndices) => {
    if (applyBlocked) return { applied: false };
    const result = onApply(
      rowsToApply.map(
        ({ txId, tag, tagItemId, tagAction, matchAction, reviewPatch, reviewCurrency }) => ({
          txId,
          tag,
          ...(tagItemId ? { tagItemId } : {}),
          ...(tagAction === "keep" && existingMatchId(matchAction) ? { tagAction: "keep" } : {}),
          ...(matchAction ? { matchAction } : {}),
          ...(reviewPatch && Object.keys(reviewPatch).length
            ? { reviewPatch, reviewCurrency }
            : {}),
        })
      ),
      indicesToKeep
    );
    if (result?.applied === false) {
      setApplyError(
        result.reason === "invalid_transaction_review"
          ? T.budget.importReview.invalidReview
          : result.reason === "invalid_tag_target"
            ? labels.applyInvalidTag ||
              "A selected category changed. Review the affected row and retry."
            : labels.applyConflict || "Budget changed during review. Recheck the matches and retry."
      );
    }
    return result;
  };
  const handleApply = () => closeWithApply(resolved);
  const handleAcceptAll = () => {
    if (applyBlocked) return;
    closeWithApply(resolved);
  };

  const duplicateBanner = duplicateBatch
    ? applyTemplate(
        labels.duplicateBatchWarning ||
          "⚠ This file was already imported on {date} as {fileName} ({n} tx). Re-import will re-tag matched rows and add new ones.",
        {
          date: formatBudgetDate(duplicateBatch.importedAt, lang),
          fileName: duplicateBatch.fileName || "CSV",
          n: duplicateBatch.txCount || 0,
        }
      )
    : null;

  const renderRows = (rows) =>
    rows.map(
      ({ index, tx, importRule, matchedTransaction, matchCandidates, identityAmbiguous }) => {
        const authoredReview = reviews.get(tx.id);
        const base = matchedTransaction || tx;
        let review = authoredReview;
        let shown = base;
        if (
          review?.baseline?.currency !== undefined &&
          review.baseline.currency !== base.currency
        ) {
          review = { ...review, error: "changedRecord" };
        } else if (review?.patch) {
          try {
            shown = applyBudgetTransactionReview(base, review.patch);
          } catch {
            review = { ...review, error: "invalidReview" };
          }
        }
        const rowTags = matchedTransaction?.__budgetAvailableTags
          ? sortTagOptions(
              matchedTransaction.__budgetAvailableTags,
              lang,
              matchedTransaction.__budgetTagDisplayNames || tagDisplayNames
            )
          : sortedTags;
        const rowDisplayTag = (tag) =>
          matchedTransaction?.__budgetTagDisplayNames
            ? getRecordValue(matchedTransaction.__budgetTagDisplayNames, tag) || tag
            : displayTag(tag);
        const selectedTag = choices.has(tx.id)
          ? choices.get(tx.id)
          : !importRule || existingMatchId(identityChoices.get(tx.id))
            ? matchedTransaction?.tag || ""
            : "";
        return (
          <RowShell
            lang={lang}
            key={`${tx.id}-${index}`}
            tx={shown}
            onRemove={() => removeRow(index)}
            removeLabel={removeLabelFor(tx)}
            editor={
              openEditors.has(tx.id) && (
                <ImportTransactionEditor
                  tx={base}
                  entry={review}
                  lang={lang}
                  onChange={(entry) => setReview(tx.id, entry)}
                  onUndo={() => setReview(tx.id, null)}
                />
              )
            }
          >
            <select
              aria-label={applyTemplate(labels.tagFor || "Tag for {tx}", {
                tx: txLabel(tx),
              })}
              value={selectedTag}
              onChange={(e) => setChoice(tx.id, e.target.value)}
              style={inputStyle()}
            >
              <option value="">{labels.pickTag || "pick..."}</option>
              {selectedTag && !rowTags.includes(selectedTag) && (
                <option value={selectedTag} disabled>
                  {applyTemplate(labels.unavailableTag || "{tag} (unavailable)", {
                    tag: rowDisplayTag(selectedTag),
                  })}
                </option>
              )}
              {rowTags.map((tag) => (
                <option key={tag} value={tag}>
                  {rowDisplayTag(tag)}
                </option>
              ))}
            </select>
            {importRule && (
              <span
                title={
                  labels.suppressedSuggestionTitle || "A prior skipped import row matched this one."
                }
                style={{
                  color: C.textDim,
                  border: `1px solid ${C.border}`,
                  borderRadius: 999,
                  padding: "3px 7px",
                  ...mono,
                  fontSize: 11,
                  whiteSpace: "normal",
                }}
              >
                {labels.suppressedSuggestion || "No suggestion: previously skipped"}
              </span>
            )}
            {identityAmbiguous && (
              <select
                aria-label={applyTemplate(
                  labels.resolveIdentityFor || "Resolve duplicate match for {tx}",
                  { tx: txLabel(tx) }
                )}
                value={identityChoices.get(tx.id) || ""}
                onChange={(event) => {
                  const action = event.target.value;
                  setReview(tx.id, null);
                  setIdentityChoices((current) => {
                    const next = new Map(current);
                    if (action) next.set(tx.id, action);
                    else next.delete(tx.id);
                    return next;
                  });
                  const selectedId = existingMatchId(action);
                  const selectedCandidate = (matchCandidates || []).find(
                    (candidate) => candidate?.id === selectedId
                  );
                  const allowedTags = selectedCandidate?.__budgetAvailableTags || sortedTags;
                  setChoices((current) => {
                    if (!current.has(tx.id) || !current.get(tx.id)) return current;
                    if (allowedTags.includes(current.get(tx.id))) return current;
                    const next = new Map(current);
                    next.delete(tx.id);
                    return next;
                  });
                }}
                style={inputStyle()}
              >
                <option value="">{labels.resolveDuplicate || "Resolve match…"}</option>
                <option value="new">{labels.distinctTransaction || "Add as distinct"}</option>
                {(matchCandidates || []).map((candidate) => {
                  const action = existingMatchAction(candidate.id);
                  const selectedElsewhere = flatRows.some(
                    (other) => other.tx.id !== tx.id && identityChoices.get(other.tx.id) === action
                  );
                  return (
                    <option key={candidate.id} value={action} disabled={selectedElsewhere}>
                      {(labels.sameTransaction || "Same transaction") +
                        ` — ${identityCandidateLabel(candidate)}`}
                    </option>
                  );
                })}
              </select>
            )}
            <button
              type="button"
              aria-expanded={openEditors.has(tx.id)}
              disabled={identityAmbiguous && !identityChoices.get(tx.id)}
              onClick={() =>
                setOpenEditors((previous) => {
                  const next = new Set(previous);
                  if (next.has(tx.id)) next.delete(tx.id);
                  else next.add(tx.id);
                  return next;
                })
              }
              style={{ ...secondaryButtonStyle(), padding: "3px 7px", textAlign: "left" }}
            >
              {T.budget.importReview.edit}
              {review?.patch && Object.keys(review.patch).length > 0
                ? ` · ${T.budget.importReview.edited}`
                : ""}
            </button>
          </RowShell>
        );
      }
    );

  const renderAutoSections = (bucketRows, prefix) => (
    <>
      <Section
        id={`${prefix}:confident`}
        title={labels.confident || "Ready to apply"}
        count={bucketRows.confident.length}
        expanded={expanded[`${prefix}:confident`]}
        onToggle={toggleSection}
        action={
          bucketRows.confident.length > 0 ? (
            <button
              type="button"
              onClick={handleAcceptAll}
              disabled={applyBlocked}
              style={secondaryButtonStyle()}
            >
              {labels.acceptAll || "Accept all"}
            </button>
          ) : null
        }
      >
        {bucketRows.confident.length === 0 ? (
          <EmptyLine label={labels.none || "None"} />
        ) : (
          renderRows(bucketRows.confident)
        )}
      </Section>
      <Section
        id={`${prefix}:ambiguous`}
        title={labels.ambiguous || "Needs review"}
        count={bucketRows.ambiguous.length}
        expanded={expanded[`${prefix}:ambiguous`]}
        onToggle={toggleSection}
      >
        {bucketRows.ambiguous.length === 0 ? (
          <EmptyLine label={labels.none || "None"} />
        ) : (
          renderRows(bucketRows.ambiguous)
        )}
      </Section>
      <Section
        id={`${prefix}:new`}
        title={labels.newMerchants || "No category suggested"}
        count={bucketRows.new.length}
        expanded={expanded[`${prefix}:new`]}
        onToggle={toggleSection}
      >
        {bucketRows.new.length === 0 ? (
          <EmptyLine label={labels.none || "None"} />
        ) : (
          renderRows(bucketRows.new)
        )}
      </Section>
    </>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={dialogTitle}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(0,0,0,0.62)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        className="budget-import-panel"
        ref={dialogRef}
        tabIndex={-1}
        style={{
          width: "min(900px, 96vw)",
          maxHeight: "88vh",
          overflow: "auto",
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 8,
          boxShadow: "0 24px 80px rgba(0,0,0,0.35)",
          padding: 18,
        }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", gap: 12, marginBottom: 12 }}>
          <h2
            style={{
              flex: 1,
              margin: 0,
              color: C.text,
              ...sans,
              fontSize: 18,
              fontWeight: 590,
              letterSpacing: "normal",
            }}
          >
            {dialogTitle}
          </h2>
          <button
            type="button"
            data-autofocus
            onClick={onClose}
            style={iconButtonStyle()}
            aria-label={labels.close || "Close"}
          >
            {"×"}
          </button>
        </div>
        <div style={{ color: C.textDim, ...mono, fontSize: 12, marginBottom: 12 }}>
          {importingLabel}
        </div>

        {duplicateBanner && (
          <div
            style={{
              color: C.accent2,
              background: C.accent2 + "14",
              border: `1px solid ${C.accent2}33`,
              borderRadius: 999,
              padding: "7px 10px",
              ...mono,
              fontSize: 12,
              marginBottom: 12,
            }}
          >
            {duplicateBanner}
          </div>
        )}

        {importWarnings.length > 0 && (
          <div
            style={{
              color: C.accent2,
              background: C.accent2 + "14",
              border: `1px solid ${C.accent2}33`,
              borderRadius: 6,
              padding: "8px 10px",
              ...mono,
              fontSize: 12,
              lineHeight: 1.45,
              marginBottom: 12,
            }}
          >
            <div style={{ color: C.text, marginBottom: 4 }}>
              {labels.importWarnings || "Import warnings"}
            </div>
            {importWarnings.join("; ")}
          </div>
        )}

        {unresolvedIdentityCount > 0 && (
          <div
            id="budget-import-identity-warning"
            role="alert"
            style={{
              color: C.accent2,
              border: `1px solid ${C.accent2}`,
              borderRadius: 6,
              padding: "8px 10px",
              ...mono,
              fontSize: 12,
              marginBottom: 12,
            }}
          >
            {applyTemplate(
              labels.identityResolutionRequired ||
                "Resolve {count} ambiguous duplicate match(es) before applying.",
              { count: unresolvedIdentityCount }
            )}
          </div>
        )}

        {applyError && (
          <div
            role="alert"
            style={{
              color: C.danger,
              border: `1px solid ${C.danger}`,
              borderRadius: 6,
              padding: "8px 10px",
              ...mono,
              fontSize: 12,
              marginBottom: 12,
            }}
          >
            {applyError}
          </div>
        )}
        {invalidReviewCount > 0 && (
          <p
            role="alert"
            id="budget-import-review-warning"
            style={{ color: C.danger, ...mono, fontSize: 12 }}
          >
            {T.budget.importReview.invalidReview}
          </p>
        )}

        <div className="budget-import-list">
          {existingCount > 0 && (
            <div className="budget-import-bucket" style={{ marginBottom: 12 }}>
              <div className="budget-import-section-heading" style={bucketHeaderStyle()}>
                {labels.alreadyInBudget || "Already in budget — pick tags for rows you missed"}
              </div>
              {renderAutoSections(partitions.existing, "existing")}
            </div>
          )}

          {additionsCount > 0 && (
            <div className="budget-import-bucket" style={{ marginBottom: 12 }}>
              <div className="budget-import-section-heading" style={bucketHeaderStyle()}>
                {labels.newRows || "New rows"}
              </div>
              {renderAutoSections(partitions.additions, "additions")}
            </div>
          )}
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: 8,
            borderTop: `1px solid ${C.border}`,
            paddingTop: 14,
          }}
        >
          <button type="button" onClick={onClose} style={secondaryButtonStyle()}>
            {T.common?.cancel || "Cancel"}
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={applyBlocked}
            aria-describedby={
              unresolvedIdentityCount > 0
                ? "budget-import-identity-warning"
                : invalidReviewCount > 0
                  ? "budget-import-review-warning"
                  : undefined
            }
            style={{
              ...primaryButtonStyle(),
              opacity: applyBlocked ? 0.55 : 1,
              cursor: applyBlocked ? "not-allowed" : "pointer",
            }}
          >
            {applyLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function bucketHeaderStyle() {
  return {
    color: C.text,
    ...sans,
    fontSize: 13,
    fontWeight: 590,
    letterSpacing: "normal",
    marginBottom: 6,
  };
}

function iconButtonStyle() {
  return {
    background: "transparent",
    border: `1px solid ${C.border}`,
    color: C.textDim,
    borderRadius: 4,
    width: 26,
    height: 26,
    cursor: "pointer",
    ...mono,
    fontSize: 13,
  };
}

function inputStyle() {
  return {
    backgroundColor: C.inputBg,
    border: `1px solid ${C.border}`,
    borderRadius: 4,
    color: C.text,
    ...mono,
    fontSize: 12,
    paddingBlock: 5,
    paddingInlineStart: 7,
    width: "100%",
    minWidth: 0,
    maxWidth: "100%",
  };
}

function secondaryButtonStyle() {
  return {
    padding: "7px 14px",
    background: "transparent",
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    color: C.textDim,
    cursor: "pointer",
    ...mono,
    fontSize: 12,
  };
}

function primaryButtonStyle() {
  return {
    padding: "7px 14px",
    background: C.accent3,
    border: `1px solid ${C.accent3}`,
    borderRadius: 6,
    color: C.bg,
    cursor: "pointer",
    ...mono,
    fontSize: 12,
    fontWeight: 590,
  };
}
