import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  Legend,
} from "recharts";
import { C, mono, sans } from "../../theme";
import InfoTip from "../../components/ui/InfoTip";
import { T } from "../../i18n";
import { useI18n } from "../../hooks/useI18n";
import { buildBudgetAnalytics } from "./analytics";
import BudgetOverviewBreakdown from "./BudgetOverviewBreakdown";
import BudgetOverviewColumns from "./BudgetOverviewColumns";
import BudgetOverviewSeries from "./BudgetOverviewSeries";
import {
  buildOverviewColumns,
  DEFAULT_OVERVIEW_COLUMNS,
  overviewColumnValue,
} from "./overviewColumns";
import { formatBudgetCurrency, formatBudgetNumber, formatBudgetPercent } from "./format";
import { safeBudgetMultiply, safeBudgetSum } from "./arithmetic";
import { budgetFxIssueState, collectBudgetFxIssues } from "./fxRates";
import { en, ptBR } from "../../i18n/budgetOverviewMessages";
import "./BudgetOverview.css";

function focusDetail(heading) {
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "start" });
}

function captureScrollAncestors(element) {
  const positions = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/.test(globalThis.getComputedStyle(parent).overflow)) {
      positions.push({ element: parent, top: parent.scrollTop, left: parent.scrollLeft });
    }
  }
  return positions;
}

