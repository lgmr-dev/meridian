import { useEffect, useState, useMemo } from "react";
import { formatFixed, formatNumber } from "../../utils/localeNumber";
import { C, mono } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import { QUALITY_INFO } from "../../constants";
import InfoTip from "../../components/ui/InfoTip";
import FScoreTooltip from "./FScoreTooltip";
import { formatSourcePrice } from "./stockSelectionContract";

const QUALITY_INFO_BY_COLUMN = {
  price: "price",
  f_score: "fScore",
  f_score_sma: "fScoreSMA",
  eps_momentum: "epsMomentum",
  price_momentum: "priceMomentum",
  pe_ratio: "peRatio",
  peg_ratio: "pegRatio",
  rank_quality: "rankQuality",
  rank_value: "rankValue",
  rank_momentum: "rankMomentum",
  rank_growth: "rankGrowth",
  rank: "rank",
  roe: "roe",
  earnings_plus_da_momentum: "ffoMomentum",
  valor_patrimonial: "valorPatrimonial",
};

function localizeColumns(columns) {
  const strings = T.stockSelection.qualityTable;
  return columns.map((column) => {
    const infoKey = QUALITY_INFO_BY_COLUMN[column.key];
    return {
      ...column,
      label: strings.columns[column.key] ?? column.label,
      info: infoKey ? QUALITY_INFO[infoKey] : (strings.info[column.key] ?? column.info),
    };
  });
}

export const STOCK_COLUMNS = [
  { key: "star", label: "\u2605", width: 32, sortable: false },
  { key: "ticker", label: "Ticker", width: 72, sortable: true },
  { key: "sector", label: "Sector", width: 100, sortable: true },
  { key: "price", label: "Price", width: 100, sortable: true, align: "right" },
  {
    key: "f_score",
    label: "F-Score",
    width: 72,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.fScore,
  },
  {
    key: "f_score_sma",
    label: "F-SMA",
    width: 62,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.fScoreSMA,
  },
  {
    key: "eps_momentum",
    label: "EPS Mom",
    width: 68,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.epsMomentum,
  },
  {
    key: "price_momentum",
    label: "Price Mom",
    width: 72,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.priceMomentum,
  },
  {
    key: "pe_ratio",
    label: "PE",
    width: 54,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.peRatio,
  },
  {
    key: "peg_ratio",
    label: "PEG",
    width: 54,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.pegRatio,
  },
  {
    key: "rank_quality",
    label: "#Qual",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankQuality,
  },
  {
    key: "rank_value",
    label: "#Val",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankValue,
  },
  {
    key: "rank_momentum",
    label: "#Mom",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankMomentum,
  },
  {
    key: "rank_growth",
    label: "#Grow",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankGrowth,
  },
  {
    key: "rank",
    label: "Rank",
    width: 52,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rank,
  },
];

export const FINANCIAL_COLUMNS = [
  { key: "star", label: "\u2605", width: 32, sortable: false },
  { key: "ticker", label: "Ticker", width: 72, sortable: true },
  { key: "sector", label: "Sector", width: 100, sortable: true },
  { key: "price", label: "Price", width: 100, sortable: true, align: "right" },
  {
    key: "f_score",
    label: "F-Score",
    width: 72,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.fScore,
  },
  {
    key: "f_score_sma",
    label: "F-SMA",
    width: 62,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.fScoreSMA,
  },
  { key: "roe", label: "ROE", width: 58, sortable: true, align: "right", info: QUALITY_INFO.roe },
  {
    key: "eps_momentum",
    label: "EPS Mom",
    width: 68,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.epsMomentum,
  },
  {
    key: "price_momentum",
    label: "Price Mom",
    width: 72,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.priceMomentum,
  },
  {
    key: "rank_quality",
    label: "#Qual",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankQuality,
  },
  {
    key: "rank_value",
    label: "#Val",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankValue,
  },
  {
    key: "rank_momentum",
    label: "#Mom",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankMomentum,
  },
  {
    key: "rank_growth",
    label: "#Grow",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankGrowth,
  },
  {
    key: "rank",
    label: "Rank",
    width: 52,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rank,
  },
];

