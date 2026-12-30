import { useEffect, useState, useMemo } from "react";
import { formatFixed, formatNumber } from "../../utils/localeNumber";
import { C, mono } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import { VALUATION_INFO } from "../../constants";
import InfoTip from "../../components/ui/InfoTip";
import { formatSourcePrice } from "./stockSelectionContract";

const VALUATION_INFO_BY_COLUMN = {
  price: "price",
  fair_value: "fairValue",
  fv_range: "fvRange",
  signal: "signal",
  dividend_yield: "divYield",
  pe_ratio: "peRatio",
  pe_history: "peHistory",
  peg_ratio: "pegRatio",
  implied_coe: "impliedCoe",
  implied_cap_years: "impliedCapYears",
};

function localizeColumns(columns) {
  const strings = T.stockSelection.valuationTable;
  return columns.map((column) => {
    const infoKey = VALUATION_INFO_BY_COLUMN[column.key];
    return {
      ...column,
      label: strings.columns[column.key] ?? column.label,
      info: infoKey ? VALUATION_INFO[infoKey] : (strings.info[column.key] ?? column.info),
    };
  });
}

const PAD_Y_HEADER = 10;
const PAD_Y_CELL = 8;
const PAD_X = 12;
const PAD_X_TIGHT = 6;

const COLUMN_GROUPS = [
  ["ticker", "name", "star"],
  ["price", "fair_value", "fv_range", "price_to_fair_value", "signal"],
  [
    "pe_ratio",
    "pe_history",
    "peg_ratio",
    "implied_growth",
    "implied_coe",
    "implied_cap_years",
    "book_value_per_share",
    "price_to_tangible_book",
    "excess_return_spread",
    "earnings_plus_da_per_share",
    "p_earnings_plus_da",
    "price_to_book",
  ],
  ["dividend_yield", "cost_of_equity", "model"],
];
const COLUMN_GROUP_INDEX = {};
for (let g = 0; g < COLUMN_GROUPS.length; g++) {
  for (const key of COLUMN_GROUPS[g]) COLUMN_GROUP_INDEX[key] = g;
}

function computeGroupStartKeys(cols) {
  const out = new Set();
  let lastGroup = -1;
  for (const col of cols) {
    const g = COLUMN_GROUP_INDEX[col.key];
    if (g != null && g !== lastGroup) {
      if (lastGroup >= 0) out.add(col.key);
      lastGroup = g;
    }
  }
  return out;
}

const COMMON_START = [
  { key: "ticker", label: "Ticker", width: 72, sortable: true },
  { key: "name", label: "Name", width: 140, sortable: true },
  { key: "star", label: "\u2605", width: 32, sortable: false },
  {
    key: "price",
    label: "Price",
    width: 100,
    sortable: true,
    align: "right",
    info: VALUATION_INFO.price,
  },
  {
    key: "fair_value",
    label: "Fair Value",
    width: 110,
    sortable: true,
    align: "right",
    info: VALUATION_INFO.fairValue,
  },
  {
    key: "fv_range",
    label: "Bear / Bull",
    width: 110,
    sortable: false,
    align: "right",
    info: VALUATION_INFO.fvRange,
  },
  {
    key: "price_to_fair_value",
    label: "P/FV",
    width: 58,
    sortable: true,
    align: "right",
    info: "Price / Fair Value. Below 1.0 = trading below estimated intrinsic value.",
  },
  { key: "signal", label: "Signal", width: 112, sortable: true, info: VALUATION_INFO.signal },
];

const COMMON_END = [
  {
    key: "dividend_yield",
    label: "Div Yld",
    width: 64,
    sortable: true,
    align: "right",
    info: VALUATION_INFO.divYield,
  },
  {
    key: "cost_of_equity",
    label: "CoE",
    width: 54,
    sortable: true,
    align: "right",
    info: "Cost of Equity (CAPM). US stocks: Rf + \u03B2\u00D7ERP. Brazilian assets: US Rf + \u03B2\u00D7ERP + CRP (Damodaran additive \u2014 country risk premium added separately).",
  },
  {
    key: "model",
    label: "Model",
    width: 58,
    sortable: true,
    info: "Valuation model: FCFE (stocks), DDM (FIIs/REITs), Excess Return (banks), None (ETFs).",
  },
];