export default function BudgetOverview({
  cfg,
  selectedYear,
  onSelectYear,
  fxFetchFailures,
  valuationTime = Date.now(),
  retryMissingFxRates,
  hiddenCategoryIds = new Set(),
  libraryHiddenByYear = {},
}) {
  const { lang } = useI18n();
  const labels = lang === "pt-BR" ? ptBR : en;
  const [metric, setMetric] = useState("total");
  const [series, setSeries] = useState("both");
  const [activeYear, setActiveYear] = useState(null);
  const [selectedColumns, setSelectedColumns] = useState(DEFAULT_OVERVIEW_COLUMNS);
  const [localYear, setLocalYear] = useState(null);
  const detailHeading = useRef(null);
  const pendingExplore = useRef(null);
  const pendingLocalScroll = useRef(null);
  const model = useMemo(
    () => buildBudgetAnalytics(cfg, { asOfDate: new Date(valuationTime) }),
    [cfg, valuationTime]
  );
  const columns = useMemo(
    () => [
      ...DEFAULT_OVERVIEW_COLUMNS.map((key) => ({ key, kind: "metric", label: labels[key] })),
      ...["expense", "discretionary"].map((type) => ({
        key: `type:${type}`,
        kind: "type",
        type,
        label: labels[type],
      })),
      ...buildOverviewColumns(model.years, lang).map((column) => ({
        ...column,
        label: `${column.displayPath.join(" › ")} · ${labels[column.type]}${column.qualifier ? ` · ${column.qualifier}` : ""}`,
      })),
    ],
    [model, labels, lang]
  );
  const visibleColumns = useMemo(() => {
    const available = columns.filter((column) => selectedColumns.includes(column.key));
    return available.length
      ? available
      : columns.filter((column) => DEFAULT_OVERVIEW_COLUMNS.includes(column.key));
  }, [columns, selectedColumns]);
  const tableValues = useMemo(
    () =>
      new Map(
        model.years.map((row) => [
          row.year,
          new Map(
            visibleColumns.map((column) => [column.key, overviewColumnValue(row, column, metric)])
          ),
        ])
      ),
    [model, visibleColumns, metric]
  );
  const columnTotals = useMemo(
    () =>
      new Map(
        visibleColumns
          .filter((column) => column.kind !== "metric")
          .map((column) => [
            column.key,
            safeBudgetSum(
              model.years.map((row) => overviewColumnValue(row, column, "total").value)
            ),
          ])
      ),
    [model, visibleColumns]
  );
  const changeSeries = (next) => {
    setSeries(next);
    setActiveYear(null);
  };
  const yearFxIssues = useMemo(
    () =>
      new Map(
        model.years
          .filter((row) => !row.reasons.includes("invalid_data"))
          .map((row) => [
            row.year,
            collectBudgetFxIssues(
              { ...cfg, years: { [row.year]: cfg.years[row.year] } },
              valuationTime,
              { includeRepairOnly: true }
            ),
          ])
      ),
    [cfg, model, valuationTime]
  );
  const fxIssues = [...yearFxIssues.values()].flat();
  const fxState = budgetFxIssueState(fxIssues, fxFetchFailures);
  const affectedYears = [...yearFxIssues]
    .filter(([, issues]) => issues.length)
    .map(([year]) => year)
    .join(", ");
  const chosen =
    model.years.find(
      (row) => row.year === Number(onSelectYear ? selectedYear : (localYear ?? selectedYear))
    ) || model.years[model.years.length - 1];
  const chosenYear = chosen?.year;
  useLayoutEffect(() => {
    if (pendingLocalScroll.current?.year === chosenYear) {
      for (const { element, top, left } of pendingLocalScroll.current.positions) {
        element.scrollTop = top;
        element.scrollLeft = left;
      }
      pendingLocalScroll.current = null;
    }
    if (pendingExplore.current !== chosenYear) return;
    pendingExplore.current = null;
    focusDetail(detailHeading.current);
  }, [chosenYear]);
  const currency = model.baseCurrency || "EUR";
  const money = (value) =>
    Number.isFinite(value)
      ? `${formatBudgetNumber(value, lang, cfg.decimals ?? 0)} ${currency}`
      : "—";
  const spending = (value) => safeBudgetMultiply(value, -1);
  const delta = (value) => `${value > 0 ? "+" : ""}${money(value)}`;
  const unavailable = (row) =>
    row.reasons.includes("missing_fx")
      ? budgetFxIssueState(
          (yearFxIssues.get(row.year) || []).filter((issue) => issue.authorityRequired),
          fxFetchFailures
        ).failedCount
        ? labels.missingFx
        : T.budget.fxLoadingTitle
      : row.reasons.includes("overflow")
        ? labels.overflow
        : labels.invalid;
  const chart = useMemo(() => {
    const values = model.years.map((row) => ({
      year: row.year,
      income:
        row.status !== "available"
          ? null
          : metric === "total"
            ? row.income
            : row.monthly.income[metric],
      expenses:
        row.status !== "available"
          ? null
          : safeBudgetMultiply(
              metric === "total" ? row.expenses : row.monthly.expenses[metric],
              -1
            ),
    }));
    const scale = Math.max(
      1,
      ...values.flatMap((row) =>
        (series === "both" ? [row.income, row.expenses] : [row[series]])
          .filter(Number.isFinite)
          .map(Math.abs)
      )
    );
    return {
      scale,
      rows: values.map((row) => ({
        year: row.year,
        income: Number.isFinite(row.income) ? row.income / scale : null,
        expenses: Number.isFinite(row.expenses) ? row.expenses / scale : null,
        raw: row,
      })),
    };
  }, [model, metric, series]);
  const selectYear = (year, explore = false) => {
    if (explore) {
      pendingLocalScroll.current = null;
      if (year !== chosenYear) pendingExplore.current = year;
    }
    setLocalYear(year);
    onSelectYear?.(year);
    if (explore && year === chosenYear) focusDetail(detailHeading.current);
  };
  const coverage = (row) =>
    row.status === "unavailable"
      ? unavailable(row)
      : row.status === "empty"
        ? labels.empty
        : `${row.coverage.monthCount}/12 ${labels.months}`;
  const rowMetric = (row, key) =>
    row.status !== "available" ? null : metric === "total" ? row[key] : row.monthly[key][metric];
  const excludedCount = (excluded) =>
    excluded
      ? excluded.transactionCount + excluded.manualEntryCount + excluded.staticValueCount
      : 0;
  const excludedText = (excluded) =>
    `${labels.excluded}: ${excludedCount(excluded)} ${labels.records} · ${money(excluded.amount)}`;

  return (
    <section
      className="budget-overview"
      aria-label={labels.title}
      style={{
        color: C.text,
        ...sans,
        "--overview-muted": C.textDim,
        "--overview-border": C.border,
        "--overview-accent": C.accent,
        "--overview-input": C.inputBg,
        "--overview-panel": C.panel,
        "--overview-income": C.accent3,
        "--overview-spending": C.accent2,
      }}
    >
      <header className="budget-overview-head">
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>{labels.title}</h2>
          <p className="budget-overview-note">
            {metric === "total" ? labels.recorded : labels.recordedMonthly}
          </p>
          {model.years.some((row) => row.coverage.hasFutureEntries) && (
            <p className="budget-overview-note">{labels.includesPlans}</p>
          )}
        </div>
        <div className="budget-overview-controls">
          <BudgetOverviewSeries series={series} onChange={changeSeries} labels={labels} />
          <span style={{ display: "inline-flex", alignItems: "center" }}>
            <label>
              {labels.metric}
              <select value={metric} onChange={(event) => setMetric(event.target.value)}>
                {["total", "average", "median"].map((key) => (
                  <option key={key} value={key}>
                    {labels[key]}
                  </option>
                ))}
              </select>
            </label>
            <InfoTip label={labels.metric} text={labels.metricInfo} />
          </span>
        </div>
      </header>
      <details className="budget-overview-help">
        <summary>{labels.methodology}</summary>
        <dl>
          <div>
            <dt>{labels.metric}</dt>
            <dd>{labels.monthlyHelp}</dd>
          </div>
          <div>
            <dt>{labels.coverage}</dt>
            <dd>{labels.coverageHelp}</dd>
          </div>
          <div>
            <dt>{labels.savingsRate}</dt>
            <dd>{labels.savingsHelp}</dd>
          </div>
        </dl>
      </details>
      {fxIssues.length > 0 && (
        <div
          role={fxState.failedCount ? "alert" : "status"}
          aria-live={fxState.failedCount ? "assertive" : "polite"}
          style={{
            marginBottom: 12,
            padding: "10px 12px",
            border: `1px solid ${fxState.failedCount ? C.danger : C.border}`,
            borderRadius: 6,
            fontSize: 12,
            lineHeight: 1.55,
          }}
        >
          <strong style={{ color: fxState.failedCount ? C.danger : C.textDim }}>
            {fxState.failedCount ? labels.fxUnavailable : T.budget.fxLoadingTitle}
          </strong>
          <p>
            {labels.fxYears.replace("{years}", affectedYears)} ·{" "}
            {[...new Set(fxIssues.map((issue) => issue.pair))].join(", ")}
          </p>
          <p className="budget-overview-note">{labels.fxHelp}</p>
          {fxState.failedCount > 0 && (
            <button
              type="button"
              onClick={retryMissingFxRates}
              style={{ marginTop: 8, minHeight: 36 }}
            >
              {T.budget.monthly.retryFx}
            </button>
          )}
        </div>
      )}
      {!model.years.length ? (
        <p className="budget-overview-note">{labels.noYears}</p>
      ) : (
        <>
          <div
            className="budget-overview-chart"
            role="img"
            aria-label={`${series === "both" ? labels.chartLabel : labels[`${series}Chart`]} · ${labels[metric]}`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                accessibilityLayer={false}
                data={chart.rows}
                margin={{ top: 8, right: 8, left: 4, bottom: 0 }}
                onMouseMove={(state) =>
                  setActiveYear(state.isTooltipActive ? Number(state.activeLabel) : null)
                }
                onMouseLeave={() => setActiveYear(null)}
              >
                <CartesianGrid vertical={false} stroke={C.border} />
                <XAxis
                  dataKey="year"
                  tick={({ x, y, payload }) => (
                    <text
                      x={x}
                      y={y + 14}
                      textAnchor="middle"
                      fontSize={11}
                      fill={Number(payload.value) === activeYear ? C.text : C.textDim}
                      fontWeight={Number(payload.value) === activeYear ? 700 : 400}
                      data-active-year={Number(payload.value) === activeYear ? "true" : undefined}
                    >
                      {payload.value}
                    </text>
                  )}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  width={70}
                  tick={{ fill: C.textDim, fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(value) =>
                    formatBudgetCurrency(safeBudgetMultiply(value, chart.scale), currency, 0, lang)
                  }
                />
                <ReferenceLine y={0} stroke={C.textDim} />
                <Tooltip
                  isAnimationActive={false}
                  itemSorter={null}
                  cursor={{
                    fill: C.text,
                    fillOpacity: 0.05,
                    stroke: C.textDim,
                    strokeOpacity: 0.2,
                  }}
                  contentStyle={{
                    background: C.panel,
                    borderColor: C.border,
                    color: C.text,
                    fontSize: 11,
                  }}
                  formatter={(_, key, entry) => [
                    money(
                      key === labels.income ? entry.payload.raw.income : entry.payload.raw.expenses
                    ),
                    key,
                  ]}
                />
                <Legend itemSorter={null} wrapperStyle={{ fontSize: 11 }} />
                {series !== "expenses" && (
                  <Bar
                    dataKey="income"
                    name={labels.income}
                    fill={C.accent3}
                    isAnimationActive={false}
                    maxBarSize={32}
                  />
                )}
                {series !== "income" && (
                  <Bar
                    dataKey="expenses"
                    name={labels.expenses}
                    fill={C.accent2}
                    isAnimationActive={false}
                    maxBarSize={32}
                  />
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="budget-overview-section-head">
            <h3>{labels.compareYears}</h3>
            <p className="budget-overview-note">{labels.exploreHelp}</p>
          </div>
          <BudgetOverviewColumns
            columns={columns}
            selected={visibleColumns.map((column) => column.key)}
            onChange={setSelectedColumns}
            labels={labels}
          />
          <div
            className="budget-overview-scroll"
            tabIndex={0}
            role="region"
            aria-label={labels.title}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">{labels.year}</th>
                  <th scope="col">{labels.coverage}</th>
                  {visibleColumns.map((column) => (
                    <th scope="col" key={column.key}>
                      {column.label}
                      {column.key !== "savingsRate" && <> · {labels[metric]}</>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {model.years.map((row) => (
                  <tr key={row.year}>
                    <th scope="row">
                      <button
                        type="button"
                        aria-pressed={chosen?.year === row.year}
                        className="budget-overview-year"
                        aria-label={`${labels.explore} ${row.year}`}
                        onClick={() => selectYear(row.year, true)}
                      >
                        <span>{row.year}</span>
                        <span>{labels.explore}</span>
                      </button>
                    </th>
                    <td>
                      <div>{coverage(row)}</div>
                      {excludedCount(row.excluded) > 0 && (
                        <div className="budget-overview-note">{excludedText(row.excluded)}</div>
                      )}
                      <div className="budget-overview-note">
                        {row.periodKind === "current"
                          ? labels.current
                          : row.periodKind === "future"
                            ? labels.future
                            : row.type === "static"
                              ? labels.staticCoverage
                              : ""}
                      </div>
                      {row.coverage.hasFutureEntries && (
                        <div className="budget-overview-note">{labels.plannedMonths}</div>
                      )}
                    </td>
                    {visibleColumns.map((column) => {
                      const value = tableValues.get(row.year).get(column.key);
                      return (
                        <td key={column.key} style={mono}>
                          {column.key === "savingsRate"
                            ? formatBudgetPercent(value.value, lang)
                            : money(value.value)}
                          {metric === "total" && column.kind !== "metric" && (
                            <div className="budget-overview-note">
                              {formatBudgetPercent(value.share, lang)} · {labels.share}
                            </div>
                          )}
                          {metric !== "total" &&
                            column.key !== "savingsRate" &&
                            value.count !== null && (
                              <div className="budget-overview-note">
                                {value.count} {labels.nonzeroMonths}
                              </div>
                            )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
              {metric === "total" && (
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={2}>
                      {labels.allYearsTotal}
                    </th>
                    {visibleColumns.map((column) => (
                      <td key={column.key}>
                        {column.key === "savingsRate"
                          ? formatBudgetPercent(model.totals.savingsRate, lang)
                          : money(
                              column.kind === "metric"
                                ? column.key === "expenses"
                                  ? spending(model.totals.expenses)
                                  : model.totals[column.key]
                                : columnTotals.get(column.key)
                            )}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          {(excludedCount(model.excluded) > 0 || model.excluded.unavailableYears.length > 0) && (
            <p
              className="budget-overview-note"
              data-testid="overview-exclusions"
              style={{ marginTop: 8 }}
            >
              {labels.allYearsTotal} · {excludedText(model.excluded)}. {labels.excludedHelp}{" "}
              {labels.excludedScope}
              {model.excluded.amount === null && <> {labels.excludedAmountUnavailable}</>}
              {model.excluded.unavailableYears.length > 0 && (
                <>
                  {" "}
                  {labels.excludedUnknownYears.replace(
                    "{years}",
                    model.excluded.unavailableYears.join(", ")
                  )}
                </>
              )}
            </p>
          )}
          <p className="budget-overview-note" style={{ marginTop: 8 }}>
            {metric === "total" ? labels.signedHelp : labels.independentHelp}
          </p>
          {visibleColumns.some((column) => column.kind !== "metric") && (
            <p className="budget-overview-note" style={{ marginTop: 4 }}>
              {labels.columnMatchingHelp} {metric === "total" && labels.treeShareHelp}
            </p>
          )}
          {chosen && (
            <section
              className="budget-overview-detail"
              aria-label={`${labels.breakdown} ${chosen.year}`}
            >
              <div className="budget-overview-head">
                <h3 ref={detailHeading} tabIndex={-1} className="budget-overview-detail-heading">
                  {chosen.year} · {labels.breakdown}
                </h3>
                <span style={{ display: "inline-flex", alignItems: "center" }}>
                  <label className="budget-overview-year-select">
                    {labels.exploreYear}
                    <select
                      value={chosen.year}
                      onChange={(event) => {
                        const year = Number(event.target.value);
                        pendingLocalScroll.current = {
                          year,
                          positions: captureScrollAncestors(event.currentTarget),
                        };
                        selectYear(year);
                      }}
                    >
                      {model.years.map((row) => (
                        <option key={row.year} value={row.year}>
                          {row.year}
                        </option>
                      ))}
                    </select>
                  </label>
                  <InfoTip label={labels.exploreYear} text={labels.exploreYearInfo} />
                </span>
              </div>
              {chosen.status !== "available" ? (
                <p className="budget-overview-note">
                  {chosen.status === "empty" ? labels.empty : unavailable(chosen)}
                </p>
              ) : (
                <>
                  <dl
                    className="budget-overview-year-totals"
                    aria-label={`${chosen.year} ${labels[metric]}`}
                  >
                    {["income", "expenses", "balance"].map((key) => (
                      <div key={key}>
                        <dt>
                          {labels[key]} · {labels[metric]}
                        </dt>
                        <dd style={mono}>
                          {money(
                            key === "expenses"
                              ? spending(rowMetric(chosen, key))
                              : rowMetric(chosen, key)
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {metric === "total" && (
                    <section className="budget-overview-comparison" aria-label={labels.comparison}>
                      <h4>
                        {labels.comparison}
                        {chosen.comparison ? ` · ${chosen.comparison.previousYear}` : ""}
                      </h4>
                      {chosen.comparison ? (
                        <dl>
                          {["income", "expenses", "balance"].map((key) => (
                            <div key={key}>
                              <dt>{labels[key]}</dt>
                              <dd>
                                {delta(
                                  key === "expenses"
                                    ? spending(chosen.comparison[key].difference)
                                    : chosen.comparison[key].difference
                                )}
                                {chosen.comparison.coverageComparable
                                  ? ` (${formatBudgetPercent(key === "expenses" ? spending(chosen.comparison[key].percent) : chosen.comparison[key].percent, lang)})`
                                  : ""}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="budget-overview-note">{labels.noComparison}</p>
                      )}
                      {chosen.comparison && (
                        <p className="budget-overview-note">
                          {chosen.comparison.coverageComparable
                            ? labels.comparable
                            : labels.comparisonHelp}
                        </p>
                      )}
                    </section>
                  )}
                  <BudgetOverviewBreakdown
                    year={chosen}
                    metric={metric}
                    money={money}
                    lang={lang}
                    labels={labels}
                    hiddenCategoryIds={
                      libraryHiddenByYear[String(chosen.year)]?.categories || hiddenCategoryIds
                    }
                    hiddenGroupIds={libraryHiddenByYear[String(chosen.year)]?.groups}
                    hiddenItemIds={libraryHiddenByYear[String(chosen.year)]?.items}
                  />
                </>
              )}
              {chosen.excluded &&
                chosen.excluded.transactionCount +
                  chosen.excluded.manualEntryCount +
                  chosen.excluded.staticValueCount >
                  0 && (
                  <p className="budget-overview-note" style={{ marginTop: 12 }}>
                    {labels.excluded}:{" "}
                    {chosen.excluded.transactionCount +
                      chosen.excluded.manualEntryCount +
                      chosen.excluded.staticValueCount}{" "}
                    {labels.records} · {money(chosen.excluded.amount)}. {labels.excludedHelp}
                  </p>
                )}
            </section>
          )}
        </>
      )}
    </section>
  );
}