export const REIT_COLUMNS = [
  { key: "star", label: "\u2605", width: 32, sortable: false },
  { key: "ticker", label: "Ticker", width: 72, sortable: true },
  { key: "price", label: "Price", width: 100, sortable: true, align: "right" },
  {
    key: "earnings_plus_da_per_share",
    label: "NI+D&A/Sh",
    width: 78,
    sortable: true,
    align: "right",
  },
  {
    key: "earnings_plus_da_momentum",
    label: "Proxy Mom",
    width: 68,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.ffoMomentum,
  },
  {
    key: "price_momentum",
    label: "Price Mom",
    width: 72,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.priceMomentum,
  },
  {
    key: "rank_value",
    label: "#Val",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankValue,
  },
  {
    key: "rank_momentum",
    label: "#Mom",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankMomentum,
  },
  {
    key: "rank_growth",
    label: "#Grow",
    width: 48,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rankGrowth,
  },
  {
    key: "rank",
    label: "Rank",
    width: 52,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.rank,
  },
];

export const FII_COLUMNS = [
  { key: "star", label: "\u2605", width: 32, sortable: false },
  { key: "ticker", label: "FII", width: 80, sortable: true },
  { key: "name", label: "Name", width: 130, sortable: true },
  { key: "segmento", label: "Segmento", width: 110, sortable: true },
  { key: "gestor", label: "Gestor", width: 100, sortable: true },
  { key: "price", label: "Price", width: 100, sortable: true, align: "right" },
  {
    key: "valor_patrimonial",
    label: "VP",
    width: 62,
    sortable: true,
    align: "right",
    info: QUALITY_INFO.valorPatrimonial,
  },
  { key: "p_vp_computed", label: "P/VP", width: 54, sortable: true, align: "right" },
  { key: "dy_12m", label: "DY%", width: 54, sortable: true, align: "right" },
  { key: "beta", label: "Beta", width: 54, sortable: true, align: "right" },
  {
    key: "coe_damo",
    label: "CoE",
    width: 62,
    sortable: true,
    align: "right",
    info: "Per-ticker cost of equity: US 10Y risk-free rate + beta × US ERP + Brazil country risk premium.",
  },
  {
    key: "p_pv_damo",
    label: "P/PV",
    width: 58,
    sortable: true,
    align: "right",
    info: "Price divided by the H-Model present value using the displayed Damodaran additive cost of equity.",
  },
  { key: "p_vp_score", label: "#P/VP", width: 58, sortable: true, align: "right" },
  { key: "p_pv_score", label: "#P/PV", width: 58, sortable: true, align: "right" },
  { key: "total_score", label: "Score", width: 52, sortable: true, align: "right" },
  { key: "total_rank", label: "Rank", width: 52, sortable: true, align: "right" },
];

export const ETF_COLUMNS = [
  { key: "star", label: "\u2605", width: 32, sortable: false },
  { key: "ticker", label: "Ticker", width: 80, sortable: true },
  { key: "name", label: "Name", width: 160, sortable: true },
  { key: "price", label: "Price", width: 100, sortable: true, align: "right" },
  { key: "warnings", label: "Screening status", width: 220, sortable: false },
];