export const STOCK_VAL_COLUMNS = [
  ...COMMON_START,
  {
    key: "pe_ratio",
    label: "P/E",
    width: 54,
    sortable: true,
    align: "right",
    info: VALUATION_INFO.peRatio,
  },
  {
    key: "pe_history",
    label: "P/E vs 5y",
    width: 96,
    sortable: false,
    align: "right",
    info: VALUATION_INFO.peHistory,
  },
  {
    key: "peg_ratio",
    label: "PEG",
    width: 54,
    sortable: true,
    align: "right",
    info: VALUATION_INFO.pegRatio,
  },
  {
    key: "implied_growth",
    label: "Impl. G",
    width: 68,
    sortable: true,
    align: "right",
    info: "Reverse DCF implied growth rate \u2014 the growth the market is pricing in.",
  },
  {
    key: "implied_coe",
    label: "Impl. CoE",
    width: 72,
    sortable: true,
    align: "right",
    info: VALUATION_INFO.impliedCoe,
  },
  {
    key: "implied_cap_years",
    label: "CAP Yrs",
    width: 58,
    sortable: true,
    align: "right",
    info: VALUATION_INFO.impliedCapYears,
  },
  ...COMMON_END,
];

export const FINANCIAL_VAL_COLUMNS = [
  ...COMMON_START,
  {
    key: "book_value_per_share",
    label: "BV/Sh",
    width: 68,
    sortable: true,
    align: "right",
    info: "Book value per share. Basis for the Excess Return model. For banks, BV is the most meaningful equity measure.",
  },
  {
    key: "price_to_tangible_book",
    label: "P/TBV",
    width: 58,
    sortable: true,
    align: "right",
    info: "Price / Tangible Book Value (equity minus goodwill and intangibles). P/TBV < 1 may signal undervaluation for well-managed banks.",
  },
  {
    key: "excess_return_spread",
    label: "Spread",
    width: 64,
    sortable: true,
    align: "right",
    info: "Excess return spread (ROE \u2212 CoE). Positive = bank earns above cost of capital, creating value.",
  },
  ...COMMON_END,
];

export const REIT_VAL_COLUMNS = [
  ...COMMON_START,
  {
    key: "earnings_plus_da_per_share",
    label: "NI+D&A/Sh",
    width: 82,
    sortable: true,
    align: "right",
    info: "Net income plus total D&A per share. This provider-available proxy is not Nareit FFO because required real-estate adjustments are unavailable.",
  },
  {
    key: "p_earnings_plus_da",
    label: "P/(NI+D&A)",
    width: 82,
    sortable: true,
    align: "right",
    info: "Price divided by the explicit NI+D&A proxy. Do not compare it to industry P/FFO ranges.",
  },
  ...COMMON_END,
];

export const FII_VAL_COLUMNS = [
  ...COMMON_START,
  {
    key: "price_to_book",
    label: "P/VP",
    width: 54,
    sortable: true,
    align: "right",
    info: "Price-to-Book Value. FII metric from yfinance.",
  },
  ...COMMON_END,
];

export const ETF_VAL_COLUMNS = [...COMMON_START, ...COMMON_END];
export const ERROR_VAL_COLUMNS = COMMON_START.filter((column) =>
  ["ticker", "name", "star", "signal"].includes(column.key)
);

