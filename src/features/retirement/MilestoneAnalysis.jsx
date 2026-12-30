import { useMemo } from "react";
import { formatFixed, formatRounded } from "../../utils/localeNumber";
import { C, mono, fmtCcy } from "../../theme";
import { getTranslationRevision, T } from "../../i18n";
import { INFO } from "../../constants";
import { useTheme } from "../../hooks/useTheme.jsx";
import InfoTip from "../../components/ui/InfoTip";

export function maximumSustainableWholeUnitWithdrawal(initialWealth, withdrawalMultiplier) {
  if (!(initialWealth > 0) || !(withdrawalMultiplier > 0)) return 0;
  return Math.floor(initialWealth / withdrawalMultiplier);
}

function fmtTime(months) {
  if (months == null) return "\u2014";
  const comparisonText = T.retirement.scenarios.comparison;
  if (months < 12) return `${months}${comparisonText.monthShort}`;
  return `${formatFixed(months / 12, 1)}${comparisonText.yearShort}`;
}

function probColor(prob) {
  if (prob >= 0.9) return C.success;
  if (prob >= 0.75) return C.accent3;
  if (prob >= 0.5) return C.accent2;
  return C.danger;
}

function assessment(prob) {
  if (prob >= 0.9) return T.retirement.milestone.highConfidence;
  if (prob >= 0.75) return T.retirement.milestone.likely;
  if (prob >= 0.5) return T.retirement.milestone.possible;
  return T.retirement.milestone.unlikely;
}