function fmtVal(key, val, row, showPerCellCurrency) {
  if (val == null) return "\u2014";
  if (key === "warnings") return Array.isArray(val) ? val.join("; ") : String(val);
  if (key === "price" || key === "valor_patrimonial" || key === "earnings_plus_da_per_share") {
    const amount =
      key === "price"
        ? formatSourcePrice(val, getActiveLocale())
        : formatNumber(val, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return showPerCellCurrency ? `${row.currency} ${amount}` : amount;
  }
  if (key === "f_score") return String(val);
  if (key === "f_score_sma") return formatFixed(val, 1);
  if (
    key === "debt_to_equity" ||
    key === "current_ratio" ||
    key === "p_vp_computed" ||
    key === "beta" ||
    key === "pe_ratio" ||
    key === "peg_ratio"
  )
    return formatFixed(val, 2);
  if (key === "p_pv_damo") return formatFixed(val, 4);
  if (key === "price_momentum" || key === "eps_momentum" || key === "earnings_plus_da_momentum")
    return formatFixed(val, 2);
  if (
    key === "rank" ||
    key === "total_rank" ||
    key === "p_vp_score" ||
    key === "p_pv_score" ||
    key === "rank_quality" ||
    key === "rank_value" ||
    key === "rank_growth" ||
    key === "rank_momentum"
  )
    return String(val);
  if (
    key === "roe" ||
    key === "roic" ||
    key === "revenue_growth_yoy" ||
    key === "gross_margin" ||
    key === "operating_margin" ||
    key === "dy_12m" ||
    key === "coe_damo" ||
    key === "free_cash_flow_yield"
  )
    return formatFixed(val * 100, 1) + "%";
  return String(val);
}

function qualityStickyClass(key) {
  if (key === "star") return "stock-selection-sticky-column stock-selection-sticky-star";
  if (key === "ticker") return "stock-selection-sticky-column stock-selection-sticky-ticker";
  return undefined;
}

function fScoreColor(score, max) {
  if (score == null) return C.textDim;
  const pct = max > 0 ? score / max : 0;
  if (pct >= 0.75) return C.success;
  if (pct >= 0.45) return C.accent;
  return C.danger;
}

function rankColor(rank, total) {
  if (rank == null) return C.textDim;
  const pct = total > 0 ? rank / total : 1;
  if (pct <= 0.25) return C.success;
  if (pct <= 0.5) return C.accent;
  return C.text;
}

function initialSortDirection(key) {
  return key === "rank" || key === "total_rank" || key === "ticker" ? "asc" : "desc";
}

export default function QualityTable({
  columns,
  results,
  starred,
  onToggleStar,
  search,
  fScoreFilter,
  starredOnly,
  defaultSort = "rank",
}) {
  const cols = localizeColumns(columns || STOCK_COLUMNS);
  const columnKeySignature = cols.map(({ key }) => key).join("|");
  const [sortKey, setSortKey] = useState(defaultSort);
  const [sortDir, setSortDir] = useState(initialSortDirection(defaultSort));

  useEffect(() => {
    setSortKey(defaultSort);
    setSortDir(initialSortDirection(defaultSort));
  }, [defaultSort]);

  useEffect(() => {
    const activeKeys = columnKeySignature.split("|");
    if (sortKey && !activeKeys.includes(sortKey)) {
      const nextKey = activeKeys.includes(defaultSort) ? defaultSort : null;
      setSortKey(nextKey);
      setSortDir(initialSortDirection(nextKey));
    }
  }, [columnKeySignature, defaultSort, sortKey]);

  const handleSort = (key) => {
    if (!key) return;
    if (sortKey === key) {
      if (sortDir === "desc") setSortDir("asc");
      else if (sortDir === "asc") {
        setSortKey(null);
        setSortDir("desc");
      }
    } else {
      setSortKey(key);
      setSortDir(
        key === "rank" ||
          key === "total_score" ||
          key === "total_rank" ||
          key === "p_vp_score" ||
          key === "p_pv_score" ||
          key === "rank_quality" ||
          key === "rank_value" ||
          key === "rank_growth" ||
          key === "rank_momentum"
          ? "asc"
          : "desc"
      );
    }
  };

  const filtered = useMemo(() => {
    let data = results || [];
    if (search) {
      const s = search.toUpperCase();
      data = data.filter(
        (r) => r.ticker?.toUpperCase().includes(s) || r.name?.toUpperCase().includes(s)
      );
    }
    if (fScoreFilter && fScoreFilter !== "all") {
      const pct = (r) => (r.f_score_max > 0 ? r.f_score / r.f_score_max : 0);
      if (fScoreFilter === "high")
        data = data.filter((r) => r.error || (r.f_score != null && pct(r) >= 0.75));
      else if (fScoreFilter === "mid")
        data = data.filter(
          (r) => r.error || (r.f_score != null && pct(r) >= 0.45 && pct(r) < 0.75)
        );
      else if (fScoreFilter === "low")
        data = data.filter((r) => r.error || (r.f_score != null && pct(r) < 0.45));
    }
    if (starredOnly) {
      data = data.filter((r) => starred?.includes(r.ticker));
    }
    return data;
  }, [results, search, fScoreFilter, starredOnly, starred]);

  const sorted = useMemo(() => {
    if (!sortKey) return filtered;
    return [...filtered].sort((a, b) => {
      let va = a[sortKey];
      let vb = b[sortKey];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === "string") va = va.toLowerCase();
      if (typeof vb === "string") vb = vb.toLowerCase();
      if (va < vb) return sortDir === "asc" ? -1 : 1;
      if (va > vb) return sortDir === "asc" ? 1 : -1;
      return String(a.ticker || "").localeCompare(String(b.ticker || ""));
    });
  }, [filtered, sortKey, sortDir]);

  const currencies = useMemo(
    () => [
      ...new Set(
        (results || [])
          .filter((row) => !row.error && typeof row.currency === "string")
          .map((row) => row.currency)
      ),
    ],
    [results]
  );
  const singleCurrency = currencies.length === 1 ? currencies[0] : null;
  const showPerCellCurrency = singleCurrency == null;

  if (!results) return null;
  if (results.length === 0) {
    return (
      <div role="status" style={{ padding: 20, textAlign: "center", color: C.textDim, ...mono }}>
        {T.stockSelection.noResultsForType}
      </div>
    );
  }

  return (
    <div className="stock-selection-table-scroll">
      {singleCurrency && (
        <div
          className="stock-selection-table-currency"
          style={{ "--stock-table-dim": C.textDim, ...mono }}
        >
          {T.stockSelection.currencyContext.replace("{currency}", singleCurrency)}
        </div>
      )}
      <table
        className="stock-selection-table stock-selection-quality-table"
        style={{
          width: "100%",
          fontSize: 14,
          "--stock-table-bg": C.bg,
          "--stock-table-border": C.border,
          "--stock-quality-ticker-left": cols.some((col) => col.key === "star") ? "44px" : "0px",
          ...mono,
        }}
      >
        <thead>
          <tr>
            {cols.map((col) => (
              <th
                key={col.key}
                className={qualityStickyClass(col.key)}
                data-column={col.key}
                scope="col"
                aria-sort={
                  sortKey === col.key
                    ? sortDir === "asc"
                      ? "ascending"
                      : "descending"
                    : col.sortable
                      ? "none"
                      : undefined
                }
                style={{
                  padding: "6px 6px",
                  textAlign: col.align || "left",
                  color: C.textDim,
                  fontSize: 12,
                  fontWeight: 510,
                  letterSpacing: "normal",
                  borderBottom: `1px solid ${C.border}`,
                  cursor: col.sortable ? "pointer" : "default",
                  whiteSpace: "nowrap",
                  minWidth: col.width,
                  userSelect: "none",
                }}
              >
                {col.sortable ? (
                  <button
                    type="button"
                    onClick={() => handleSort(col.key)}
                    style={{
                      padding: 0,
                      minWidth: 24,
                      minHeight: 24,
                      border: 0,
                      background: "none",
                      color: "inherit",
                      font: "inherit",
                      cursor: "pointer",
                    }}
                  >
                    {col.label}
                    {sortKey === col.key && (
                      <span aria-hidden="true" style={{ marginLeft: 3 }}>
                        {sortDir === "asc" ? "\u25B2" : "\u25BC"}
                      </span>
                    )}
                  </button>
                ) : (
                  col.label
                )}
                {col.info && <InfoTip text={col.info} />}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const isStarred = starred?.includes(row.ticker);
            const hasError = !!row.error;
            return (
              <tr
                key={row.ticker}
                style={{
                  borderBottom: `1px solid ${C.border}22`,
                }}
              >
                {cols.map((col) => {
                  if (col.key === "star") {
                    return (
                      <td
                        key={col.key}
                        className={qualityStickyClass(col.key)}
                        data-column={col.key}
                        style={{ padding: "5px 6px", textAlign: "center" }}
                      >
                        <button
                          type="button"
                          onClick={() => onToggleStar(row.ticker)}
                          aria-label={(isStarred
                            ? T.stockSelection.qualityTable.removeFromWatchlist
                            : T.stockSelection.qualityTable.addToWatchlist
                          ).replace("{ticker}", row.ticker)}
                          aria-pressed={isStarred}
                          className="stock-selection-icon-action"
                          style={{
                            background: "none",
                            border: "none",
                            cursor: "pointer",
                            fontSize: 15,
                            padding: 0,
                            lineHeight: 1,
                            color: isStarred ? C.accent2 : C.textDim,
                          }}
                        >
                          {isStarred ? "\u2605" : "\u2606"}
                        </button>
                      </td>
                    );
                  }

                  if (col.key === "ticker") {
                    return (
                      <td
                        key={col.key}
                        className={qualityStickyClass(col.key)}
                        data-column={col.key}
                        style={{ padding: "5px 6px", color: C.accent, fontWeight: 510 }}
                      >
                        <span className="stock-selection-ticker-line">
                          {row.ticker}
                          {hasError && (
                            <span style={{ color: C.danger, marginLeft: 6 }}>
                              {T.stockSelection.rowUnavailable}
                            </span>
                          )}
                          {hasError && <InfoTip text={row.error} label={row.error} />}
                          {row.warnings?.length > 0 && <InfoTip text={row.warnings.join("\n")} />}
                        </span>
                      </td>
                    );
                  }

                  if (col.key === "name") {
                    return (
                      <td
                        key={col.key}
                        style={{
                          padding: "5px 6px",
                          color: C.text,
                          maxWidth: col.width || 140,
                          overflowWrap: "anywhere",
                        }}
                        title={row.name}
                      >
                        {row.name || row.ticker}
                      </td>
                    );
                  }

                  if (col.key === "f_score") {
                    const color = fScoreColor(row.f_score, row.f_score_max);
                    return (
                      <td key={col.key} style={{ padding: "5px 6px", textAlign: "right" }}>
                        {row.f_score != null ? (
                          <FScoreTooltip type={row.type} breakdown={row.f_breakdown}>
                            <span
                              style={{
                                display: "inline-block",
                                padding: "2px 8px",
                                borderRadius: 9999,
                                fontSize: 13,
                                fontWeight: 590,
                                color,
                                background: color + "18",
                              }}
                            >
                              {row.f_score}/{row.f_score_max || "?"}
                            </span>
                          </FScoreTooltip>
                        ) : (
                          "\u2014"
                        )}
                      </td>
                    );
                  }

                  if (
                    col.key === "rank" ||
                    col.key === "total_rank" ||
                    col.key === "rank_quality" ||
                    col.key === "rank_value" ||
                    col.key === "rank_growth" ||
                    col.key === "rank_momentum"
                  ) {
                    const val = row[col.key];
                    const rankableRows = results.filter((candidate) =>
                      Number.isFinite(candidate[col.key])
                    ).length;
                    const color = rankColor(val, rankableRows);
                    return (
                      <td key={col.key} style={{ padding: "5px 6px", textAlign: "right" }}>
                        {val != null ? (
                          <span
                            style={{
                              display: "inline-block",
                              padding: "2px 8px",
                              borderRadius: 9999,
                              fontSize: 13,
                              fontWeight: 590,
                              color,
                              background: color + "18",
                            }}
                          >
                            {val}
                          </span>
                        ) : (
                          "\u2014"
                        )}
                      </td>
                    );
                  }

                  if (col.key === "sector" || col.key === "segmento" || col.key === "gestor") {
                    return (
                      <td
                        key={col.key}
                        style={{
                          padding: "5px 6px",
                          color: C.text,
                          maxWidth: col.width || 100,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          fontSize: 13,
                        }}
                        title={row[col.key] || ""}
                      >
                        {row[col.key] || "\u2014"}
                      </td>
                    );
                  }

                  const val = row[col.key];
                  return (
                    <td
                      key={col.key}
                      style={{
                        padding: "5px 6px",
                        textAlign: col.align || "left",
                        color: val != null ? C.text : C.textDim,
                      }}
                    >
                      {fmtVal(col.key, val, row, showPerCellCurrency)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {sorted.length === 0 && (
        <div style={{ padding: 20, textAlign: "center", color: C.textDim, fontSize: 14, ...mono }}>
          {T.common.noResults}
        </div>
      )}
    </div>
  );
}