function fmtVal(key, val, row, showPerCellCurrency) {
  if (val == null) return "\u2014";
  if (
    key === "price" ||
    key === "fair_value" ||
    key === "book_value_per_share" ||
    key === "earnings_plus_da_per_share"
  ) {
    const amount =
      key === "price"
        ? formatSourcePrice(val, getActiveLocale())
        : formatNumber(val, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return showPerCellCurrency ? `${row.currency} ${amount}` : amount;
  }
  if (key === "price_to_fair_value") return formatFixed(val, 3);
  if (key === "model") return T.valuationContent.models?.[val] || val;
  if (key === "pe_ratio") return formatFixed(val, 1);
  if (key === "peg_ratio") return formatFixed(val, 2);
  if (
    key === "implied_growth" ||
    key === "implied_coe" ||
    key === "dividend_yield" ||
    key === "cost_of_equity" ||
    key === "fcfe_growth" ||
    key === "earnings_growth" ||
    key === "excess_return_spread" ||
    key === "normalized_roe"
  )
    return formatFixed(val * 100, 1) + "%";
  if (key === "implied_cap_years") return String(Math.round(val));
  if (key === "price_to_book" || key === "price_to_tangible_book" || key === "p_earnings_plus_da")
    return formatFixed(val, 2);
  return String(val);
}

function valuationStickyClass(key) {
  if (key === "ticker") return "stock-selection-sticky-column stock-selection-sticky-ticker";
  return undefined;
}

function signalStyle(signal) {
  if (signal === "undervalued") return { color: C.success, background: C.success + "18" };
  if (signal === "overvalued") return { color: C.danger, background: C.danger + "18" };
  if (signal === "fair") return { color: C.accent, background: C.accent + "12" };
  return { color: C.textDim };
}

export default function ValuationTable({
  columns,
  results,
  starred,
  onToggleStar,
  signalFilter,
  search,
  starredOnly,
}) {
  const [sortKey, setSortKey] = useState(null);
  const [sortDir, setSortDir] = useState("asc");

  const cols = localizeColumns(columns || STOCK_VAL_COLUMNS);
  const columnKeySignature = cols.map(({ key }) => key).join("|");

  useEffect(() => {
    if (sortKey && !columnKeySignature.split("|").includes(sortKey)) {
      setSortKey(null);
      setSortDir("asc");
    }
  }, [columnKeySignature, sortKey]);

  const handleSort = (key) => {
    if (!key) return;
    if (sortKey === key) {
      if (sortDir === "asc") setSortDir("desc");
      else if (sortDir === "desc") {
        setSortKey(null);
        setSortDir("asc");
      }
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const filtered = useMemo(() => {
    let data = results || [];
    if (signalFilter && signalFilter !== "all") {
      data = data.filter((r) => r.error || r.signal === signalFilter);
    }
    if (search) {
      const s = search.toUpperCase();
      data = data.filter(
        (r) => r.ticker?.toUpperCase().includes(s) || r.name?.toUpperCase().includes(s)
      );
    }
    if (starredOnly) {
      data = data.filter((r) => starred?.includes(r.ticker));
    }
    return data;
  }, [results, signalFilter, search, starredOnly, starred]);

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

  const groupStartKeys = computeGroupStartKeys(cols);
  const rowBorder = `1px solid ${C.border}55`;
  const headerBorder = `1px solid ${C.border}`;
  const groupBorder = `1px solid ${C.border}66`;
  const cellBaseStyle = (col) => {
    const isTight = col.key === "star";
    return {
      padding: `${PAD_Y_CELL}px ${isTight ? PAD_X_TIGHT : PAD_X}px`,
      textAlign: col.align || "left",
      borderLeft: groupStartKeys.has(col.key) ? groupBorder : "none",
      whiteSpace: "nowrap",
    };
  };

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
        className="stock-selection-table stock-selection-valuation-table"
        style={{
          width: "100%",
          fontSize: 14,
          "--stock-table-bg": C.bg,
          "--stock-table-border": C.border,
          ...mono,
        }}
      >
        <thead>
          <tr>
            {cols.map((col) => {
              const isTight = col.key === "star";
              return (
                <th
                  key={col.key}
                  className={valuationStickyClass(col.key)}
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
                    padding: `${PAD_Y_HEADER}px ${isTight ? PAD_X_TIGHT : PAD_X}px`,
                    textAlign: col.align || "left",
                    color: C.textDim,
                    fontSize: 12,
                    fontWeight: 510,
                    letterSpacing: "normal",
                    borderBottom: headerBorder,
                    borderLeft: groupStartKeys.has(col.key) ? groupBorder : "none",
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
                        <span aria-hidden="true" style={{ marginLeft: 4 }}>
                          {sortDir === "asc" ? "\u25B2" : "\u25BC"}
                        </span>
                      )}
                    </button>
                  ) : (
                    col.label
                  )}
                  {col.info && <InfoTip text={col.info} />}
                </th>
              );
            })}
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
                  borderBottom: rowBorder,
                }}
              >
                {cols.map((col) => {
                  const baseStyle = cellBaseStyle(col);
                  const cellClassName = valuationStickyClass(col.key);

                  if (col.key === "star") {
                    return (
                      <td
                        key={col.key}
                        className={cellClassName}
                        data-column={col.key}
                        style={{ ...baseStyle, textAlign: "center" }}
                      >
                        <button
                          type="button"
                          onClick={() => onToggleStar(row.ticker)}
                          aria-label={(isStarred
                            ? T.stockSelection.valuationTable.removeFromWatchlist
                            : T.stockSelection.valuationTable.addToWatchlist
                          ).replace("{ticker}", row.ticker)}
                          aria-pressed={isStarred}
                          className="stock-selection-icon-action"
                          style={{
                            background: "none",
                            border: "none",
                            cursor: "pointer",
                            fontSize: 15,
                            padding: 4,
                            lineHeight: 1,
                            color: isStarred ? C.accent2 : C.textDim,
                          }}
                        >
                          {isStarred ? "\u2605" : "\u2606"}
                        </button>
                      </td>
                    );
                  }

                  if (col.key === "signal") {
                    const ss = signalStyle(row.signal);
                    return (
                      <td
                        key={col.key}
                        className={cellClassName}
                        data-column={col.key}
                        style={baseStyle}
                      >
                        <span
                          style={{
                            display: "inline-block",
                            padding: "3px 10px",
                            borderRadius: 9999,
                            fontSize: 12,
                            fontWeight: 510,
                            letterSpacing: "normal",
                            ...ss,
                          }}
                        >
                          {hasError
                            ? T.stockSelection.rowUnavailable
                            : T.valuationContent.signals?.[row.signal] || row.signal}
                        </span>
                        {hasError && <InfoTip text={row.error} label={row.error} />}
                        {row.warnings?.length > 0 && <InfoTip text={row.warnings.join("\n")} />}
                      </td>
                    );
                  }

                  if (col.key === "fv_range") {
                    const bear = row.fair_value_bear;
                    const bull = row.fair_value_bull;
                    if (bear == null && bull == null) {
                      return (
                        <td
                          key={col.key}
                          className={cellClassName}
                          data-column={col.key}
                          style={{ ...baseStyle, textAlign: "right", color: C.textDim }}
                        >
                          {"\u2014"}
                        </td>
                      );
                    }
                    const fmt = (v) =>
                      v == null
                        ? "\u2014"
                        : `${showPerCellCurrency ? `${row.currency} ` : ""}${formatNumber(v, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}`;
                    let lo = bear;
                    let hi = bull;
                    if (lo != null && hi != null && lo > hi) {
                      [lo, hi] = [hi, lo];
                    }
                    return (
                      <td
                        key={col.key}
                        className={cellClassName}
                        data-column={col.key}
                        style={{
                          ...baseStyle,
                          textAlign: "right",
                          color: C.textDim,
                          fontSize: 12,
                        }}
                      >
                        <span style={{ color: C.danger }}>{fmt(lo)}</span>
                        <span style={{ margin: "0 6px", opacity: 0.5 }}>/</span>
                        <span style={{ color: C.accent3 || C.success }}>{fmt(hi)}</span>
                      </td>
                    );
                  }

                  if (col.key === "pe_history") {
                    const ph = row.pe_history;
                    if (
                      !ph ||
                      ph.current == null ||
                      ph.current_percentile == null ||
                      ph.median == null
                    ) {
                      return (
                        <td
                          key={col.key}
                          className={cellClassName}
                          data-column={col.key}
                          style={{ ...baseStyle, textAlign: "right", color: C.textDim }}
                        >
                          {"\u2014"}
                        </td>
                      );
                    }
                    /** Mean reversion in multiples: Damodaran Ch. 18. */
                    const pct = ph.current_percentile;
                    let color;
                    if (pct <= 0.33) color = C.success;
                    else if (pct <= 0.67) color = C.text;
                    else color = C.danger;
                    const fmt1 = (v) => (v == null ? "\u2014" : `${formatFixed(v, 1)}\u00d7`);
                    const pctLabel = `p${Math.round(pct * 100)}`;
                    const sampleSize = ph.values?.length ?? 0;
                    const tooltip = T.valuationContent.peHistoryTooltip;
                    const fiscalYears = sampleSize === 1 ? tooltip.fiscalYear : tooltip.fiscalYears;
                    const tooltipText =
                      `${tooltip.title}:\n` +
                      `  ${tooltip.current}: ${fmt1(ph.current)} (${pctLabel})\n` +
                      `  ${tooltip.quartiles}: ${fmt1(ph.p25)} / ${fmt1(ph.median)} / ${fmt1(ph.p75)}\n` +
                      `  ${tooltip.sample}: ${sampleSize} ${fiscalYears}`;
                    return (
                      <td
                        key={col.key}
                        className={cellClassName}
                        data-column={col.key}
                        style={{
                          ...baseStyle,
                          textAlign: "right",
                          fontSize: 13,
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center" }}>
                          <span style={{ color, fontWeight: 510 }}>{fmt1(ph.current)}</span>
                          <span
                            style={{
                              marginLeft: 6,
                              color: C.textDim,
                              fontSize: 11,
                            }}
                          >
                            {pctLabel}
                          </span>
                          <InfoTip
                            text={tooltipText}
                            label={tooltip.detailsFor.replace("{ticker}", row.ticker)}
                            buttonClassName="stock-selection-icon-action"
                          />
                        </span>
                      </td>
                    );
                  }

                  if (col.key === "name") {
                    return (
                      <td
                        key={col.key}
                        className={cellClassName}
                        data-column={col.key}
                        style={{
                          ...baseStyle,
                          color: C.text,
                          maxWidth: 140,
                          whiteSpace: "normal",
                          overflowWrap: "anywhere",
                        }}
                        title={row.name}
                      >
                        {row.name || row.ticker}
                      </td>
                    );
                  }

                  if (col.key === "ticker") {
                    return (
                      <td
                        key={col.key}
                        className={cellClassName}
                        data-column={col.key}
                        style={{ ...baseStyle, color: C.accent, fontWeight: 510 }}
                      >
                        {row.ticker}
                      </td>
                    );
                  }

                  const val = row[col.key];
                  const isAnchor = col.key === "price" || col.key === "fair_value";
                  const isMeta =
                    col.key === "dividend_yield" ||
                    col.key === "cost_of_equity" ||
                    col.key === "model";
                  const isPfv = col.key === "price_to_fair_value";
                  let cellColor = val != null ? C.text : C.textDim;
                  let cellWeight = isAnchor || isPfv ? 510 : 400;
                  if (isMeta && val != null) cellColor = C.textDim;
                  if (isPfv && val != null) {
                    cellColor = signalStyle(row.signal).color;
                  }
                  return (
                    <td
                      key={col.key}
                      className={cellClassName}
                      data-column={col.key}
                      style={{
                        ...baseStyle,
                        textAlign: col.align || "left",
                        color: cellColor,
                        fontWeight: cellWeight,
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
      {sorted.length === 0 && filtered.length === 0 && (
        <div style={{ padding: 20, textAlign: "center", color: C.textDim, fontSize: 14, ...mono }}>
          {T.common.noResults}
        </div>
      )}
    </div>
  );
}