function MilestoneTable({
  title,
  subtitle,
  rows,
  showNeeds,
  highlightTarget,
  badgeMap,
  denomination,
  tableLabel,
}) {
  if (!rows || rows.length === 0) return null;

  const visible = rows.filter((r) => r.probability > 0.01);
  const hiddenCount = rows.length - visible.length;

  return (
    <div style={{ marginBottom: 24 }}>
      <div
        style={{
          fontSize: 13,
          color: C.textDim,
          letterSpacing: "normal",
          marginBottom: 4,
          ...mono,
        }}
      >
        {title}
      </div>
      {subtitle && (
        <div style={{ fontSize: 13, color: C.muted, marginBottom: 8, ...mono }}>{subtitle}</div>
      )}
      {hiddenCount > 0 && (
        <div role="note" style={{ fontSize: 12, color: C.muted, marginBottom: 8, ...mono }}>
          {T.retirement.milestone.lowProbabilityHidden.replace("{count}", hiddenCount)}
        </div>
      )}
      {visible.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table
            aria-label={tableLabel || title}
            style={{ width: "100%", borderCollapse: "collapse", ...mono, fontSize: 14 }}
          >
            <thead>
              <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                <th
                  style={{
                    padding: "6px 10px",
                    color: C.textDim,
                    textAlign: "left",
                    fontWeight: 510,
                  }}
                >
                  {T.retirement.milestone.target}
                </th>
                {showNeeds && (
                  <th
                    style={{
                      padding: "6px 10px",
                      color: C.textDim,
                      textAlign: "right",
                      fontWeight: 510,
                    }}
                  >
                    {T.retirement.milestone.needs}
                  </th>
                )}
                <th
                  style={{
                    padding: "6px 10px",
                    color: C.textDim,
                    textAlign: "right",
                    fontWeight: 510,
                  }}
                >
                  {T.retirement.milestone.optimistic}
                </th>
                <th
                  style={{
                    padding: "6px 10px",
                    color: C.textDim,
                    textAlign: "right",
                    fontWeight: 510,
                  }}
                >
                  {T.retirement.milestone.expected}
                </th>
                <th
                  style={{
                    padding: "6px 10px",
                    color: C.textDim,
                    textAlign: "right",
                    fontWeight: 510,
                  }}
                >
                  {T.retirement.milestone.pessimistic}
                </th>
                <th
                  style={{
                    padding: "6px 10px",
                    color: C.textDim,
                    textAlign: "right",
                    fontWeight: 510,
                  }}
                >
                  {T.retirement.milestone.probability}
                </th>
                <th
                  style={{
                    padding: "6px 10px",
                    color: C.textDim,
                    textAlign: "left",
                    fontWeight: 510,
                  }}
                >
                  {T.retirement.milestone.assessment}
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r, i) => {
                const pc = probColor(r.probability);
                const isHighlighted = highlightTarget != null && r.rawTarget === highlightTarget;
                const badge = badgeMap?.[r.rawTarget];
                return (
                  <tr
                    key={i}
                    style={{
                      borderBottom: `1px solid ${C.border}22`,
                      background: badge
                        ? badge.color + "12"
                        : isHighlighted
                          ? C.iris + "12"
                          : "none",
                    }}
                  >
                    <td
                      style={{
                        padding: "5px 10px",
                        color: badge ? badge.color : isHighlighted ? C.iris : C.text,
                      }}
                    >
                      {r.label}
                      {badge && (
                        <span
                          style={{
                            marginLeft: 6,
                            fontSize: 11,
                            color: badge.color,
                            background: badge.color + "18",
                            border: `1px solid ${badge.color}33`,
                            borderRadius: 8,
                            padding: "1px 6px",
                          }}
                        >
                          {badge.label}
                        </span>
                      )}
                      {!badge && isHighlighted && (
                        <span
                          style={{
                            marginLeft: 6,
                            fontSize: 11,
                            color: C.iris,
                            background: C.iris + "18",
                            border: `1px solid ${C.iris}33`,
                            borderRadius: 8,
                            padding: "1px 6px",
                          }}
                        >
                          {T.retirement.milestone.fiNumberLabel}
                        </span>
                      )}
                    </td>
                    {showNeeds && (
                      <td style={{ padding: "5px 10px", color: C.textDim, textAlign: "right" }}>
                        {r.portfolio_needed != null
                          ? fmtCcy(r.portfolio_needed, denomination)
                          : "\u2014"}
                      </td>
                    )}
                    <td style={{ padding: "5px 10px", color: C.success, textAlign: "right" }}>
                      {fmtTime(r.p90_months)}
                    </td>
                    <td style={{ padding: "5px 10px", color: C.text, textAlign: "right" }}>
                      {fmtTime(r.p50_months)}
                    </td>
                    <td style={{ padding: "5px 10px", color: C.accent2, textAlign: "right" }}>
                      {fmtTime(r.p10_months)}
                    </td>
                    <td style={{ padding: "5px 10px", textAlign: "right" }}>
                      <span
                        style={{
                          color: pc,
                          background: pc + "18",
                          border: `1px solid ${pc}44`,
                          borderRadius: 9999,
                          padding: "1px 8px",
                          fontSize: 13,
                        }}
                      >
                        {formatFixed(r.probability * 100, 0)}%
                      </span>
                    </td>
                    <td style={{ padding: "5px 10px", color: pc, fontSize: 13 }}>
                      {assessment(r.probability)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function MilestoneAnalysis({
  milestones,
  fiNumber,
  initialWealth,
  fiMultiple,
  denomination = "USD",
}) {
  const translationRevision = getTranslationRevision();
  const { themeName } = useTheme();
  const annualMultiple = fiMultiple ?? 30;
  const withdrawalMultiplier = annualMultiple * 12;
  const swrPct = formatFixed(100 / annualMultiple, 1);

  const equityBadgeMap = useMemo(() => {
    void translationRevision;
    void themeName;
    const out = {};
    if (fiNumber) {
      out[fiNumber] = {
        label: T.retirement.milestone.fiNumberLabel,
        color: C.iris,
      };
    }
    return out;
  }, [fiNumber, translationRevision, themeName]);

  const equityRows = useMemo(
    () =>
      milestones?.equity
        ? Object.entries(milestones.equity).map(([target, data]) => ({
            label: fmtCcy(Number(target), denomination),
            rawTarget: Number(target),
            ...data,
          }))
        : [],
    [milestones, denomination]
  );

  const withdrawalRows = useMemo(() => {
    void translationRevision;
    const rows = milestones?.withdrawal
      ? Object.entries(milestones.withdrawal).map(([target, data]) => ({
          label: `${fmtCcy(Number(target), denomination)}${T.retirement.scenarios.comparison.perMonth}`,
          rawTarget: Number(target),
          ...data,
        }))
      : [];

    if (initialWealth && withdrawalMultiplier > 0) {
      const maxWithdrawal = maximumSustainableWholeUnitWithdrawal(
        initialWealth,
        withdrawalMultiplier
      );
      if (maxWithdrawal > 0) {
        const alreadyExists = rows.some((r) => r.rawTarget === maxWithdrawal);
        if (!alreadyExists) {
          rows.unshift({
            label: `${fmtCcy(maxWithdrawal, denomination)}${T.retirement.scenarios.comparison.perMonth}`,
            rawTarget: maxWithdrawal,
            probability: 1.0,
            p90_months: 0,
            p50_months: 0,
            p10_months: 0,
            portfolio_needed: maxWithdrawal * withdrawalMultiplier,
            _isCurrentPortfolio: true,
          });
        }
      }
    }
    return rows;
  }, [milestones, initialWealth, withdrawalMultiplier, denomination, translationRevision]);

  const withdrawalBadgeMap = useMemo(() => {
    void translationRevision;
    void themeName;
    const out = {};
    if (initialWealth && withdrawalMultiplier > 0) {
      const maxW = maximumSustainableWholeUnitWithdrawal(initialWealth, withdrawalMultiplier);
      if (maxW > 0) {
        out[maxW] = {
          label: T.retirement.milestone.currentPortfolio,
          color: C.accent3,
        };
      }
    }
    return out;
  }, [initialWealth, withdrawalMultiplier, translationRevision, themeName]);

  const withdrawalSub = useMemo(() => {
    void translationRevision;
    const formattedWithdrawalMultiplier = formatRounded(withdrawalMultiplier, 4);
    const formattedAnnualMultiple = formatRounded(annualMultiple, 4);
    return T.retirement.milestone.withdrawalSub
      .replace("{multiplier}", formattedWithdrawalMultiplier)
      .replace("{multiple}", formattedAnnualMultiple)
      .replace("{swr}", swrPct);
  }, [withdrawalMultiplier, annualMultiple, swrPct, translationRevision]);

  if (!milestones) return null;

  if (equityRows.length === 0 && withdrawalRows.length === 0) return null;

  return (
    <div style={{ marginTop: 32 }}>
      <div
        style={{
          fontSize: 14,
          letterSpacing: "normal",
          color: C.iris,
          ...mono,
          borderBottom: `1px solid ${C.border}`,
          paddingBottom: 6,
          marginBottom: 16,
          display: "flex",
          alignItems: "center",
          gap: 8,
        }}
      >
        {T.retirement.milestone.title}
        <InfoTip text={INFO.milestoneAnalysis} />
      </div>

      <MilestoneTable
        title={T.retirement.milestone.equityTitle}
        subtitle={T.retirement.milestone.equitySub}
        rows={equityRows}
        showNeeds={false}
        highlightTarget={fiNumber}
        badgeMap={equityBadgeMap}
        denomination={denomination}
        tableLabel={T.retirement.milestone.equityTableLabel}
      />

      <MilestoneTable
        title={T.retirement.milestone.withdrawalTitle}
        subtitle={withdrawalSub}
        rows={withdrawalRows}
        showNeeds={true}
        badgeMap={withdrawalBadgeMap}
        denomination={denomination}
        tableLabel={T.retirement.milestone.withdrawalTableLabel}
      />
    </div>
  );
}
