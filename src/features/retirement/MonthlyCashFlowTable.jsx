import { useState, useMemo } from "react";
import { C, mono, fmt, fmtCcy } from "../../theme";
import { T } from "../../i18n";

export default function MonthlyCashFlowTable({ cashflows, baseCurrency, usage = "primary" }) {
  const [showMonthly, setShowMonthly] = useState(false);
  const isInvestment = usage === "investment";

  const FLOW_KEYS = isInvestment
    ? [
        "mortgage_payment",
        "interest",
        "principal",
        "property_tax",
        "insurance",
        "maintenance",
        "hoa",
        "total_housing_cost",
        "gross_rent",
        "effective_rent",
        "mgmt_fee",
        "rental_income_tax",
        "net_rent",
        "net_property_cf",
      ]
    : [
        "mortgage_payment",
        "interest",
        "principal",
        "property_tax",
        "insurance",
        "maintenance",
        "hoa",
        "total_housing_cost",
        "rent_equivalent",
        "net_cashflow_diff",
      ];

  const rows = useMemo(() => {
    if (!cashflows?.length) return [];
    if (showMonthly) return cashflows;
    const annual = [];
    for (let i = 0; i < cashflows.length; i += 12) {
      const chunk = cashflows.slice(i, i + 12);
      if (!chunk.length) continue;
      const last = chunk[chunk.length - 1];
      const row = { month: last.month };
      for (const k of FLOW_KEYS) {
        row[k] = chunk.reduce((s, r) => s + (r[k] || 0), 0);
      }
      row.cumulative_diff = last.cumulative_diff;
      annual.push(row);
    }
    return annual;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cashflows, showMonthly, isInvestment]);

  if (!cashflows?.length) return null;

  const tt = T.retirement.realEstate.results;
  const comparisonText = T.retirement.scenarios.comparison;
  const f = (v) => (baseCurrency ? fmtCcy(v, baseCurrency) : fmt(v));

  const sfx = showMonthly ? comparisonText.perMonth : comparisonText.perYear;

  const baseCols = [
    {
      key: "label",
      label: showMonthly ? tt.month : tt.year,
      align: "left",
      fmt: (_, r) =>
        (showMonthly ? tt.monthTick : tt.yearTick).replace(
          "{value}",
          showMonthly ? r.month : Math.round(r.month / 12)
        ),
    },
    { key: "mortgage_payment", label: `${tt.mortgage} ${sfx}`, fmt: (v) => f(v) },
    { key: "interest", label: `${tt.interest} ${sfx}`, fmt: (v) => f(v) },
    { key: "principal", label: `${tt.principal} ${sfx}`, fmt: (v) => f(v) },
    { key: "property_tax", label: `${tt.propTax} ${sfx}`, fmt: (v) => f(v) },
    { key: "insurance", label: `${tt.insurance} ${sfx}`, fmt: (v) => f(v) },
    { key: "maintenance", label: `${tt.maint} ${sfx}`, fmt: (v) => f(v) },
    { key: "hoa", label: `${tt.hoa} ${sfx}`, fmt: (v) => f(v) },
    { key: "total_housing_cost", label: `${tt.totalBuy} ${sfx}`, fmt: (v) => f(v) },
  ];

  const investmentCols = [
    { key: "gross_rent", label: `${tt.grossRent} ${sfx}`, fmt: (v) => f(v) },
    {
      key: "effective_rent",
      label: `${tt.effectiveRent} ${sfx}`,
      fmt: (v) => f(v),
    },
    { key: "mgmt_fee", label: `${tt.mgmtFee} ${sfx}`, fmt: (v) => f(v) },
    {
      key: "rental_income_tax",
      label: `${tt.rentalIncomeTax} ${sfx}`,
      fmt: (v) => f(v),
    },
    { key: "net_rent", label: `${tt.netRent} ${sfx}`, fmt: (v) => f(v) },
    {
      key: "net_property_cf",
      label: `${tt.netPropertyCf} ${sfx}`,
      fmt: (v) => f(v),
      color: (v) => (v >= 0 ? C.accent3 : C.danger),
    },
    {
      key: "cumulative_diff",
      label: tt.cumulative,
      fmt: (v) => f(v),
      color: (v) => (v >= 0 ? C.accent3 : C.danger),
    },
  ];

  const primaryCols = [
    { key: "rent_equivalent", label: `${tt.rent} ${sfx}`, fmt: (v) => f(v) },
    {
      key: "net_cashflow_diff",
      label: `${tt.netDiff} ${sfx}`,
      fmt: (v) => f(v),
      color: (v) => (v >= 0 ? C.accent3 : C.danger),
    },
    {
      key: "cumulative_diff",
      label: tt.cumulative,
      fmt: (v) => f(v),
      color: (v) => (v >= 0 ? C.accent3 : C.danger),
    },
  ];

  const cols = baseCols.concat(isInvestment ? investmentCols : primaryCols);

  const cellStyle = {
    padding: "4px 6px",
    textAlign: "right",
    whiteSpace: "nowrap",
    fontSize: 12,
  };

  return (
    <div style={{ marginBottom: 32 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8 }}>
        <div style={{ fontSize: 13, color: C.textDim, ...mono, letterSpacing: "normal" }}>
          {showMonthly ? tt.monthlyCashFlow : tt.annualCashFlow}
        </div>
        <button
          type="button"
          aria-pressed={showMonthly}
          onClick={() => setShowMonthly(!showMonthly)}
          style={{
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 6,
            background: showMonthly ? C.accent + "22" : "none",
            border: `1px solid ${showMonthly ? C.accent : C.border}`,
            color: showMonthly ? C.accent : C.textDim,
            cursor: "pointer",
            ...mono,
          }}
        >
          {showMonthly ? tt.showAnnual : tt.showMonthly}
        </button>
      </div>
      <div style={{ overflowX: "auto", borderRadius: 6, border: `1px solid ${C.border}` }}>
        <table
          aria-label={T.retirement.realEstate.results.monthlyCashFlowTableLabel}
          style={{ width: "100%", borderCollapse: "collapse", ...mono }}
        >
          <thead>
            <tr style={{ background: C.panel }}>
              {cols.map((col) => (
                <th
                  key={col.key}
                  style={{
                    ...cellStyle,
                    textAlign: col.align || "right",
                    color: C.textDim,
                    borderBottom: `1px solid ${C.border}`,
                    fontWeight: 510,
                    position: "sticky",
                    top: 0,
                    background: C.panel,
                  }}
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => (
              <tr
                key={row.month}
                style={{
                  background: idx % 2 === 0 ? "transparent" : C.panel + "40",
                }}
              >
                {cols.map((col) => {
                  const val = col.key === "label" ? null : row[col.key];
                  const display = col.key === "label" ? col.fmt(null, row) : col.fmt(val);
                  const clr = col.color ? col.color(val) : C.text;
                  return (
                    <td
                      key={col.key}
                      style={{
                        ...cellStyle,
                        textAlign: col.align || "right",
                        color: clr,
                        borderBottom: `1px solid ${C.border}22`,
                      }}
                    >
                      {display}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
