import { useMemo } from "react";
import { formatFixed } from "../../utils/localeNumber";
import { C, mono, fmtCcy } from "../../theme";
import { T, getTranslationRevision } from "../../i18n";
import { RESULT_INFO } from "../../constants";
import InfoTip from "../../components/ui/InfoTip";
import { comparisonDisplayName } from "./comparisonLabels";

const fmtPct = (v) => (v == null ? "\u2014" : `${formatFixed(v * 100, 2)}%`);
const fmtRatio = (v) => (v == null ? "\u2014" : formatFixed(v, 2));
const TRANSACTION_EVENT_ROWS = [
  [
    "initial_purchases",
    () => T.optimize.transactionCostInitial,
    () => T.optimize.transactionCostInitialInfo,
  ],
  [
    "scheduled_rebalances",
    () => T.optimize.transactionCostScheduled,
    () => T.optimize.transactionCostScheduledInfo,
  ],
  ["threshold_rebalances", () => T.optimize.transactionCostThreshold],
  ["forced_liquidations", () => T.optimize.transactionCostForced],
  [
    "contributions",
    () => T.optimize.transactionCostContributions,
    () => T.optimize.transactionCostContributionsInfo,
  ],
  ["interest_funded_sales", () => T.optimize.transactionCostInterest],
];

function getRows(
  includeXirr,
  includeNetContributions,
  denomination,
  includeTransactionCosts,
  transactionEventKeys
) {
  const rows = [{ key: "cagr", label: T.statsTable.cagr, fmt: fmtPct, info: RESULT_INFO.cagr }];
  if (includeXirr) {
    rows.push({
      key: "xirr",
      label: T.statsTable.xirr,
      fmt: fmtPct,
      info: RESULT_INFO.xirr,
    });
  }
  rows.push(
    {
      key: "real_cagr",
      label: T.statsTable.realCagr,
      fmt: fmtPct,
      info: RESULT_INFO.realCagr,
    },
    { key: "std_dev", label: T.statsTable.stdDev, fmt: fmtPct, info: RESULT_INFO.stdDev },
    { key: "sharpe", label: T.statsTable.sharpe, fmt: fmtRatio, info: RESULT_INFO.sharpe },
    { key: "sortino", label: T.statsTable.sortino, fmt: fmtRatio, info: RESULT_INFO.sortino },
    { key: "max_drawdown", label: T.statsTable.maxDrawdown, fmt: fmtPct, info: RESULT_INFO.maxDD },
    {
      key: "max_dd_dates",
      label: T.statsTable.ddPeriod,
      fmt: (v) => v || "\u2014",
      info: RESULT_INFO.ddPeriod,
    },
    {
      key: "best_year",
      label: T.statsTable.bestYear,
      fmt: (v) => (v ? `${v.year} (${fmtPct(v.return)})` : "\u2014"),
      info: RESULT_INFO.bestYear,
    },
    {
      key: "worst_year",
      label: T.statsTable.worstYear,
      fmt: (v) => (v ? `${v.year} (${fmtPct(v.return)})` : "\u2014"),
      info: RESULT_INFO.worstYear,
    },
    { key: "calmar", label: T.statsTable.calmar, fmt: fmtRatio, info: RESULT_INFO.calmar },
    {
      key: "total_return",
      label: T.statsTable.totalReturn,
      fmt: fmtPct,
      info: RESULT_INFO.totalReturn,
    }
  );
  if (includeNetContributions) {
    rows.push({
      key: "net_contributions",
      label: T.statsTable.netContributions,
      fmt: (v) => (v == null ? "\u2014" : fmtCcy(v, denomination)),
      info: RESULT_INFO.netContributions,
    });
  }
  if (includeTransactionCosts) {
    rows.push({
      key: "transaction_costs",
      label: T.optimize.transactionCosts,
      fmt: (v) => (v == null ? "\u2014" : fmtCcy(v, denomination)),
      info: RESULT_INFO.transactionCosts,
      transactionTotal: true,
    });
    for (const [key, label, info] of TRANSACTION_EVENT_ROWS) {
      if (!transactionEventKeys.includes(key)) continue;
      rows.push({
        key: `transaction_cost_${key}`,
        label: label(),
        info: info?.(),
        fmt: (v) => (v == null ? "\u2014" : fmtCcy(v, denomination)),
        transactionEvent: key,
      });
    }
  }
  return rows;
}

