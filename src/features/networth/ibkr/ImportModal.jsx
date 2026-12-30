import { useEffect, useId, useMemo, useState } from "react";
import { C, mono, sans } from "../../../theme";
import { getActiveLocale, T } from "../../../i18n";
import { computeImportDiff, importChangeFlags } from "./diff";
import { reconcileNav } from "./reconcile";
import { findSnapshotBrokerImportConflict, ibkrImportDatesAreValid } from "./planIdentity";
import useModalFocus from "../../../components/ui/useModalFocus";

const CREATE_CLASS = "control:create-asset-class";

function rowKey(row, idx) {
  return `${row?.ticker || "row"}|${row?.currency || ""}|${idx}`;
}

function formatQty(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "-";
  return new Intl.NumberFormat(getActiveLocale(), { maximumFractionDigits: 6 }).format(n);
}

function formatMoney(value, currency) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "-";
  try {
    return new Intl.NumberFormat(getActiveLocale(), {
      style: "currency",
      currency: currency || "USD",
      maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2,
    }).format(n);
  } catch {
    return `${n.toLocaleString(getActiveLocale(), { maximumFractionDigits: 2 })} ${currency || ""}`.trim();
  }
}

function describeCashChange(account, incomingAmount, incomingCurrency) {
  const storedCash = account?.cash;
  const finiteStoredCash = typeof storedCash === "number" && Number.isFinite(storedCash);
  const beforeKnown = finiteStoredCash && (storedCash !== 0 || account?.cashKnown === true);
  const beforeCurrency = String(
    account?.cashCurrency || account?.baseCurrency || incomingCurrency || "EUR"
  ).toUpperCase();
  const afterAmount = Number(incomingAmount);
  const changed =
    Number.isFinite(afterAmount) &&
    (!beforeKnown ||
      Math.abs(storedCash - afterAmount) > 0.01 ||
      beforeCurrency !== incomingCurrency);
  return {
    beforeAmount: beforeKnown ? storedCash : null,
    beforeCurrency,
    beforeKnown,
    afterAmount,
    changed,
  };
}

function template(text, values) {
  return String(text || "").replace(/\{(\w+)\}/g, (_, key) => values[key] ?? "");
}

