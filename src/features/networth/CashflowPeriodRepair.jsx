import { useEffect, useMemo, useRef, useState } from "react";
import { C, sans, W } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import { cashflowsOutsideParentPeriods, planCashflowPeriodMove } from "./useNetWorthConfig";

export default function CashflowPeriodRepair({ config, privacy }) {
  const [pending, setPending] = useState(null);
  const [status, setStatus] = useState(null);
  const statusRef = useRef(null);
  const reviewRef = useRef(null);
  const reviewKey = useRef(null);
  const cancelRef = useRef(null);
  const restoreFocus = useRef(false);
  const labels = T.netWorth.cashflows;
  const { cfg, replacementRevision, moveCashflowToPeriod } = config;
  const rows = useMemo(() => cashflowsOutsideParentPeriods(cfg), [cfg]);
  const cancel = () => {
    restoreFocus.current = true;
    setPending(null);
  };
  useEffect(() => {
    if (privacy) setPending(null);
  }, [privacy]);
  useEffect(() => {
    if (pending) cancelRef.current?.focus();
    else if (restoreFocus.current) {
      reviewRef.current?.focus();
      restoreFocus.current = false;
    }
  }, [pending]);
  if (privacy) return null;
  if (!rows.length && !status) return null;
  const paragraphStyle = { margin: "0 0 8px" };
  const buttonStyle = {
    ...sans,
    fontSize: 12,
    fontWeight: W.ui,
    minHeight: 44,
    maxWidth: "100%",
    padding: "8px 12px",
    borderRadius: 6,
    border: `1px solid ${C.accent}`,
    background: "transparent",
    color: C.accent,
    cursor: "pointer",
  };
  return (
    <section
      aria-label={labels.repairTitle}
      style={{
        ...sans,
        fontSize: 13,
        lineHeight: 1.5,
        color: C.text,
        background: C.panel,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        padding: "12px 14px",
        marginBottom: 16,
        overflowWrap: "anywhere",
      }}
    >
      <p role="status" tabIndex={-1} ref={statusRef} style={{ margin: status ? "0 0 8px" : 0 }}>
        {status ? labels[status] : ""}
      </p>
      {rows.length > 0 && (
        <h3 style={{ fontSize: 13, fontWeight: W.strong, margin: "0 0 8px" }}>
          {labels.repairTitle}
        </h3>
      )}
      {rows.map(({ snapshot, flow }) => {
        const plan = planCashflowPeriodMove(cfg, snapshot.id, flow.id);
        const target = cfg.snapshots.find((row) => row.id === plan?.targetId);
        const confirming = pending?.sourceId === snapshot.id && pending?.cashflowId === flow.id;
        return (
          <div
            key={JSON.stringify([snapshot.id, flow.id])}
            style={{ marginBottom: 12, overflowWrap: "anywhere" }}
          >
            <p style={paragraphStyle}>
              {labels.repairEntry
                .replace("{date}", flow.date)
                .replace(
                  "{amount}",
                  new Intl.NumberFormat(getActiveLocale(), {
                    style: "currency",
                    currency: flow.currency,
                  }).format(flow.amount)
                )
                .replace("{snapshot}", snapshot.label || snapshot.date)}
            </p>
            {flow.owner && (
              <p style={paragraphStyle}>
                {labels.owner}: {flow.owner}
              </p>
            )}
            {flow.note && (
              <p style={paragraphStyle}>
                {labels.note}: {flow.note}
              </p>
            )}
            {confirming ? (
              <div
                onKeyDown={(event) => {
                  if (event.key === "Escape") cancel();
                }}
              >
                <p style={{ ...paragraphStyle, maxWidth: "75ch", color: C.textDim }}>
                  {labels.repairConfirm.replace("{snapshot}", pending.targetLabel)}
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <button
                    type="button"
                    ref={cancelRef}
                    onClick={cancel}
                    style={{ ...buttonStyle, color: C.textDim, borderColor: C.border }}
                  >
                    {labels.repairCancel}
                  </button>
                  <button
                    type="button"
                    style={buttonStyle}
                    onClick={() => {
                      const accepted = moveCashflowToPeriod(pending, pending.revision);
                      setPending(null);
                      setStatus(accepted ? "repairMoved" : "repairStale");
                      statusRef.current?.focus();
                    }}
                  >
                    {labels.repairMove}
                  </button>
                </div>
              </div>
            ) : plan ? (
              <button
                type="button"
                style={buttonStyle}
                ref={(element) => {
                  if (reviewKey.current === JSON.stringify([snapshot.id, flow.id]))
                    reviewRef.current = element;
                }}
                onClick={(event) => {
                  reviewKey.current = JSON.stringify([snapshot.id, flow.id]);
                  reviewRef.current = event.currentTarget;
                  setStatus(null);
                  setPending({
                    ...plan,
                    targetLabel: target.label || target.date,
                    revision: replacementRevision,
                  });
                }}
              >
                {labels.repairReview}
              </button>
            ) : (
              <p style={paragraphStyle}>{labels.repairUnavailable}</p>
            )}
          </div>
        );
      })}
    </section>
  );
}
