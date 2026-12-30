import { useEffect, useRef, useState } from "react";
import { C, mono, sans } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import usePersistedState from "../../hooks/usePersistedState";
import InfoTip from "../../components/ui/InfoTip";
import { finiteAdd } from "../../utils/finiteMath";
import { formatPlainValue, parseLocaleNumber } from "../../utils/localeNumber";
import { createSafeRecord, getRecordValue, setRecordValue } from "./safeRecord";

function CashflowAmountInput({ cashflow, onCommit, style }) {
  const [draft, setDraft] = useState(formatPlainValue(cashflow.amount));
  const [invalid, setInvalid] = useState(false);
  const skipNextBlurCommit = useRef(false);
  const errorId = `cashflow-${String(cashflow.id || "amount").replace(/[^A-Za-z0-9_-]/g, "-")}-amount-error`;

  useEffect(() => {
    setDraft(formatPlainValue(cashflow.amount));
    setInvalid(false);
  }, [cashflow.amount]);

  const commit = () => {
    const amount = parseLocaleNumber(draft);
    if (amount == null) {
      setInvalid(true);
      return false;
    }
    setInvalid(false);
    setDraft(formatPlainValue(amount));
    if (amount !== cashflow.amount) onCommit(amount);
    return true;
  };

  return (
    <span style={{ display: "inline-grid", justifyItems: "end", gap: 2 }}>
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        aria-label={T.netWorth.cashflows?.amountInput || "Cashflow amount"}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          if (invalid) setInvalid(false);
        }}
        onBlur={() => {
          if (skipNextBlurCommit.current) {
            skipNextBlurCommit.current = false;
            return;
          }
          commit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            skipNextBlurCommit.current = true;
            setDraft(formatPlainValue(cashflow.amount));
            setInvalid(false);
            event.currentTarget.blur();
          }
        }}
        style={{
          ...style,
          ...(invalid ? { border: `1px solid ${C.danger}`, color: C.danger } : {}),
        }}
      />
      {invalid && (
        <span id={errorId} role="alert" style={{ color: C.danger, fontSize: 10, ...sans }}>
          {T.netWorth.cashflows?.invalidAmount || "Enter a valid cashflow amount."}
        </span>
      )}
    </span>
  );
}

function isCashflowDateInPeriod(value, openDate, closeDate) {
  return Boolean(value && openDate && closeDate && value > openDate && value <= closeDate);
}

function nextIsoDay(value) {
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime())) return undefined;
  parsed.setUTCDate(parsed.getUTCDate() + 1);
  return parsed.toISOString().slice(0, 10);
}

function CashflowDateInput({ cashflow, openDate, closeDate, onCommit }) {
  const [draft, setDraft] = useState(cashflow.date || "");
  const errorId = `cashflow-${String(cashflow.id || "date").replace(/[^A-Za-z0-9_-]/g, "-")}-date-error`;

  useEffect(() => {
    setDraft(cashflow.date || "");
  }, [cashflow.date]);

  const invalid = !isCashflowDateInPeriod(draft, openDate, closeDate);

  const message = (T.netWorth.cashflows?.dateOutsidePeriod || "")
    .replace("{open}", openDate || "—")
    .replace("{close}", closeDate || "—");

  return (
    <span style={{ display: "inline-grid", gap: 2 }}>
      <input
        type="date"
        aria-label={T.netWorth.cashflows?.date || "Date"}
        value={draft}
        min={nextIsoDay(openDate)}
        max={closeDate || undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(event) => {
          const value = event.target.value;
          setDraft(value);
          if (!isCashflowDateInPeriod(value, openDate, closeDate)) return;
          onCommit(value);
        }}
        style={{ ...inputStyle(), ...(invalid ? { border: `1px solid ${C.danger}` } : {}) }}
      />
      {invalid && (
        <span id={errorId} role="alert" style={{ color: C.danger, fontSize: 10, ...sans }}>
          {message}
        </span>
      )}
    </span>
  );
}

export function summarizeCashflows(cashflows) {
  const depositsByCurrency = createSafeRecord();
  const withdrawalsByCurrency = createSafeRecord();
  const ownerTotals = createSafeRecord();
  const addAmount = (record, key, amount) => {
    const current = getRecordValue(record, key, 0);
    setRecordValue(record, key, current === null ? null : finiteAdd(current, amount));
  };
  for (const cashflow of cashflows || []) {
    const amount = Number(cashflow?.amount);
    if (!Number.isFinite(amount)) continue;
    const currency = String(cashflow?.currency || "").toUpperCase() || "—";
    const signTotals = amount >= 0 ? depositsByCurrency : withdrawalsByCurrency;
    addAmount(signTotals, currency, amount);
    const owner = String(cashflow?.owner || "");
    const byCurrency = getRecordValue(ownerTotals, owner, createSafeRecord());
    if (!getRecordValue(ownerTotals, owner, null)) setRecordValue(ownerTotals, owner, byCurrency);
    addAmount(byCurrency, currency, amount);
  }
  return { depositsByCurrency, withdrawalsByCurrency, ownerTotals };
}