function getVal(column, row) {
  if (row.transactionTotal) return column.transactionCosts;
  if (row.transactionEvent) {
    return column.transactionCostBreakdown
      ? Number(column.transactionCostBreakdown[row.transactionEvent] ?? 0)
      : null;
  }
  if (row.key === "max_dd_dates") {
    return column.stats.max_dd_start && column.stats.max_dd_end
      ? `${column.stats.max_dd_start} \u2192 ${column.stats.max_dd_end}`
      : null;
  }
  return column.stats[row.key];
}

export default function StatsTable({
  stats,
  comparisons,
  denomination = "USD",
  transactionCosts,
  transactionCostBreakdown,
}) {
  const translationRevision = getTranslationRevision();
  const includeXirr = useMemo(
    () =>
      stats?.xirr != null || Object.values(comparisons || {}).some((c) => c.stats?.xirr != null),
    [stats, comparisons]
  );
  const includeNetContributions = useMemo(
    () =>
      stats?.net_contributions != null ||
      Object.values(comparisons || {}).some((c) => c.stats?.net_contributions != null),
    [stats, comparisons]
  );
  const includeTransactionCosts =
    transactionCosts != null ||
    Object.values(comparisons || {}).some((comparison) => comparison.transaction_costs != null);
  const transactionEventKeys = useMemo(
    () =>
      TRANSACTION_EVENT_ROWS.map(([key]) => key).filter(
        (key) =>
          Number(transactionCostBreakdown?.[key] ?? 0) > 0 ||
          Object.values(comparisons || {}).some(
            (comparison) => Number(comparison.transaction_cost_breakdown?.[key] ?? 0) > 0
          )
      ),
    [comparisons, transactionCostBreakdown]
  );
  const ROWS = useMemo(() => {
    void translationRevision;
    return getRows(
      includeXirr,
      includeNetContributions,
      denomination,
      includeTransactionCosts,
      transactionEventKeys
    );
  }, [
    includeXirr,
    includeNetContributions,
    denomination,
    includeTransactionCosts,
    transactionEventKeys,
    translationRevision,
  ]);
  const columns = useMemo(() => {
    void translationRevision;
    const out = [
      {
        key: "portfolio",
        name: T.common.portfolio,
        stats,
        transactionCosts,
        transactionCostBreakdown,
      },
    ];
    if (comparisons) {
      Object.entries(comparisons).forEach(([name, comp]) => {
        if (comp.stats) {
          out.push({
            key: name,
            name: comparisonDisplayName(name),
            stats: comp.stats,
            transactionCosts: comp.transaction_costs,
            transactionCostBreakdown: comp.transaction_cost_breakdown,
            historyStart: comp.history_start,
            historyEnd: comp.history_end,
          });
        }
      });
    }
    return out;
  }, [stats, comparisons, transactionCosts, transactionCostBreakdown, translationRevision]);

  const cellStyle = {
    padding: "6px 10px",
    borderBottom: `1px solid ${C.border}`,
    ...mono,
    fontSize: 14,
    color: C.text,
    textAlign: "right",
  };
  const headerStyle = {
    ...cellStyle,
    color: C.accent,
    fontWeight: 590,
    textAlign: "right",
    borderBottom: `2px solid ${C.border}`,
  };
  const labelStyle = {
    ...cellStyle,
    textAlign: "left",
    color: C.textDim,
    fontWeight: 510,
  };

  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 300 }}>
        <thead>
          <tr>
            <th style={{ ...headerStyle, textAlign: "left" }}>{T.common.metric}</th>
            {columns.map((c) => (
              <th key={c.key} style={headerStyle}>
                <div>{c.name}</div>
                {c.historyStart && c.historyEnd && (
                  <div style={{ color: C.textDim, fontSize: 11, fontWeight: 450, marginTop: 2 }}>
                    {c.historyStart} → {c.historyEnd}
                  </div>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => (
            <tr key={row.key} style={{ background: "transparent" }}>
              <td style={labelStyle}>
                <span style={{ display: "inline-flex", alignItems: "center" }}>
                  {row.label}
                  {row.info && <InfoTip text={row.info} />}
                </span>
              </td>
              {columns.map((c) => (
                <td key={c.key} style={cellStyle}>
                  {row.fmt(getVal(c, row))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
