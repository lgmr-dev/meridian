import { useMemo, useState } from "react";
import { formatFixed, formatRounded } from "../../utils/localeNumber";
import { C, mono } from "../../theme";
import { T } from "../../i18n";

export default function SensitivityTable({ sensitivity }) {
  const [mortDeltaIdx, setMortDeltaIdx] = useState(1);

  const isInvestment = !!sensitivity?.[0] && "vacancy_delta" in sensitivity[0];

  const colDeltas = isInvestment ? [-0.05, 0, 0.05] : [-0.01, 0, 0.01];
  const tt = T.retirement.realEstate.results;
  const rowDeltas = [-0.01, 0, 0.01];
  const rowLabels = ["-1%", tt.base, "+1%"];
  const fmtPp = (value) => {
    const points = Number((value * 100).toFixed(1));
    return `${points > 0 ? "+" : ""}${formatRounded(points, 1)}pp`;
  };
  const appliedMortgage = (requested) =>
    sensitivity?.find((entry) => entry.mortgage_rate_delta === requested)
      ?.mortgage_rate_delta_applied;
  const mortgageLabels = rowDeltas.map((requested) => {
    if (requested === 0) return tt.base;
    const applied = appliedMortgage(requested);
    return applied == null || Math.abs(applied - requested) < 0.00005
      ? fmtPp(requested)
      : `${fmtPp(requested)} → ${fmtPp(applied)}`;
  });
  const colLabels = colDeltas.map((requested) => {
    if (requested === 0) return tt.base;
    if (!isInvestment) return fmtPp(requested);
    const entry = sensitivity?.find((candidate) => candidate.vacancy_delta === requested);
    if (
      !entry ||
      (Math.abs(entry.vacancy_delta_applied - requested) < 0.00005 &&
        Math.abs(entry.mgmt_delta_applied - requested) < 0.00005)
    ) {
      return fmtPp(requested);
    }
    return `${fmtPp(requested)} → ${tt.vacancyShort} ${fmtPp(entry.vacancy_delta_applied)} · ${tt.managementShort} ${fmtPp(entry.mgmt_delta_applied)}`;
  });

  const grid = useMemo(() => {
    if (!sensitivity?.length) return null;

    const mortDelta = rowDeltas[mortDeltaIdx];
    const filtered = sensitivity.filter((s) => Math.abs(s.mortgage_rate_delta - mortDelta) < 0.001);

    const colKey = isInvestment ? "vacancy_delta" : "investment_return_delta";
    const rows = [];
    for (const apprD of rowDeltas) {
      const row = [];
      for (const colD of colDeltas) {
        const match = filtered.find(
          (s) =>
            Math.abs(s.appreciation_delta - apprD) < 0.001 && Math.abs(s[colKey] - colD) < 0.001
        );
        row.push(match ?? null);
      }
      rows.push(row);
    }
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sensitivity, mortDeltaIdx, isInvestment]);

  if (!grid) return null;

  const cellColor = (be) => {
    if (be == null) return C.danger;
    const yr = be / 12;
    if (yr <= 10) return C.accent3;
    if (yr <= 20) return C.accent2;
    return C.danger;
  };

  const fmtBe = (be) => {
    if (be == null) return tt.never;
    return tt.yearShortValue.replace("{value}", formatFixed(be / 12, 1));
  };

  const cellStyle = {
    padding: "6px 10px",
    textAlign: "center",
    fontSize: 13,
    ...mono,
    border: `1px solid ${C.border}44`,
  };

  return (
    <div style={{ marginBottom: 32 }}>
      <div
        style={{
          fontSize: 13,
          color: C.textDim,
          ...mono,
          letterSpacing: "normal",
          marginBottom: 8,
        }}
      >
        {tt.sensitivity}
      </div>

      <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
        <span
          style={{ fontSize: 12, color: C.textDim, ...mono, alignSelf: "center", marginRight: 4 }}
        >
          {tt.mortgageRateSens}:
        </span>
        {rowDeltas.map((d, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={mortDeltaIdx === i}
            onClick={() => setMortDeltaIdx(i)}
            style={{
              padding: "3px 8px",
              borderRadius: 6,
              background: mortDeltaIdx === i ? C.accent + "22" : "none",
              border: `1px solid ${mortDeltaIdx === i ? C.accent : C.border}`,
              color: mortDeltaIdx === i ? C.accent : C.textDim,
              cursor: "pointer",
              fontSize: 12,
              ...mono,
            }}
          >
            {mortgageLabels[i]}
          </button>
        ))}
      </div>

      <div style={{ overflowX: "auto", borderRadius: 6 }}>
        <table
          aria-label={tt.sensitivityTableLabel}
          style={{ borderCollapse: "collapse", ...mono }}
        >
          <thead>
            <tr>
              <th style={{ ...cellStyle, background: C.panel, color: C.textDim }}>
                {tt.appreciation} {" · "}
                {isInvestment ? tt.vacancyMgmt : tt.investReturn}
              </th>
              {colLabels.map((l) => (
                <th key={l} style={{ ...cellStyle, background: C.panel, color: C.textDim }}>
                  {l}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, ri) => (
              <tr key={ri}>
                <td
                  style={{ ...cellStyle, background: C.panel, color: C.textDim, textAlign: "left" }}
                >
                  {rowLabels[ri]}
                </td>
                {row.map((entry, ci) => {
                  const be = entry?.breakeven_month ?? null;
                  return (
                    <td
                      key={ci}
                      style={{
                        ...cellStyle,
                        color: cellColor(be),
                        background: cellColor(be) + "10",
                        fontWeight: mortDeltaIdx === 1 && ri === 1 && ci === 1 ? 700 : 400,
                      }}
                    >
                      {fmtBe(be)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 11, color: C.muted, marginTop: 8, ...mono }}>
        {tt.sensitivityLegend}
      </div>
    </div>
  );
}