export default function CashflowEditor({
  snapshot,
  snapIdx,
  baseCurrency,
  displayCurrencies,
  persons,
  addCashflow,
  updateCashflow,
  removeCashflow,
  periodStartDate,
  privacy = false,
}) {
  const [expanded, setExpanded] = usePersistedState(
    "meridian:networth:layout:cashflowExpanded",
    false
  );
  const [lastOwner, setLastOwner] = usePersistedState(
    "meridian:networth:layout:cashflowLastOwner",
    null
  );
  const cashflows = snapshot?.cashflows || [];
  const currencies = (displayCurrencies?.length ? displayCurrencies : [baseCurrency || "EUR"]).map(
    (cur) => String(cur).toUpperCase()
  );
  const personList = Array.isArray(persons) ? persons : [];

  if (snapIdx == null || snapIdx < 0) return null;

  const { depositsByCurrency, withdrawalsByCurrency, ownerTotals } = summarizeCashflows(cashflows);
  const nonZeroEntries = (totals) =>
    Object.entries(totals || {})
      .filter(([, amount]) => amount !== 0)
      .sort(([left], [right]) => left.localeCompare(right));
  const ownerKeys = Object.keys(ownerTotals).filter(
    (owner) => nonZeroEntries(getRecordValue(ownerTotals, owner, {})).length > 0
  );
  const showOwnerBreakdown =
    ownerKeys.length > 1 || (ownerKeys.length === 1 && ownerKeys[0] !== "");
  const hasPeriod = Boolean(periodStartDate && snapshot?.date);

  return (
    <div
      style={{
        marginTop: 16,
        background: C.panel,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        overflow: "hidden",
      }}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        style={{
          width: "100%",
          padding: "10px 14px",
          background: "transparent",
          border: "none",
          borderBottom: expanded ? `1px solid ${C.border}` : "none",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          color: C.text,
          ...sans,
          fontSize: 13,
          fontWeight: 510,
          letterSpacing: "normal",
          outlineOffset: -2,
        }}
      >
        <span>
          {T.netWorth.cashflows?.title || "Cashflows for this period"}
          <span style={{ color: C.textDim, marginLeft: 8, fontWeight: 400 }}>
            {cashflows.length}{" "}
            {cashflows.length === 1
              ? T.netWorth.cashflows?.entry || "entry"
              : T.netWorth.cashflows?.entries || "entries"}
          </span>
        </span>
        <span style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          {privacy && cashflows.length > 0 && (
            <span style={{ color: C.textDim, ...mono, fontSize: 12 }}>•••</span>
          )}
          {!privacy &&
            showOwnerBreakdown &&
            ownerKeys.flatMap((owner) =>
              nonZeroEntries(getRecordValue(ownerTotals, owner, {})).map(([currency, amount]) => (
                <span
                  key={`${owner || "joint"}-${currency}`}
                  style={{
                    color: amount >= 0 ? C.accent3 : C.danger,
                    ...mono,
                    fontSize: 11,
                    opacity: 0.85,
                  }}
                >
                  {owner || T.netWorth.cashflows?.joint || "Joint"} {amount >= 0 ? "+" : ""}
                  {fmtAmount(amount)} {currency}
                </span>
              ))
            )}
          {!privacy &&
            !showOwnerBreakdown &&
            nonZeroEntries(depositsByCurrency).map(([currency, amount]) => (
              <span key={`deposit-${currency}`} style={{ color: C.accent3, ...mono, fontSize: 12 }}>
                +{fmtAmount(amount)} {currency}
              </span>
            ))}
          {!privacy &&
            !showOwnerBreakdown &&
            nonZeroEntries(withdrawalsByCurrency).map(([currency, amount]) => (
              <span
                key={`withdrawal-${currency}`}
                style={{ color: C.danger, ...mono, fontSize: 12 }}
              >
                {fmtAmount(amount)} {currency}
              </span>
            ))}
          <span style={{ color: C.textDim, fontSize: 14 }}>{expanded ? "−" : "+"}</span>
        </span>
      </button>

      {expanded && (
        <div style={{ padding: 12 }}>
          {cashflows.length === 0 ? (
            <div
              style={{
                color: C.textDim,
                fontSize: 13,
                ...sans,
                marginBottom: 8,
                padding: "8px 4px",
              }}
            >
              {T.netWorth.cashflows?.empty ||
                "No cashflows recorded. Add deposits or withdrawals so TWR/XIRR can separate them from market returns."}
            </div>
          ) : (
            <div
              role="region"
              aria-label={T.netWorth.cashflows?.tableRegion || "Cashflow entries"}
              tabIndex={0}
              style={{ maxWidth: "100%", overflowX: "auto" }}
            >
              <table
                className="networth-cashflow-table"
                style={{ width: "100%", borderCollapse: "collapse", ...mono, fontSize: 13 }}
              >
                <thead>
                  <tr>
                    <th style={thStyle()}>{T.netWorth.cashflows?.date || "Date"}</th>
                    <th style={{ ...thStyle(), textAlign: "right" }}>
                      {T.netWorth.cashflows?.amount || "Amount"}
                      <InfoTip
                        text={T.netWorth.cashflows.amountInfo}
                        label={T.netWorth.cashflows.amount}
                      />
                    </th>
                    <th style={thStyle()}>{T.netWorth.cashflows?.currency || "Cur"}</th>
                    <th style={thStyle()}>{T.netWorth.cashflows?.owner || "Owner"}</th>
                    <th style={thStyle()}>{T.netWorth.cashflows?.note || "Note"}</th>
                    <th style={{ ...thStyle(), width: 32 }} />
                  </tr>
                </thead>
                <tbody>
                  {cashflows.map((cf, i) => {
                    const cfCurrency = String(cf.currency || baseCurrency || "EUR").toUpperCase();
                    return (
                      <tr key={cf.id}>
                        <td style={tdStyle()}>
                          {privacy ? (
                            <PrivacyValue />
                          ) : (
                            <CashflowDateInput
                              cashflow={cf}
                              openDate={periodStartDate}
                              closeDate={snapshot?.date}
                              onCommit={(date) => updateCashflow(snapIdx, i, { date })}
                            />
                          )}
                        </td>
                        <td style={{ ...tdStyle(), textAlign: "right" }}>
                          {privacy ? (
                            <PrivacyValue />
                          ) : (
                            <CashflowAmountInput
                              cashflow={cf}
                              onCommit={(amount) => updateCashflow(snapIdx, i, { amount })}
                              style={{
                                ...inputStyle(),
                                textAlign: "right",
                                width: 110,
                                color:
                                  cf.amount > 0 ? C.accent3 : cf.amount < 0 ? C.danger : C.text,
                              }}
                            />
                          )}
                        </td>
                        <td style={tdStyle()}>
                          {privacy ? (
                            <PrivacyValue />
                          ) : (
                            <select
                              aria-label={T.netWorth.cashflows?.currency || "Currency"}
                              value={cfCurrency}
                              onChange={(e) =>
                                updateCashflow(snapIdx, i, {
                                  currency: e.target.value.toUpperCase(),
                                })
                              }
                              style={{ ...inputStyle(), width: 64 }}
                            >
                              {currencies.map((cur) => (
                                <option key={cur} value={cur}>
                                  {cur}
                                </option>
                              ))}
                              {!currencies.includes(cfCurrency) && (
                                <option value={cfCurrency}>{cfCurrency}</option>
                              )}
                            </select>
                          )}
                        </td>
                        <td style={tdStyle()}>
                          {privacy ? (
                            <PrivacyValue />
                          ) : (
                            <select
                              aria-label={T.netWorth.cashflows?.owner || "Owner"}
                              value={cf.owner || ""}
                              onChange={(e) => {
                                const owner = e.target.value;
                                updateCashflow(snapIdx, i, { owner });
                                setLastOwner(owner);
                              }}
                              title={
                                T.netWorth.cashflows?.ownerHint ||
                                "Whose salary / transfer this is. Joint = no specific owner."
                              }
                              style={{ ...inputStyle(), width: 96 }}
                            >
                              <option value="">{T.netWorth.cashflows?.joint || "Joint"}</option>
                              {personList.map((p) => (
                                <option key={p} value={p}>
                                  {p}
                                </option>
                              ))}
                              {cf.owner && !personList.includes(cf.owner) && (
                                <option value={cf.owner}>{cf.owner}</option>
                              )}
                            </select>
                          )}
                        </td>
                        <td style={tdStyle()}>
                          {privacy ? (
                            <PrivacyValue />
                          ) : (
                            <input
                              type="text"
                              className="networth-cashflow-note"
                              aria-label={T.netWorth.cashflows?.note || "Note"}
                              value={cf.note || ""}
                              onChange={(e) => updateCashflow(snapIdx, i, { note: e.target.value })}
                              placeholder={
                                T.netWorth.cashflows?.notePlaceholder || "Salary, transfer…"
                              }
                              style={{ ...inputStyle(), width: "100%" }}
                            />
                          )}
                        </td>
                        <td style={{ ...tdStyle(), textAlign: "center" }}>
                          {!privacy && (
                            <button
                              type="button"
                              onClick={() => removeCashflow(snapIdx, i)}
                              title={T.common?.delete || "Delete"}
                              aria-label={`${T.common?.delete || "Delete"} ${T.netWorth.cashflows.entry}`}
                              style={{
                                background: "transparent",
                                border: `1px solid ${C.border}`,
                                color: C.textDim,
                                borderRadius: 4,
                                width: 24,
                                height: 24,
                                cursor: "pointer",
                                ...mono,
                                fontSize: 13,
                                lineHeight: 1,
                              }}
                            >
                              ×
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {!privacy && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
              <button
                type="button"
                disabled={!hasPeriod}
                onClick={() =>
                  addCashflow(snapIdx, {
                    amount: 0,
                    currency: baseCurrency || "EUR",
                    date: snapshot?.date || new Date().toISOString().slice(0, 10),
                    owner: lastOwner,
                  })
                }
                title={!hasPeriod ? T.netWorth.cashflows?.noPeriod : undefined}
                style={{ ...btnStyle(C.accent3), opacity: hasPeriod ? 1 : 0.45 }}
              >
                + {T.netWorth.cashflows?.addDeposit || "Add cashflow"}
              </button>
              {personList.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={!hasPeriod}
                  onClick={() => {
                    addCashflow(snapIdx, {
                      amount: 0,
                      currency: baseCurrency || "EUR",
                      date: snapshot?.date || new Date().toISOString().slice(0, 10),
                      owner: p,
                    });
                    setLastOwner(p);
                  }}
                  style={{ ...btnStyle(C.iris), opacity: hasPeriod ? 1 : 0.45 }}
                  title={
                    !hasPeriod
                      ? T.netWorth.cashflows?.noPeriod
                      : T.netWorth.cashflows?.addForOwner?.replace?.("{owner}", p) ||
                        `Add cashflow for ${p}`
                  }
                >
                  + {p}
                </button>
              ))}
            </div>
          )}

          {!privacy && !hasPeriod && (
            <div role="status" style={{ marginTop: 8, color: C.textDim, fontSize: 11, ...sans }}>
              {T.netWorth.cashflows?.noPeriod}
            </div>
          )}

          <div
            style={{
              marginTop: 8,
              fontSize: 11,
              color: C.muted,
              ...sans,
              lineHeight: 1.5,
            }}
          >
            {T.netWorth.cashflows?.help ||
              "Positive = deposit, negative = withdrawal. Cashflows are matched to the period ending at this snapshot. TWR strips them out (portfolio performance); XIRR uses their dates and amounts (your money-weighted return)."}
          </div>
        </div>
      )}
    </div>
  );
}

function PrivacyValue() {
  return <span aria-label={T.netWorth.privacy.hiddenValue}>•••</span>;
}

function fmtAmount(v) {
  const amount = Number(v);
  if (v == null || !Number.isFinite(amount)) return "—";
  const abs = Math.abs(amount);
  const sign = amount < 0 ? "−" : "";
  const scale = abs >= 1e6 ? 1e6 : abs >= 1e3 ? 1e3 : 1;
  const digits = scale === 1e6 ? 2 : scale === 1e3 ? 1 : 0;
  const suffix = scale === 1e6 ? "M" : scale === 1e3 ? "K" : "";
  const formatted = new Intl.NumberFormat(getActiveLocale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(abs / scale);
  return `${sign}${formatted}${suffix}`;
}

const thStyle = () => ({
  textAlign: "left",
  padding: "4px 6px",
  fontSize: 11,
  letterSpacing: "normal",
  color: C.muted,
  borderBottom: `1px solid ${C.border}`,
  ...mono,
  fontWeight: 400,
});

const tdStyle = () => ({
  padding: "4px 6px",
  borderBottom: `1px solid ${C.border}`,
});

const inputStyle = () => ({
  background: C.inputBg,
  border: `1px solid ${C.border}`,
  borderRadius: 3,
  color: C.text,
  ...mono,
  fontSize: 12,
  padding: "3px 6px",
  outline: "none",
});

const btnStyle = (color) => ({
  padding: "5px 12px",
  background: `${color}18`,
  border: `1px solid ${color}66`,
  borderRadius: 4,
  color: color,
  cursor: "pointer",
  ...sans,
  fontSize: 12,
  fontWeight: 510,
  letterSpacing: "normal",
});