function classNameKey(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function classOptionsFrom(account, availableAssetClasses) {
  const options = [];
  const seen = new Set();
  const push = (choice, name, identity) => {
    if (!choice || !name || !identity || seen.has(identity)) return;
    seen.add(identity);
    options.push({
      token: `asset-class-option-${options.length}`,
      name,
      choice,
    });
  };

  const accountClasses = account?.assetClasses || [];
  for (const cls of accountClasses) {
    if (!cls?.id) continue;
    push({ kind: "existing", assetClassId: cls.id }, cls.name, `existing:${String(cls.id)}`);
  }
  for (const cls of availableAssetClasses || []) {
    const name = typeof cls === "string" ? cls : cls?.name;
    const nameKey = classNameKey(name);
    if (!nameKey) continue;
    const accountClass = accountClasses.find(
      (candidate) =>
        (cls?.id && candidate?.id === cls.id) || classNameKey(candidate?.name) === nameKey
    );
    if (accountClass?.id) {
      push(
        { kind: "existing", assetClassId: accountClass.id },
        accountClass.name,
        `existing:${String(accountClass.id)}`
      );
    } else {
      push({ kind: "create", name }, name, `create:${nameKey}`);
    }
  }

  return options;
}

function HeaderStat({ label, value, privacy = false }) {
  return (
    <span style={{ color: C.textDim, ...mono, fontSize: 12 }}>
      {label}:{" "}
      <span style={{ color: C.text }}>{privacy ? "\u2022\u2022\u2022" : value || "-"}</span>
    </span>
  );
}

function NavReconciliationBanner({ result, currency, labels, privacy = false }) {
  const navLabels = labels?.navReconcile || {};
  let message = "";

  if (result?.status === "ok") {
    message = navLabels.ok;
  } else if (result?.status === "warn") {
    message = template(navLabels.warn, {
      ourSubtotal: formatMoney(result.ourSubtotal, currency),
      expected: formatMoney(result.expected, currency),
      delta: formatMoney(result.delta, currency),
    });
  } else if (result?.missingBaseCurrency) {
    message = navLabels.unavailableBaseCurrency || navLabels.unavailable;
  } else if (result?.missingCash) {
    message = navLabels.unavailableCash || navLabels.unavailable;
  } else if (result?.ambiguousFxCurrencies?.length > 0) {
    message = template(
      navLabels.unavailableAmbiguousFx ||
        "NAV reconciliation unavailable: conflicting FX paths for {currencies}",
      {
        currencies: result.ambiguousFxCurrencies.join(", "),
      }
    );
  } else if (result?.missingFxCurrencies?.length > 0) {
    message = template(navLabels.unavailableFx, {
      currencies: result.missingFxCurrencies.join(", "),
    });
  }

  if (!message) return null;
  if (privacy) {
    const privateStatus =
      result?.status === "ok"
        ? navLabels.privateOk
        : result?.status === "warn"
          ? navLabels.privateAttention
          : navLabels.privateUnavailable;
    message = `${labels?.nav || "NAV"}: ${privateStatus}`;
  }

  const tone =
    result?.status === "warn" ? C.accent2 : result?.status === "ok" ? C.accent3 : C.muted;

  return (
    <div
      data-testid="ibkr-nav-reconcile-banner"
      style={{
        marginBottom: 10,
        padding: "8px 10px",
        border: `1px solid ${tone}55`,
        background: tone + "14",
        borderRadius: 6,
        color: result?.status === "warn" ? C.text : C.textDim,
        ...mono,
        fontSize: 11,
      }}
    >
      {message}
    </div>
  );
}

function Section({ id, title, count, expanded, onToggle, children, privacy = false }) {
  return (
    <div style={{ borderTop: `1px solid ${C.border}` }}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => onToggle(id)}
        style={{
          width: "100%",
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
          {title} ({privacy ? "\u2022\u2022\u2022" : count})
        </span>
        <span style={{ color: C.textDim, ...mono }}>{expanded ? "-" : "+"}</span>
      </button>
      {expanded && <div style={{ paddingBottom: 10 }}>{children}</div>}
    </div>
  );
}

function ChangeCell({
  label,
  before,
  after,
  currency,
  changed,
  beforeUnavailable = false,
  privacy = false,
}) {
  return (
    <div style={{ minWidth: 118 }}>
      <div style={{ color: C.muted, fontSize: 10, textTransform: "uppercase", ...mono }}>
        {label}
      </div>
      <div
        style={{
          color: !privacy && changed ? C.accent2 : C.textDim,
          fontSize: 12,
          ...mono,
          whiteSpace: "nowrap",
        }}
      >
        {privacy ? (
          "\u2022\u2022\u2022"
        ) : (
          <>
            {beforeUnavailable
              ? T.common?.unavailable || "Unavailable"
              : currency
                ? formatMoney(before, currency)
                : formatQty(before)}
            {changed && (
              <>
                <span style={{ color: C.muted }}> {"->"} </span>
                <span style={{ color: C.text }}>
                  {currency ? formatMoney(after, currency) : formatQty(after)}
                </span>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function PositionLabel({ row, privacy = false }) {
  return (
    <div style={{ minWidth: 92 }}>
      <div style={{ color: C.text, fontWeight: 590, ...mono, fontSize: 13 }}>
        {privacy ? "\u2022\u2022\u2022" : row.ticker}
      </div>
      <div style={{ color: C.textDim, ...mono, fontSize: 11 }}>
        {privacy
          ? "\u2022\u2022\u2022"
          : `${row.currency}${row.assetCategory ? ` · ${row.assetCategory}` : ""}`}
      </div>
    </div>
  );
}

const rowStyle = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "8px 10px",
  border: `1px solid ${C.border}`,
  borderRadius: 6,
  marginBottom: 6,
  background: C.bg,
};

const inputStyle = {
  background: C.inputBg,
  border: `1px solid ${C.border}`,
  borderRadius: 4,
  color: C.text,
  ...mono,
  fontSize: 12,
  padding: "5px 7px",
  outline: "none",
};

export default function ImportModal({
  open,
  onClose,
  account,
  snapshotAccounts,
  parsed,
  allHoldings,
  availableAssetClasses,
  onApply,
  applyOutcome,
  diff: suppliedDiff,
  target,
  privacy = false,
}) {
  const titleId = useId();
  const dialogRef = useModalFocus({ active: Boolean(open && parsed), onClose });
  const diff = useMemo(
    () => suppliedDiff || computeImportDiff(parsed?.positions || [], allHoldings || []),
    [allHoldings, parsed, suppliedDiff]
  );
  const classOptions = useMemo(
    () => classOptionsFrom(account, availableAssetClasses),
    [account, availableAssetClasses]
  );
  const classOptionByToken = useMemo(
    () => new Map(classOptions.map((option) => [option.token, option])),
    [classOptions]
  );
  const labels = T.netWorth.ibkr || {};
  const reconciliationCurrency = String(parsed?.baseCurrency || "")
    .trim()
    .toUpperCase();
  const currencyReady = /^[A-Z]{3}$/.test(reconciliationCurrency);
  const navReconciliation = useMemo(
    () =>
      reconcileNav({
        nav: parsed?.nav,
        positions: parsed?.positions || [],
        cashBase: parsed?.cashBase,
        baseCurrency: reconciliationCurrency,
        fxRates: parsed?.statementFxRates || {},
      }),
    [parsed, reconciliationCurrency]
  );
  const [expanded, setExpanded] = useState({ cash: true, matched: true, new: true, removed: true });
  const [classChoices, setClassChoices] = useState(new Map());
  const [removedActions, setRemovedActions] = useState(new Map());
  const [newClassDrafts, setNewClassDrafts] = useState(new Map());
  const [firstLinkConfirmed, setFirstLinkConfirmed] = useState(false);
  const [applyRequestId, setApplyRequestId] = useState(null);
  const [applyError, setApplyError] = useState("");

  useEffect(() => {
    if (!open) return;
    setExpanded({ cash: true, matched: true, new: true, removed: true });
    setClassChoices(new Map());
    setRemovedActions(new Map());
    setNewClassDrafts(new Map());
    setFirstLinkConfirmed(false);
    setApplyRequestId(null);
    setApplyError("");
  }, [open, parsed]);

  useEffect(() => {
    if (!applyRequestId || applyOutcome?.requestId !== applyRequestId) return;
    if (applyOutcome.status === "applied") {
      onClose();
    } else {
      setApplyError(labels.stalePreview || "This preview is stale. Review the import again.");
    }
    setApplyRequestId(null);
  }, [applyOutcome, applyRequestId, labels.stalePreview, onClose]);

  if (!open || !parsed) return null;

  const toggleSection = (id) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  const setChoice = (key, value) => {
    setClassChoices((prev) => {
      const next = new Map(prev);
      next.set(key, value);
      return next;
    });
  };
  const setDraft = (key, value) => {
    setNewClassDrafts((prev) => {
      const next = new Map(prev);
      next.set(key, value);
      return next;
    });
  };
  const setRemovedAction = (key, value) => {
    setRemovedActions((prev) => {
      const next = new Map(prev);
      next.set(key, value);
      return next;
    });
  };

  const newRowsReady = diff.new.every(({ csv }, idx) => {
    const key = rowKey(csv, idx);
    const token = classChoices.get(key);
    if (!token) return false;
    if (token === CREATE_CLASS) return Boolean((newClassDrafts.get(key) || "").trim());
    return classOptionByToken.has(token);
  });
  const allRemovedDelete = diff.removed.every(({ holding }, idx) => {
    const key = rowKey(holding, idx);
    return removedActions.get(key) === "delete";
  });
  const boundAccountId =
    account?.brokerBinding?.provider === "ibkr" ? account.brokerBinding.accountId : null;
  const snapshotConflict = findSnapshotBrokerImportConflict(snapshotAccounts, account?.id, {
    provider: "ibkr",
    providerAccountId: parsed.accountId,
    statementId: parsed.statementId,
  });
  const accountReady = boundAccountId
    ? Boolean(parsed.accountId) && parsed.accountId === boundAccountId
    : Boolean(parsed.accountId) && firstLinkConfirmed && !snapshotConflict;
  const dateReady = ibkrImportDatesAreValid(target?.snapshotDate, parsed.statementDate);
  const datesDiffer = dateReady && parsed.statementDate !== target.snapshotDate;
  const parseReady = Array.isArray(parsed.warnings) && parsed.warnings.length === 0;
  const reconciliationReady = navReconciliation.status === "ok";
  const cashReady = Number.isFinite(parsed.cashBase);
  const deliveryReady =
    Boolean(parsed.statementId) && !(account?.appliedImportIds || []).includes(parsed.statementId);
  const applyReady =
    newRowsReady &&
    allRemovedDelete &&
    accountReady &&
    dateReady &&
    parseReady &&
    reconciliationReady &&
    cashReady &&
    currencyReady &&
    deliveryReady &&
    !snapshotConflict;

  const blockingReason = [
    [!parsed.accountId, labels.accountMissing],
    [!accountReady, boundAccountId ? labels.accountMismatch : labels.confirmAccount],
    [!dateReady, labels.invalidImportDates],
    [!currencyReady, labels.errorBaseCurrencyMissing],
    [!cashReady, labels.cashMissing],
    [!parseReady, labels.reviewParserWarnings],
    [!reconciliationReady, labels.reviewReconciliation],
    [!deliveryReady, parsed.statementId ? labels.alreadyImported : labels.errorIdentityUnavailable],
    [!newRowsReady, labels.chooseClasses],
    [!allRemovedDelete, labels.reviewDeletions],
  ].find(([blocked]) => blocked)?.[1];

  const cashChange = describeCashChange(account, parsed.cashBase, reconciliationCurrency);
  const cashWillChange = Number.isFinite(parsed.cashBase) && currencyReady && cashChange.changed;

  const applyCount =
    (cashWillChange ? 1 : 0) +
    diff.matched.filter((row) => row.hasDelta).length +
    diff.matched.reduce((count, row) => count + (row.duplicateHoldingIds?.length || 0), 0) +
    diff.new.length +
    diff.removed.filter(({ holding }, idx) => {
      const key = rowKey(holding, idx);
      return (removedActions.get(key) || "keep") === "delete";
    }).length;

  const applyLabel = privacy
    ? labels.applyPrivate || "Apply imports"
    : (labels.applyButton || "Apply {n} imports").replace("{n}", String(applyCount));

  const handleApply = () => {
    if (!applyReady) return;
    const plan = {
      matched: diff.matched.map(({ holding, csv, duplicateHoldingIds = [] }) => ({
        holdingId: holding.id,
        duplicateHoldingIds,
        patch: {
          qty: csv.qty,
          costBasis: csv.costBasis,
          currentValue: csv.currentValue,
        },
      })),
      new: diff.new.map(({ csv }, idx) => {
        const key = rowKey(csv, idx);
        const token = classChoices.get(key);
        const classChoice =
          token === CREATE_CLASS
            ? { kind: "create", name: (newClassDrafts.get(key) || "").trim() }
            : classOptionByToken.get(token)?.choice;
        return {
          ticker: csv.ticker,
          currency: csv.currency,
          qty: csv.qty,
          costBasis: csv.costBasis,
          currentValue: csv.currentValue,
          classChoice,
        };
      }),
      removed: diff.removed.flatMap(({ holding }, idx) => {
        const key = rowKey(holding, idx);
        return (removedActions.get(key) || "keep") === "delete"
          ? [{ holdingId: holding.id, action: "delete" }]
          : [];
      }),
      cash: {
        amount: parsed.cashBase,
        currency: reconciliationCurrency,
      },
      trust: {
        ...target,
        provider: "ibkr",
        providerAccountId: parsed.accountId,
        statementId: parsed.statementId,
        statementDate: parsed.statementDate,
        baseCurrency: reconciliationCurrency,
        expectedNav: parsed.nav?.expected,
        statementFxRates: { ...parsed.statementFxRates },
        firstLinkConfirmed: !boundAccountId && firstLinkConfirmed,
        parseComplete: parseReady,
        reconciliationStatus: navReconciliation.status,
      },
    };
    setApplyError("");
    const requestId = onApply(plan);
    if (!requestId) {
      setApplyError(labels.stalePreview || "This preview is stale. Review the import again.");
      return;
    }
    setApplyRequestId(requestId);
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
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
        style={{
          width: "min(960px, 96vw)",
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
          <div style={{ flex: 1 }}>
            <h2
              id={titleId}
              style={{
                margin: 0,
                color: C.text,
                ...sans,
                fontSize: 18,
                fontWeight: 590,
                letterSpacing: "normal",
              }}
            >
              {labels.modalTitle || "Import IBKR Statement"}
            </h2>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 8 }}>
              <HeaderStat
                label={labels.account || "Account"}
                value={parsed.accountId}
                privacy={privacy}
              />
              <HeaderStat
                label={labels.base || "Base"}
                value={parsed.baseCurrency}
                privacy={privacy}
              />
              <HeaderStat
                label={labels.date || "Date"}
                value={parsed.statementDate}
                privacy={privacy}
              />
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={iconButtonStyle}
            aria-label={labels.close || "Close"}
          >
            x
          </button>
        </div>

        <NavReconciliationBanner
          result={navReconciliation}
          currency={reconciliationCurrency}
          labels={labels}
          privacy={privacy}
        />

        {datesDiffer && (
          <div
            data-testid="ibkr-date-warning"
            role="status"
            style={{
              marginBottom: 10,
              padding: "8px 10px",
              border: `1px solid ${C.accent2}55`,
              background: C.accent2 + "14",
              borderRadius: 6,
              color: C.accent2,
              ...sans,
              fontSize: 11,
              lineHeight: 1.5,
            }}
          >
            {privacy
              ? labels.dateMismatchPrivate
              : template(labels.dateMismatch, {
                  statementDate: parsed.statementDate,
                  snapshotDate: target.snapshotDate,
                })}
          </div>
        )}

        {!boundAccountId && (
          <div style={{ marginBottom: 10 }}>
            <label
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                color: C.text,
                ...sans,
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              <input
                type="checkbox"
                checked={firstLinkConfirmed}
                disabled={Boolean(snapshotConflict)}
                onChange={(event) => setFirstLinkConfirmed(event.target.checked)}
                style={{ margin: "3px 0 0", accentColor: C.accent, flexShrink: 0 }}
              />
              {privacy
                ? labels.linkAccountPrivate
                : template(labels.linkAccount, {
                    account: account?.name || labels.thisAccount,
                    brokerAccount: parsed.accountId || "—",
                  })}
            </label>
            <div style={{ marginTop: 3, color: C.textDim, ...sans, fontSize: 11, lineHeight: 1.5 }}>
              {labels.linkAccountHelp}
            </div>
          </div>
        )}

        {!applyReady && (
          <div role="alert" style={{ marginBottom: 10, color: C.danger, ...mono, fontSize: 11 }}>
            {snapshotConflict
              ? privacy
                ? labels.snapshotConflictPrivate ||
                  "This statement or broker account is already linked to another Meridian account in this snapshot."
                : template(
                    labels.snapshotConflict ||
                      "This statement or broker account is already linked to another Meridian account in this snapshot: {account}.",
                    {
                      account:
                        snapshotConflict.accountName || labels.anotherAccount || "another account",
                    }
                  )
              : blockingReason}
          </div>
        )}

        {parsed.warnings?.length > 0 && (
          <div
            style={{
              marginBottom: 10,
              padding: "8px 10px",
              border: `1px solid ${C.accent2}55`,
              background: C.accent2 + "14",
              borderRadius: 6,
              color: C.textDim,
              ...mono,
              fontSize: 11,
            }}
          >
            {privacy ? labels.warningsPresent : parsed.warnings.join(" · ")}
          </div>
        )}

        {currencyReady &&
          Number.isFinite(parsed.cashBase) &&
          (() => {
            const incomingCurrency = reconciliationCurrency;
            const accountCashCurrency = cashChange.beforeCurrency;
            const beforeAmount = cashChange.beforeAmount;
            const afterAmount = cashChange.afterAmount;
            const cashChanged = cashChange.changed;
            return (
              <Section
                id="cash"
                title={labels.sectionCash || "Cash (from Net Asset Value)"}
                count={cashChanged ? 1 : 0}
                expanded={expanded.cash}
                onToggle={toggleSection}
                privacy={privacy}
              >
                <div style={rowStyle} data-testid="ibkr-cash-row">
                  <div style={{ minWidth: 92 }}>
                    <div style={{ color: C.text, fontWeight: 590, ...mono, fontSize: 13 }}>
                      {labels.cash || "Cash"}
                    </div>
                    <div style={{ color: C.textDim, ...mono, fontSize: 11 }}>
                      {privacy
                        ? "\u2022\u2022\u2022"
                        : `${labels.nav || "NAV"} · ${incomingCurrency}`}
                    </div>
                  </div>
                  <ChangeCell
                    privacy={privacy}
                    label={labels.amount || "Amount"}
                    before={beforeAmount}
                    after={afterAmount}
                    currency={incomingCurrency}
                    changed={cashChanged}
                    beforeUnavailable={!cashChange.beforeKnown}
                  />
                  {!privacy && accountCashCurrency !== incomingCurrency && (
                    <div style={{ minWidth: 118 }}>
                      <div
                        style={{
                          color: C.muted,
                          fontSize: 10,
                          textTransform: "uppercase",
                          ...mono,
                        }}
                      >
                        {labels.currency || "Currency"}
                      </div>
                      <div
                        style={{
                          color: C.accent2,
                          fontSize: 12,
                          ...mono,
                          whiteSpace: "nowrap",
                        }}
                      >
                        <span>{accountCashCurrency}</span>
                        <span style={{ color: C.muted }}> {"->"} </span>
                        <span style={{ color: C.text }}>{incomingCurrency}</span>
                      </div>
                    </div>
                  )}
                  <span
                    style={{
                      marginLeft: "auto",
                      color: cashChanged ? C.accent2 : C.muted,
                      ...mono,
                      fontSize: 11,
                    }}
                  >
                    {privacy
                      ? "\u2022\u2022\u2022"
                      : cashChanged
                        ? labels.cashUpdate || "update"
                        : labels.cashNoChange || "no change"}
                  </span>
                </div>
              </Section>
            );
          })()}

        <Section
          id="matched"
          title={labels.sectionMatched || "Matched positions"}
          count={diff.matched.length}
          expanded={expanded.matched}
          onToggle={toggleSection}
          privacy={privacy}
        >
          {diff.matched.length === 0 ? (
            <EmptyLine label={labels.none} />
          ) : (
            diff.matched.map(({ holding, csv, hasDelta, changes, duplicateHoldings = [] }) => {
              const changeFlags = changes || importChangeFlags(holding, csv);
              const duplicateClasses = [
                ...new Set(
                  duplicateHoldings.map((duplicate) => duplicate.className).filter(Boolean)
                ),
              ].join(", ");
              return (
                <div key={holding.id || `${csv.ticker}-${csv.currency}`} style={rowStyle}>
                  <PositionLabel row={csv} privacy={privacy} />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.quantity || "Qty"}
                    before={holding.qty}
                    after={csv.qty}
                    changed={changeFlags.quantity}
                  />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.cost || "Cost"}
                    before={holding.costBasis}
                    after={csv.costBasis}
                    currency={csv.currency}
                    changed={changeFlags.costBasis}
                  />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.value || "Value"}
                    before={holding.currentValue}
                    after={csv.currentValue}
                    currency={csv.currency}
                    changed={changeFlags.currentValue}
                  />
                  <div style={{ marginLeft: "auto", display: "grid", gap: 2, justifyItems: "end" }}>
                    {hasDelta && !privacy && (
                      <span style={{ color: C.accent2, ...mono, fontSize: 11 }}>
                        {labels.update || "update"}
                      </span>
                    )}
                    {duplicateHoldings.length > 0 && (
                      <span style={{ color: C.danger, ...mono, fontSize: 10 }}>
                        {privacy
                          ? template(labels.duplicateLots, {
                              count: "•••",
                              classes: "•••",
                            })
                          : template(labels.duplicateLots, {
                              count: duplicateHoldings.length,
                              classes: duplicateClasses || "—",
                            })}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </Section>

        <Section
          id="new"
          title={labels.sectionNew || "New positions"}
          count={diff.new.length}
          expanded={expanded.new}
          onToggle={toggleSection}
          privacy={privacy}
        >
          {diff.new.length === 0 ? (
            <EmptyLine label={labels.none} />
          ) : (
            diff.new.map(({ csv }, idx) => {
              const key = rowKey(csv, idx);
              const choice = classChoices.get(key) || "";
              return (
                <div key={key} style={{ ...rowStyle, alignItems: "flex-start" }}>
                  <PositionLabel row={csv} privacy={privacy} />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.quantity || "Qty"}
                    after={csv.qty}
                    before={csv.qty}
                    changed={false}
                  />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.cost || "Cost"}
                    after={csv.costBasis}
                    before={csv.costBasis}
                    currency={csv.currency}
                    changed={false}
                  />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.value || "Value"}
                    after={csv.currentValue}
                    before={csv.currentValue}
                    currency={csv.currency}
                    changed={false}
                  />
                  <div style={{ marginLeft: "auto", display: "grid", gap: 6, minWidth: 190 }}>
                    <select
                      aria-label={(labels.assetClassFor || "Asset class for {position}").replace(
                        "{position}",
                        privacy
                          ? (labels.importedPosition || "imported position {index}").replace(
                              "{index}",
                              String(idx + 1)
                            )
                          : csv.ticker
                      )}
                      value={choice}
                      onChange={(e) => setChoice(key, e.target.value)}
                      style={inputStyle}
                    >
                      <option value="">{labels.classRequired || "Select asset class"}</option>
                      {classOptions.map((cls) => (
                        <option key={cls.token} value={cls.token}>
                          {cls.name}
                        </option>
                      ))}
                      <option value={CREATE_CLASS}>{labels.createClass || "+ Create…"}</option>
                    </select>
                    {choice === CREATE_CLASS && (
                      <input
                        aria-label={(
                          labels.newClassNameFor || "New class name for {position}"
                        ).replace(
                          "{position}",
                          privacy
                            ? (labels.importedPosition || "imported position {index}").replace(
                                "{index}",
                                String(idx + 1)
                              )
                            : csv.ticker
                        )}
                        type="text"
                        value={newClassDrafts.get(key) || ""}
                        onChange={(e) => setDraft(key, e.target.value)}
                        placeholder={labels.className || "Class name"}
                        style={inputStyle}
                      />
                    )}
                  </div>
                </div>
              );
            })
          )}
        </Section>

        <Section
          id="removed"
          title={labels.sectionRemoved || "Removed positions"}
          count={diff.removed.length}
          expanded={expanded.removed}
          onToggle={toggleSection}
          privacy={privacy}
        >
          {diff.removed.length === 0 ? (
            <EmptyLine label={labels.none} />
          ) : (
            diff.removed.map(({ holding }, idx) => {
              const key = rowKey(holding, idx);
              const deletionAcknowledged = removedActions.get(key) === "delete";
              return (
                <div key={holding.id || key} style={rowStyle}>
                  <PositionLabel row={holding} privacy={privacy} />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.quantity || "Qty"}
                    before={holding.qty}
                    after={holding.qty}
                    changed={false}
                  />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.cost || "Cost"}
                    before={holding.costBasis}
                    after={holding.costBasis}
                    currency={holding.currency}
                    changed={false}
                  />
                  <ChangeCell
                    privacy={privacy}
                    label={labels.value || "Value"}
                    before={holding.currentValue}
                    after={holding.currentValue}
                    currency={holding.currency}
                    changed={false}
                  />
                  <div style={{ marginLeft: "auto", display: "grid", gap: 4, justifyItems: "end" }}>
                    <span style={{ color: C.textDim, ...mono, fontSize: 10, maxWidth: 260 }}>
                      {labels.requiredDeletion}
                    </span>
                    <button
                      type="button"
                      aria-pressed={deletionAcknowledged}
                      aria-label={(labels.deletePosition || "Delete {position}").replace(
                        "{position}",
                        privacy
                          ? (labels.importedPosition || "imported position {index}").replace(
                              "{index}",
                              String(idx + 1)
                            )
                          : holding.ticker
                      )}
                      onClick={() => setRemovedAction(key, deletionAcknowledged ? null : "delete")}
                      style={toggleStyle(deletionAcknowledged)}
                    >
                      {labels.acknowledgeDelete || labels.actionDelete || "Delete"}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </Section>

        {applyError && (
          <div role="alert" style={{ color: C.danger, fontSize: 12, ...mono }}>
            {applyError}
          </div>
        )}

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: 8,
            borderTop: `1px solid ${C.border}`,
            paddingTop: 14,
          }}
        >
          <button type="button" onClick={onClose} style={secondaryButtonStyle}>
            {labels.cancelButton || "Cancel"}
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={!applyReady || Boolean(applyRequestId)}
            style={{
              ...primaryButtonStyle,
              opacity: applyReady && !applyRequestId ? 1 : 0.45,
              cursor: applyReady && !applyRequestId ? "pointer" : "not-allowed",
            }}
          >
            {applyRequestId ? labels.applying || "Applying…" : applyLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function EmptyLine({ label }) {
  return (
    <div style={{ color: C.textDim, ...mono, fontSize: 12, padding: "4px 0 10px" }}>
      {label || "None"}
    </div>
  );
}

const iconButtonStyle = {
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

const secondaryButtonStyle = {
  padding: "7px 14px",
  background: "transparent",
  border: `1px solid ${C.border}`,
  borderRadius: 6,
  color: C.textDim,
  cursor: "pointer",
  ...mono,
  fontSize: 12,
};

const primaryButtonStyle = {
  padding: "7px 14px",
  background: C.accent3,
  border: `1px solid ${C.accent3}`,
  borderRadius: 6,
  color: C.bg,
  ...mono,
  fontSize: 12,
  fontWeight: 590,
};

function toggleStyle(active) {
  return {
    padding: "5px 9px",
    background: active ? C.accent + "22" : "transparent",
    border: `1px solid ${active ? C.accent : C.border}`,
    color: active ? C.accent : C.textDim,
    cursor: "pointer",
    ...mono,
    fontSize: 11,
  };
}
