import { C, mono } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import { formatPercent } from "./formatPercent";

export default function ReturnsBreakdownTable({ perPeriod, baseCurrency, privacy }) {
  if (!perPeriod || perPeriod.length === 0) return null;

  const cur = baseCurrency || "EUR";
  const fmt = (v) => (privacy ? "•••" : fmtCur(v, cur));
  const fmtP = (v) => {
    if (v == null || isNaN(v)) return "—";
    if (privacy) return "•••";
    return formatPercent(v, { fractionDigits: 2, showPositiveSign: true });
  };

  return (
    <div
      style={{
        background: C.panel,
        border: `1px solid ${C.border}`,
        borderRadius: 6,
        padding: 12,
        overflowX: "auto",
      }}
    >
      <table style={{ width: "100%", borderCollapse: "collapse", ...mono, fontSize: 13 }}>
        <thead>
          <tr>
            <th style={thStyle()}>{T.netWorth.returns?.period || "Period"}</th>
            <th style={{ ...thStyle(), textAlign: "right" }}>
              {T.netWorth.returns?.open || "Open"}
            </th>
            <th style={{ ...thStyle(), textAlign: "right" }}>
              {T.netWorth.returns?.close || "Close"}
            </th>
            <th style={{ ...thStyle(), textAlign: "right" }}>
              {T.netWorth.returns?.netFlow || "Net flow"}
            </th>
            <th style={{ ...thStyle(), textAlign: "right" }}>{T.netWorth.returns?.twr || "TWR"}</th>
            <th style={{ ...thStyle(), textAlign: "right" }}>
              {T.netWorth.returns?.simple || "Simple"}
            </th>
          </tr>
        </thead>
        <tbody>
          {perPeriod.map((p, i) => {
            const periodLabel = `${labelOf(p.openDate)} → ${labelOf(p.closeDate)}`;
            const isNull = p.r == null || !Number.isFinite(p.r);
            return (
              <tr key={i}>
                <td style={tdStyle()}>
                  {periodLabel}
                  {isNull && (
                    <span
                      style={{
                        color: C.accent2,
                        marginLeft: 6,
                        fontSize: 11,
                      }}
                      title={
                        T.netWorth.returns?.excludedReason ||
                        "Sub-period excluded from TWR (open value ≤ 0)."
                      }
                    >
                      ⚠
                    </span>
                  )}
                </td>
                <td style={{ ...tdStyle(), textAlign: "right" }}>{fmt(p.openValue)}</td>
                <td style={{ ...tdStyle(), textAlign: "right" }}>{fmt(p.closeValue)}</td>
                <td
                  style={{
                    ...tdStyle(),
                    textAlign: "right",
                    color: privacy
                      ? C.textDim
                      : p.netFlow > 0
                        ? C.accent3
                        : p.netFlow < 0
                          ? C.danger
                          : C.textDim,
                  }}
                >
                  {p.netFlow ? fmt(p.netFlow) : "—"}
                </td>
                <td
                  style={{
                    ...tdStyle(),
                    textAlign: "right",
                    color:
                      privacy || isNull
                        ? C.muted
                        : p.r > 0
                          ? C.accent3
                          : p.r < 0
                            ? C.danger
                            : C.text,
                    fontWeight: 510,
                  }}
                >
                  {isNull ? "—" : fmtP(p.r)}
                </td>
                <td
                  style={{
                    ...tdStyle(),
                    textAlign: "right",
                    color: C.textDim,
                  }}
                >
                  {fmtP(p.simpleReturn)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function fmtCur(v, currency) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const compact = Math.abs(Number(v)) >= 1000;
  return new Intl.NumberFormat(getActiveLocale(), {
    style: "currency",
    currency,
    notation: compact ? "compact" : "standard",
    minimumFractionDigits: compact ? 1 : 0,
    maximumFractionDigits: compact ? 1 : 0,
  }).format(Number(v));
}

function labelOf(d) {
  if (!d) return "";
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return "";
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${dt.getUTCFullYear().toString().slice(2)}`;
}

const thStyle = () => ({
  textAlign: "left",
  padding: "3px 8px",
  fontSize: 12,
  letterSpacing: "normal",
  color: C.muted,
  borderBottom: `1px solid ${C.border}`,
  ...mono,
  fontWeight: 400,
});

const tdStyle = () => ({
  padding: "2px 8px",
  borderBottom: `1px solid ${C.border}`,
  fontSize: 13,
  ...mono,
  color: C.text,
});
