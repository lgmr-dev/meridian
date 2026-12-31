import React, {
  useMemo,
  useState,
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
  useId,
} from "react";
import { DragDropContext, Droppable, Draggable } from "@hello-pangea/dnd";
import { C, mono, sans } from "../../theme";
import { getActiveLocale, T } from "../../i18n";
import StatCard from "../../components/ui/StatCard";
import InfoTip from "../../components/ui/InfoTip";
import PeriodNavigationButton from "../../components/ui/PeriodNavigationButton";
import NetWorthChart from "./NetWorthChart";
import VariationChart from "./VariationChart";
import ReturnsChart from "./ReturnsChart";
import ReturnsBreakdownTable from "./ReturnsBreakdownTable";
import CashflowEditor from "./CashflowEditor";
import CashflowPeriodRepair from "./CashflowPeriodRepair";
import AssetClassAllocationPanel from "./AssetClassAllocationPanel";
import MethodologyGuide from "../../components/MethodologyGuide";
import IntroSurface from "../../components/ui/IntroSurface";
import usePersistedState from "../../hooks/usePersistedState";
import { useConfigSync } from "../../hooks/useConfigSync.jsx";
import {
  parseDDMMYYYY,
  todayDDMMYYYY,
  listPersonsForSnapshot,
  isSpecifiedHolding,
  assetClassKey,
  canonicalAssetClassName,
  accountSourceMode,
  hierarchyCategoryKeyMatches,
  planSnapshotDelete,
  snapshotDestructiveIdentitySet,
} from "./useNetWorthConfig";
import AccountDetail from "./AccountDetail";
import {
  aggregateAccount,
  combineAggregates,
  convertAmount,
  hasAccountCashSource,
  scaleAggregate,
  trustedFxRatesForSnapshot,
} from "./aggregateHoldings";
import { isInvalidOptionalNumber, parseOptionalNumber } from "./parseOptionalNumber";
import { formatFixed, formatPlainValue, parseLocaleNumber } from "../../utils/localeNumber";
import {
  assetClassEntries,
  buildAssetClassBreakdownData,
  UNCATEGORIZED_CLASS_IDENTITY,
} from "./assetClassAllocation";
import {
  categoryIdentityKey,
  getCategoryMetadataValue,
  tupleIdentityKey,
} from "./hierarchyIdentity";
import {
  copySafeRecord,
  createSafeRecord,
  deleteRecordValue,
  ensureRecordValue,
  getRecordValue,
  setRecordValue,
} from "./safeRecord";
import {
  defaultColumnVisibility,
  isColumnVisible,
  isMetaColumn,
  resolveColumnOrder,
  visibleColumnsInOrder,
} from "./columnLayout";
import { formatPercent } from "./formatPercent";
import {
  finiteAdd,
  finiteDivide,
  finiteMultiply,
  finiteSubtract,
  roundFiniteToCents,
} from "../../utils/finiteMath";

function fmtCur(v, currency) {
  if (v == null || !Number.isFinite(Number(v))) return "\u2014";
  const compact = Math.abs(Number(v)) >= 1000;
  return new Intl.NumberFormat(getActiveLocale(), {
    style: "currency",
    currency,
    notation: compact ? "compact" : "standard",
    minimumFractionDigits: compact ? 1 : 0,
    maximumFractionDigits: compact ? 1 : 0,
  }).format(Number(v));
}

function finiteFinancialValue(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sumFinancialValues(values) {
  let total = 0;
  for (const value of values) {
    const number = finiteFinancialValue(value);
    if (number === null) return null;
    total = finiteAdd(total, number);
    if (total === null) return null;
  }
  return total;
}

function addFinancialValue(total, value) {
  if (total === null) return null;
  const number = finiteFinancialValue(value);
  return number === null ? null : finiteAdd(total, number);
}

function weightedFinancialValue(value, weight = 1) {
  const number = finiteFinancialValue(value);
  const numericWeight = finiteFinancialValue(weight);
  return number === null || numericWeight === null ? null : finiteMultiply(number, numericWeight);
}

function financialRatio(numerator, denominator) {
  const resolvedNumerator = finiteFinancialValue(numerator);
  const resolvedDenominator = finiteFinancialValue(denominator);
  if (resolvedNumerator === null || resolvedDenominator === null || resolvedDenominator <= 0) {
    return null;
  }
  return finiteDivide(resolvedNumerator, resolvedDenominator);
}

function fmtPct(v) {
  return formatPercent(v, { showPositiveSign: true });
}

function fmtDays(v) {
  if (v == null || !Number.isFinite(v)) return null;
  return (T.netWorth.stats.daysShort || "{n}d").replace("{n}", String(v));
}

function ViewModeToggle({ viewMode, setViewMode }) {
  const opts = [
    { key: "data", label: T.common.data || "Data" },
    { key: "instructions", label: T.common.instructions || "Instructions" },
  ];
  return (
    <div
      role="group"
      aria-label={T.netWorth.accessibility.viewMode}
      style={{ display: "flex", gap: 4, marginBottom: 12 }}
    >
      {opts.map((opt) => {
        const active = viewMode === opt.key;
        return (
          <button
            key={opt.key}
            aria-pressed={active}
            onClick={() => setViewMode(opt.key)}
            style={{
              padding: "4px 12px",
              background: active ? C.accent + "22" : "transparent",
              border: `1px solid ${active ? C.accent : C.border}`,
              borderRadius: 6,
              color: active ? C.accent : C.textDim,
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 510,
              letterSpacing: "normal",
              ...sans,
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

const sectionTitle = () => ({
  fontSize: 13,
  letterSpacing: "normal",
  color: C.textDim,
  marginBottom: 8,
  marginTop: 24,
  ...mono,
});

const tableStyle = {
  width: "100%",
  borderCollapse: "collapse",
  ...mono,
  fontSize: 14,
};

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
  fontSize: 14,
  ...mono,
});

const ACCOUNT_TREE_INDENT = {
  group: 0,
  category: 16,
  account: 32,
  holdings: 48,
};

const ACCOUNT_TREE_NAME_TEXT_OFFSET = 62;
const ACCOUNT_TREE_NAME_COL_WIDTH = 260;
const ACCOUNT_TREE_ACTION_COL_WIDTH = 36;
const ACCOUNT_TREE_MIN_COLUMN_SCALE = 0.85;
const ACCOUNT_TREE_CELL_PADDING_X = 16;
const ACCOUNT_TREE_VALUE_CHAR_WIDTH = 10.5;

const EMPTY_CURRENCIES = [];

const DIRTY_ROW_STYLE = () => ({
  boxShadow: `inset 3px 0 0 ${C.accent2}`,
  background: `${C.accent2}10`,
});

const DEFAULT_AGGREGATE_COLS = {
  showCostBasis: true,
  showValue: true,
  showPl: true,
};

function visibleAggregateCols(aggregateCols) {
  return {
    showCostBasis: aggregateCols?.showCostBasis ?? DEFAULT_AGGREGATE_COLS.showCostBasis,
    showValue: aggregateCols?.showValue ?? DEFAULT_AGGREGATE_COLS.showValue,
    showPl: aggregateCols?.showPl ?? DEFAULT_AGGREGATE_COLS.showPl,
  };
}

function columnLayoutVisibility(tableLayout, aggregateCols) {
  if (tableLayout?.visibility) {
    return {
      ...defaultColumnVisibility(),
      ...tableLayout.visibility,
    };
  }
  const cols = visibleAggregateCols(aggregateCols);
  return {
    ...defaultColumnVisibility(),
    "agg:costBasis": cols.showCostBasis,
    "agg:value": cols.showValue,
    "agg:pl": cols.showPl,
  };
}

function reorderVisibleColumns(
  order,
  visibility,
  displayCurrencies,
  sourceIndex,
  destinationIndex,
  includeMeta = true
) {
  const visible = visibleColumnsInOrder(order, visibility, displayCurrencies, { includeMeta });
  if (
    sourceIndex < 0 ||
    destinationIndex < 0 ||
    sourceIndex >= visible.length ||
    destinationIndex >= visible.length ||
    sourceIndex === destinationIndex
  ) {
    return order;
  }

  const reordered = [...visible];
  const [moved] = reordered.splice(sourceIndex, 1);
  reordered.splice(destinationIndex, 0, moved);
  let visibleIdx = 0;
  return order.map((id) =>
    isColumnVisible(id, visibility, displayCurrencies) && (includeMeta || !isMetaColumn(id))
      ? reordered[visibleIdx++]
      : id
  );
}

function useVisibleTableColumns(tableLayout, displayCurrencies, aggregateCols, includeMeta = true) {
  const visibility = useMemo(
    () => columnLayoutVisibility(tableLayout, aggregateCols),
    [tableLayout?.visibility, aggregateCols]
  );
  const order = useMemo(
    () => resolveColumnOrder(tableLayout?.order, displayCurrencies),
    [tableLayout?.order, displayCurrencies]
  );
  const columns = useMemo(
    () => visibleColumnsInOrder(order, visibility, displayCurrencies, { includeMeta }),
    [order, visibility, displayCurrencies, includeMeta]
  );
  const onColumnDragEnd = useCallback(
    (result) => {
      const { source, destination } = result;
      if (!destination || source.index === destination.index || !tableLayout?.setOrder) return;
      tableLayout.setOrder((prevOrder) => {
        const resolved = resolveColumnOrder(prevOrder, displayCurrencies);
        return reorderVisibleColumns(
          resolved,
          visibility,
          displayCurrencies,
          source.index,
          destination.index,
          includeMeta
        );
      });
    },
    [displayCurrencies, includeMeta, tableLayout?.setOrder, visibility]
  );
  return { columns, onColumnDragEnd, visibility };
}

function columnHeaderLabel(id) {
  if (id.startsWith("cur:")) return id.slice(4);
  if (id === "agg:costBasis") return T.netWorth.aggregateColumns.costBasis;
  if (id === "agg:value") return T.netWorth.aggregateColumns.value;
  if (id === "agg:pl") return T.netWorth.aggregateColumns.pl;
  if (id === "pct") return T.netWorth.showColumns.pctOfTotalShort;
  if (id === "assetClass") return T.netWorth.showColumns.assetClass;
  if (id === "tags") return T.netWorth.showColumns.tags;
  return id;
}

function columnHeaderInfo(id) {
  if (id.startsWith("cur:")) return T.netWorth.accountTree.currencyColumnInfo;
  if (id === "agg:costBasis") return T.netWorth.aggregateColumns.costBasisInfo;
  if (id === "agg:value") return T.netWorth.aggregateColumns.valueInfo;
  if (id === "agg:pl") return T.netWorth.aggregateColumns.plInfo;
  if (id === "pct") return T.netWorth.showColumns.pctOfTotalInfo;
  return null;
}

function columnHeaderStyle(id) {
  const isNumeric = id.startsWith("cur:") || id.startsWith("agg:") || id === "pct";
  return {
    ...thStyle(),
    textAlign: isNumeric ? "right" : "left",
    minWidth: accountTreeColumnWidth(id),
    color: id.startsWith("agg:") ? C.accent2 : C.muted,
    cursor: "grab",
    userSelect: "none",
  };
}

function DraggableColumnHeader({ id, droppableId, dragProvided, dragSnapshot }) {
  const [isHovered, setIsHovered] = useState(false);
  const showGrip = isHovered || dragSnapshot.isDragging;
  return (
    <th
      ref={dragProvided.innerRef}
      {...dragProvided.draggableProps}
      {...dragProvided.dragHandleProps}
      data-testid={`column-header-${droppableId}-${id}`}
      title={T.netWorth.showColumns.dragToReorder}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setIsHovered(true)}
      onBlur={() => setIsHovered(false)}
      style={{
        ...columnHeaderStyle(id),
        cursor: dragSnapshot.isDragging ? "grabbing" : "grab",
        ...(dragSnapshot.isDragging
          ? {
              background: C.panel,
              boxShadow: `0 2px 8px ${C.bg}99`,
            }
          : {}),
        ...dragProvided.draggableProps.style,
      }}
    >
      <span
        style={{
          display: "flex",
          alignItems: "center",
          flexDirection: isAccountTreeMetaColumn(id) ? "row" : "row-reverse",
          gap: 6,
          minWidth: 0,
          position: "relative",
        }}
      >
        <span style={{ whiteSpace: "nowrap" }}>{columnHeaderLabel(id)}</span>
        {columnHeaderInfo(id) && (
          <span
            style={{ display: "inline-flex", alignItems: "center", height: 16, textAlign: "left" }}
          >
            <InfoTip text={columnHeaderInfo(id)} label={columnHeaderLabel(id)} />
          </span>
        )}
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            [isAccountTreeMetaColumn(id) ? "right" : "left"]: -8,
            width: 12,
            color: C.muted,
            opacity: showGrip ? 0.75 : 0,
            transition: "opacity 120ms ease",
            lineHeight: 1,
            textAlign: "center",
          }}
        >
          {"\u2837"}
        </span>
      </span>
    </th>
  );
}

function ColumnHeaderRow({ columns, droppableId, hasActionColumn = false }) {
  return (
    <Droppable droppableId={droppableId} type="COLUMN" direction="horizontal">
      {(dropProvided) => (
        <tr ref={dropProvided.innerRef} {...dropProvided.droppableProps}>
          <th style={{ ...thStyle(), minWidth: ACCOUNT_TREE_NAME_COL_WIDTH }}></th>
          {columns.map((id, index) => (
            <Draggable
              key={`${droppableId}-${id}`}
              draggableId={`${droppableId}::${id}`}
              index={index}
            >
              {(dragProvided, dragSnapshot) => (
                <DraggableColumnHeader
                  id={id}
                  droppableId={droppableId}
                  dragProvided={dragProvided}
                  dragSnapshot={dragSnapshot}
                />
              )}
            </Draggable>
          ))}
          {dropProvided.placeholder}
          {hasActionColumn && (
            <th
              style={{
                ...thStyle(),
                textAlign: "center",
                minWidth: ACCOUNT_TREE_ACTION_COL_WIDTH,
              }}
            ></th>
          )}
        </tr>
      )}
    </Droppable>
  );
}

function accountTreeColumnWidth(id) {
  if (id.startsWith("cur:")) return 108;
  if (id === "agg:costBasis") return 116;
  if (id === "agg:value") return 112;
  if (id === "agg:pl") return 108;
  if (id === "pct") return 102;
  if (id === "assetClass") return 116;
  if (id === "tags") return 152;
  return 96;
}

function accountTreeLayoutColumnWidth(id) {
  const width = accountTreeColumnWidth(id);
  if (!id.startsWith("cur:")) return width;
  const longestValue = Math.max(
    ...[-999, -999949, -999949e3, -999949e6, -999949e9].map(
      (value) => fmtCur(value, id.slice(4)).length
    )
  );
  return Math.max(
    width,
    Math.ceil(
      (longestValue * ACCOUNT_TREE_VALUE_CHAR_WIDTH + ACCOUNT_TREE_CELL_PADDING_X) /
        ACCOUNT_TREE_MIN_COLUMN_SCALE
    )
  );
}

function accountTreeColumnWeight(columns, hasActionColumn) {
  return (
    ACCOUNT_TREE_NAME_COL_WIDTH +
    columns.reduce((sum, id) => sum + accountTreeLayoutColumnWidth(id), 0) +
    (hasActionColumn ? ACCOUNT_TREE_ACTION_COL_WIDTH : 0)
  );
}

function isAccountTreeMetaColumn(id) {
  return id === "assetClass" || id === "tags";
}

function accountTreeResponsiveCss(columns) {
  const cell = (index) => `:is(td:not([colspan]), th):nth-child(${index + 2})`;
  const row = ".networth-account-tree > :is(thead, tbody) > tr";
  const numericColumns = columns.filter((id) => !isAccountTreeMetaColumn(id));
  const numericTotal = accountTreeColumnWeight(numericColumns, true);
  const share = (weight) => `${((100 * weight) / numericTotal).toFixed(4)}%`;
  const tableMinWidth = accountTreeColumnWeight(columns, true);
  const foldedMinWidth = Math.ceil(numericTotal * ACCOUNT_TREE_MIN_COLUMN_SCALE);
  const actionCell = cell(columns.length);
  return `
    @container networth-accounts (max-width: ${tableMinWidth - 0.02}px) {
      .networth-account-tree, .networth-account-tree > :is(thead, tbody) { display: block; }
      .networth-account-tree > colgroup { display: none; }
      ${row}:not(:has(> td[colspan])) {
        display: flex !important; flex-wrap: wrap; align-items: center;
        background: var(--account-row-background, transparent) !important;
        border-top: var(--account-row-divider, 0);
        border-bottom: 1px solid ${C.border};
      }
      ${row}:has(> td[colspan]), .networth-account-tree > tbody > tr > td[colspan] { display: block; }
      ${row} > :is(td:not([colspan]), th) {
        box-sizing: border-box; min-width: 0 !important;
        background: transparent !important;
        border-top: 0 !important; border-bottom: 0 !important;
      }
      .networth-account-tree > tbody > tr:not(:has(> td[colspan]))::before {
        content: ""; order: 2; flex: 0 0 var(--account-row-indent, 8px);
      }
      ${columns
        .map((id, index) =>
          isAccountTreeMetaColumn(id)
            ? `${row} > ${cell(index)} { order: 3; display: flex; align-items: center; flex: 0 1 auto; padding: 0 12px 4px 0 !important; }
               ${row} > ${cell(index)}:is(:empty, th) { display: none; }`
            : `${row} > ${cell(index)} { order: 0; flex: 0 0 ${share(accountTreeLayoutColumnWidth(id))}; }`
        )
        .join("\n")}
      ${row} > :first-child { order: 0; flex: 1 1 calc(${share(ACCOUNT_TREE_NAME_COL_WIDTH)} - 1px); }
      ${row} > ${actionCell} { order: 1; flex: 0 0 ${share(ACCOUNT_TREE_ACTION_COL_WIDTH)}; }
    }
    @container networth-accounts (max-width: ${foldedMinWidth - 0.02}px) {
      .networth-account-tree > thead { display: none; }
      ${row} > :first-child { flex-basis: calc(100% - 60px); }
      ${row} > ${actionCell} { order: 0; flex: 0 0 52px; }
      ${columns
        .map((id, index) =>
          isAccountTreeMetaColumn(id)
            ? ""
            : `.networth-account-tree > tbody > tr > ${cell(index)} { order: 1; flex-basis: 16.6666%; align-self: flex-start; }
               .networth-account-tree > tbody > tr > ${cell(index)}::before {
                 content: ${JSON.stringify(columnHeaderLabel(id))}; display: block;
                 color: ${C.muted}; font-size: 11px; font-weight: 400;
               }`
        )
        .join("\n")}
      .networth-account-tree > tbody > tr > td > span[role="button"] { align-items: flex-start; }
    }
    @media (max-width: 720px) {
      ${row} > td:not([colspan]):first-child {
        padding-left: calc(var(--account-row-indent, 70px) - ${ACCOUNT_TREE_NAME_TEXT_OFFSET}px) !important;
      }
      ${row} > td:not([colspan]):first-child span[role="button"] {
        display: inline-flex; align-items: center;
      }
      ${row} > td:not([colspan]):first-child .drag-handle {
        min-width: 24px !important; margin-right: 0 !important;
      }
      .networth-account-tree > tbody > tr:not(:has(> td[colspan]))::before {
        flex-basis: calc(var(--account-row-indent, 0px) + 6px);
      }
    }
    @container networth-accounts (max-width: 599.98px) {
      ${columns
        .map((id, index) =>
          isAccountTreeMetaColumn(id)
            ? ""
            : `.networth-account-tree > tbody > tr > ${cell(index)} { flex-basis: 33.3333%; }`
        )
        .join("\n")}
    }
  `;
}

function AccountTreeColGroup({ columns, hasActionColumn = false }) {
  const total = accountTreeColumnWeight(columns, hasActionColumn);
  const width = (weight) => `${(100 * weight) / total}%`;
  return (
    <colgroup>
      <col style={{ width: width(ACCOUNT_TREE_NAME_COL_WIDTH) }} />
      {columns.map((id) => (
        <col key={id} style={{ width: width(accountTreeLayoutColumnWidth(id)) }} />
      ))}
      {hasActionColumn && <col style={{ width: width(ACCOUNT_TREE_ACTION_COL_WIDTH) }} />}
    </colgroup>
  );
}

function ReadOnlyTagList({ tags }) {
  if (!tags?.length) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
      {tags.map((tag) => (
        <span
          key={tag}
          style={{
            fontSize: 10,
            color: C.muted,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            padding: "1px 5px",
            ...mono,
          }}
        >
          {tag}
        </span>
      ))}
    </div>
  );
}

function formatAggregateAmount(value, currency, privacy, signed = false) {
  if (value == null || Number.isNaN(value)) return "\u2014";
  if (privacy) return "\u2022\u2022\u2022";
  return signed && value > 0 ? `+${fmtCur(value, currency)}` : fmtCur(value, currency);
}

function AggregateValueCell({
  columnId,
  aggregate,
  baseCurrency,
  privacy,
  testPrefix,
  cellStyle,
  costBasisEditor,
  showPlPercentage = false,
}) {
  const hasValue = !!aggregate?.hasValue;
  const pl = aggregate?.pl;
  const missingCostBasisCount = aggregate?.missingCostBasisCount || 0;
  const missingCostBasisMarker =
    missingCostBasisCount > 0 ? (
      <span
        data-testid={testPrefix ? `${testPrefix}-costBasis-missing` : undefined}
        title={(
          T.netWorth.holdingsTable.missingCostBasisWarning ||
          "{count} holdings missing cost basis \u2014 P/L partial"
        ).replace("{count}", String(missingCostBasisCount))}
        style={{
          color: C.accent2,
          fontSize: 11,
          lineHeight: 1,
          ...mono,
        }}
      >
        {"\u26A0"}
      </span>
    ) : null;
  if (columnId === "agg:costBasis") {
    return (
      <td
        data-testid={testPrefix ? `${testPrefix}-costBasis` : undefined}
        style={{
          ...tdStyle(),
          textAlign: "right",
          color: C.accent2,
          fontVariantNumeric: "tabular-nums",
          ...cellStyle,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            justifyContent: "flex-end",
            alignItems: "center",
            gap: 4,
            width: "100%",
          }}
        >
          {costBasisEditor ? (
            <InlineEditCell
              value={costBasisEditor.value}
              display={costBasisEditor.display}
              cellKey={costBasisEditor.cellKey}
              editingCell={costBasisEditor.editingCell}
              setEditingCell={costBasisEditor.setEditingCell}
              onCommit={costBasisEditor.onCommit}
              parseValue={costBasisEditor.parseValue}
              allowEmptyCommit
              style={costBasisEditor.style}
              inputStyle={costBasisEditor.inputStyle}
              ariaLabel={costBasisEditor.ariaLabel}
            />
          ) : (
            formatAggregateAmount(aggregate?.costBasis, baseCurrency, privacy)
          )}
          {missingCostBasisMarker}
        </span>
      </td>
    );
  }
  if (columnId === "agg:value") {
    return (
      <td
        data-testid={testPrefix ? `${testPrefix}-value` : undefined}
        style={{
          ...tdStyle(),
          textAlign: "right",
          color: C.accent2,
          fontVariantNumeric: "tabular-nums",
          ...cellStyle,
        }}
      >
        {hasValue ? formatAggregateAmount(aggregate?.value ?? 0, baseCurrency, privacy) : "\u2014"}
      </td>
    );
  }
  if (columnId === "agg:pl") {
    const costBasis = aggregate?.costBasis;
    const plPct =
      !privacy && pl != null && costBasis != null && costBasis !== 0
        ? (pl / Math.abs(costBasis)) * 100
        : null;
    const plPercentText =
      plPct != null ? formatPercent(plPct, { showPositiveSign: true, valueIsPercent: true }) : null;
    const plTitle =
      plPct != null
        ? (T.netWorth.aggregateColumns.plPercentOfCost || "P/L {pct}").replace(
            "{pct}",
            plPercentText
          )
        : undefined;
    return (
      <td
        data-testid={testPrefix ? `${testPrefix}-pl` : undefined}
        title={plTitle}
        style={{
          ...tdStyle(),
          textAlign: "right",
          color:
            pl == null || privacy ? C.textDim : pl > 0 ? C.accent3 : pl < 0 ? C.danger : C.textDim,
          fontVariantNumeric: "tabular-nums",
          ...cellStyle,
        }}
      >
        <div>{formatAggregateAmount(pl, baseCurrency, privacy, true)}</div>
        {showPlPercentage && plPercentText != null && (
          <div
            data-testid={testPrefix ? `${testPrefix}-pl-percent` : undefined}
            style={{
              fontSize: 10,
              color: C.muted,
              lineHeight: 1.1,
              marginTop: 1,
            }}
          >
            {plPercentText}
          </div>
        )}
      </td>
    );
  }
  return null;
}

function hasSpecifiedHoldings(account) {
  return (
    accountSourceMode(account) === "structured" &&
    (account?.assetClasses || []).some((cls) => (cls.holdings || []).some(isSpecifiedHolding))
  );
}

function hasCashSource(account) {
  return accountSourceMode(account) === "structured" && hasAccountCashSource(account);
}

function accountAssetClassLabel(
  account,
  categoryAssetClasses = {},
  multiAssetLabel = T.netWorth.assetClassBreakdown.multiAsset
) {
  if (hasSpecifiedHoldings(account)) {
    const names = [
      ...new Set(
        (account.assetClasses || [])
          .filter((cls) => cls.placeholder !== true)
          .map((cls) => cls.name)
          .filter(Boolean)
      ),
    ];
    if (names.length === 0) return null;
    return names.length === 1 ? names[0] : multiAssetLabel;
  }
  return (
    account?.assetClass ||
    getCategoryMetadataValue(categoryAssetClasses, account?.person, account?.category, null) ||
    null
  );
}

const cellInput = () => ({
  background: C.inputBg,
  border: `1px solid ${C.accent}66`,
  borderRadius: 2,
  color: C.text,
  ...mono,
  fontSize: 13,
  padding: "3px 5px",
  outline: "none",
  width: 80,
  textAlign: "right",
});

const cellInputName = () => ({
  ...cellInput(),
  width: 140,
  minWidth: 0,
  boxSizing: "border-box",
  textAlign: "left",
});

const inlineEditErrorStyle = () => ({
  color: C.danger,
  fontSize: 10,
  lineHeight: 1.1,
  maxWidth: 150,
  textAlign: "right",
  whiteSpace: "normal",
  ...mono,
});

function inlineEditErrorId(cellKey) {
  return `inline-edit-${String(cellKey).replace(/[^A-Za-z0-9_-]/g, "-")}-error`;
}

const nameCellContent = {
  display: "flex",
  alignItems: "center",
  minWidth: 0,
};

const nameCellText = {
  minWidth: 0,
  overflowWrap: "anywhere",
  ...sans,
};

function normalizeDisplayCurrency(code) {
  return typeof code === "string" ? code.trim().toUpperCase() : code;
}

function accountCostBasisDraftValue(account, fallbackBaseCurrency, fxRates) {
  const explicit = parseOptionalNumber(account?.costBasis);
  if (isInvalidOptionalNumber(explicit)) return undefined;
  if (explicit !== undefined) return explicit;
  if (accountSourceMode(account) !== "structured" || !hasAccountCashSource(account)) {
    return undefined;
  }

  const acctBase = normalizeDisplayCurrency(account?.baseCurrency || fallbackBaseCurrency);
  const cashCurrency = normalizeDisplayCurrency(account?.cashCurrency || acctBase);
  const converted = convertAmount(account?.cash, cashCurrency, acctBase, fxRates || {});
  return converted.ok ? converted.value : undefined;
}

export function buildCurrencyCommitPatch({
  editedCur,
  rawVal,
  currencies,
  fxRates,
  account,
  fallbackBaseCurrency,
}) {
  const numVal = Number(rawVal);
  if (!Number.isFinite(numVal)) return { ok: false, reason: "invalid_amount" };
  const from = normalizeDisplayCurrency(editedCur);
  const patch = {
    [from]: numVal,
    baseCurrency: from,
    manualBalances: { [from]: numVal },
    mode: "manual",
    _isNew: undefined,
  };
  const missingPairs = [];
  const ambiguousPairs = [];

  for (const cur of (currencies || []).map(normalizeDisplayCurrency).filter(Boolean)) {
    if (cur === from) continue;
    if (numVal === 0) {
      patch[cur] = 0;
      continue;
    }
    const converted = convertAmount(numVal, from, cur, fxRates || {});
    if (!converted.ok) {
      if (converted.reason === "missing_fx") missingPairs.push(`${from}/${cur}`);
      else if (converted.reason === "ambiguous_fx") ambiguousPairs.push(`${from}/${cur}`);
      else return { ok: false, reason: converted.reason };
      continue;
    }
    const rounded = roundFiniteToCents(converted.value);
    if (rounded === null) return { ok: false, reason: "numeric_overflow" };
    patch[cur] = rounded;
  }

  const costBasis = parseOptionalNumber(account?.costBasis);
  const previousBase = normalizeDisplayCurrency(account?.baseCurrency || fallbackBaseCurrency);
  if (costBasis && !isInvalidOptionalNumber(costBasis) && previousBase !== from) {
    const converted = convertAmount(costBasis, previousBase, from, fxRates || {});
    if (converted.ok) {
      patch.costBasis = roundFiniteToCents(converted.value);
      if (patch.costBasis === null) return { ok: false, reason: "numeric_overflow" };
    } else if (converted.reason === "missing_fx") missingPairs.push(`${from}/${previousBase}`);
    else if (converted.reason === "ambiguous_fx") ambiguousPairs.push(`${from}/${previousBase}`);
    else return { ok: false, reason: converted.reason };
  }

  if (ambiguousPairs.length > 0) {
    return { ok: false, reason: "ambiguous_fx", missingPairs: [...new Set(ambiguousPairs)] };
  }
  if (missingPairs.length > 0)
    return { ok: false, reason: "missing_fx", missingPairs: [...new Set(missingPairs)] };
  return { ok: true, patch };
}

export function ownershipSignatureForGroup(snap, groupName, fallbackWeights = {}) {
  const tags = getRecordValue(snap?.groupTags, groupName, []);
  const weights = getRecordValue(snap?.groupTagWeights || fallbackWeights, groupName, {});
  const owners = [];
  let assigned = 0;
  for (const tag of tags) {
    const w = getRecordValue(weights, tag, undefined);
    if (w !== undefined && w < 1) {
      owners.push(["owner", String(tag), Number(w).toFixed(8)]);
      assigned += Number(w);
    }
  }
  if (owners.length === 0) return JSON.stringify([["self", String(groupName)]]);
  const residual = 1 - assigned;
  if (Math.abs(residual) > 1e-12) owners.push(["residual", residual.toFixed(8)]);
  return JSON.stringify(owners.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
}

export function accountMoveChangesOwnership(snap, sourcePerson, destPerson, fallbackWeights = {}) {
  if (!sourcePerson || !destPerson || sourcePerson === destPerson) return false;
  return (
    ownershipSignatureForGroup(snap, sourcePerson, fallbackWeights) !==
    ownershipSignatureForGroup(snap, destPerson, fallbackWeights)
  );
}

export function categoryMoveDestinationOccupied(snap, destPerson, category) {
  return (
    (snap?.accounts || []).some(
      (account) =>
        account.person === destPerson && assetClassKey(account.category) === assetClassKey(category)
    ) ||
    [snap?.categoryTags, snap?.categoryAssetClasses].some(
      (map) =>
        map &&
        Object.keys(map).some((key) => hierarchyCategoryKeyMatches(key, destPerson, category))
    )
  );
}

export function InlineEditCell({
  value,
  display,
  cellKey,
  editingCell,
  setEditingCell,
  onCommit,
  style,
  inputStyle,
  parseValue,
  allowEmptyCommit = false,
  disabled = false,
  ariaLabel,
}) {
  const inputRef = useRef(null);
  const buttonRef = useRef(null);
  const returnFocusRef = useRef(false);
  const [draft, setDraft] = useState(formatPlainValue(value));
  const [invalidDraft, setInvalidDraft] = useState(false);
  const prevValue = useRef(value);
  const isEditing = editingCell?.key === cellKey;

  if (value !== prevValue.current) {
    prevValue.current = value;
    setDraft(formatPlainValue(value));
    setInvalidDraft(false);
  }

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    } else if (!isEditing && returnFocusRef.current) {
      returnFocusRef.current = false;
      buttonRef.current?.focus();
    }
  }, [isEditing]);

  const startEdit = () => {
    setDraft(formatPlainValue(value));
    setInvalidDraft(false);
    setEditingCell({ key: cellKey });
  };

  const commit = () => {
    const empty = String(draft).trim() === "";
    if (empty && !allowEmptyCommit) {
      setEditingCell(null);
      return;
    }
    const parsed = parseValue ? parseValue(draft) : draft;
    if (isInvalidOptionalNumber(parsed)) {
      setInvalidDraft(true);
      inputRef.current?.focus();
      return false;
    }
    if (parsed !== value && draft !== formatPlainValue(value) && onCommit(parsed) === false) {
      return false;
    }
    setInvalidDraft(false);
    setEditingCell(null);
    return true;
  };

  const cancel = () => {
    setInvalidDraft(false);
    setEditingCell(null);
  };

  const onDraftChange = (nextValue) => {
    setDraft(nextValue);
    if (invalidDraft) setInvalidDraft(false);
  };

  const resolvedInputStyle = invalidDraft
    ? {
        ...(inputStyle || cellInput()),
        border: `1px solid ${C.danger}`,
        color: C.danger,
      }
    : inputStyle || cellInput();
  const errorId = inlineEditErrorId(cellKey);

  if (disabled) {
    const hasContent = (display != null && display !== "") || (value != null && value !== "");
    const rendered = display != null ? display : value;
    return <span style={{ cursor: "default", ...style }}>{hasContent ? rendered : "—"}</span>;
  }

  if (isEditing) {
    return (
      <span style={{ display: "inline-grid", justifyItems: "end", gap: 2 }}>
        <input
          ref={inputRef}
          aria-label={ariaLabel}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && commit() !== false) returnFocusRef.current = true;
            if (e.key === "Escape") {
              returnFocusRef.current = true;
              cancel();
            }
          }}
          aria-invalid={invalidDraft || undefined}
          aria-describedby={invalidDraft ? errorId : undefined}
          title={invalidDraft ? T.netWorth.invalidNumber : undefined}
          style={resolvedInputStyle}
        />
        {invalidDraft ? (
          <span id={errorId} role="alert" style={inlineEditErrorStyle()}>
            {T.netWorth.invalidNumberShort || T.netWorth.invalidNumber}
          </span>
        ) : null}
      </span>
    );
  }

  const hasContent = (display != null && display !== "") || (value != null && value !== "");
  const rendered = display != null ? display : value;
  return (
    <span
      ref={buttonRef}
      role="button"
      aria-label={ariaLabel}
      tabIndex={0}
      onClick={startEdit}
      onDoubleClick={startEdit}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " " || event.key === "F2") {
          event.preventDefault();
          startEdit();
        }
      }}
      style={{ cursor: "default", ...style }}
      title={T.netWorth.doubleClickHint}
    >
      {hasContent ? rendered : <span style={{ fontStyle: "italic", color: C.muted }}>—</span>}
    </span>
  );
}

function tagChipStyle() {
  return {
    boxSizing: "border-box",
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    padding: "0 4px",
    background: C.iris + "15",
    border: `1px solid ${C.iris}33`,
    borderRadius: 4,
    fontSize: 11,
    fontWeight: 400,
    lineHeight: 1.2,
    color: C.iris,
    ...mono,
    whiteSpace: "nowrap",
    maxWidth: "100%",
  };
}

function TreeDeleteConfirmation({ title, description, onConfirm, onCancel }) {
  const descriptionId = useId();
  const panelRef = useRef(null);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  useLayoutEffect(() => {
    const place = () => {
      const panel = panelRef.current;
      if (!panel) return;
      const anchor = panel.parentElement.getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      setPosition({
        left: Math.max(8, Math.min(anchor.right - box.width, window.innerWidth - box.width - 8)),
        top: Math.max(
          8,
          Math.min(
            anchor.top + (anchor.height - box.height) / 2,
            window.innerHeight - box.height - 8
          )
        ),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [title, description]);
  const buttonStyle = (danger) => ({
    ...sans,
    fontSize: 12,
    fontWeight: 500,
    lineHeight: 1.2,
    minHeight: 30,
    padding: "6px 12px",
    borderRadius: 6,
    border: `1px solid ${danger ? C.danger + "66" : C.border}`,
    background: danger ? C.danger + "15" : "transparent",
    color: danger ? C.danger : C.textDim,
    cursor: "pointer",
  });
  return (
    <div
      ref={panelRef}
      data-confirm-delete
      role="alertdialog"
      aria-label={title}
      aria-describedby={description ? descriptionId : undefined}
      onClick={(event) => event.stopPropagation()}
      style={{
        position: "fixed",
        ...position,
        width: "min(300px, calc(100vw - 16px))",
        maxHeight: "calc(100vh - 16px)",
        overflowY: "auto",
        boxSizing: "border-box",
        background: C.panel,
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        padding: 12,
        boxShadow: `0 4px 12px ${C.bg}88`,
        zIndex: 10,
        textAlign: "left",
        whiteSpace: "normal",
        overflowWrap: "anywhere",
        color: C.text,
        fontSize: 12,
        fontWeight: 400,
        lineHeight: 1.4,
        ...sans,
      }}
    >
      <div style={{ fontWeight: 590 }}>{title}</div>
      {description && (
        <div id={descriptionId} style={{ marginTop: 4, color: C.textDim }}>
          {description}
        </div>
      )}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button type="button" autoFocus onClick={onCancel} style={buttonStyle(false)}>
          {T.common.cancel}
        </button>
        <button type="button" onClick={onConfirm} style={buttonStyle(true)}>
          {T.netWorth.snapshotNav.delete}
        </button>
      </div>
    </div>
  );
}

function useAccessiblePicker(open, setOpen, initialFocusRef = null) {
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const popupRef = useRef(null);
  const popupId = useId();

  const closePicker = useCallback(
    ({ restoreFocus = true } = {}) => {
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    [setOpen]
  );

  useEffect(() => {
    if (!open) return undefined;
    const focusTarget =
      initialFocusRef?.current ||
      popupRef.current?.querySelector('input, button, [href], [tabindex]:not([tabindex="-1"])');
    focusTarget?.focus();

    const handlePointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) closePicker({ restoreFocus: false });
    };
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closePicker();
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [closePicker, initialFocusRef, open]);

  return { rootRef, triggerRef, popupRef, popupId, closePicker };
}

export function TagChips({ tags, availableTags, onUpdate }) {
  const [showDropdown, setShowDropdown] = useState(false);
  const { rootRef, triggerRef, popupRef, popupId, closePicker } = useAccessiblePicker(
    showDropdown,
    setShowDropdown
  );
  const unassigned = (availableTags || []).filter((t) => !tags.includes(t));

  const removeTag = (tag) => {
    onUpdate(tags.filter((t) => t !== tag));
  };

  const addTag = (tag) => {
    onUpdate([...tags, tag]);
    closePicker();
  };

  return (
    <div
      ref={rootRef}
      style={{
        display: "grid",
        gridTemplateColumns: `minmax(0, 1fr)${unassigned.length ? " 24px" : ""}`,
        gap: 4,
        alignItems: "center",
        position: "relative",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, minWidth: 0 }}>
        {tags.map((tag) => (
          <span key={tag} data-networth-tag style={tagChipStyle()}>
            <span style={{ minWidth: 0, whiteSpace: "normal", overflowWrap: "anywhere" }}>
              {tag}
            </span>
            <button
              type="button"
              aria-label={(T.netWorth.tags.remove || "Remove {tag}").replace("{tag}", tag)}
              onClick={(e) => {
                e.stopPropagation();
                removeTag(tag);
              }}
              style={{
                background: "none",
                border: "none",
                cursor: "pointer",
                fontSize: 12,
                color: C.iris,
                padding: "0 2px",
                minWidth: 24,
                minHeight: 24,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                opacity: 0.5,
                lineHeight: 1,
                ...mono,
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.opacity = 1;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.opacity = 0.5;
              }}
            >
              {"\u2715"}
            </button>
          </span>
        ))}
      </div>
      {unassigned.length > 0 && (
        <button
          ref={triggerRef}
          type="button"
          aria-label={T.netWorth.tags.addExisting}
          aria-expanded={showDropdown}
          aria-controls={popupId}
          onClick={() => setShowDropdown(!showDropdown)}
          style={{
            cursor: "pointer",
            fontSize: 15,
            color: C.muted,
            ...mono,
            padding: "1px 3px",
            minWidth: 24,
            minHeight: 24,
            border: 0,
            background: "transparent",
          }}
        >
          +
        </button>
      )}
      {showDropdown && unassigned.length > 0 && (
        <div
          ref={popupRef}
          id={popupId}
          role="group"
          aria-label={T.netWorth.tags.addExisting}
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            zIndex: 100,
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            padding: 4,
            display: "flex",
            flexDirection: "column",
            gap: 2,
            minWidth: 120,
            boxShadow: `0 4px 12px ${C.bg}88`,
          }}
        >
          {unassigned.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => addTag(tag)}
              style={{
                background: "transparent",
                border: "none",
                color: C.text,
                cursor: "pointer",
                fontSize: 12,
                textAlign: "left",
                padding: "3px 6px",
                borderRadius: 2,
                ...mono,
              }}
              onMouseEnter={(e) => {
                e.target.style.background = C.accent + "22";
              }}
              onMouseLeave={(e) => {
                e.target.style.background = "transparent";
              }}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function GroupTagChips({
  tags,
  availableTags,
  onUpdate,
  groupName,
  groupTagWeights,
  onWeightChange,
}) {
  const [showDropdown, setShowDropdown] = useState(false);
  const { rootRef, triggerRef, popupRef, popupId, closePicker } = useAccessiblePicker(
    showDropdown,
    setShowDropdown
  );
  const [editingTag, setEditingTag] = useState(null);
  const [draftPct, setDraftPct] = useState("");
  const [weightError, setWeightError] = useState(false);
  const weightErrorId = useId();
  const unassigned = (availableTags || []).filter((t) => !tags.includes(t));

  const weights = getRecordValue(groupTagWeights, groupName, {});
  const hasMultipleTags = tags.length >= 2;

  const ownershipTags = tags.filter((t) => {
    const weight = getRecordValue(weights, t, undefined);
    return weight !== undefined && weight < 1;
  });
  const ownershipSum = ownershipTags.reduce((sum, t) => sum + getRecordValue(weights, t, 1), 0);
  const showWarning = ownershipTags.length > 0 && Math.abs(ownershipSum * 100 - 100) > 0.5;

  const removeTag = (tag) => {
    onUpdate(tags.filter((t) => t !== tag));
    if (getRecordValue(weights, tag, undefined) !== undefined) {
      onWeightChange(groupName, tag, 1);
    }
  };

  const addTag = (tag) => {
    onUpdate([...tags, tag]);
    closePicker();
  };

  const startEditWeight = (tag) => {
    const currentWeight = getRecordValue(weights, tag, 1);
    setEditingTag(tag);
    setDraftPct(String(Math.round(currentWeight * 100)));
    setWeightError(false);
  };

  const commitWeight = (tag) => {
    const pct = parseLocaleNumber(draftPct);
    if (pct == null || pct < 0 || pct > 100) {
      setWeightError(true);
      return;
    }
    const nextWeight = pct / 100;
    const nextOwnershipSum = tags.reduce((sum, currentTag) => {
      const weight = currentTag === tag ? nextWeight : weights[currentTag];
      return weight !== undefined && weight < 1 ? sum + Number(weight) : sum;
    }, 0);
    if (nextOwnershipSum > 1 + 1e-9) {
      setWeightError(true);
      return;
    }
    onWeightChange(groupName, tag, pct / 100);
    setWeightError(false);
    setEditingTag(null);
  };

  return (
    <div
      ref={rootRef}
      style={{
        display: "grid",
        gridTemplateColumns: `minmax(0, 1fr)${unassigned.length ? " 24px" : ""}`,
        gap: 4,
        alignItems: "center",
        position: "relative",
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, minWidth: 0 }}>
        {tags.map((tag) => {
          const w = weights[tag] !== undefined ? weights[tag] : 1;
          const showPct = w < 1;
          const canEditWeight = hasMultipleTags || showPct;
          const isEditing = editingTag === tag;

          return (
            <span key={tag} data-networth-tag style={tagChipStyle()}>
              <span style={{ minWidth: 0, whiteSpace: "normal", overflowWrap: "anywhere" }}>
                {tag}
              </span>
              {canEditWeight &&
                (isEditing ? (
                  <input
                    autoFocus
                    aria-label={(T.netWorth.tagWeight.edit || "Edit ownership for {tag}").replace(
                      "{tag}",
                      tag
                    )}
                    value={draftPct}
                    onChange={(e) => {
                      setDraftPct(e.target.value);
                      if (weightError) setWeightError(false);
                    }}
                    onBlur={() => commitWeight(tag)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitWeight(tag);
                      if (e.key === "Escape") setEditingTag(null);
                    }}
                    style={{
                      width: 28,
                      background: C.inputBg,
                      border: `1px solid ${weightError ? C.danger : C.accent}66`,
                      borderRadius: 2,
                      color: weightError ? C.danger : C.text,
                      fontSize: 11,
                      padding: "1px 2px",
                      textAlign: "center",
                      outline: "none",
                      ...mono,
                    }}
                    aria-invalid={weightError || undefined}
                    aria-describedby={weightError ? weightErrorId : undefined}
                    title={
                      weightError
                        ? T.netWorth.tagWeight?.ownershipTooHigh ||
                          "Owner weights cannot exceed 100%."
                        : undefined
                    }
                  />
                ) : (
                  <button
                    type="button"
                    aria-label={(T.netWorth.tagWeight.edit || "Edit ownership for {tag}").replace(
                      "{tag}",
                      tag
                    )}
                    onClick={(e) => {
                      e.stopPropagation();
                      startEditWeight(tag);
                    }}
                    style={{
                      cursor: "pointer",
                      color: showPct ? C.accent : C.iris,
                      opacity: showPct ? 1 : 0.5,
                      fontWeight: showPct ? 510 : 400,
                      fontSize: 11,
                      ...mono,
                      lineHeight: 1.2,
                      marginLeft: 1,
                      border: 0,
                      padding: 0,
                      minWidth: 24,
                      minHeight: 24,
                      background: "transparent",
                    }}
                    title={T.netWorth.tagWeight?.clickToEdit || "Click to set ownership %"}
                  >
                    {showPct ? `${Math.round(w * 100)}%` : "\u2699"}
                  </button>
                ))}
              <button
                type="button"
                aria-label={(T.netWorth.tags.remove || "Remove {tag}").replace("{tag}", tag)}
                onClick={(e) => {
                  e.stopPropagation();
                  removeTag(tag);
                }}
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  fontSize: 12,
                  color: C.iris,
                  padding: "0 2px",
                  minWidth: 24,
                  minHeight: 24,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: 0.5,
                  lineHeight: 1,
                  ...mono,
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.opacity = 1;
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.opacity = 0.5;
                }}
              >
                {"\u2715"}
              </button>
            </span>
          );
        })}
        {(showWarning || weightError) && (
          <span
            id={weightError ? weightErrorId : undefined}
            role={weightError ? "alert" : undefined}
            style={{ fontSize: 11, lineHeight: 1.3, color: C.danger, ...mono }}
          >
            {weightError
              ? T.netWorth.tagWeight?.ownershipTooHigh || "Owner weights cannot exceed 100%."
              : T.netWorth.tagWeight?.ownershipWarning || "\u2260 100%"}
          </span>
        )}
      </div>
      {unassigned.length > 0 && (
        <button
          ref={triggerRef}
          type="button"
          aria-label={T.netWorth.tags.addExisting}
          aria-expanded={showDropdown}
          aria-controls={popupId}
          onClick={() => setShowDropdown(!showDropdown)}
          style={{
            cursor: "pointer",
            fontSize: 15,
            color: C.muted,
            ...mono,
            padding: "1px 3px",
            minWidth: 24,
            minHeight: 24,
            border: 0,
            background: "transparent",
          }}
        >
          +
        </button>
      )}
      {showDropdown && unassigned.length > 0 && (
        <div
          ref={popupRef}
          id={popupId}
          role="group"
          aria-label={T.netWorth.tags.addExisting}
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            zIndex: 100,
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            padding: 4,
            display: "flex",
            flexDirection: "column",
            gap: 2,
            minWidth: 120,
            boxShadow: `0 4px 12px ${C.bg}88`,
          }}
        >
          {unassigned.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => addTag(tag)}
              style={{
                background: "transparent",
                border: "none",
                color: C.text,
                cursor: "pointer",
                fontSize: 12,
                textAlign: "left",
                padding: "3px 6px",
                borderRadius: 2,
                ...mono,
              }}
              onMouseEnter={(e) => {
                e.target.style.background = C.accent + "22";
              }}
              onMouseLeave={(e) => {
                e.target.style.background = "transparent";
              }}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function NetWorthContent({
  config,
  viewingSnapshotIdx,
  setViewingSnapshotIdx,
  fxLoading,
  fxRefreshProgress,
  privacy,
  aggregateCols,
  tableLayout,
  assetClassAllocationVisible = false,
}) {
  const {
    cfg,
    isDirty,
    dirtyMap,
    saveConflictCount,
    saveValidationError,
    saveDraft,
    resetDraft,
    sortedSnapshots,
    latestSnapshot,
    variations,
    annualSummaries,
    ytdChange,
    momChange,
    allTimeGrowth,
    returnsAnalytics,
    duplicateSnapshot,
    updateSnapshot,
    deleteSnapshot,
    addCashflow,
    updateCashflow,
    removeCashflow,
    addAccount,
    updateAccount,
    removeAccount,
    updateAccountTags,
    refreshFxRates,
    refreshAllFxRates,
    recomputeTotals,
  } = config;
  const { configIssues, repairConfig } = useConfigSync();
  const configCorrupt =
    config.persistenceIssue === "corrupt" || configIssues?.["meridian:networth"] === "corrupt";
  const [repairArmed, setRepairArmed] = useState(false);
  const [repairError, setRepairError] = useState(null);

  const currencies = cfg.displayCurrencies || EMPTY_CURRENCIES;
  const [editingCell, setEditingCell] = useState(null);
  useEffect(() => {
    if (privacy) setEditingCell(null);
  }, [privacy]);
  const [persistedVariationCurrency, setVariationCurrency] = usePersistedState(
    "meridian:networth:layout:variationCurrency",
    null
  );
  const variationCurrency = useMemo(() => {
    if (persistedVariationCurrency && currencies.includes(persistedVariationCurrency)) {
      return persistedVariationCurrency;
    }
    return currencies[0] || "EUR";
  }, [persistedVariationCurrency, currencies]);
  const [expandedAccounts, setExpandedAccounts] = usePersistedState(
    "meridian:networth:layout:expandedAccounts",
    {}
  );
  const [viewMode, setViewMode] = usePersistedState("meridian:networth:view", "data");
  const corruptionBanner = configCorrupt ? (
    <div
      role="alert"
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 8,
        padding: "10px 14px",
        marginBottom: 12,
        background: C.danger + "18",
        border: `1px solid ${C.danger}66`,
        borderRadius: 6,
        color: C.text,
        ...sans,
      }}
    >
      <span style={{ flex: "1 1 360px", fontSize: 13 }}>
        {T.netWorth.corruptConfigWarning}
        {repairError ? ` ${repairError}` : ""}
      </span>
      <button
        type="button"
        onClick={async () => {
          if (!repairArmed) {
            setRepairArmed(true);
            return;
          }
          setRepairError(null);
          try {
            await repairConfig("meridian:networth", cfg);
            setRepairArmed(false);
          } catch (error) {
            setRepairError(error instanceof Error ? error.message : T.netWorth.importError);
          }
        }}
        style={{
          padding: "6px 10px",
          background: repairArmed ? C.danger : "transparent",
          border: `1px solid ${C.danger}`,
          borderRadius: 6,
          color: repairArmed ? C.bg : C.danger,
          cursor: "pointer",
          fontSize: 12,
          ...sans,
        }}
      >
        {repairArmed ? T.netWorth.confirmCorruptRepair : T.netWorth.repairCorruptConfig}
      </button>
    </div>
  ) : null;

  if (viewMode === "instructions") {
    return (
      <div>
        {corruptionBanner}
        <ViewModeToggle viewMode={viewMode} setViewMode={setViewMode} />
        <IntroSurface title={T.netWorth.title} sections={T.methodology.netWorth} />
      </div>
    );
  }

  if (!sortedSnapshots.length) {
    return (
      <div>
        {corruptionBanner}
        <ViewModeToggle viewMode={viewMode} setViewMode={setViewMode} />
        <MethodologyGuide
          sections={[
            {
              title: T.netWorth.title,
              description: T.netWorth.noSnapshots,
            },
          ]}
        />
        <button
          type="button"
          onClick={() => duplicateSnapshot(todayDDMMYYYY())}
          style={{
            marginTop: 12,
            padding: "8px 12px",
            background: C.accent,
            border: "none",
            borderRadius: 6,
            color: C.bg,
            cursor: "pointer",
            fontSize: 12,
            fontWeight: 590,
            ...mono,
          }}
        >
          {T.netWorth.snapshotNav.new}
        </button>
      </div>
    );
  }

  const isViewingSnapshot = viewingSnapshotIdx != null;

  const snap = isViewingSnapshot ? sortedSnapshots[viewingSnapshotIdx] : latestSnapshot;
  const currentSortedSnapshotIndex = sortedSnapshots.findIndex(
    (candidate) => candidate.id === snap?.id
  );
  const snapRealIdx = isViewingSnapshot
    ? cfg.snapshots.findIndex((s) => s.id === sortedSnapshots[viewingSnapshotIdx]?.id)
    : cfg.snapshots.findIndex((s) => s.id === latestSnapshot?.id);

  const primaryCur = currencies[0] || "EUR";
  const fmt = (v, cur) => (privacy ? "\u2022\u2022\u2022" : fmtCur(v, cur));
  const fmtPerformance = (value) => (privacy ? "\u2022\u2022\u2022" : fmtPct(value));
  const performanceColor = (value, neutral = C.textDim) =>
    privacy ? neutral : value > 0 ? C.accent3 : value < 0 ? C.danger : C.textDim;
  const excludedCashflowCount = returnsAnalytics?.excludedCashflowCount || 0;
  const returnsWarningSub =
    excludedCashflowCount > 0
      ? (T.netWorth.stats.excludedCashflows || "").replace("{count}", String(excludedCashflowCount))
      : null;
  const returnsUnavailable =
    Boolean(returnsAnalytics?.reason) &&
    returnsAnalytics?.twrAnn == null &&
    returnsAnalytics?.twrCum == null &&
    returnsAnalytics?.xirr?.rate == null;
  const returnsFxRefreshAvailable =
    returnsAnalytics?.reason === "missing_snapshot_total" ||
    (returnsAnalytics?.reason === "invalid_cashflows" &&
      (returnsAnalytics?.excludedCashflows || []).some(
        (cashflow) => cashflow?.reason === "missing_transaction_date_fx"
      ));
  const returnsUnavailableMessage = (() => {
    if (!returnsUnavailable) return null;
    if (privacy) return T.netWorth.stats.returnsUnavailablePrivate;
    if (returnsAnalytics.reason === "invalid_cashflows") {
      return (T.netWorth.stats.returnsUnavailableInvalidCashflows || "").replace(
        "{count}",
        String(returnsAnalytics.excludedCashflowCount || 0)
      );
    }
    if (returnsAnalytics.reason === "missing_snapshot_total") {
      return T.netWorth.stats.returnsUnavailableMissingSnapshotTotal;
    }
    if (returnsAnalytics.reason === "wipeout_or_negative_base") {
      return T.netWorth.stats.returnsUnavailableNonPositiveCapital;
    }
    if (returnsAnalytics.reason === "numeric_overflow") {
      return T.netWorth.stats.returnsUnavailableNumericOverflow;
    }
    if (
      returnsAnalytics.reason === "duplicate_snapshot_date" ||
      returnsAnalytics.reason === "same_date_snapshots"
    ) {
      return T.netWorth.stats.returnsUnavailableDuplicateDate;
    }
    return T.netWorth.stats.returnsUnavailableGeneric;
  })();
  const xirrUnavailableSub = (() => {
    if (returnsAnalytics?.xirr?.rate != null || !returnsAnalytics?.xirr) return null;
    if (privacy) return T.netWorth.stats.xirrUnavailablePrivate;
    if (returnsAnalytics.xirr.reason === "ambiguous_xirr") {
      return T.netWorth.stats.xirrUnavailableAmbiguous;
    }
    if (["no_root", "max_iter"].includes(returnsAnalytics.xirr.reason)) {
      return T.netWorth.stats.xirrUnavailableNoRoot;
    }
    return T.netWorth.stats.xirrUnavailableInputs;
  })();
  const sinceLast = momChange?.[primaryCur];
  const sinceLastPeriod = fmtDays(sinceLast?.periodDays);
  const sinceLastDelta = fmt(sinceLast?.delta, primaryCur);
  const showCompactChartBand = sortedSnapshots.length >= 2 && (variations || []).length > 0;

  return (
    <div>
      {corruptionBanner}
      {saveConflictCount > 0 && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 14px",
            marginBottom: 12,
            background: C.danger + "18",
            border: `1px solid ${C.danger}66`,
            borderRadius: 6,
            color: C.text,
            ...sans,
          }}
        >
          <span style={{ flex: 1, fontSize: 13 }}>{T.netWorth.saveConflict}</span>
          <button
            type="button"
            onClick={resetDraft}
            style={{
              padding: "6px 10px",
              background: "transparent",
              border: `1px solid ${C.danger}`,
              borderRadius: 6,
              color: C.danger,
              cursor: "pointer",
              fontSize: 12,
              ...sans,
            }}
          >
            {T.netWorth.loadSavedVersion}
          </button>
        </div>
      )}
      {saveValidationError && (
        <div
          role="alert"
          style={{
            padding: "10px 14px",
            marginBottom: 12,
            background: C.danger + "18",
            border: `1px solid ${C.danger}66`,
            borderRadius: 6,
            color: C.text,
            fontSize: 13,
            ...sans,
          }}
        >
          {T.netWorth.saveInvalid}
        </div>
      )}
      <ViewModeToggle viewMode={viewMode} setViewMode={setViewMode} />

      {isDirty && (
        <div
          style={{
            position: "sticky",
            top: 0,
            zIndex: 20,
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 14px",
            marginBottom: 12,
            background: C.accent3 + "18",
            border: `1px solid ${C.accent3}44`,
            borderRadius: 6,
          }}
        >
          <span style={{ fontSize: 13, color: C.text, ...mono, flex: 1 }}>
            {T.netWorth.unsavedChanges || "Unsaved changes"}
          </span>
          <button
            onClick={resetDraft}
            style={{
              padding: "5px 14px",
              background: "transparent",
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.textDim,
              cursor: "pointer",
              fontSize: 12,
              letterSpacing: "normal",
              ...mono,
            }}
          >
            {T.common.reset || "Reset"}
          </button>
          <button
            onClick={saveDraft}
            disabled={configCorrupt}
            title={configCorrupt ? T.netWorth.corruptConfigWarning : undefined}
            style={{
              padding: "5px 14px",
              background: C.accent3,
              border: "none",
              borderRadius: 6,
              color: C.bg,
              cursor: configCorrupt ? "not-allowed" : "pointer",
              opacity: configCorrupt ? 0.55 : 1,
              fontSize: 12,
              fontWeight: 590,
              letterSpacing: "normal",
              ...mono,
            }}
          >
            {T.common.save || "Save"}
          </button>
        </div>
      )}

      <div style={{ display: "flex", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
        {currencies.map((cur) => (
          <StatCard
            key={`nw-${cur}`}
            label={`${T.netWorth.stats.latestNetWorth} (${cur})`}
            value={fmt(latestSnapshot?.totals?.[cur], cur)}
            color={cur === "EUR" ? C.accent : C.accent3}
            info={T.netWorth.stats.latestNetWorthInfo}
          />
        ))}
      </div>
      <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        {ytdChange && (
          <StatCard
            label={T.netWorth.stats.ytdChange}
            value={fmtPerformance(ytdChange[primaryCur]?.pct)}
            sub={fmt(ytdChange[primaryCur]?.delta, primaryCur)}
            color={performanceColor(ytdChange[primaryCur]?.delta)}
            info={T.netWorth.stats.ytdChangeInfo}
          />
        )}
        {momChange && (
          <StatCard
            label={T.netWorth.stats.momChange}
            value={fmtPerformance(sinceLast?.pct)}
            sub={sinceLastPeriod ? `${sinceLastDelta} · ${sinceLastPeriod}` : sinceLastDelta}
            color={performanceColor(sinceLast?.delta)}
            info={T.netWorth.stats.momChangeInfo}
          />
        )}
        {allTimeGrowth && (
          <StatCard
            label={T.netWorth.stats.allTimeGrowth}
            value={fmtPerformance(allTimeGrowth[primaryCur]?.pct)}
            color={privacy ? C.textDim : C.iris}
            info={T.netWorth.stats.allTimeGrowthInfo}
          />
        )}
        {returnsAnalytics?.twrAnn != null && (
          <StatCard
            label={T.netWorth.stats.twrAnn}
            value={fmtPerformance(returnsAnalytics.twrAnn)}
            sub={
              returnsWarningSub
                ? `${T.netWorth.stats.twrSubAnn} · ${returnsWarningSub}`
                : T.netWorth.stats.twrSubAnn
            }
            color={performanceColor(returnsAnalytics.twrAnn)}
            info={T.netWorth.stats.twrAnnInfo}
          />
        )}
        {returnsAnalytics?.twrAnn == null && returnsAnalytics?.twrCum != null && (
          <StatCard
            label={T.netWorth.stats.twrCum}
            value={fmtPerformance(returnsAnalytics.twrCum)}
            sub={
              returnsWarningSub
                ? `${T.netWorth.stats.twrSubCum} · ${returnsWarningSub}`
                : T.netWorth.stats.twrSubCum
            }
            color={performanceColor(returnsAnalytics.twrCum)}
            info={T.netWorth.stats.twrCumInfo}
          />
        )}
        {returnsAnalytics?.xirr?.rate != null && (
          <StatCard
            label={T.netWorth.stats.xirr}
            value={fmtPerformance(returnsAnalytics.xirr.rate)}
            sub={
              returnsWarningSub
                ? `${T.netWorth.stats.xirrSub} · ${returnsWarningSub}`
                : T.netWorth.stats.xirrSub
            }
            color={performanceColor(returnsAnalytics.xirr.rate)}
            info={T.netWorth.stats.xirrInfo}
          />
        )}
        {returnsAnalytics?.xirr?.rate == null &&
          returnsAnalytics?.xirr &&
          (returnsAnalytics?.twrAnn != null || returnsAnalytics?.twrCum != null) && (
            <StatCard
              label={T.netWorth.stats.xirr}
              value="—"
              sub={xirrUnavailableSub}
              color={C.textDim}
              info={T.netWorth.stats.xirrInfo}
            />
          )}
      </div>
      {fxLoading && returnsFxRefreshAvailable && (
        <div
          role="status"
          style={{
            padding: "10px 14px",
            marginBottom: 16,
            color: C.textDim,
            ...sans,
            fontSize: 13,
          }}
        >
          {T.netWorth.stats.fetchingSnapshotFx}
        </div>
      )}
      {returnsUnavailable && !(fxLoading && returnsFxRefreshAvailable) && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            padding: "10px 14px",
            marginBottom: 16,
            background: C.danger + "12",
            border: `1px solid ${C.danger}55`,
            borderRadius: 6,
            color: C.text,
            ...sans,
          }}
        >
          <span style={{ flex: "1 1 320px", fontSize: 13 }}>
            <strong>{T.netWorth.stats.returnsUnavailableTitle}.</strong> {returnsUnavailableMessage}
          </span>
          {returnsFxRefreshAvailable && (
            <button
              type="button"
              onClick={() => refreshAllFxRates?.()}
              disabled={fxLoading}
              style={{
                padding: "6px 10px",
                background: "transparent",
                border: `1px solid ${C.danger}`,
                borderRadius: 6,
                color: C.danger,
                cursor: fxLoading ? "wait" : "pointer",
                opacity: fxLoading ? 0.6 : 1,
                ...mono,
                fontSize: 11,
              }}
            >
              {T.netWorth.stats.refreshReturnFx}
            </button>
          )}
        </div>
      )}
      <CashflowPeriodRepair config={config} privacy={privacy} />
      {showCompactChartBand && (
        <div
          data-testid="networth-compact-chart-band"
          style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap" }}
        >
          <div
            style={{
              flex: "1 1 320px",
              minWidth: "min(280px, 100%)",
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: "10px 12px 8px",
            }}
          >
            <div
              style={{
                color: C.textDim,
                fontSize: 11,
                fontWeight: 510,
                marginBottom: 4,
                ...sans,
              }}
            >
              {T.netWorth.charts.netWorthOverTime}
            </div>
            <NetWorthChart
              snapshots={sortedSnapshots}
              displayCurrencies={currencies}
              privacy={privacy}
              ariaLabel={T.netWorth.charts.netWorthAccessible}
              compact
            />
          </div>
          <div
            style={{
              flex: "1 1 320px",
              minWidth: "min(280px, 100%)",
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: "10px 12px 8px",
            }}
          >
            <div
              style={{
                color: C.textDim,
                fontSize: 11,
                fontWeight: 510,
                marginBottom: 4,
                ...sans,
              }}
            >
              {T.netWorth.charts.periodVariation}
            </div>
            <VariationChart
              variations={variations}
              currency={variationCurrency}
              privacy={privacy}
              ariaLabel={T.netWorth.charts.variationAccessible}
              compact
            />
          </div>
        </div>
      )}

      <AssetClassAllocationPanel
        snap={snap}
        currencies={currencies}
        categoryAssetClasses={snap?.categoryAssetClasses}
        baseCurrency={cfg.baseCurrency || primaryCur}
        groupTagWeights={cfg.groupTagWeights || {}}
        privacy={privacy}
        visible={assetClassAllocationVisible}
      />

      <SnapshotNav
        snapshots={sortedSnapshots}
        viewingIdx={viewingSnapshotIdx}
        setViewingIdx={setViewingSnapshotIdx}
        config={config}
        dirtyMap={dirtyMap}
      />
      {(snap?.financialAvailability?.missingAccountIds || []).length > 0 && (
        <div
          role="alert"
          style={{
            background: C.danger + "10",
            border: `1px solid ${C.danger}44`,
            borderRadius: 6,
            color: C.danger,
            fontSize: 12,
            marginBottom: 16,
            padding: "8px 10px",
            ...sans,
          }}
        >
          {(T.netWorth.missingFinancialSource || "").replace(
            "{count}",
            String(snap.financialAvailability.missingAccountIds.length)
          )}
        </div>
      )}

      {snapRealIdx >= 0 && (
        <CashflowEditor
          snapshot={snap}
          snapIdx={snapRealIdx}
          baseCurrency={cfg.baseCurrency || primaryCur}
          displayCurrencies={currencies}
          persons={listPersonsForSnapshot(snap, cfg.groupTagWeights)}
          addCashflow={addCashflow}
          updateCashflow={updateCashflow}
          removeCashflow={removeCashflow}
          periodStartDate={
            currentSortedSnapshotIndex > 0
              ? sortedSnapshots[currentSortedSnapshotIndex - 1]?.date
              : null
          }
          privacy={privacy}
        />
      )}

      {snap?.accounts && snap.accounts.length > 0 ? (
        <AccountTree
          accounts={snap.accounts}
          currencies={currencies}
          fxRates={trustedFxRatesForSnapshot(snap)}
          editingCell={editingCell}
          setEditingCell={setEditingCell}
          snapIdx={snapRealIdx}
          config={config}
          availableTags={cfg.availableTags || []}
          expandedAccounts={expandedAccounts}
          setExpandedAccounts={setExpandedAccounts}
          privacy={privacy}
          dirtyMap={dirtyMap}
          aggregateCols={aggregateCols}
          tableLayout={tableLayout}
        />
      ) : (
        <>
          <div style={sectionTitle()}>{T.netWorth.accountTree.title}</div>
          <div
            style={{
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: 16,
              color: C.textDim,
              fontSize: 14,
              ...mono,
            }}
          >
            {T.netWorth.noDetailedData}
          </div>
          <div style={{ marginTop: 8 }}>
            <button
              onClick={() => {
                addAccount(snapRealIdx, {
                  person: "Main",
                  category: "Investments",
                  name: "",
                  tags: [],
                  _isNew: true,
                });
              }}
              style={{
                background: C.accent + "22",
                border: `1px solid ${C.accent}44`,
                borderRadius: 6,
                color: C.accent,
                cursor: "pointer",
                fontSize: 12,
                padding: "4px 10px",
                ...mono,
              }}
            >
              {T.netWorth.addAccount}
            </button>
          </div>
        </>
      )}

      <FxRatesCard
        snap={snap}
        snapIdx={snapRealIdx}
        refreshFxRates={refreshFxRates}
        refreshAllFxRates={refreshAllFxRates}
        snapshotCount={(config.cfg.snapshots || []).length}
        fxLoading={fxLoading}
        fxRefreshProgress={fxRefreshProgress}
        privacy={privacy}
      />

      <TagBreakdown
        snap={snap}
        currencies={currencies}
        availableTags={cfg.availableTags || []}
        groupTagWeights={snap.groupTagWeights || cfg.groupTagWeights || {}}
        privacy={privacy}
        dirtyMap={dirtyMap}
        aggregateCols={aggregateCols}
        baseCurrency={cfg.baseCurrency || primaryCur}
        tableLayout={tableLayout}
      />

      <AssetClassBreakdown
        snap={snap}
        currencies={currencies}
        categoryAssetClasses={snap?.categoryAssetClasses}
        privacy={privacy}
        dirtyMap={dirtyMap}
        aggregateCols={aggregateCols}
        baseCurrency={cfg.baseCurrency || primaryCur}
        tableLayout={tableLayout}
      />

      <div style={sectionTitle()}>{T.netWorth.charts.netWorthOverTime}</div>
      <div
        style={{
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          padding: 16,
        }}
      >
        <NetWorthChart
          snapshots={sortedSnapshots}
          displayCurrencies={currencies}
          privacy={privacy}
          ariaLabel={T.netWorth.charts.netWorthAccessible}
        />
      </div>

      <div style={{ ...sectionTitle(), display: "flex", alignItems: "center", gap: 8 }}>
        {T.netWorth.charts.periodVariation}
        <div
          role="group"
          aria-label={T.netWorth.accessibility.variationCurrency}
          style={{ display: "flex", gap: 4 }}
        >
          {currencies.map((cur) => (
            <button
              key={cur}
              aria-pressed={variationCurrency === cur}
              onClick={() => setVariationCurrency(cur)}
              style={{
                padding: "2px 8px",
                background: variationCurrency === cur ? C.accent + "22" : "transparent",
                border: `1px solid ${variationCurrency === cur ? C.accent : C.border}`,
                borderRadius: 6,
                color: variationCurrency === cur ? C.accent : C.textDim,
                cursor: "pointer",
                fontSize: 12,
                ...mono,
              }}
            >
              {cur}
            </button>
          ))}
        </div>
      </div>
      <div
        style={{
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          padding: 16,
        }}
      >
        <VariationChart
          variations={variations}
          currency={variationCurrency}
          privacy={privacy}
          ariaLabel={T.netWorth.charts.variationAccessible}
        />
      </div>

      {returnsAnalytics?.perPeriod?.length > 0 && (
        <>
          <div style={sectionTitle()}>
            {T.netWorth.charts?.cumulativeTwr || "CUMULATIVE TWR vs SIMPLE RETURN"}
          </div>
          <div
            style={{
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: 16,
            }}
          >
            <ReturnsChart
              perPeriod={returnsAnalytics.perPeriod}
              privacy={privacy}
              ariaLabel={T.netWorth.charts.returnsAccessible}
            />
          </div>

          <div style={sectionTitle()}>
            {T.netWorth.tables?.returnsBreakdown || "RETURNS BREAKDOWN BY PERIOD"}
          </div>
          <ReturnsBreakdownTable
            perPeriod={returnsAnalytics.perPeriod}
            baseCurrency={cfg.baseCurrency || primaryCur}
            privacy={privacy}
          />
        </>
      )}

      {Object.keys(annualSummaries).length > 0 && (
        <>
          <div style={sectionTitle()}>{T.netWorth.tables.annualSummary}</div>
          <div
            role="region"
            aria-label={T.netWorth.tables.annualSummary}
            tabIndex={0}
            style={{
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: 12,
              overflowX: "auto",
            }}
          >
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th style={thStyle()}>{T.netWorth.tables.year}</th>
                  {currencies.map((cur) => (
                    <th key={cur} style={{ ...thStyle(), textAlign: "right" }}>
                      {T.netWorth.tables.variation} ({cur})
                    </th>
                  ))}
                  {currencies.map((cur) => (
                    <th key={`pct-${cur}`} style={{ ...thStyle(), textAlign: "right" }}>
                      {T.netWorth.tables.pctChange} ({cur})
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.entries(annualSummaries)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([year, data]) => (
                    <tr key={year}>
                      <td style={{ ...tdStyle(), color: C.text, fontWeight: 510 }}>{year}</td>
                      {currencies.map((cur) => {
                        const v = data.variation?.[cur];
                        return (
                          <td
                            key={cur}
                            style={{
                              ...tdStyle(),
                              textAlign: "right",
                              color: performanceColor(v),
                            }}
                          >
                            {fmt(v, cur)}
                          </td>
                        );
                      })}
                      {currencies.map((cur) => {
                        const v = data.pctChange?.[cur];
                        return (
                          <td
                            key={`pct-${cur}`}
                            style={{
                              ...tdStyle(),
                              textAlign: "right",
                              color: performanceColor(v),
                            }}
                          >
                            {fmtPerformance(v)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div style={sectionTitle()}>{T.netWorth.tables.allSnapshots}</div>
      <div
        role="region"
        aria-label={T.netWorth.tables.allSnapshots}
        tabIndex={0}
        style={{
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          padding: 12,
          overflowX: "auto",
        }}
      >
        <table style={tableStyle}>
          <thead>
            <tr>
              <th style={thStyle()}>{T.netWorth.date}</th>
              {currencies.map((cur) => (
                <th key={cur} style={{ ...thStyle(), textAlign: "right" }}>
                  {T.netWorth.tables.total} ({cur})
                </th>
              ))}
              {currencies.map((cur) => (
                <th key={`var-${cur}`} style={{ ...thStyle(), textAlign: "right" }}>
                  {T.netWorth.tables.variation} ({cur})
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedSnapshots.map((s, i) => {
              const prev = i > 0 ? sortedSnapshots[i - 1] : null;
              return (
                <tr key={s.id || i}>
                  <td style={{ ...tdStyle(), color: C.text }}>{s.label}</td>
                  {currencies.map((cur) => (
                    <td
                      key={cur}
                      style={{
                        ...tdStyle(),
                        textAlign: "right",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {fmt(s.totals?.[cur], cur)}
                    </td>
                  ))}
                  {currencies.map((cur) => {
                    if (!prev)
                      return (
                        <td
                          key={`var-${cur}`}
                          style={{ ...tdStyle(), textAlign: "right", color: C.textDim }}
                        >
                          {"\u2014"}
                        </td>
                      );
                    const currentTotal = finiteFinancialValue(s.totals?.[cur]);
                    const previousTotal = finiteFinancialValue(prev.totals?.[cur]);
                    const delta =
                      currentTotal === null || previousTotal === null
                        ? null
                        : finiteSubtract(currentTotal, previousTotal);
                    return (
                      <td
                        key={`var-${cur}`}
                        style={{
                          ...tdStyle(),
                          textAlign: "right",
                          color:
                            privacy || delta == null
                              ? C.textDim
                              : delta > 0
                                ? C.accent3
                                : delta < 0
                                  ? C.danger
                                  : C.textDim,
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        {delta == null
                          ? "\u2014"
                          : privacy
                            ? "\u2022\u2022\u2022"
                            : `${delta > 0 ? "+" : ""}${fmtCur(delta, cur)}`}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SnapshotNav({ snapshots, viewingIdx, setViewingIdx, config, dirtyMap }) {
  const { duplicateSnapshot, updateSnapshot, deleteSnapshot } = config;
  const replacementRevision = config.replacementRevision ?? 0;
  const count = snapshots.length;
  const isViewing = viewingIdx != null;

  const [editingName, setEditingName] = useState(false);
  const [nameVal, setNameVal] = useState("");
  const [nameErr, setNameErr] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [confirmationError, setConfirmationError] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const dropdownRef = useRef(null);
  const dropdownTriggerRef = useRef(null);
  const listRef = useRef(null);
  const deleteOpenerRef = useRef(null);
  const deleteConfirmRef = useRef(null);
  const priorReplacementRevisionRef = useRef(replacementRevision);

  const effectiveIdx = isViewing ? viewingIdx : count > 0 ? count - 1 : null;
  const snap = effectiveIdx != null ? snapshots[effectiveIdx] : null;
  const snapLabel = snap?.label || "";
  const isSnapDirty = !!dirtyMap?.snapshots?.[snap?.id];

  const realIdx =
    effectiveIdx != null ? config.cfg.snapshots.findIndex((s) => s.id === snap?.id) : -1;

  const closeSnapshotPicker = useCallback(({ restoreFocus = true } = {}) => {
    setShowDropdown(false);
    if (restoreFocus) setTimeout(() => dropdownTriggerRef.current?.focus(), 0);
  }, []);

  useEffect(() => {
    if (!showDropdown) return;
    const handler = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        closeSnapshotPicker({ restoreFocus: false });
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [closeSnapshotPicker, showDropdown]);

  const dismissSnapshotDelete = useCallback(() => {
    setConfirmDelete(null);
    setTimeout(() => deleteOpenerRef.current?.focus(), 0);
  }, []);

  useEffect(() => {
    if (!confirmDelete) return;
    deleteConfirmRef.current?.focus();
    const handleKey = (event) => {
      if (event.key === "Escape") dismissSnapshotDelete();
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [confirmDelete, dismissSnapshotDelete]);

  useEffect(() => {
    if (priorReplacementRevisionRef.current === replacementRevision) return;
    priorReplacementRevisionRef.current = replacementRevision;
    if (!confirmDelete) return;
    setConfirmDelete(null);
    setConfirmationError(true);
    setTimeout(() => deleteOpenerRef.current?.focus(), 0);
  }, [confirmDelete, replacementRevision]);

  useEffect(() => {
    if (!showDropdown) return;
    const handler = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSnapshotPicker();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [closeSnapshotPicker, showDropdown]);

  useEffect(() => {
    if (showDropdown && listRef.current) {
      const current = listRef.current.querySelector("[data-current]");
      if (current) current.scrollIntoView({ block: "center" });
    }
  }, [showDropdown]);

  const startRename = () => {
    setNameVal(snapLabel);
    setNameErr(false);
    setEditingName(true);
  };
  const commitRename = () => {
    const v = nameVal.trim();
    if (!v || v === snapLabel) {
      setEditingName(false);
      setNameErr(false);
      return;
    }
    if (!parseDDMMYYYY(v)) {
      setNameErr(true);
      return;
    }
    const requestedDate = parseDDMMYYYY(v).getTime();
    const duplicateDate = snapshots.some(
      (candidate) =>
        candidate.id !== snap?.id && parseDDMMYYYY(candidate.label)?.getTime() === requestedDate
    );
    if (duplicateDate) {
      setNameErr(true);
      return;
    }
    updateSnapshot(realIdx, { label: v });
    setEditingName(false);
    setNameErr(false);
  };

  const handleDelete = () => {
    const currentTarget = (config.cfg.snapshots || []).find(
      (candidate) => candidate.id === confirmDelete?.id
    );
    if (
      !currentTarget ||
      confirmDelete.replacementRevision !== replacementRevision ||
      JSON.stringify(snapshotDestructiveIdentitySet(currentTarget)) !==
        JSON.stringify(confirmDelete.expectedIdentitySet) ||
      currentTarget.date !== confirmDelete.date ||
      currentTarget.label !== confirmDelete.label
    ) {
      setConfirmDelete(null);
      setConfirmationError(true);
      setTimeout(() => deleteOpenerRef.current?.focus(), 0);
      return;
    }
    const accepted = deleteSnapshot(
      confirmDelete.id,
      confirmDelete.expectedIdentitySet,
      confirmDelete.replacementRevision
    );
    if (!accepted) {
      setConfirmDelete(null);
      setConfirmationError(true);
      setTimeout(() => deleteOpenerRef.current?.focus(), 0);
      return;
    }
    setConfirmDelete(null);
    setConfirmationError(false);
    const idx = effectiveIdx;
    if (count <= 1) setViewingIdx(null);
    else if (idx >= count - 1) setViewingIdx(null);
    else setViewingIdx(idx + 1);
  };

  const handleNewSnapshot = () => {
    const name = todayDDMMYYYY();
    const createdSnapshotId = duplicateSnapshot(name);
    if (createdSnapshotId) {
      setViewingIdx(createdSnapshotId);
      setNameErr(false);
    } else {
      setNameErr(true);
    }
  };

  const actionBtnStyle = (color) => ({
    background: color + "22",
    border: `1px solid ${color}44`,
    borderRadius: 6,
    color: color,
    cursor: "pointer",
    fontSize: 12,
    padding: "3px 10px",
    ...mono,
    letterSpacing: "normal",
  });

  if (confirmDelete) {
    const plan = planSnapshotDelete(config.cfg, confirmDelete.id);
    const nav = T.netWorth.snapshotNav;
    const impact = plan.blocked
      ? {
          orphan: nav.deleteBlockedOrphan,
          opening: nav.deleteBlockedOpening,
          conflict: nav.deleteBlockedConflict,
        }[plan.blocked]
      : plan.count > 0
        ? (plan.target ? nav.deleteMovesCashflows : nav.deleteDropsCashflows)
            .replace("{count}", plan.count)
            .replace("{date}", plan.target?.label)
        : null;
    return (
      <div
        role="alertdialog"
        aria-label={`${T.netWorth.snapshotNav.deleteConfirm} ${confirmDelete.label}`}
        aria-describedby={impact ? "snapshot-delete-impact" : undefined}
        style={{
          padding: "10px 12px",
          borderRadius: 6,
          background: C.panel,
          border: `1px solid ${C.danger}44`,
          marginBottom: 16,
        }}
      >
        <div style={{ fontSize: 13, color: C.danger, ...mono, marginBottom: 8 }}>
          {T.netWorth.snapshotNav.deleteConfirm} {confirmDelete.label}
        </div>
        {impact && (
          <div
            id="snapshot-delete-impact"
            style={{ fontSize: 12, color: C.textDim, ...sans, marginBottom: 8 }}
          >
            {impact}
          </div>
        )}
        <div style={{ display: "flex", gap: 8 }}>
          {!plan.blocked && (
            <button
              ref={deleteConfirmRef}
              onClick={handleDelete}
              style={{
                padding: "5px 14px",
                background: C.danger,
                border: "none",
                borderRadius: 6,
                color: C.bg,
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 590,
                ...mono,
              }}
            >
              {T.netWorth.snapshotNav.delete}
            </button>
          )}
          <button
            ref={plan.blocked ? deleteConfirmRef : undefined}
            onClick={dismissSnapshotDelete}
            style={{
              padding: "5px 14px",
              background: "transparent",
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.textDim,
              cursor: "pointer",
              fontSize: 12,
              ...mono,
            }}
          >
            {T.common.cancel}
          </button>
        </div>
      </div>
    );
  }

  const seqPos = effectiveIdx != null ? effectiveIdx + 1 : 0;

  return (
    <div
      style={{
        padding: "6px 10px",
        borderRadius: 6,
        background: C.panel,
        border: `1px solid ${C.border}`,
        marginBottom: 16,
        display: "flex",
        alignItems: "center",
        gap: 8,
        flexWrap: "wrap",
      }}
    >
      {count === 0 && (
        <span style={{ fontSize: 13, color: C.textDim, ...mono }}>
          {T.netWorth.snapshotNav.noSnapshots || "No snapshots yet"}
        </span>
      )}

      {count > 0 && (
        <>
          <PeriodNavigationButton
            direction="previous"
            label={T.netWorth.snapshotNav.previous}
            onClick={() => {
              const idx = effectiveIdx;
              if (idx > 0) setViewingIdx(idx - 1);
            }}
            disabled={seqPos <= 1}
          />

          {editingName ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <input
                autoFocus
                aria-label={T.netWorth.accessibility.snapshotDate}
                value={nameVal}
                onChange={(e) => {
                  setNameVal(e.target.value);
                  setNameErr(false);
                }}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") {
                    setEditingName(false);
                    setNameErr(false);
                  }
                }}
                style={{
                  width: 90,
                  fontSize: 13,
                  color: nameErr ? C.danger : C.text,
                  background: C.inputBg,
                  border: `1px solid ${nameErr ? C.danger : C.border}`,
                  borderRadius: 2,
                  padding: "2px 4px",
                  outline: "none",
                  ...mono,
                }}
              />
              {nameErr && (
                <span style={{ fontSize: 11, color: C.danger, ...mono }}>
                  {T.netWorth.snapshotNav.invalidDate}
                </span>
              )}
            </span>
          ) : (
            <span
              role="button"
              aria-label={T.netWorth.accessibility.snapshotDate}
              tabIndex={0}
              onClick={startRename}
              onDoubleClick={startRename}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " " || event.key === "F2") {
                  event.preventDefault();
                  startRename();
                }
              }}
              style={{ fontSize: 13, color: C.textDim, cursor: "default", ...mono }}
              title={`${T.netWorth.doubleClickHint}; ${T.netWorth.keyboardEditHint}`}
            >
              {snapLabel}
            </span>
          )}

          <div ref={dropdownRef} style={{ position: "relative", display: "inline-flex" }}>
            <button
              ref={dropdownTriggerRef}
              onClick={() => setShowDropdown((p) => !p)}
              aria-label={T.netWorth.snapshotNav.list}
              aria-expanded={showDropdown}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                background: showDropdown ? C.accent + "18" : C.accent + "0a",
                border: `1px solid ${showDropdown ? C.accent + "44" : C.accent + "22"}`,
                borderRadius: 6,
                color: C.accent,
                cursor: "pointer",
                fontSize: 12,
                padding: "3px 8px",
                ...mono,
                fontVariantNumeric: "tabular-nums",
                ...(isSnapDirty ? DIRTY_ROW_STYLE() : {}),
              }}
            >
              <span>
                {seqPos}/{count}
              </span>
              <span
                className="networth-snapshot-caret"
                style={{
                  fontSize: 8,
                  transform: showDropdown ? "rotate(180deg)" : "rotate(0)",
                  transition: "transform 150ms ease",
                  display: "inline-block",
                }}
              >
                {"\u25BE"}
              </span>
            </button>
            {showDropdown && (
              <div
                role="group"
                aria-label={T.netWorth.snapshotNav.list}
                style={{
                  position: "absolute",
                  top: "calc(100% + 6px)",
                  left: "50%",
                  transform: "translateX(-50%)",
                  background: C.panel,
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  boxShadow: `0 4px 12px ${C.bg}88`,
                  zIndex: 200,
                  minWidth: 180,
                  maxWidth: 240,
                  maxHeight: 280,
                  overflow: "hidden",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div
                  style={{
                    padding: "6px 10px",
                    fontSize: 11,
                    letterSpacing: "normal",
                    color: C.muted,
                    borderBottom: `1px solid ${C.border}`,
                    ...mono,
                  }}
                >
                  {T.netWorth.snapshotList}
                </div>
                <div
                  ref={listRef}
                  style={{ flex: 1, overflow: "auto", overscrollBehavior: "contain" }}
                >
                  {snapshots.map((s, i) => {
                    const label = s.label || `#${i + 1}`;
                    const isCurrent = effectiveIdx === i;
                    const isDirty = !!dirtyMap?.snapshots?.[s.id];
                    return (
                      <button
                        type="button"
                        aria-current={isCurrent ? "date" : undefined}
                        key={s.id || i}
                        data-current={isCurrent ? "" : undefined}
                        onClick={() => {
                          setViewingIdx(i);
                          closeSnapshotPicker();
                        }}
                        onMouseEnter={(e) => {
                          if (!isCurrent) e.currentTarget.style.background = C.accent + "11";
                        }}
                        onMouseLeave={(e) => {
                          if (!isCurrent)
                            e.currentTarget.style.background = isDirty
                              ? C.accent2 + "10"
                              : "transparent";
                        }}
                        style={{
                          padding: "7px 12px",
                          minHeight: 44,
                          width: "100%",
                          borderTop: 0,
                          borderRight: 0,
                          borderBottom: 0,
                          fontSize: 13,
                          color: isCurrent ? C.accent : C.text,
                          background: isCurrent
                            ? C.accent + "0d"
                            : isDirty
                              ? C.accent2 + "10"
                              : "transparent",
                          cursor: "pointer",
                          borderLeft: `2px solid ${
                            isDirty ? C.accent2 : isCurrent ? C.accent : "transparent"
                          }`,
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          ...mono,
                          fontVariantNumeric: "tabular-nums",
                          textAlign: "left",
                          outlineOffset: -2,
                        }}
                      >
                        <span>{label}</span>
                        {isCurrent && (
                          <span style={{ fontSize: 12, color: C.accent }}>{"\u2713"}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <PeriodNavigationButton
            direction="next"
            label={T.netWorth.snapshotNav.next}
            onClick={() => {
              const idx = effectiveIdx;
              if (idx < count - 1) setViewingIdx(idx + 1);
            }}
            disabled={effectiveIdx >= count - 1}
          />
        </>
      )}

      <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
        {count > 0 && (
          <button
            ref={deleteOpenerRef}
            onClick={(event) => {
              deleteOpenerRef.current = event.currentTarget;
              setConfirmationError(false);
              const target = (config.cfg.snapshots || []).find(
                (candidate) => candidate.id === snap.id
              );
              setConfirmDelete({
                id: snap.id,
                date: snap.date,
                label: snap.label,
                replacementRevision,
                expectedIdentitySet: snapshotDestructiveIdentitySet(target),
              });
            }}
            style={actionBtnStyle(C.danger)}
          >
            {T.netWorth.snapshotNav.delete}
          </button>
        )}
        <button onClick={handleNewSnapshot} style={actionBtnStyle(C.accent3 || C.accent)}>
          {T.netWorth.snapshotNav.new}
        </button>
      </div>
      {nameErr && !editingName && (
        <div role="alert" style={{ flexBasis: "100%", color: C.danger, fontSize: 11, ...mono }}>
          {T.netWorth.snapshotNav.invalidDate}
        </div>
      )}
      {confirmationError && (
        <div role="alert" style={{ flexBasis: "100%", color: C.danger, fontSize: 11, ...mono }}>
          {T.netWorth.snapshotNav.changedRemotely}
        </div>
      )}
    </div>
  );
}

function DragGrip() {
  return (
    <svg width="6" height="10" viewBox="0 0 6 10" fill="currentColor" style={{ display: "block" }}>
      <circle cx="1.5" cy="1.5" r="1" />
      <circle cx="4.5" cy="1.5" r="1" />
      <circle cx="1.5" cy="5" r="1" />
      <circle cx="4.5" cy="5" r="1" />
      <circle cx="1.5" cy="8.5" r="1" />
      <circle cx="4.5" cy="8.5" r="1" />
    </svg>
  );
}

export function AssetClassChip({ value, inherited, availableClasses, onChange, onCreateNew }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const inputRef = useRef(null);
  const { rootRef, triggerRef, popupRef, popupId, closePicker } = useAccessiblePicker(
    open,
    setOpen,
    inputRef
  );

  const display = value || inherited;
  const isInherited = !value && !!inherited;
  const filtered = (availableClasses || []).filter(
    (c) => !filter || c.toLowerCase().includes(filter.toLowerCase())
  );
  const filterKey = filter ? assetClassKey(filter) : "";
  const canCreate =
    filter && filterKey && !(availableClasses || []).some((c) => assetClassKey(c) === filterKey);

  return (
    <span
      ref={rootRef}
      style={{ position: "relative", display: "inline-flex", alignItems: "center" }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popupId}
        onClick={(e) => {
          e.stopPropagation();
          setFilter("");
          if (open) closePicker();
          else setOpen(true);
        }}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          padding: "1px 5px",
          background: display ? C.accent3 + "18" : "transparent",
          border: `1px solid ${display ? C.accent3 + "44" : C.border}`,
          borderRadius: 6,
          fontSize: 11,
          color: isInherited ? C.muted : display ? C.accent3 : C.muted,
          fontStyle: isInherited ? "italic" : "normal",
          cursor: "pointer",
          whiteSpace: "nowrap",
          ...mono,
        }}
        title={isInherited ? T.netWorth.assetClassBreakdown.inheritedFrom : undefined}
      >
        {display || "\u2014"}
        <span style={{ fontSize: 7, marginLeft: 1 }}>{"\u25BE"}</span>
      </button>
      {open && (
        <div
          ref={popupRef}
          id={popupId}
          role="dialog"
          aria-label={T.netWorth.assetClassBreakdown.selectAssetClass}
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            zIndex: 100,
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            padding: 4,
            display: "flex",
            flexDirection: "column",
            gap: 1,
            minWidth: 140,
            maxHeight: 200,
            overflowY: "auto",
            boxShadow: `0 4px 12px ${C.bg}88`,
          }}
        >
          <input
            ref={inputRef}
            aria-label={T.netWorth.assetClassBreakdown.selectAssetClass}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canCreate) {
                const canonical = canonicalAssetClassName(filter, availableClasses);
                onCreateNew(canonical);
                onChange(canonical);
                closePicker();
                setFilter("");
              }
            }}
            placeholder={T.netWorth.assetClassBreakdown.selectAssetClass}
            style={{
              background: C.inputBg,
              border: `1px solid ${C.border}`,
              borderRadius: 2,
              color: C.text,
              ...mono,
              fontSize: 11,
              padding: "3px 5px",
              outline: "none",
              marginBottom: 2,
            }}
          />
          <button
            type="button"
            onClick={() => {
              onChange(null);
              closePicker();
            }}
            style={{
              background: "transparent",
              border: "none",
              color: C.muted,
              cursor: "pointer",
              fontSize: 11,
              textAlign: "left",
              padding: "3px 6px",
              borderRadius: 2,
              fontStyle: "italic",
              ...mono,
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = C.accent3 + "18";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "transparent";
            }}
          >
            {"\u2014"} ({T.netWorth.assetClassBreakdown.none})
          </button>
          {filtered.map((cls) => (
            <button
              key={cls}
              type="button"
              onClick={() => {
                onChange(cls);
                closePicker();
              }}
              style={{
                background: cls === value ? C.accent3 + "22" : "transparent",
                border: "none",
                color: C.text,
                cursor: "pointer",
                fontSize: 11,
                textAlign: "left",
                padding: "3px 6px",
                borderRadius: 2,
                ...mono,
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = C.accent3 + "22";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = cls === value ? C.accent3 + "22" : "transparent";
              }}
            >
              {cls}
            </button>
          ))}
          {canCreate && filter.trim() !== T.netWorth?.assetClassBreakdown?.multiAsset && (
            <button
              type="button"
              onClick={() => {
                const canonical = canonicalAssetClassName(filter, availableClasses);
                onCreateNew(canonical);
                onChange(canonical);
                closePicker();
                setFilter("");
              }}
              style={{
                background: "transparent",
                border: `1px dashed ${C.accent3}44`,
                color: C.accent3,
                cursor: "pointer",
                fontSize: 11,
                textAlign: "left",
                padding: "3px 6px",
                borderRadius: 2,
                ...mono,
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = C.accent3 + "18";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "transparent";
              }}
            >
              {T.netWorth.assetClassBreakdown.createNew} &quot;{filter}&quot;
            </button>
          )}
        </div>
      )}
    </span>
  );
}

function AccountTree({
  accounts,
  currencies,
  fxRates,
  editingCell,
  setEditingCell,
  snapIdx,
  config,
  availableTags,
  expandedAccounts,
  setExpandedAccounts,
  privacy,
  dirtyMap,
  aggregateCols,
  tableLayout,
}) {
  const {
    updateAccount,
    removeAccount,
    removeGroup,
    removeCategory,
    reorderAccounts,
    moveAccount,
    moveCategory,
    addAccount,
    recomputeTotals,
    updateAccountTags,
    renameGroup,
    renameCategory,
    updateGroupTags,
    updateCategoryTags,
    setAccounts,
    updateGroupTagWeight,
    addAvailableAssetClass,
    updateAccountAssetClass,
    updateCategoryAssetClass,
    updateAccountCash,
  } = config;
  const groupTagWeights = config.cfg.groupTagWeights || {};
  const availableAssetClasses = config.cfg.availableAssetClasses || [];
  const primaryCur = currencies[0] || "EUR";
  const baseCurrency = config.cfg.baseCurrency || primaryCur;
  const displayCurrencies = currencies;
  const { columns, onColumnDragEnd } = useVisibleTableColumns(
    tableLayout,
    displayCurrencies,
    aggregateCols
  );
  const fmt = (v, cur) => (privacy ? "\u2022\u2022\u2022" : fmtCur(v, cur));
  const snap = config.cfg.snapshots[snapIdx];

  const accountAggregates = useMemo(() => {
    const map = {};
    for (let i = 0; i < accounts.length; i++) {
      map[i] = aggregateAccount(accounts[i], baseCurrency, fxRates || {});
    }
    return map;
  }, [accounts, baseCurrency, fxRates]);

  const grouped = useMemo(() => {
    const map = createSafeRecord();
    for (let i = 0; i < accounts.length; i++) {
      const acct = accounts[i];
      const p = acct.person;
      const c = acct.category;
      const categories = ensureRecordValue(map, p);
      let groupedAccounts = getRecordValue(categories, c, null);
      if (!groupedAccounts) groupedAccounts = setRecordValue(categories, c, []);
      groupedAccounts.push({ ...acct, _idx: i });
    }
    return map;
  }, [accounts]);

  function resolveAssetClass(accts, categoryAssetClasses) {
    const classes = new Set();
    for (const acct of accts) {
      if (hasSpecifiedHoldings(acct)) {
        acct.assetClasses.forEach((c) => {
          if (c.name && c.placeholder !== true) classes.add(c.name);
        });
      } else {
        const cls =
          acct.assetClass ||
          getCategoryMetadataValue(categoryAssetClasses, acct.person, acct.category, null);
        if (cls) classes.add(cls);
      }
    }
    if (classes.size === 0) return null;
    if (classes.size === 1) return [...classes][0];
    return T.netWorth.assetClassBreakdown.multiAsset;
  }

  const sortedPersons = useMemo(() => Object.keys(grouped), [grouped]);

  const [collapsed, setCollapsed] = usePersistedState(
    "meridian:networth:layout:accountTreePersons",
    {}
  );
  const [collapsedCategories, setCollapsedCategories] = usePersistedState(
    "meridian:networth:layout:accountTreeCategories",
    {}
  );
  const [confirmingDelete, setConfirmingDelete] = useState(null);
  const [confirmationError, setConfirmationError] = useState(false);
  const accountDeleteOpenerRef = useRef(null);
  const [draggingType, setDraggingType] = useState(null);
  const [draggingPerson, setDraggingPerson] = useState(null);
  const [currencyCommitWarning, setCurrencyCommitWarning] = useState(null);
  const [pendingOwnershipMove, setPendingOwnershipMove] = useState(null);
  const [moveError, setMoveError] = useState(null);
  const replacementRevision = config.replacementRevision ?? 0;
  const priorReplacementRevisionRef = useRef(replacementRevision);

  const dismissDeleteConfirmation = useCallback(() => {
    setConfirmingDelete(null);
    setTimeout(() => accountDeleteOpenerRef.current?.focus(), 0);
  }, []);

  useEffect(() => {
    if (priorReplacementRevisionRef.current === replacementRevision) return;
    priorReplacementRevisionRef.current = replacementRevision;
    if (!confirmingDelete) return;
    setConfirmingDelete(null);
    setConfirmationError(true);
    setTimeout(() => accountDeleteOpenerRef.current?.focus(), 0);
  }, [confirmingDelete, replacementRevision]);

  useEffect(() => {
    if (!confirmingDelete) return;
    const onKey = (e) => {
      if (e.key === "Escape") dismissDeleteConfirmation();
    };
    const onClick = (e) => {
      if (!e.target.closest("[data-confirm-delete]")) dismissDeleteConfirmation();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [confirmingDelete, dismissDeleteConfirmation]);
  const togglePerson = (p) =>
    setCollapsed((prev) => ({ ...prev, [p]: !getRecordValue(prev, p, false) }));
  const toggleCategory = (p, c) =>
    setCollapsedCategories((prev) => ({
      ...prev,
      [categoryIdentityKey(p, c)]: !prev[categoryIdentityKey(p, c)],
    }));
  const isNameEditExcludedTarget = (target) =>
    target?.tagName === "INPUT" || target?.closest?.("[data-name-edit-exclude]");

  const grandTotal = useMemo(() => {
    const t = {};
    for (const cur of displayCurrencies) {
      t[cur] = finiteFinancialValue(snap?.totals?.[cur]);
    }
    return t;
  }, [snap, displayCurrencies]);
  const grandAggregate = useMemo(
    () => combineAggregates(Object.values(accountAggregates)),
    [accountAggregates]
  );

  const allExpanded = sortedPersons.every((p) => !getRecordValue(collapsed, p, false));

  const flatRows = useMemo(() => {
    const rows = [];
    for (const person of sortedPersons) {
      const categories = grouped[person];
      const groupAcctIdxs = Object.values(categories)
        .flat()
        .map((a) => a._idx);
      rows.push({ type: "group", person, acctIdxs: groupAcctIdxs });
      if (!getRecordValue(collapsed, person, false)) {
        for (const [cat, accts] of Object.entries(categories)) {
          const catAcctIdxs = accts.map((a) => a._idx);
          rows.push({ type: "category", person, category: cat, acctIdxs: catAcctIdxs });
          if (!collapsedCategories[categoryIdentityKey(person, cat)]) {
            for (const acct of accts) {
              rows.push({ type: "account", person, category: cat, acct, acctIdxs: [acct._idx] });
            }
          }
        }
      }
    }
    return rows;
  }, [sortedPersons, grouped, collapsed, collapsedCategories]);

  const handleCurrencyCommit = useCallback(
    (acctIdx, editedCur, rawVal) => {
      const built = buildCurrencyCommitPatch({
        editedCur,
        rawVal,
        currencies: displayCurrencies,
        fxRates,
        account: accounts[acctIdx],
        fallbackBaseCurrency: baseCurrency,
      });
      if (!built.ok) {
        if (built.reason === "missing_fx" || built.reason === "ambiguous_fx") {
          setCurrencyCommitWarning({
            account: accounts[acctIdx]?.name || "",
            reason: built.reason,
            pairs: built.missingPairs || [],
          });
        } else if (built.reason === "numeric_overflow") {
          setCurrencyCommitWarning({ reason: "numeric_overflow", pairs: [] });
        } else {
          return;
        }
        return false;
      }
      setCurrencyCommitWarning(null);
      updateAccount(snapIdx, acctIdx, built.patch);
      setTimeout(() => recomputeTotals(snapIdx), 50);
    },
    [snapIdx, updateAccount, recomputeTotals, fxRates, displayCurrencies, accounts, baseCurrency]
  );

  const handleCashCurrencyCommit = useCallback(
    (acctIdx, cashCurrency, rawVal) => {
      const numVal = Number(rawVal);
      if (!Number.isFinite(numVal)) return;
      updateAccountCash(snapIdx, acctIdx, numVal, cashCurrency);
      recomputeTotals(snapIdx);
    },
    [snapIdx, updateAccountCash, recomputeTotals]
  );

  const handleNameCommit = useCallback(
    (acctIdx, value) => {
      updateAccount(snapIdx, acctIdx, { name: value, _isNew: undefined });
    },
    [snapIdx, updateAccount]
  );

  const handleGroupNameCommit = useCallback(
    (oldPerson, newName) => {
      if (!newName || newName === oldPerson) return;
      renameGroup(snapIdx, oldPerson, newName);
    },
    [snapIdx, renameGroup]
  );

  const handleCategoryNameCommit = useCallback(
    (person, oldCat, newCat) => {
      if (!newCat || newCat === oldCat) return;
      renameCategory(snapIdx, person, oldCat, newCat);
    },
    [snapIdx, renameCategory]
  );

  const handleRemove = useCallback(
    (accountId) => {
      removeAccount(snap.id || snapIdx, accountId);
      setTimeout(() => recomputeTotals(snapIdx), 50);
    },
    [snap, snapIdx, removeAccount, recomputeTotals]
  );

  const confirmAccountRemoval = useCallback(
    (confirmation) => {
      const current = (snap.accounts || []).find(
        (account) => account.id === confirmation.accountId
      );
      if (!current || JSON.stringify(current) !== confirmation.fingerprint) {
        dismissDeleteConfirmation();
        setConfirmationError(true);
        return;
      }
      handleRemove(confirmation.accountId);
      setConfirmingDelete(null);
      setConfirmationError(false);
    },
    [dismissDeleteConfirmation, handleRemove, snap.accounts]
  );

  const handleAdd = useCallback(
    (person, category) => {
      addAccount(snapIdx, { person, category, name: "", tags: [], _isNew: true });
    },
    [snapIdx, addAccount]
  );

  const handleAddCategory = useCallback(
    (person) => {
      addAccount(snapIdx, {
        person,
        category: "",
        name: "",
        tags: [],
        _isNew: true,
      });
      setTimeout(() => {
        setEditingCell({ key: categoryIdentityKey(person, "") });
      }, 50);
    },
    [snapIdx, addAccount, setEditingCell]
  );

  const handleAddGroup = useCallback(() => {
    addAccount(snapIdx, {
      person: "New Group",
      category: "General",
      name: "",
      tags: [],
      _isNew: true,
    });
  }, [snapIdx, addAccount]);

  const handleRemoveGroup = useCallback(
    (confirmation) => {
      const currentIds = (snap.accounts || [])
        .filter((account) => account.person === confirmation.person)
        .map((account) => account.id)
        .sort();
      if (
        confirmation.replacementRevision !== replacementRevision ||
        JSON.stringify(currentIds) !== JSON.stringify(confirmation.accountIds)
      ) {
        setConfirmingDelete(null);
        setConfirmationError(true);
        setTimeout(() => accountDeleteOpenerRef.current?.focus(), 0);
        return;
      }
      const accepted = removeGroup(
        snap.id || snapIdx,
        confirmation.person,
        confirmation.accountIds,
        confirmation.replacementRevision
      );
      if (!accepted) {
        setConfirmingDelete(null);
        setConfirmationError(true);
        setTimeout(() => accountDeleteOpenerRef.current?.focus(), 0);
        return;
      }
      setConfirmingDelete(null);
      setConfirmationError(false);
      setTimeout(() => recomputeTotals(snapIdx), 50);
    },
    [snap, snapIdx, removeGroup, recomputeTotals, replacementRevision]
  );

  const handleRemoveCategory = useCallback(
    (confirmation) => {
      const currentIds = (snap.accounts || [])
        .filter(
          (account) =>
            account.person === confirmation.person && account.category === confirmation.category
        )
        .map((account) => account.id)
        .sort();
      if (
        confirmation.replacementRevision !== replacementRevision ||
        JSON.stringify(currentIds) !== JSON.stringify(confirmation.accountIds)
      ) {
        setConfirmingDelete(null);
        setConfirmationError(true);
        setTimeout(() => accountDeleteOpenerRef.current?.focus(), 0);
        return;
      }
      const accepted = removeCategory(
        snap.id || snapIdx,
        confirmation.person,
        confirmation.category,
        confirmation.accountIds,
        confirmation.replacementRevision
      );
      if (!accepted) {
        setConfirmingDelete(null);
        setConfirmationError(true);
        setTimeout(() => accountDeleteOpenerRef.current?.focus(), 0);
        return;
      }
      setConfirmingDelete(null);
      setConfirmationError(false);
      setTimeout(() => recomputeTotals(snapIdx), 50);
    },
    [snap, snapIdx, removeCategory, recomputeTotals, replacementRevision]
  );

  const handleTagUpdate = useCallback(
    (acctIdx, newTags) => {
      updateAccountTags(snapIdx, acctIdx, newTags);
    },
    [snapIdx, updateAccountTags]
  );

  const handleGroupTagUpdate = useCallback(
    (person, newTags) => {
      updateGroupTags(snapIdx, person, newTags);
    },
    [snapIdx, updateGroupTags]
  );

  const handleCategoryTagUpdate = useCallback(
    (person, category, newTags) => {
      updateCategoryTags(snapIdx, person, category, newTags);
    },
    [snapIdx, updateCategoryTags]
  );

  const executeAccountMove = useCallback(
    ({ snapshotId, accountId, expectedAccountIds, toIdx, destPerson, destCat }) => {
      const currentIds = (snap.accounts || []).map((account) => account.id);
      if (
        snap.id !== snapshotId ||
        JSON.stringify(currentIds) !== JSON.stringify(expectedAccountIds) ||
        !currentIds.includes(accountId)
      ) {
        setMoveError("changed");
        return false;
      }
      moveAccount(snapshotId, accountId, destPerson, destCat, expectedAccountIds, toIdx);
      setMoveError(null);
      setTimeout(() => recomputeTotals(snapIdx), 50);
      return true;
    },
    [moveAccount, recomputeTotals, snap, snapIdx]
  );

  const onDragStart = useCallback((start) => {
    if (start.type === "COLUMN") return;
    const id = start.draggableId;
    if (id.startsWith("group::")) {
      setDraggingType("group");
      setDraggingPerson(null);
    } else if (id.startsWith("cat:")) {
      setDraggingType("category");
      setDraggingPerson(null);
    } else {
      setDraggingType("account");
      setDraggingPerson(null);
    }
  }, []);

  const onRowDragEnd = useCallback(
    (result) => {
      setDraggingType(null);
      setDraggingPerson(null);
      const { source, destination } = result;
      if (!destination || source.index === destination.index) return;

      const srcRow = flatRows[source.index];
      const destRow = flatRows[destination.index];
      if (!srcRow || !destRow) return;

      if (srcRow.type === "group") {
        const newGroupOrder = [...sortedPersons];
        const fromIdx = newGroupOrder.indexOf(srcRow.person);
        newGroupOrder.splice(fromIdx, 1);
        const destPerson = destRow.person;
        let toIdx = newGroupOrder.indexOf(destPerson);
        if (toIdx === -1) toIdx = newGroupOrder.length;
        else if (source.index < destination.index) toIdx += 1;
        newGroupOrder.splice(toIdx, 0, srcRow.person);

        const byPerson = createSafeRecord();
        for (const acct of accounts) {
          let personAccounts = getRecordValue(byPerson, acct.person, null);
          if (!personAccounts) personAccounts = setRecordValue(byPerson, acct.person, []);
          personAccounts.push(acct);
        }
        const newAccounts = newGroupOrder.flatMap((p) =>
          getRecordValue(byPerson, p, []).map(({ _idx, _isNew, ...rest }) => rest)
        );
        setAccounts(snapIdx, newAccounts);
        setTimeout(() => recomputeTotals(snapIdx), 50);
      } else if (srcRow.type === "category") {
        const srcPerson = srcRow.person;
        const destPerson = destRow.person || destRow.acct?.person || srcPerson;

        if (srcPerson === destPerson) {
          const cats = Object.keys(grouped[srcPerson]);
          const fromCatIdx = cats.indexOf(srcRow.category);
          cats.splice(fromCatIdx, 1);

          const destCat = destRow.category || destRow.person;
          let toCatIdx = cats.indexOf(destCat);
          if (toCatIdx === -1) toCatIdx = cats.length;
          else if (source.index < destination.index) toCatIdx += 1;
          cats.splice(toCatIdx, 0, srcRow.category);

          const byCat = grouped[srcPerson];
          const newPersonAccts = cats.flatMap((c) =>
            getRecordValue(byCat, c, []).map(({ _idx, _isNew, ...rest }) => rest)
          );

          const newAccounts = [];
          let personReplaced = false;
          for (const acct of accounts) {
            if (acct.person === srcPerson) {
              if (!personReplaced) {
                newAccounts.push(...newPersonAccts);
                personReplaced = true;
              }
            } else {
              newAccounts.push(acct);
            }
          }
          setAccounts(snapIdx, newAccounts);
        } else {
          const categoryAccounts = (snap.accounts || []).filter(
            (account) => account.person === srcPerson && account.category === srcRow.category
          );
          const collision = categoryMoveDestinationOccupied(snap, destPerson, srcRow.category);
          if (collision) {
            setMoveError("collision");
            return;
          }
          const movePayload = {
            kind: "category",
            snapshotId: snap.id,
            category: srcRow.category,
            sourcePerson: srcPerson,
            destPerson,
            expectedAccountIds: categoryAccounts.map((account) => account.id).sort(),
          };
          if (accountMoveChangesOwnership(snap, srcPerson, destPerson, groupTagWeights)) {
            setPendingOwnershipMove(movePayload);
            return;
          }
          moveCategory(
            snap.id || snapIdx,
            srcPerson,
            srcRow.category,
            destPerson,
            movePayload.expectedAccountIds
          );
          setMoveError(null);
        }
        setTimeout(() => recomputeTotals(snapIdx), 50);
      } else {
        const fromIdx = srcRow.acct._idx;
        const toIdx = destRow.type === "account" ? destRow.acct._idx : destRow.acctIdxs[0];
        if (fromIdx === toIdx) return;

        if (
          destRow.person !== srcRow.person ||
          (destRow.category && destRow.category !== srcRow.category)
        ) {
          const destPerson = destRow.person;
          const destCat =
            destRow.type === "category" ? destRow.category : destRow.category || "General";
          const movePayload = {
            kind: "account",
            snapshotId: snap.id,
            accountId: srcRow.acct.id,
            expectedAccountIds: (snap.accounts || []).map((account) => account.id),
            toIdx,
            destPerson,
            destCat,
            accountName: srcRow.acct?.name || "",
            sourcePerson: srcRow.person,
          };
          if (accountMoveChangesOwnership(snap, srcRow.person, destPerson, groupTagWeights)) {
            setPendingOwnershipMove(movePayload);
            return;
          }
          executeAccountMove(movePayload);
          return;
        }
        reorderAccounts(snapIdx, fromIdx, toIdx);
        setTimeout(() => recomputeTotals(snapIdx), 50);
      }
    },
    [
      flatRows,
      accounts,
      sortedPersons,
      grouped,
      groupTagWeights,
      snapIdx,
      reorderAccounts,
      moveCategory,
      recomputeTotals,
      setAccounts,
      snap,
      executeAccountMove,
    ]
  );
  const onDragEnd = useCallback(
    (result) => {
      if (result.type === "COLUMN") {
        onColumnDragEnd(result);
        return;
      }
      onRowDragEnd(result);
    },
    [onColumnDragEnd, onRowDragEnd]
  );

  const accountTreeCellStyle = ({ level, dirty = false, validTarget = false, divider = false }) => {
    const levelBg = level === "group" ? C.text + "0a" : level === "category" ? C.text + "05" : C.bg;
    return {
      background: dirty ? C.accent2 + "10" : validTarget ? C.accent + "06" : levelBg,
      ...(divider ? { borderTop: `1px solid ${C.border}` } : {}),
    };
  };

  const renderColumnCells = ({
    keyPrefix,
    totals,
    aggregate,
    pct,
    color = C.textDim,
    fontWeight,
    testPrefix,
    assetClassContent,
    tagsContent,
    cellStyle,
    aggregateCellStyle,
    pctCellStyle,
    costBasisEditor,
    showPlPercentage = true,
    blankAggregate = false,
    renderCurrencyCell,
  }) =>
    columns.map((columnId) => {
      if (columnId.startsWith("cur:")) {
        const cur = columnId.slice(4);
        if (renderCurrencyCell) return renderCurrencyCell(cur, columnId);
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            data-testid={testPrefix ? `${testPrefix}-${cur}` : undefined}
            style={{
              ...tdStyle(),
              textAlign: "right",
              color,
              fontWeight,
              fontVariantNumeric: "tabular-nums",
              ...cellStyle,
            }}
          >
            {fmt(totals?.[cur], cur)}
          </td>
        );
      }
      if (columnId.startsWith("agg:")) {
        if (blankAggregate) {
          return (
            <td
              key={`${keyPrefix}-${columnId}`}
              style={{
                ...tdStyle(),
                ...cellStyle,
                ...aggregateCellStyle,
              }}
            ></td>
          );
        }
        return (
          <AggregateValueCell
            key={`${keyPrefix}-${columnId}`}
            columnId={columnId}
            aggregate={aggregate}
            baseCurrency={baseCurrency}
            privacy={privacy}
            testPrefix={testPrefix}
            cellStyle={aggregateCellStyle || cellStyle}
            costBasisEditor={columnId === "agg:costBasis" ? costBasisEditor : null}
            showPlPercentage={showPlPercentage}
          />
        );
      }
      if (columnId === "pct") {
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            data-testid={testPrefix ? `${testPrefix}-pct` : undefined}
            style={{
              ...tdStyle(),
              textAlign: "right",
              color,
              fontWeight,
              fontVariantNumeric: "tabular-nums",
              ...cellStyle,
              ...pctCellStyle,
            }}
          >
            {formatPercent(pct)}
          </td>
        );
      }
      if (columnId === "assetClass") {
        return (
          <td key={`${keyPrefix}-${columnId}`} style={{ ...tdStyle(), ...cellStyle }}>
            {assetClassContent}
          </td>
        );
      }
      if (columnId === "tags") {
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            style={{ ...tdStyle(), padding: "2px 4px", ...cellStyle }}
          >
            {tagsContent}
          </td>
        );
      }
      return null;
    });

  const dragHandleStyle = {
    cursor: "grab",
    opacity: 0,
    marginRight: 6,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 24,
    minHeight: 24,
    color: C.textDim,
    userSelect: "none",
    lineHeight: 1,
  };

  return (
    <>
      <div
        style={{
          ...sectionTitle(),
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span>{T.netWorth.accountTree.title}</span>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ fontSize: 11, color: C.muted, ...mono }}>
            {T.netWorth.doubleClickHint}
          </span>
          <button
            onClick={() => {
              const next = {};
              const newState = allExpanded;
              sortedPersons.forEach((p) => {
                setRecordValue(next, p, newState);
              });
              setCollapsed(next);
            }}
            style={{
              background: "none",
              border: "none",
              color: C.muted,
              cursor: "pointer",
              fontSize: 12,
              ...mono,
            }}
          >
            {allExpanded ? T.netWorth.accountTree.collapseAll : T.netWorth.accountTree.expandAll}
          </button>
        </div>
      </div>
      {confirmationError && (
        <div role="alert" style={{ color: C.danger, fontSize: 11, marginBottom: 8, ...mono }}>
          {T.netWorth.destructiveChangedRemotely}
        </div>
      )}
      {moveError && (
        <div role="alert" style={{ color: C.danger, fontSize: 11, marginBottom: 8, ...mono }}>
          {moveError === "collision"
            ? T.netWorth.accountTree.categoryCollision
            : T.netWorth.accountTree.moveChangedRemotely}
        </div>
      )}
      {currencyCommitWarning && (
        <div
          style={{
            background: C.accent2 + "10",
            border: `1px solid ${C.accent2}44`,
            borderRadius: 6,
            color: C.accent2,
            fontSize: 12,
            marginBottom: 8,
            padding: "7px 10px",
            ...mono,
          }}
        >
          {currencyCommitWarning.reason === "numeric_overflow"
            ? T.netWorth.accountTree.currencyCommitNumericOverflow
            : T.netWorth.accountTree.currencyCommitBlocked.replace(
                "{pairs}",
                currencyCommitWarning.pairs.join(", ")
              )}
        </div>
      )}
      {pendingOwnershipMove && (
        <div
          data-testid="ownership-move-confirm"
          style={{
            background: C.accent2 + "10",
            border: `1px solid ${C.accent2}44`,
            borderRadius: 6,
            color: C.text,
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            fontSize: 12,
            marginBottom: 8,
            padding: "7px 10px",
            ...mono,
          }}
        >
          <span style={{ color: C.accent2 }}>
            {(pendingOwnershipMove.kind === "category"
              ? T.netWorth.accountTree.moveCategoryOwnershipWarning
              : T.netWorth.accountTree.moveOwnershipWarning
            )
              .replace(
                "{account}",
                pendingOwnershipMove.accountName || pendingOwnershipMove.category || "\u2014"
              )
              .replace("{category}", pendingOwnershipMove.category || "\u2014")
              .replace("{from}", pendingOwnershipMove.sourcePerson || "\u2014")
              .replace("{to}", pendingOwnershipMove.destPerson || "\u2014")}
          </span>
          <button
            onClick={() => {
              if (pendingOwnershipMove.kind === "category") {
                const currentIds = (snap.accounts || [])
                  .filter(
                    (account) =>
                      account.person === pendingOwnershipMove.sourcePerson &&
                      account.category === pendingOwnershipMove.category
                  )
                  .map((account) => account.id)
                  .sort();
                if (
                  snap.id !== pendingOwnershipMove.snapshotId ||
                  JSON.stringify(currentIds) !==
                    JSON.stringify(pendingOwnershipMove.expectedAccountIds)
                ) {
                  setMoveError("changed");
                } else if (
                  categoryMoveDestinationOccupied(
                    snap,
                    pendingOwnershipMove.destPerson,
                    pendingOwnershipMove.category
                  )
                ) {
                  setMoveError("collision");
                } else {
                  moveCategory(
                    snap.id || snapIdx,
                    pendingOwnershipMove.sourcePerson,
                    pendingOwnershipMove.category,
                    pendingOwnershipMove.destPerson,
                    pendingOwnershipMove.expectedAccountIds
                  );
                  setMoveError(null);
                  setTimeout(() => recomputeTotals(snapIdx), 50);
                }
              } else {
                executeAccountMove(pendingOwnershipMove);
              }
              setPendingOwnershipMove(null);
            }}
            style={{
              background: C.accent2 + "22",
              border: `1px solid ${C.accent2}44`,
              borderRadius: 6,
              color: C.accent2,
              cursor: "pointer",
              fontSize: 11,
              padding: "2px 8px",
              ...mono,
            }}
          >
            {T.netWorth.accountTree.moveOwnershipConfirm}
          </button>
          <button
            onClick={() => setPendingOwnershipMove(null)}
            style={{
              background: "transparent",
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              color: C.textDim,
              cursor: "pointer",
              fontSize: 11,
              padding: "2px 8px",
              ...mono,
            }}
          >
            {T.netWorth.confirmNo}
          </button>
        </div>
      )}
      <DragDropContext onDragStart={onDragStart} onDragEnd={onDragEnd}>
        <div
          data-testid="account-tree-container"
          style={{
            containerType: "inline-size",
            containerName: "networth-accounts",
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
            padding: 12,
            overflowX: "auto",
          }}
        >
          <style>{accountTreeResponsiveCss(columns)}</style>
          <table
            className="networth-account-tree"
            role="table"
            style={{
              ...tableStyle,
              tableLayout: "fixed",
            }}
          >
            <AccountTreeColGroup columns={columns} hasActionColumn />
            <thead>
              <ColumnHeaderRow
                columns={columns}
                droppableId="account-tree-columns"
                hasActionColumn
              />
            </thead>
            <Droppable droppableId="account-tree" type="ROW">
              {(dropProvided) => (
                <tbody ref={dropProvided.innerRef} {...dropProvided.droppableProps}>
                  {flatRows.map((row, flatIdx) => {
                    if (row.type === "group") {
                      const person = row.person;
                      const isPersonDirty = getRecordValue(dirtyMap?.persons, person, false);
                      const categories = grouped[person];
                      const personTotal = {};
                      for (const cur of displayCurrencies) {
                        personTotal[cur] = sumFinancialValues(
                          Object.values(categories)
                            .flat()
                            .map((account) => account[cur])
                        );
                      }
                      const personAggregate = combineAggregates(
                        Object.values(categories)
                          .flat()
                          .map((a) => accountAggregates[a._idx])
                      );
                      const personPct = financialRatio(
                        personTotal[primaryCur],
                        grandTotal[primaryCur]
                      );
                      const isCollapsed = getRecordValue(collapsed, person, false);
                      const groupTags = getRecordValue(snap?.groupTags, person, []);

                      return (
                        <Draggable
                          key={`group::${person}`}
                          draggableId={`group::${person}`}
                          index={flatIdx}
                        >
                          {(dragProvided, dragSnapshot) => {
                            const isDimmed = draggingType && draggingType !== "group";
                            const isValidTarget =
                              draggingType === "group" && !isDimmed && !dragSnapshot.isDragging;
                            const groupCellStyle = accountTreeCellStyle({
                              level: "group",
                              dirty: isPersonDirty,
                              validTarget: isValidTarget,
                              divider: true,
                            });
                            const libStyle = dragProvided.draggableProps.style || {};
                            const effectiveStyle =
                              isDimmed && !dragSnapshot.isDragging
                                ? { ...libStyle, transform: "none", transition: "none" }
                                : libStyle;
                            return (
                              <tr
                                ref={dragProvided.innerRef}
                                {...dragProvided.draggableProps}
                                style={{
                                  "--account-row-background": dragSnapshot.isDragging
                                    ? C.panel
                                    : groupCellStyle.background,
                                  "--account-row-indent": `${ACCOUNT_TREE_NAME_TEXT_OFFSET + ACCOUNT_TREE_INDENT.group}px`,
                                  cursor: "pointer",
                                  opacity: isDimmed ? 0.12 : 1,
                                  transition: isDimmed ? "none" : "opacity 150ms ease",
                                  pointerEvents: isDimmed ? "none" : "auto",
                                  ...(isPersonDirty ? DIRTY_ROW_STYLE() : {}),
                                  ...(isValidTarget ? { background: C.accent + "06" } : {}),
                                  ...(dragSnapshot.isDragging
                                    ? {
                                        background: C.panel,
                                        boxShadow: `0 4px 16px ${C.bg}cc, 0 1px 4px ${C.bg}88`,
                                        border: `1px solid ${C.accent}44`,
                                        borderRadius: 6,
                                        display: "table",
                                        tableLayout: "fixed",
                                        width: "100%",
                                      }
                                    : {}),
                                  ...effectiveStyle,
                                }}
                              >
                                <td
                                  onDoubleClick={(e) => {
                                    if (isNameEditExcludedTarget(e.target)) return;
                                    setEditingCell({ key: `group-${person}` });
                                  }}
                                  style={{
                                    ...tdStyle(),
                                    ...groupCellStyle,
                                    fontWeight: 600,
                                    fontSize: 15,
                                    color: C.text,
                                    padding: `2px 8px 2px ${8 + ACCOUNT_TREE_INDENT.group}px`,
                                    cursor: "text",
                                  }}
                                >
                                  <div style={nameCellContent}>
                                    <span
                                      {...dragProvided.dragHandleProps}
                                      data-name-edit-exclude
                                      onClick={(e) => e.stopPropagation()}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      style={dragHandleStyle}
                                      className="drag-handle"
                                    >
                                      <DragGrip />
                                    </span>
                                    <button
                                      type="button"
                                      data-name-edit-exclude
                                      aria-expanded={!isCollapsed}
                                      aria-label={`${isCollapsed ? T.netWorth.accountTree.expandAll : T.netWorth.accountTree.collapseAll}: ${person}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        togglePerson(person);
                                      }}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      style={{
                                        display: "inline-block",
                                        width: 24,
                                        minHeight: 24,
                                        fontSize: 11,
                                        cursor: "pointer",
                                        border: 0,
                                        padding: 0,
                                        background: "transparent",
                                        color: C.textDim,
                                      }}
                                    >
                                      {isCollapsed ? "\u25B6" : "\u25BC"}
                                    </button>
                                    <InlineEditCell
                                      value={person}
                                      ariaLabel={T.netWorth.accessibility.groupName}
                                      display={getRecordValue(
                                        T.netWorth.personLabels,
                                        person,
                                        person
                                      )}
                                      cellKey={`group-${person}`}
                                      editingCell={editingCell}
                                      setEditingCell={setEditingCell}
                                      onCommit={(v) => handleGroupNameCommit(person, v)}
                                      style={{
                                        ...nameCellText,
                                        fontWeight: 600,
                                        fontSize: 15,
                                        color: C.text,
                                      }}
                                      inputStyle={{ ...cellInputName(), fontWeight: 600 }}
                                    />
                                  </div>
                                </td>
                                {renderColumnCells({
                                  keyPrefix: `person-${person}`,
                                  totals: personTotal,
                                  aggregate: personAggregate,
                                  pct: personPct,
                                  color: C.text,
                                  fontWeight: 600,
                                  testPrefix: `account-tree-person-${person}`,
                                  showPlPercentage: true,
                                  cellStyle: {
                                    ...groupCellStyle,
                                    fontWeight: 600,
                                    fontSize: 15,
                                  },
                                  assetClassContent: (() => {
                                    const allAccts = Object.values(grouped[person]).flat();
                                    const resolved = resolveAssetClass(
                                      allAccts,
                                      snap?.categoryAssetClasses || {}
                                    );
                                    if (!resolved) return null;
                                    return (
                                      <span
                                        style={{
                                          fontSize: 11,
                                          color: C.muted,
                                          fontStyle: "italic",
                                          ...mono,
                                        }}
                                      >
                                        {resolved}
                                      </span>
                                    );
                                  })(),
                                  tagsContent: (
                                    <GroupTagChips
                                      tags={groupTags}
                                      availableTags={availableTags}
                                      onUpdate={(t) => handleGroupTagUpdate(person, t)}
                                      groupName={person}
                                      groupTagWeights={snap.groupTagWeights || groupTagWeights}
                                      onWeightChange={(groupName, tagName, weight) =>
                                        updateGroupTagWeight(snapIdx, groupName, tagName, weight)
                                      }
                                    />
                                  ),
                                })}
                                <td
                                  style={{
                                    ...tdStyle(),
                                    ...groupCellStyle,
                                    textAlign: "center",
                                    position: "relative",
                                  }}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      accountDeleteOpenerRef.current = e.currentTarget;
                                      setConfirmationError(false);
                                      setConfirmingDelete({
                                        type: "group",
                                        person,
                                        replacementRevision,
                                        accountIds: Object.values(grouped[person])
                                          .flat()
                                          .map((account) => account.id)
                                          .sort(),
                                      });
                                    }}
                                    title={T.netWorth.removeGroupConfirm}
                                    aria-label={T.netWorth.removeGroupConfirm}
                                    style={{
                                      background: "none",
                                      border: "none",
                                      color: C.danger,
                                      cursor: "pointer",
                                      fontSize: 13,
                                      ...mono,
                                      padding: 0,
                                      minWidth: 24,
                                      minHeight: 24,
                                    }}
                                  >
                                    {"\u2715"}
                                  </button>
                                  {confirmingDelete?.type === "group" &&
                                    confirmingDelete?.person === person && (
                                      <TreeDeleteConfirmation
                                        title={T.netWorth.removeGroupConfirm}

                                        onConfirm={() => handleRemoveGroup(confirmingDelete)}
                                        onCancel={dismissDeleteConfirmation}
                                      />
                                    )}
                                </td>
                              </tr>
                            );
                          }}
                        </Draggable>
                      );
                    }

                    if (row.type === "category") {
                      const { person, category: cat } = row;
                      const metadataKey = categoryIdentityKey(person, cat);
                      const isCategoryDirty = !!dirtyMap?.categories?.[metadataKey];
                      const accts = grouped[person][cat];
                      const catTotal = {};
                      for (const cur of displayCurrencies) {
                        catTotal[cur] = sumFinancialValues(accts.map((account) => account[cur]));
                      }
                      const catAggregate = combineAggregates(
                        accts.map((a) => accountAggregates[a._idx])
                      );
                      const catPct = financialRatio(catTotal[primaryCur], grandTotal[primaryCur]);
                      const catTags = getCategoryMetadataValue(snap?.categoryTags, person, cat, []);

                      return (
                        <Draggable
                          key={`cat:${metadataKey}`}
                          draggableId={`cat:${metadataKey}`}
                          index={flatIdx}
                        >
                          {(dragProvided, dragSnapshot) => {
                            const isDimmed = draggingType && draggingType !== "category";
                            const isValidTarget =
                              draggingType === "category" && !isDimmed && !dragSnapshot.isDragging;
                            const categoryCellStyle = accountTreeCellStyle({
                              level: "category",
                              dirty: isCategoryDirty,
                              validTarget: isValidTarget,
                            });
                            const libStyle = dragProvided.draggableProps.style || {};
                            const effectiveStyle =
                              isDimmed && !dragSnapshot.isDragging
                                ? { ...libStyle, transform: "none", transition: "none" }
                                : libStyle;
                            return (
                              <tr
                                ref={dragProvided.innerRef}
                                {...dragProvided.draggableProps}
                                style={{
                                  "--account-row-background": dragSnapshot.isDragging
                                    ? C.panel
                                    : categoryCellStyle.background,
                                  "--account-row-indent": `${ACCOUNT_TREE_NAME_TEXT_OFFSET + ACCOUNT_TREE_INDENT.category}px`,
                                  opacity: isDimmed ? 0.12 : 1,
                                  transition: isDimmed ? "none" : "opacity 150ms ease",
                                  pointerEvents: isDimmed ? "none" : "auto",
                                  ...(isCategoryDirty ? DIRTY_ROW_STYLE() : {}),
                                  ...(isValidTarget ? { background: C.accent + "06" } : {}),
                                  ...(dragSnapshot.isDragging
                                    ? {
                                        background: C.panel,
                                        boxShadow: `0 4px 16px ${C.bg}cc, 0 1px 4px ${C.bg}88`,
                                        border: `1px solid ${C.accent}44`,
                                        borderRadius: 6,
                                        display: "table",
                                        tableLayout: "fixed",
                                        width: "100%",
                                      }
                                    : {}),
                                  ...effectiveStyle,
                                }}
                              >
                                <td
                                  onDoubleClick={(e) => {
                                    if (isNameEditExcludedTarget(e.target)) return;
                                    setEditingCell({ key: categoryIdentityKey(person, cat) });
                                  }}
                                  style={{
                                    ...tdStyle(),
                                    ...categoryCellStyle,
                                    paddingLeft: 8 + ACCOUNT_TREE_INDENT.category,
                                    color: C.text,
                                    fontWeight: 510,
                                    cursor: "text",
                                  }}
                                >
                                  <div style={nameCellContent}>
                                    <span
                                      {...dragProvided.dragHandleProps}
                                      data-name-edit-exclude
                                      onClick={(e) => e.stopPropagation()}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      style={dragHandleStyle}
                                      className="drag-handle"
                                    >
                                      <DragGrip />
                                    </span>
                                    <button
                                      type="button"
                                      data-name-edit-exclude
                                      aria-expanded={!collapsedCategories[metadataKey]}
                                      aria-label={`${collapsedCategories[metadataKey] ? T.netWorth.accountTree.expandAll : T.netWorth.accountTree.collapseAll}: ${cat}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleCategory(person, cat);
                                      }}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      style={{
                                        display: "inline-block",
                                        width: 24,
                                        minHeight: 24,
                                        fontSize: 11,
                                        color: C.textDim,
                                        cursor: "pointer",
                                        border: 0,
                                        padding: 0,
                                        background: "transparent",
                                      }}
                                    >
                                      {collapsedCategories[metadataKey] ? "\u25B6" : "\u25BC"}
                                    </button>
                                    <InlineEditCell
                                      value={cat}
                                      ariaLabel={T.netWorth.accessibility.categoryName}
                                      display={
                                        cat || (
                                          <span
                                            style={{
                                              fontStyle: "italic",
                                              color: C.muted,
                                              fontSize: 12,
                                            }}
                                          >
                                            {T.netWorth.newAccountPlaceholder}
                                          </span>
                                        )
                                      }
                                      cellKey={categoryIdentityKey(person, cat)}
                                      editingCell={editingCell}
                                      setEditingCell={setEditingCell}
                                      onCommit={(v) => handleCategoryNameCommit(person, cat, v)}
                                      style={{ ...nameCellText, color: C.text, fontWeight: 510 }}
                                      inputStyle={{ ...cellInputName() }}
                                    />
                                  </div>
                                </td>
                                {renderColumnCells({
                                  keyPrefix: `category-${person}-${cat}`,
                                  totals: catTotal,
                                  aggregate: catAggregate,
                                  pct: catPct,
                                  color: C.textDim,
                                  fontWeight: 510,
                                  testPrefix: `account-tree-category-${person}-${cat}`,
                                  showPlPercentage: true,
                                  cellStyle: { ...categoryCellStyle, fontWeight: 510 },
                                  assetClassContent: (() => {
                                    const catAC = getRecordValue(
                                      snap?.categoryAssetClasses,
                                      metadataKey,
                                      null
                                    );
                                    const derived = resolveAssetClass(accts, {});
                                    const isMulti =
                                      derived === T.netWorth.assetClassBreakdown.multiAsset;
                                    if (!catAC && isMulti) {
                                      return (
                                        <span
                                          style={{
                                            fontSize: 11,
                                            color: C.muted,
                                            fontStyle: "italic",
                                            ...mono,
                                          }}
                                        >
                                          {derived}
                                        </span>
                                      );
                                    }
                                    return (
                                      <span onClick={(e) => e.stopPropagation()}>
                                        <AssetClassChip
                                          value={catAC}
                                          inherited={!catAC ? derived : null}
                                          availableClasses={availableAssetClasses}
                                          onChange={(cls) =>
                                            updateCategoryAssetClass(snapIdx, person, cat, cls)
                                          }
                                          onCreateNew={addAvailableAssetClass}
                                        />
                                      </span>
                                    );
                                  })(),
                                  tagsContent: (
                                    <TagChips
                                      tags={catTags}
                                      availableTags={availableTags}
                                      onUpdate={(t) => handleCategoryTagUpdate(person, cat, t)}
                                    />
                                  ),
                                })}
                                <td
                                  style={{
                                    ...tdStyle(),
                                    ...categoryCellStyle,
                                    textAlign: "center",
                                    position: "relative",
                                  }}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      accountDeleteOpenerRef.current = e.currentTarget;
                                      setConfirmationError(false);
                                      setConfirmingDelete({
                                        type: "category",
                                        person,
                                        category: cat,
                                        replacementRevision,
                                        accountIds: accts.map((account) => account.id).sort(),
                                      });
                                    }}
                                    title={T.netWorth.removeCategoryConfirm}
                                    aria-label={T.netWorth.removeCategoryConfirm}
                                    style={{
                                      background: "none",
                                      border: "none",
                                      color: C.danger,
                                      cursor: "pointer",
                                      fontSize: 14,
                                      ...mono,
                                      padding: 0,
                                      minWidth: 24,
                                      minHeight: 24,
                                    }}
                                  >
                                    {"\u2715"}
                                  </button>
                                  {confirmingDelete?.type === "category" &&
                                    confirmingDelete?.person === person &&
                                    confirmingDelete?.category === cat && (
                                      <TreeDeleteConfirmation
                                        title={T.netWorth.removeCategoryConfirm}

                                        onConfirm={() => handleRemoveCategory(confirmingDelete)}
                                        onCancel={dismissDeleteConfirmation}
                                      />
                                    )}
                                </td>
                              </tr>
                            );
                          }}
                        </Draggable>
                      );
                    }

                    const acct = row.acct;
                    const acctPct = financialRatio(acct[primaryCur], grandTotal[primaryCur]);
                    const isNew = acct._isNew;
                    const acctHasSpecifiedHoldings = hasSpecifiedHoldings(acct);
                    const acctIsDerived = acctHasSpecifiedHoldings || hasCashSource(acct);
                    const acctCashCurrency = normalizeDisplayCurrency(
                      acct.cashCurrency || acct.baseCurrency || baseCurrency
                    );
                    const parsedAcctCash = parseOptionalNumber(acct.cash);
                    const acctCashValue = Number.isFinite(parsedAcctCash) ? parsedAcctCash : null;
                    const isAccountDirty = !!dirtyMap?.accounts?.[acct.id];
                    const acctAggregate = accountAggregates[acct._idx];
                    const accountCostBasisEditable =
                      !acctHasSpecifiedHoldings && !hasCashSource(acct);
                    const accountCostBasisCurrency = normalizeDisplayCurrency(
                      acct.baseCurrency || baseCurrency
                    );
                    const accountCostBasisDraft = accountCostBasisDraftValue(
                      acct,
                      baseCurrency,
                      fxRates
                    );

                    return (
                      <React.Fragment key={`acct-frag::${acct.id}`}>
                        <Draggable
                          key={`acct::${acct.id}`}
                          draggableId={`acct::${acct.id}`}
                          index={flatIdx}
                        >
                          {(dragProvided, dragSnapshot) => {
                            const isDimmed = draggingType && draggingType !== "account";
                            const isValidTarget =
                              draggingType === "account" && !isDimmed && !dragSnapshot.isDragging;
                            const accountCellStyle = accountTreeCellStyle({
                              level: "account",
                              dirty: isAccountDirty,
                              validTarget: isValidTarget,
                            });
                            const libStyle = dragProvided.draggableProps.style || {};
                            const effectiveStyle =
                              isDimmed && !dragSnapshot.isDragging
                                ? { ...libStyle, transform: "none", transition: "none" }
                                : libStyle;
                            return (
                              <tr
                                ref={dragProvided.innerRef}
                                {...dragProvided.draggableProps}
                                style={{
                                  "--account-row-background": dragSnapshot.isDragging
                                    ? C.panel
                                    : accountCellStyle.background,
                                  "--account-row-indent": `${ACCOUNT_TREE_NAME_TEXT_OFFSET + 2 + ACCOUNT_TREE_INDENT.account}px`,
                                  ...(isNew ? { borderLeft: `2px dashed ${C.accent}44` } : {}),
                                  opacity: isDimmed ? 0.12 : 1,
                                  transition: isDimmed ? "none" : "opacity 150ms ease",
                                  pointerEvents: isDimmed ? "none" : "auto",
                                  ...(isAccountDirty ? DIRTY_ROW_STYLE() : {}),
                                  ...(isValidTarget ? { background: C.accent + "06" } : {}),
                                  ...(dragSnapshot.isDragging
                                    ? {
                                        background: C.panel,
                                        boxShadow: `0 4px 16px ${C.bg}cc, 0 1px 4px ${C.bg}88`,
                                        border: `1px solid ${C.accent}44`,
                                        borderRadius: 6,
                                        display: "table",
                                        tableLayout: "fixed",
                                        width: "100%",
                                      }
                                    : {}),
                                  ...effectiveStyle,
                                }}
                              >
                                <td
                                  onDoubleClick={(e) => {
                                    if (isNameEditExcludedTarget(e.target)) return;
                                    setEditingCell({ key: `acct-${acct._idx}-name` });
                                  }}
                                  style={{
                                    ...tdStyle(),
                                    ...accountCellStyle,
                                    paddingLeft: 8 + ACCOUNT_TREE_INDENT.account,
                                    color: isNew ? C.muted : C.textDim,
                                    fontWeight: 460,
                                    cursor: "text",
                                  }}
                                >
                                  <div style={nameCellContent}>
                                    <span
                                      {...dragProvided.dragHandleProps}
                                      data-name-edit-exclude
                                      onClick={(e) => e.stopPropagation()}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      style={dragHandleStyle}
                                      className="drag-handle"
                                    >
                                      <DragGrip />
                                    </span>
                                    <button
                                      type="button"
                                      data-name-edit-exclude
                                      aria-expanded={getRecordValue(
                                        expandedAccounts,
                                        acct.id,
                                        false
                                      )}
                                      aria-label={`${getRecordValue(expandedAccounts, acct.id, false) ? T.netWorth.accountTree.collapseAll : T.netWorth.accountTree.expandAll}: ${acct.name || T.netWorth.newAccountPlaceholder}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setExpandedAccounts((m) => {
                                          const next = copySafeRecord(m);
                                          if (getRecordValue(next, acct.id, false)) {
                                            deleteRecordValue(next, acct.id);
                                          } else {
                                            setRecordValue(next, acct.id, true);
                                          }
                                          return next;
                                        });
                                      }}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                      style={{
                                        display: "inline-block",
                                        width: 24,
                                        minHeight: 24,
                                        cursor: "pointer",
                                        fontSize: 11,
                                        color: getRecordValue(expandedAccounts, acct.id, false)
                                          ? C.accent3
                                          : C.muted,
                                        ...mono,
                                        userSelect: "none",
                                        marginRight: 2,
                                        border: 0,
                                        padding: 0,
                                        background: "transparent",
                                      }}
                                    >
                                      {getRecordValue(expandedAccounts, acct.id, false)
                                        ? "\u25BC"
                                        : "\u25B6"}
                                    </button>
                                    <InlineEditCell
                                      value={acct.name}
                                      ariaLabel={T.netWorth.accessibility.accountName}
                                      display={
                                        isNew && !acct.name ? (
                                          <span
                                            style={{
                                              fontStyle: "italic",
                                              color: C.muted,
                                              fontSize: 13,
                                            }}
                                          >
                                            {T.netWorth.newAccountPlaceholder}
                                          </span>
                                        ) : (
                                          acct.name
                                        )
                                      }
                                      cellKey={`acct-${acct._idx}-name`}
                                      editingCell={editingCell}
                                      setEditingCell={setEditingCell}
                                      onCommit={(v) => handleNameCommit(acct._idx, v)}
                                      style={{ ...nameCellText, fontWeight: 460 }}
                                      inputStyle={cellInputName()}
                                    />
                                  </div>
                                </td>
                                {renderColumnCells({
                                  keyPrefix: `account-${acct.id || acct._idx}`,
                                  aggregate: acctAggregate,
                                  pct: acctPct,
                                  color: C.textDim,
                                  testPrefix: `account-tree-account-${acct.id}`,
                                  showPlPercentage: true,
                                  cellStyle: { ...accountCellStyle, fontWeight: 460 },
                                  costBasisEditor:
                                    accountCostBasisEditable && !privacy
                                      ? {
                                          value: accountCostBasisDraft,
                                          display: formatAggregateAmount(
                                            accountCostBasisDraft,
                                            accountCostBasisCurrency,
                                            privacy
                                          ),
                                          cellKey: `acct-${acct._idx}-costBasis`,
                                          editingCell,
                                          setEditingCell,
                                          onCommit: (value) =>
                                            updateAccount(snapIdx, acct._idx, {
                                              costBasis: value,
                                            }),
                                          parseValue: parseOptionalNumber,
                                          style: {
                                            fontVariantNumeric: "tabular-nums",
                                            color: isNew ? C.muted : undefined,
                                          },
                                          inputStyle: cellInput(),
                                          ariaLabel: T.netWorth.holdingsTable.accountCostBasis,
                                        }
                                      : null,
                                  renderCurrencyCell: (cur, columnId) => {
                                    const isCashCurrency =
                                      normalizeDisplayCurrency(cur) === acctCashCurrency;
                                    const isEditableCashCell =
                                      acctIsDerived && !acctHasSpecifiedHoldings && isCashCurrency;
                                    const derivedTitle = acctHasSpecifiedHoldings
                                      ? T.netWorth.accountTree.autoComputedFromHoldings
                                      : T.netWorth.accountTree.autoComputedFromCash;
                                    return (
                                      <td
                                        key={`account-${acct.id || acct._idx}-${columnId}`}
                                        data-testid={`account-tree-account-${acct.id || acct._idx}-${cur}`}
                                        style={{
                                          ...tdStyle(),
                                          ...accountCellStyle,
                                          textAlign: "right",
                                          fontVariantNumeric: "tabular-nums",
                                          color: isNew ? C.muted : undefined,
                                          fontWeight: 460,
                                        }}
                                      >
                                        {isEditableCashCell ? (
                                          <InlineEditCell
                                            value={privacy ? null : acctCashValue}
                                            display={fmt(acctCashValue, cur)}
                                            ariaLabel={`${T.netWorth.holdings.cash}: ${acct.name || T.netWorth.accountTree.account}`}
                                            cellKey={`acct-${acct._idx}-${cur}`}
                                            editingCell={editingCell}
                                            setEditingCell={setEditingCell}
                                            onCommit={(v) =>
                                              handleCashCurrencyCommit(
                                                acct._idx,
                                                acctCashCurrency,
                                                v
                                              )
                                            }
                                            style={{
                                              fontVariantNumeric: "tabular-nums",
                                              color: isNew ? C.muted : undefined,
                                            }}
                                            inputStyle={cellInput()}
                                            disabled={privacy}
                                          />
                                        ) : acctIsDerived ? (
                                          <span
                                            style={{
                                              fontVariantNumeric: "tabular-nums",
                                              color: C.accent3,
                                            }}
                                            title={derivedTitle}
                                          >
                                            {fmt(acct[cur], cur)}
                                          </span>
                                        ) : (
                                          <InlineEditCell
                                            value={privacy ? null : (acct[cur] ?? "")}
                                            display={fmt(acct[cur], cur)}
                                            ariaLabel={`${cur}: ${acct.name || T.netWorth.accountTree.account}`}
                                            cellKey={`acct-${acct._idx}-${cur}`}
                                            editingCell={editingCell}
                                            setEditingCell={setEditingCell}
                                            onCommit={(v) =>
                                              handleCurrencyCommit(acct._idx, cur, v)
                                            }
                                            style={{
                                              fontVariantNumeric: "tabular-nums",
                                              color: isNew ? C.muted : undefined,
                                            }}
                                            inputStyle={cellInput()}
                                            disabled={privacy}
                                          />
                                        )}
                                      </td>
                                    );
                                  },
                                  assetClassContent: (() => {
                                    const allNamed =
                                      acctHasSpecifiedHoldings &&
                                      acct.assetClasses.every(
                                        (c) => c.name && c.placeholder !== true
                                      );
                                    if (acctHasSpecifiedHoldings && allNamed) {
                                      const uniqueNames = [
                                        ...new Set(acct.assetClasses.map((c) => c.name)),
                                      ];
                                      const label =
                                        uniqueNames.length === 1
                                          ? uniqueNames[0]
                                          : T.netWorth.assetClassBreakdown.multiAsset;
                                      return (
                                        <span
                                          style={{
                                            fontSize: 11,
                                            color: C.muted,
                                            fontStyle: "italic",
                                            ...mono,
                                          }}
                                        >
                                          {label}
                                        </span>
                                      );
                                    }
                                    if (acctHasSpecifiedHoldings && !allNamed) {
                                      return (
                                        <span
                                          title={T.netWorth.assetClassBreakdown.holdingsNeedClasses}
                                          style={{
                                            fontSize: 11,
                                            color: C.accent2,
                                            ...mono,
                                          }}
                                        >
                                          {"\u26A0"}
                                        </span>
                                      );
                                    }
                                    return (
                                      <AssetClassChip
                                        value={acct.assetClass || null}
                                        inherited={getCategoryMetadataValue(
                                          snap?.categoryAssetClasses,
                                          acct.person,
                                          acct.category,
                                          null
                                        )}
                                        availableClasses={availableAssetClasses}
                                        onChange={(cls) =>
                                          updateAccountAssetClass(snapIdx, acct._idx, cls)
                                        }
                                        onCreateNew={addAvailableAssetClass}
                                      />
                                    );
                                  })(),
                                  tagsContent: (
                                    <TagChips
                                      tags={acct.tags || []}
                                      availableTags={availableTags}
                                      onUpdate={(newTags) => handleTagUpdate(acct._idx, newTags)}
                                    />
                                  ),
                                })}
                                <td
                                  style={{
                                    ...tdStyle(),
                                    ...accountCellStyle,
                                    textAlign: "center",
                                    position: "relative",
                                  }}
                                >
                                  <button
                                    type="button"
                                    className="networth-account-delete"
                                    onClick={(event) => {
                                      accountDeleteOpenerRef.current = event.currentTarget;
                                      setConfirmationError(false);
                                      setConfirmingDelete({
                                        type: "account",
                                        accountId: acct.id,
                                        name: acct.name || T.netWorth.newAccountPlaceholder,
                                        fingerprint: JSON.stringify(
                                          (snap.accounts || []).find(
                                            (account) => account.id === acct.id
                                          )
                                        ),
                                      });
                                    }}
                                    title={T.netWorth.removeAccount}
                                    aria-label={T.netWorth.removeAccountConfirm.replace(
                                      "{name}",
                                      acct.name || T.netWorth.newAccountPlaceholder
                                    )}
                                    style={{
                                      background: "none",
                                      border: "none",
                                      color: C.danger,
                                      cursor: "pointer",
                                      fontSize: 14,
                                      ...mono,
                                      padding: 0,
                                      minWidth: 24,
                                      minHeight: 24,
                                      opacity: 0.5,
                                    }}
                                    onMouseEnter={(e) => {
                                      e.target.style.opacity = 1;
                                    }}
                                    onMouseLeave={(e) => {
                                      e.target.style.opacity = 0.5;
                                    }}
                                  >
                                    {"\u2715"}
                                  </button>
                                  {confirmingDelete?.type === "account" &&
                                    confirmingDelete.accountId === acct.id && (
                                      <TreeDeleteConfirmation
                                        title={T.netWorth.removeAccountConfirm.replace(
                                          "{name}",
                                          confirmingDelete.name
                                        )}
                                        description={T.netWorth.removeAccountImpact}
                                        onConfirm={() => confirmAccountRemoval(confirmingDelete)}
                                        onCancel={dismissDeleteConfirmation}
                                      />
                                    )}
                                </td>
                              </tr>
                            );
                          }}
                        </Draggable>
                        {getRecordValue(expandedAccounts, acct.id, false) && (
                          <AccountDetail
                            account={acct}
                            snapIdx={snapIdx}
                            accountIdx={acct._idx}
                            config={config}
                            fxRates={fxRates}
                            privacy={privacy}
                            dirtyMap={dirtyMap}
                            aggregateCols={aggregateCols}
                          />
                        )}
                      </React.Fragment>
                    );
                  })}

                  <tr style={{ "--account-row-divider": `2px solid ${C.accent}44` }}>
                    <td
                      style={{
                        ...tdStyle(),
                        fontWeight: 590,
                        color: C.text,
                        borderTop: `2px solid ${C.accent}44`,
                        padding: "4px 8px",
                      }}
                    >
                      {T.netWorth.accountTree.grandTotal}
                    </td>
                    {renderColumnCells({
                      keyPrefix: "grand-total",
                      totals: grandTotal,
                      aggregate: grandAggregate,
                      pct: 1,
                      color: C.text,
                      fontWeight: 590,
                      testPrefix: "account-tree-grand",
                      cellStyle: { borderTop: `2px solid ${C.accent}44` },
                    })}
                    <td style={{ ...tdStyle(), borderTop: `2px solid ${C.accent}44` }}></td>
                  </tr>
                  {dropProvided.placeholder}
                </tbody>
              )}
            </Droppable>
          </table>

          <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
            <button
              onClick={handleAddGroup}
              style={{
                background: C.accent + "11",
                border: `1px solid ${C.accent}33`,
                borderRadius: 6,
                color: C.accent,
                cursor: "pointer",
                fontSize: 11,
                padding: "3px 8px",
                ...mono,
              }}
            >
              {T.netWorth.addGroup}
            </button>
            <button
              onClick={() => {
                if (sortedPersons.length > 0)
                  handleAddCategory(sortedPersons[sortedPersons.length - 1]);
                else handleAddGroup();
              }}
              style={{
                background: C.accent + "11",
                border: `1px solid ${C.accent}33`,
                borderRadius: 6,
                color: C.accent,
                cursor: "pointer",
                fontSize: 11,
                padding: "3px 8px",
                ...mono,
              }}
            >
              {T.netWorth.addCategory}
            </button>
            <button
              onClick={() => {
                if (sortedPersons.length > 0) {
                  const lastPerson = sortedPersons[sortedPersons.length - 1];
                  const cats = Object.keys(grouped[lastPerson]);
                  handleAdd(lastPerson, cats[cats.length - 1] || "General");
                } else {
                  handleAddGroup();
                }
              }}
              style={{
                background: C.accent + "11",
                border: `1px solid ${C.accent}33`,
                borderRadius: 6,
                color: C.accent,
                cursor: "pointer",
                fontSize: 11,
                padding: "3px 8px",
                ...mono,
              }}
            >
              {T.netWorth.addAccount}
            </button>
          </div>
        </div>
      </DragDropContext>
    </>
  );
}

function parseFxDate(value) {
  if (!value) return null;
  if (typeof value === "string") {
    const dateOnly = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dateOnly) {
      const [, y, m, d] = dateOnly;
      return new Date(Number(y), Number(m) - 1, Number(d));
    }
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function formatFxDate(value, includeTime = false, locale = getActiveLocale()) {
  const parsed = parseFxDate(value);
  if (!parsed) return null;
  return includeTime
    ? parsed.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
    : parsed.toLocaleDateString(locale, { dateStyle: "medium" });
}

export function fxRateDateRange(fx) {
  let oldest = null;
  let latest = null;
  for (const value of Object.values(fx || {})) {
    if (!value || typeof value !== "object" || !value.date) continue;
    const parsed = parseFxDate(value.date);
    if (!parsed) continue;
    if (!oldest || parsed.getTime() < oldest.getTime()) oldest = parsed;
    if (!latest || parsed.getTime() > latest.getTime()) latest = parsed;
  }
  return {
    oldest,
    latest,
    mixed: Boolean(oldest && latest && oldest.getTime() !== latest.getTime()),
  };
}

export function FxRatesCard({
  snap,
  snapIdx,
  refreshFxRates,
  refreshAllFxRates,
  snapshotCount = 0,
  fxLoading,
  fxRefreshProgress,
  privacy,
}) {
  const [loading, setLoading] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const refreshAllOpenerRef = useRef(null);
  const refreshAllCancelRef = useRef(null);
  const fx = snap?.fxRates;
  const selectedLocale = getActiveLocale();
  const hasFx = fx && Object.keys(fx).length > 0;
  const lastUpdatedLabel = useMemo(
    () => formatFxDate(snap?.fxRatesFetchedAt, true, selectedLocale),
    [snap?.fxRatesFetchedAt, selectedLocale]
  );
  const quotation = useMemo(() => {
    const range = fxRateDateRange(fx);
    if (!range.latest) return { label: null, mixed: false };
    const latest = formatFxDate(range.latest, false, selectedLocale);
    const oldest = formatFxDate(range.oldest, false, selectedLocale);
    return { label: range.mixed ? `${oldest} – ${latest}` : latest, mixed: range.mixed };
  }, [fx, selectedLocale]);
  const fxWarnings = snap?.fxWarnings || [];
  const numericWarnings = fxWarnings.filter((warning) => warning.reason === "numeric_overflow");
  const rateWarnings = fxWarnings.filter((warning) => warning.reason !== "numeric_overflow");
  const partialPairs = snap?.fxRatesPartial?.missingPairs || [];
  const partialCashflowCount = snap?.fxRatesPartial?.missingCashflowIds?.length || 0;

  const handleRefresh = async () => {
    setLoading(true);
    try {
      await refreshFxRates(snapIdx);
    } finally {
      setLoading(false);
    }
  };

  const restoreRefreshAllFocus = useCallback(() => {
    setTimeout(() => refreshAllOpenerRef.current?.focus(), 0);
  }, []);

  const dismissRefreshAll = useCallback(() => {
    setConfirmAll(false);
    restoreRefreshAllFocus();
  }, [restoreRefreshAllFocus]);

  useEffect(() => {
    if (!confirmAll) return undefined;
    refreshAllCancelRef.current?.focus();
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismissRefreshAll();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [confirmAll, dismissRefreshAll]);

  const handleRefreshAll = async () => {
    if (!confirmAll) {
      setConfirmAll(true);
      return;
    }
    setConfirmAll(false);
    try {
      await refreshAllFxRates?.();
    } finally {
      restoreRefreshAllFocus();
    }
  };

  return (
    <>
      <div
        style={{
          ...sectionTitle(),
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        {T.netWorth.fxRatesCard.title}
        <button
          onClick={handleRefresh}
          disabled={loading || fxLoading}
          title={T.netWorth.fxRatesCard.refreshTitle}
          style={{
            background: C.accent3 + "22",
            border: `1px solid ${C.accent3}44`,
            borderRadius: 6,
            color: C.accent3,
            cursor: loading || fxLoading ? "wait" : "pointer",
            fontSize: 11,
            padding: "2px 8px",
            ...mono,
            opacity: loading || fxLoading ? 0.5 : 1,
          }}
        >
          {loading || fxLoading ? "..." : T.netWorth.fxRatesCard.refresh}
        </button>
        {snapshotCount > 1 &&
          (fxLoading ? (
            <span style={{ fontSize: 11, color: C.textDim, ...mono }}>
              {(T.netWorth.fxRatesCard.refreshingAll || "Refreshing {done}/{total}…")
                .replace("{done}", String(fxRefreshProgress?.done ?? 0))
                .replace("{total}", String(fxRefreshProgress?.total ?? snapshotCount))}
            </span>
          ) : confirmAll ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 11, color: C.textDim, ...mono }}>
                {(
                  T.netWorth.fxRatesCard.refreshAllConfirm ||
                  "Refresh all {n} snapshots, each at its date?"
                ).replace("{n}", String(snapshotCount))}
              </span>
              <button
                onClick={handleRefreshAll}
                title={T.netWorth.fxRatesCard.refreshAll}
                aria-label={T.netWorth.fxRatesCard.confirmRefreshAll}
                style={{
                  background: C.accent3 + "22",
                  border: `1px solid ${C.accent3}44`,
                  borderRadius: 6,
                  color: C.accent3,
                  cursor: "pointer",
                  fontSize: 11,
                  padding: "1px 7px",
                  minWidth: 24,
                  minHeight: 24,
                  ...mono,
                }}
              >
                {"✓"}
              </button>
              <button
                ref={refreshAllCancelRef}
                onClick={dismissRefreshAll}
                title={T.netWorth.fxRatesCard.cancelRefreshAll}
                aria-label={T.netWorth.fxRatesCard.cancelRefreshAll}
                style={{
                  background: "transparent",
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  color: C.muted,
                  cursor: "pointer",
                  fontSize: 11,
                  padding: "1px 7px",
                  minWidth: 24,
                  minHeight: 24,
                  ...mono,
                }}
              >
                {"✕"}
              </button>
            </span>
          ) : (
            <button
              ref={refreshAllOpenerRef}
              onClick={handleRefreshAll}
              disabled={loading || fxLoading}
              title={T.netWorth.fxRatesCard.refreshAllTitle}
              style={{
                background: "transparent",
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                color: C.textDim,
                cursor: loading || fxLoading ? "wait" : "pointer",
                fontSize: 11,
                padding: "2px 8px",
                ...mono,
                opacity: loading || fxLoading ? 0.5 : 1,
              }}
            >
              {T.netWorth.fxRatesCard.refreshAll || "Refresh all"}
            </button>
          ))}
        <span
          style={{
            display: "inline-flex",
            flexDirection: "column",
            fontSize: 11,
            color: C.muted,
            lineHeight: 1.35,
            ...mono,
          }}
        >
          <span>
            {T.netWorth.fxRatesCard.lastRefreshed}:{" "}
            {lastUpdatedLabel || T.netWorth.fxRatesCard.neverRefreshed}
          </span>
          <span
            title={
              quotation.mixed
                ? T.netWorth.fxRatesCard.rateDateRangeTitle
                : T.netWorth.fxRatesCard.ratesAsOfTitle
            }
          >
            {quotation.mixed
              ? T.netWorth.fxRatesCard.rateDateRange
              : T.netWorth.fxRatesCard.ratesAsOf}
            : {quotation.label || "—"}
          </span>
          {partialPairs.length > 0 && (
            <span style={{ color: C.accent2 }}>
              {(T.netWorth.fxRatesCard.partialRefresh || "").replace(
                "{pairs}",
                partialPairs.join(", ")
              )}
            </span>
          )}
          {partialCashflowCount > 0 && (
            <span style={{ color: C.accent2 }}>
              {privacy
                ? T.netWorth.fxRatesCard.partialCashflowsPrivate
                : (T.netWorth.fxRatesCard.partialCashflows || "").replace(
                    "{count}",
                    String(partialCashflowCount)
                  )}
            </span>
          )}
          {rateWarnings.length > 0 && (
            <span style={{ color: C.accent2 }}>
              {(T.netWorth.fxRatesCard.fxWarnings || "")
                .replace("{count}", String(rateWarnings.length))
                .replace(
                  "{pairs}",
                  [
                    ...new Set(
                      rateWarnings
                        .map((warning) => warning.pair)
                        .filter(Boolean)
                        .slice(0, 3)
                    ),
                  ].join(", ")
                )}
            </span>
          )}
          {numericWarnings.length > 0 && (
            <span style={{ color: C.accent2 }}>
              {(T.netWorth.fxRatesCard.numericWarnings || "").replace(
                "{count}",
                String(numericWarnings.length)
              )}
            </span>
          )}
        </span>
      </div>
      <div
        style={{
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 8,
          width: "fit-content",
        }}
      >
        {hasFx ? (
          <>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              {Object.entries(fx).map(([pair, rate]) => {
                const rateVal = typeof rate === "number" ? rate : rate?.rate;
                const rateDate = typeof rate === "object" ? formatFxDate(rate?.date, false) : null;
                return (
                  <div key={pair} style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                    <span style={{ fontSize: 12, color: C.textDim, ...mono }}>{pair}</span>
                    <span
                      style={{
                        fontSize: 13,
                        color: C.text,
                        fontWeight: 510,
                        ...mono,
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {rateVal != null ? formatFixed(rateVal, 4) : "\u2014"}
                    </span>
                    {rateDate && quotation.mixed && (
                      <span style={{ fontSize: 10, color: C.muted, ...mono }}>{rateDate}</span>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <span style={{ fontSize: 13, color: C.muted, ...mono }}>
            {T.netWorth.fxRatesCard.refresh}
          </span>
        )}
      </div>
    </>
  );
}

function BreakdownDisclosure({ collapsed, onToggle, children, color = "inherit" }) {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      style={{
        display: "inline-flex",
        alignItems: "center",
        minHeight: 24,
        padding: 0,
        border: 0,
        background: "transparent",
        color,
        cursor: "pointer",
        font: "inherit",
        textAlign: "left",
      }}
    >
      <span aria-hidden="true" style={{ display: "inline-block", width: 14, fontSize: 11 }}>
        {collapsed ? "\u25B6" : "\u25BC"}
      </span>
      {children}
    </button>
  );
}

function AssetClassBreakdown({
  snap,
  currencies,
  categoryAssetClasses,
  privacy,
  dirtyMap,
  aggregateCols,
  baseCurrency,
  tableLayout,
}) {
  const primaryCur = currencies[0] || "EUR";
  const baseCur = baseCurrency || primaryCur;
  const uncatLabel = T.netWorth.assetClassBreakdown.uncategorized;
  const cashLabel = T.netWorth.holdings.cash || "Cash";
  const { columns, onColumnDragEnd } = useVisibleTableColumns(
    tableLayout,
    currencies,
    aggregateCols,
    false
  );
  const fmt = (v, cur) => (privacy ? "\u2022\u2022\u2022" : fmtCur(v, cur));

  const classData = useMemo(() => {
    return buildAssetClassBreakdownData({
      snap,
      currencies,
      categoryAssetClasses,
      baseCurrency: baseCur,
      labels: {
        uncategorized: uncatLabel,
        cash: cashLabel,
      },
    });
  }, [snap, currencies, categoryAssetClasses, baseCur, uncatLabel, cashLabel]);

  const entries = useMemo(() => assetClassEntries(classData, uncatLabel), [classData, uncatLabel]);

  const [collapsedClasses, setCollapsedClasses] = usePersistedState(
    "meridian:networth:layout:assetClassCollapse",
    {}
  );

  const allCollapseKeys = useMemo(() => {
    const keys = [];
    for (const [identity, data] of entries) {
      keys.push(tupleIdentityKey("asset-class", identity));
      for (const grp of data.groups) {
        keys.push(tupleIdentityKey("asset-class-group", identity, grp.group));
        for (const cat of grp.categories) {
          keys.push(tupleIdentityKey("asset-class-category", identity, grp.group, cat.name));
        }
      }
    }
    return keys;
  }, [entries]);

  const grandTotal = finiteFinancialValue(snap.totals?.[primaryCur]);
  const uncatAccounts = classData[UNCATEGORIZED_CLASS_IDENTITY]?.uncatAccounts || [];
  const allClassesExpanded = allCollapseKeys.every(
    (name) => !getRecordValue(collapsedClasses, name, false)
  );

  const toggleClass = (name) =>
    setCollapsedClasses((prev) => {
      const next = copySafeRecord(prev);
      setRecordValue(next, name, !getRecordValue(prev, name, false));
      return next;
    });
  const renderBreakdownCells = ({
    keyPrefix,
    totals,
    aggregate,
    pct,
    color = C.textDim,
    fontWeight,
    testPrefix,
    assetClassContent,
    tags,
    cellStyle,
  }) =>
    columns.map((columnId) => {
      if (columnId.startsWith("cur:")) {
        const cur = columnId.slice(4);
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            data-testid={testPrefix ? `${testPrefix}-${cur}` : undefined}
            style={{
              ...tdStyle(),
              textAlign: "right",
              color,
              fontWeight,
              fontVariantNumeric: "tabular-nums",
              ...cellStyle,
            }}
          >
            {fmt(totals?.[cur], cur)}
          </td>
        );
      }
      if (columnId.startsWith("agg:")) {
        return (
          <AggregateValueCell
            key={`${keyPrefix}-${columnId}`}
            columnId={columnId}
            aggregate={aggregate}
            baseCurrency={baseCur}
            privacy={privacy}
            testPrefix={testPrefix}
            cellStyle={cellStyle}
          />
        );
      }
      if (columnId === "pct") {
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            data-testid={testPrefix ? `${testPrefix}-pct` : undefined}
            style={{
              ...tdStyle(),
              textAlign: "right",
              color,
              fontWeight,
              fontVariantNumeric: "tabular-nums",
              ...cellStyle,
            }}
          >
            {formatPercent(pct)}
          </td>
        );
      }
      if (columnId === "assetClass") {
        return (
          <td key={`${keyPrefix}-${columnId}`} style={{ ...tdStyle(), ...cellStyle }}>
            {assetClassContent}
          </td>
        );
      }
      if (columnId === "tags") {
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            style={{ ...tdStyle(), padding: "2px 4px", ...cellStyle }}
          >
            <ReadOnlyTagList tags={tags} />
          </td>
        );
      }
      return null;
    });

  if (entries.length === 0) return null;

  return (
    <>
      <div
        style={{
          ...sectionTitle(),
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span>{T.netWorth.assetClassBreakdown.title}</span>
        <button
          onClick={() => {
            const next = createSafeRecord();
            const shouldCollapse = allClassesExpanded;
            allCollapseKeys.forEach((n) => {
              setRecordValue(next, n, shouldCollapse);
            });
            setCollapsedClasses(next);
          }}
          style={{
            background: "none",
            border: "none",
            color: C.muted,
            cursor: "pointer",
            fontSize: 12,
            ...mono,
          }}
        >
          {allClassesExpanded
            ? T.netWorth.accountTree.collapseAll
            : T.netWorth.accountTree.expandAll}
        </button>
      </div>
      {uncatAccounts.length > 0 && (
        <div
          style={{
            background: C.accent2 + "10",
            border: `1px solid ${C.accent2}44`,
            borderRadius: 6,
            padding: "8px 12px",
            marginBottom: 8,
            fontSize: 12,
            color: C.accent2,
            ...mono,
          }}
        >
          <span style={{ marginRight: 4 }}>{"\u26A0"}</span>
          <strong>
            {uncatAccounts.length} {T.netWorth.assetClassBreakdown.missingWarning}
          </strong>
          <div style={{ marginTop: 4, color: C.textDim, fontSize: 12 }}>
            {uncatAccounts.map((path, i) => (
              <div key={i} style={{ paddingLeft: 16 }}>
                {path}
              </div>
            ))}
          </div>
        </div>
      )}
      <div
        style={{
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          padding: 12,
          overflowX: "auto",
        }}
      >
        <DragDropContext onDragEnd={onColumnDragEnd}>
          <table style={tableStyle}>
            <thead>
              <ColumnHeaderRow columns={columns} droppableId="asset-class-columns" />
            </thead>
            <tbody>
              {entries.map(([identity, data]) => {
                const name = data.name;
                const isMultiGroup = data.groups.length > 1;
                const groupIndent = isMultiGroup ? 28 : 12;
                const catIndent = groupIndent + 16;
                const acctIndent = catIndent + 16;
                const pct = financialRatio(data.total[primaryCur], grandTotal);
                const isUncat = data.kind === "uncategorized";
                const accentClr = isUncat ? C.accent2 : C.accent;
                const classKey = tupleIdentityKey("asset-class", identity);
                const isClassCollapsed = getRecordValue(collapsedClasses, classKey, false);

                return (
                  <React.Fragment key={identity}>
                    <tr style={{ cursor: "pointer" }} onClick={() => toggleClass(classKey)}>
                      <td
                        style={{
                          ...tdStyle(),
                          fontWeight: 510,
                          color: accentClr,
                          padding: "2px 8px",
                        }}
                      >
                        <BreakdownDisclosure
                          collapsed={isClassCollapsed}
                          onToggle={() => toggleClass(classKey)}
                          color={accentClr}
                        >
                          {isUncat && <span style={{ marginRight: 4 }}>{"\u26A0"}</span>}
                          {name}
                        </BreakdownDisclosure>
                      </td>
                      {renderBreakdownCells({
                        keyPrefix: `asset-class-${identity}`,
                        totals: data.total,
                        aggregate: data.aggregate,
                        pct,
                        color: accentClr,
                        fontWeight: 510,
                        testPrefix: `asset-class-${name}`,
                        assetClassContent: name,
                      })}
                    </tr>
                    {!isClassCollapsed &&
                      data.groups.map((grp) => {
                        const grpKey = tupleIdentityKey("asset-class-group", identity, grp.group);
                        const isGrpCollapsed = getRecordValue(collapsedClasses, grpKey, false);
                        const grpPct = financialRatio(grp.groupTotal[primaryCur], grandTotal);
                        const isGroupDirty = getRecordValue(dirtyMap?.persons, grp.group, false);

                        return (
                          <React.Fragment key={grpKey}>
                            {isMultiGroup && (
                              <tr
                                style={{
                                  cursor: "pointer",
                                  ...(isGroupDirty ? DIRTY_ROW_STYLE() : {}),
                                }}
                                onClick={() => toggleClass(grpKey)}
                              >
                                <td
                                  style={{
                                    ...tdStyle(),
                                    paddingLeft: 8 + groupIndent,
                                    fontWeight: 510,
                                    color: C.text,
                                  }}
                                >
                                  <BreakdownDisclosure
                                    collapsed={isGrpCollapsed}
                                    onToggle={() => toggleClass(grpKey)}
                                  >
                                    {grp.group}
                                  </BreakdownDisclosure>
                                </td>
                                {renderBreakdownCells({
                                  keyPrefix: `asset-group-${grpKey}`,
                                  totals: grp.groupTotal,
                                  aggregate: grp.aggregate,
                                  pct: grpPct,
                                  color: C.textDim,
                                  fontWeight: 510,
                                  assetClassContent: name,
                                  tags: grp.tags,
                                })}
                              </tr>
                            )}
                            {!(isMultiGroup && isGrpCollapsed) &&
                              grp.categories.map((cat) => {
                                const showCategory = grp.categories.length > 1 || isMultiGroup;
                                const catKey = tupleIdentityKey(
                                  "asset-class-category",
                                  identity,
                                  grp.group,
                                  cat.name
                                );
                                const isCatCollapsed = getRecordValue(
                                  collapsedClasses,
                                  catKey,
                                  false
                                );
                                const catPct = financialRatio(cat.total[primaryCur], grandTotal);
                                const dirtyCategoryKey = categoryIdentityKey(grp.group, cat.name);
                                const isCategoryDirty = !!dirtyMap?.categories?.[dirtyCategoryKey];

                                return (
                                  <React.Fragment key={catKey}>
                                    {showCategory && (
                                      <tr
                                        style={{
                                          cursor: "pointer",
                                          ...(isCategoryDirty ? DIRTY_ROW_STYLE() : {}),
                                        }}
                                        onClick={() => toggleClass(catKey)}
                                      >
                                        <td
                                          style={{
                                            ...tdStyle(),
                                            paddingLeft: 8 + catIndent,
                                            color: C.textDim,
                                          }}
                                        >
                                          <BreakdownDisclosure
                                            collapsed={isCatCollapsed}
                                            onToggle={() => toggleClass(catKey)}
                                          >
                                            {cat.name}
                                          </BreakdownDisclosure>
                                        </td>
                                        {renderBreakdownCells({
                                          keyPrefix: `asset-category-${catKey}`,
                                          totals: cat.total,
                                          aggregate: cat.aggregate,
                                          pct: catPct,
                                          color: C.textDim,
                                          assetClassContent: name,
                                          tags: cat.tags,
                                        })}
                                      </tr>
                                    )}
                                    {!(showCategory && isCatCollapsed) &&
                                      cat.accounts.map((acct, ai) => {
                                        const indent = showCategory
                                          ? acctIndent
                                          : isMultiGroup
                                            ? catIndent
                                            : groupIndent + 16;
                                        const acctPct = financialRatio(
                                          acct.totals[primaryCur],
                                          grandTotal
                                        );
                                        const isAccountDirty = !!dirtyMap?.accounts?.[acct.id];
                                        return (
                                          <tr
                                            key={`${cat.name}-${acct.id || ai}`}
                                            style={isAccountDirty ? DIRTY_ROW_STYLE() : undefined}
                                          >
                                            <td
                                              style={{
                                                ...tdStyle(),
                                                paddingLeft: 8 + indent,
                                                color: C.textDim,
                                              }}
                                            >
                                              {acct.name || "\u2014"}
                                            </td>
                                            {renderBreakdownCells({
                                              keyPrefix: `asset-account-${acct.id || ai}`,
                                              totals: acct.totals,
                                              aggregate: acct.aggregate,
                                              pct: acctPct,
                                              color: C.textDim,
                                              testPrefix: `asset-account-${acct.id}`,
                                              assetClassContent: acct.assetClass,
                                              tags: acct.tags,
                                            })}
                                          </tr>
                                        );
                                      })}
                                  </React.Fragment>
                                );
                              })}
                          </React.Fragment>
                        );
                      })}
                  </React.Fragment>
                );
              })}
              {entries.length > 0 &&
                (() => {
                  const total = {};
                  for (const cur of currencies) {
                    total[cur] = sumFinancialValues(entries.map(([, data]) => data.total[cur]));
                  }
                  const totalAggregate = combineAggregates(entries.map(([, d]) => d.aggregate));
                  const totalPct = financialRatio(total[primaryCur], grandTotal);
                  return (
                    <tr>
                      <td
                        style={{
                          ...tdStyle(),
                          fontWeight: 590,
                          color: C.text,
                          borderTop: `2px solid ${C.accent}44`,
                          padding: "4px 8px",
                        }}
                      >
                        {T.netWorth.accountTree.grandTotal}
                      </td>
                      {renderBreakdownCells({
                        keyPrefix: "asset-total",
                        totals: total,
                        aggregate: totalAggregate,
                        pct: totalPct,
                        color: C.text,
                        fontWeight: 590,
                        testPrefix: "asset-total",
                        cellStyle: { borderTop: `2px solid ${C.accent}44` },
                      })}
                    </tr>
                  );
                })()}
            </tbody>
          </table>
        </DragDropContext>
      </div>
    </>
  );
}

function TagBreakdown({
  snap,
  currencies,
  availableTags,
  groupTagWeights,
  privacy,
  dirtyMap,
  aggregateCols,
  baseCurrency,
  tableLayout,
}) {
  const primaryCur = currencies[0] || "EUR";
  const baseCur = baseCurrency || primaryCur;
  const uncatLabel = T.netWorth.assetClassBreakdown.uncategorized;
  const multiAssetLabel = T.netWorth.assetClassBreakdown.multiAsset;

  const ownerTagSet = useMemo(() => {
    const set = new Set();
    for (const gWeights of Object.values(groupTagWeights || {})) {
      for (const [tag, w] of Object.entries(gWeights || {})) {
        if (w < 1) set.add(tag);
      }
    }
    return set;
  }, [groupTagWeights]);

  const tagGroups = useMemo(() => {
    if (!snap?.accounts) return {};
    const weights = groupTagWeights || {};
    const snapFx = trustedFxRatesForSnapshot(snap);

    const byPerson = createSafeRecord();
    for (const acct of snap.accounts) {
      const p = acct.person;
      const categories = ensureRecordValue(byPerson, p);
      const sourceName = acct.category || "";
      const identity = tupleIdentityKey(
        sourceName ? "user-category" : "system-category",
        sourceName || "uncategorized"
      );
      let category = getRecordValue(categories, identity, null);
      if (!category) {
        category = setRecordValue(categories, identity, {
          identity,
          name: sourceName || uncatLabel,
          sourceName,
          accounts: [],
        });
      }
      category.accounts.push(acct);
    }

    const result = createSafeRecord();

    for (const [person, catMap] of Object.entries(byPerson)) {
      const grpTags = [...new Set(getRecordValue(snap.groupTags, person, []))];
      const gw = getRecordValue(weights, person, {});

      for (const tag of grpTags) {
        let tagEntries = getRecordValue(result, tag, null);
        if (!tagEntries) tagEntries = setRecordValue(result, tag, []);
        const rawW = getRecordValue(gw, tag, undefined);
        const w = rawW !== undefined && rawW < 1 ? rawW : 1;
        const categories = [];
        const groupTotal = {};
        for (const cur of currencies) groupTotal[cur] = 0;

        for (const category of Object.values(catMap)) {
          const { identity, name: catName, sourceName, accounts: accts } = category;
          const catTotal = {};
          for (const cur of currencies) catTotal[cur] = 0;
          const accounts = [];
          for (const acct of accts) {
            const acctTotals = {};
            for (const cur of currencies) {
              acctTotals[cur] = finiteFinancialValue(acct[cur]);
              catTotal[cur] = addFinancialValue(catTotal[cur], acctTotals[cur]);
            }
            const aggregate = aggregateAccount(acct, baseCur, snapFx);
            accounts.push({
              id: acct.id,
              name: acct.name,
              person,
              category: catName,
              totals: acctTotals,
              aggregate,
              assetClass: accountAssetClassLabel(
                acct,
                snap.categoryAssetClasses || {},
                multiAssetLabel
              ),
              tags: acct.tags || [],
            });
          }
          for (const cur of currencies) {
            groupTotal[cur] = addFinancialValue(groupTotal[cur], catTotal[cur]);
          }
          categories.push({
            identity,
            name: catName,
            sourceName,
            person,
            tags: getCategoryMetadataValue(snap.categoryTags, person, sourceName, []),
            total: catTotal,
            aggregate: combineAggregates(accounts.map((acct) => acct.aggregate)),
            accounts,
          });
        }

        tagEntries.push({
          group: person,
          identity: tupleIdentityKey("tag-source-group", person),
          person,
          tags: grpTags,
          weight: w,
          groupTotal,
          aggregate: combineAggregates(categories.map((cat) => cat.aggregate)),
          categories,
        });
      }

      for (const category of Object.values(catMap)) {
        const { identity: categoryIdentity, name: catName, sourceName, accounts: accts } = category;
        for (const acct of accts) {
          const acctTags = acct.tags || [];
          const catKey = categoryIdentityKey(person, sourceName);
          const catTags = getRecordValue(snap.categoryTags, catKey, []);
          const extra = [...new Set([...acctTags, ...catTags])].filter((t) => !grpTags.includes(t));
          for (const tag of extra) {
            let tagEntries = getRecordValue(result, tag, null);
            if (!tagEntries) tagEntries = setRecordValue(result, tag, []);
            const acctTotals = {};
            for (const cur of currencies) acctTotals[cur] = finiteFinancialValue(acct[cur]);
            const aggregate = aggregateAccount(acct, baseCur, snapFx);
            const entryIdentity = tupleIdentityKey("tag-source-category", person, categoryIdentity);
            const existing = tagEntries.find((entry) => entry.identity === entryIdentity);
            if (existing) {
              existing.categories[0].accounts.push({
                id: acct.id,
                name: acct.name,
                person,
                category: catName,
                totals: acctTotals,
                aggregate,
                assetClass: accountAssetClassLabel(
                  acct,
                  snap.categoryAssetClasses || {},
                  multiAssetLabel
                ),
                tags: acct.tags || [],
              });
              for (const cur of currencies) {
                existing.groupTotal[cur] = addFinancialValue(
                  existing.groupTotal[cur],
                  acctTotals[cur]
                );
                existing.categories[0].total[cur] = addFinancialValue(
                  existing.categories[0].total[cur],
                  acctTotals[cur]
                );
              }
              existing.categories[0].aggregate = combineAggregates(
                existing.categories[0].accounts.map((account) => account.aggregate)
              );
              existing.aggregate = combineAggregates(
                existing.categories.map((cat) => cat.aggregate)
              );
            } else {
              const gt = {};
              const ct = {};
              for (const cur of currencies) {
                gt[cur] = acctTotals[cur];
                ct[cur] = acctTotals[cur];
              }
              tagEntries.push({
                group: `${person} \u203A ${catName}`,
                identity: entryIdentity,
                person,
                tags: [tag],
                weight: 1,
                groupTotal: gt,
                categories: [
                  {
                    identity: categoryIdentity,
                    name: catName,
                    sourceName,
                    person,
                    tags: getCategoryMetadataValue(snap.categoryTags, person, sourceName, []),
                    total: ct,
                    aggregate,
                    accounts: [
                      {
                        id: acct.id,
                        name: acct.name,
                        person,
                        category: catName,
                        totals: acctTotals,
                        aggregate,
                        assetClass: accountAssetClassLabel(
                          acct,
                          snap.categoryAssetClasses || {},
                          multiAssetLabel
                        ),
                        tags: acct.tags || [],
                      },
                    ],
                  },
                ],
                aggregate,
              });
            }
          }
        }
      }
    }

    return result;
  }, [snap, groupTagWeights, currencies, baseCur, uncatLabel, multiAssetLabel]);

  const { ownerTags, generalTags } = useMemo(() => {
    const owner = createSafeRecord();
    const general = createSafeRecord();
    for (const [tag, entries] of Object.entries(tagGroups)) {
      setRecordValue(ownerTagSet.has(tag) ? owner : general, tag, entries);
    }
    return { ownerTags: owner, generalTags: general };
  }, [tagGroups, ownerTagSet]);

  const hasAnyTags = Object.keys(tagGroups).length > 0;

  const hasOwnerTags = Object.keys(ownerTags).length > 0;
  const hasGeneralTags = Object.keys(generalTags).length > 0;
  const panelStyle = {
    background: C.panel,
    border: `1px solid ${C.border}`,
    borderRadius: 6,
    padding: 12,
    overflowX: "auto",
  };

  const [ownerCollapsed, setOwnerCollapsed] = usePersistedState(
    "meridian:networth:layout:tagOwnerCollapse",
    {}
  );
  const [generalCollapsed, setGeneralCollapsed] = usePersistedState(
    "meridian:networth:layout:tagGeneralCollapse",
    {}
  );

  const buildCollapseAllBtn = (tagGrps, collapsed, setCollapsed, sectionKey) => {
    const allKeys = [];
    for (const [tag, groups] of Object.entries(tagGrps)) {
      allKeys.push(tupleIdentityKey(`${sectionKey}-tag`, tag));
      for (const grp of groups) {
        allKeys.push(tupleIdentityKey(`${sectionKey}-group`, tag, grp.identity || grp.group));
        for (const cat of grp.categories) {
          allKeys.push(
            tupleIdentityKey(
              `${sectionKey}-category`,
              tag,
              grp.identity || grp.group,
              cat.identity || cat.name
            )
          );
        }
      }
    }
    const allExpanded = allKeys.every((k) => !getRecordValue(collapsed, k, false));
    return (
      <button
        onClick={() => {
          const next = {};
          const shouldCollapse = allExpanded;
          allKeys.forEach((k) => {
            setRecordValue(next, k, shouldCollapse);
          });
          setCollapsed(next);
        }}
        style={{
          background: "none",
          border: "none",
          color: C.muted,
          cursor: "pointer",
          fontSize: 12,
          ...mono,
        }}
      >
        {allExpanded ? T.netWorth.accountTree.collapseAll : T.netWorth.accountTree.expandAll}
      </button>
    );
  };

  return (
    <>
      <div
        style={{
          ...sectionTitle(),
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span>{T.netWorth.tagBreakdown.ownerTags}</span>
        {hasOwnerTags && buildCollapseAllBtn(ownerTags, ownerCollapsed, setOwnerCollapsed, "owner")}
      </div>
      <div style={panelStyle}>
        {!hasOwnerTags ? (
          <div style={{ fontSize: 13, color: C.muted, ...mono, padding: 8 }}>
            {T.netWorth.tagBreakdown.noOwnerTags}
          </div>
        ) : (
          <TagBreakdownSection
            tagGroups={ownerTags}
            currencies={currencies}
            primaryCur={primaryCur}
            grandTotal={finiteFinancialValue(snap.totals?.[primaryCur])}
            accentColor={C.accent}
            showTotal
            sectionKey="owner"
            collapsed={ownerCollapsed}
            setCollapsed={setOwnerCollapsed}
            privacy={privacy}
            dirtyMap={dirtyMap}
            aggregateCols={aggregateCols}
            baseCurrency={baseCur}
            tableLayout={tableLayout}
          />
        )}
      </div>

      <div
        style={{
          ...sectionTitle(),
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <span>{T.netWorth.tagBreakdown.generalTags}</span>
        {hasGeneralTags &&
          buildCollapseAllBtn(generalTags, generalCollapsed, setGeneralCollapsed, "general")}
      </div>
      <div style={panelStyle}>
        {!hasGeneralTags ? (
          <div style={{ fontSize: 13, color: C.muted, ...mono, padding: 8 }}>
            {T.netWorth.tagBreakdown.noGeneralTags}
          </div>
        ) : (
          <TagBreakdownSection
            tagGroups={generalTags}
            currencies={currencies}
            primaryCur={primaryCur}
            grandTotal={finiteFinancialValue(snap.totals?.[primaryCur])}
            accentColor={C.accent}
            showTotal={false}
            sectionKey="general"
            collapsed={generalCollapsed}
            setCollapsed={setGeneralCollapsed}
            privacy={privacy}
            dirtyMap={dirtyMap}
            aggregateCols={aggregateCols}
            baseCurrency={baseCur}
            tableLayout={tableLayout}
          />
        )}
      </div>
    </>
  );
}

function TagBreakdownSection({
  tagGroups,
  currencies,
  primaryCur,
  grandTotal,
  accentColor,
  showTotal,
  sectionKey,
  collapsed,
  setCollapsed,
  privacy,
  dirtyMap,
  aggregateCols,
  baseCurrency,
  tableLayout,
}) {
  const collapsedTags = collapsed || {};
  const fmt = (v, cur) => (privacy ? "\u2022\u2022\u2022" : fmtCur(v, cur));
  const { columns, onColumnDragEnd } = useVisibleTableColumns(
    tableLayout,
    currencies,
    aggregateCols,
    false
  );

  const toggleTag = (tag) => {
    setCollapsed((prev) => ({ ...prev, [tag]: !getRecordValue(prev, tag, false) }));
  };

  const entries = useMemo(() => Object.entries(tagGroups), [tagGroups]);

  const tagTotals = useMemo(() => {
    const map = createSafeRecord();
    for (const [tag, groups] of entries) {
      const t = {};
      for (const cur of currencies) {
        t[cur] = sumFinancialValues(
          groups.map((group) => weightedFinancialValue(group.groupTotal[cur], group.weight ?? 1))
        );
      }
      setRecordValue(map, tag, t);
    }
    return map;
  }, [entries, currencies]);
  const tagAggregates = useMemo(() => {
    const map = createSafeRecord();
    for (const [tag, groups] of entries) {
      setRecordValue(
        map,
        tag,
        combineAggregates(groups.map((grp) => scaleAggregate(grp.aggregate, grp.weight ?? 1)))
      );
    }
    return map;
  }, [entries]);
  const renderTagCells = ({
    keyPrefix,
    totals,
    aggregate,
    pct,
    color = C.textDim,
    fontWeight,
    testPrefix,
    assetClassContent,
    tags,
    cellStyle,
  }) =>
    columns.map((columnId) => {
      if (columnId.startsWith("cur:")) {
        const cur = columnId.slice(4);
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            data-testid={testPrefix ? `${testPrefix}-${cur}` : undefined}
            style={{
              ...tdStyle(),
              textAlign: "right",
              color,
              fontWeight,
              fontVariantNumeric: "tabular-nums",
              ...cellStyle,
            }}
          >
            {fmt(totals?.[cur], cur)}
          </td>
        );
      }
      if (columnId.startsWith("agg:")) {
        return (
          <AggregateValueCell
            key={`${keyPrefix}-${columnId}`}
            columnId={columnId}
            aggregate={aggregate}
            baseCurrency={baseCurrency}
            privacy={privacy}
            testPrefix={testPrefix}
            cellStyle={cellStyle}
          />
        );
      }
      if (columnId === "pct") {
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            style={{
              ...tdStyle(),
              textAlign: "right",
              color,
              fontWeight,
              fontVariantNumeric: "tabular-nums",
              ...cellStyle,
            }}
          >
            {formatPercent(pct)}
          </td>
        );
      }
      if (columnId === "assetClass") {
        return (
          <td key={`${keyPrefix}-${columnId}`} style={{ ...tdStyle(), ...cellStyle }}>
            {assetClassContent}
          </td>
        );
      }
      if (columnId === "tags") {
        return (
          <td
            key={`${keyPrefix}-${columnId}`}
            style={{ ...tdStyle(), padding: "2px 4px", ...cellStyle }}
          >
            <ReadOnlyTagList tags={tags} />
          </td>
        );
      }
      return null;
    });

  return (
    <DragDropContext onDragEnd={onColumnDragEnd}>
      <table style={tableStyle}>
        <thead>
          <ColumnHeaderRow columns={columns} droppableId={`tag-${sectionKey}-columns`} />
        </thead>
        <tbody>
          {entries.map(([tag, groups]) => {
            const tagKey = tupleIdentityKey(`${sectionKey}-tag`, tag);
            const isMultiGroup = groups.length > 1;
            const groupIndent = isMultiGroup ? 28 : 12;
            const catIndent = groupIndent + 16;
            const acctIndent = catIndent + 16;
            const tt = getRecordValue(tagTotals, tag, {});
            const tagPct = financialRatio(tt[primaryCur], grandTotal);
            const isCollapsed = getRecordValue(collapsedTags, tagKey, false);
            const isTagDirty = groups.some(
              (grp) =>
                getRecordValue(dirtyMap?.persons, grp.person || grp.group, false) ||
                grp.categories.some(
                  (cat) =>
                    dirtyMap?.categories?.[
                      categoryIdentityKey(
                        cat.person || grp.person || grp.group,
                        cat.sourceName ?? cat.name
                      )
                    ] || cat.accounts.some((acct) => dirtyMap?.accounts?.[acct.id])
                )
            );

            return (
              <React.Fragment key={tag}>
                <tr
                  style={{ cursor: "pointer", ...(isTagDirty ? DIRTY_ROW_STYLE() : {}) }}
                  onClick={() => toggleTag(tagKey)}
                >
                  <td
                    style={{
                      ...tdStyle(),
                      fontWeight: 510,
                      color: accentColor,
                      padding: "2px 8px",
                    }}
                  >
                    <BreakdownDisclosure
                      collapsed={isCollapsed}
                      onToggle={() => toggleTag(tagKey)}
                      color={accentColor}
                    >
                      {tag}
                    </BreakdownDisclosure>
                  </td>
                  {renderTagCells({
                    keyPrefix: `tag-${sectionKey}-${tag}`,
                    totals: tt,
                    aggregate: getRecordValue(tagAggregates, tag, null),
                    pct: tagPct,
                    color: accentColor,
                    fontWeight: 510,
                    testPrefix: `tag-${sectionKey}-${tag}`,
                    tags: [tag],
                  })}
                </tr>
                {!isCollapsed &&
                  groups.map((grp) => {
                    const w = grp.weight ?? 1;
                    const grpKey = tupleIdentityKey(
                      `${sectionKey}-group`,
                      tag,
                      grp.identity || grp.group
                    );
                    const isGrpCollapsed = getRecordValue(collapsedTags, grpKey, false);
                    const isGroupDirty = getRecordValue(
                      dirtyMap?.persons,
                      grp.person || grp.group,
                      false
                    );
                    const groupAggregate = scaleAggregate(grp.aggregate, w);

                    return (
                      <React.Fragment key={grpKey}>
                        {isMultiGroup && (
                          <tr
                            style={{
                              cursor: "pointer",
                              ...(isGroupDirty ? DIRTY_ROW_STYLE() : {}),
                            }}
                            onClick={() => toggleTag(grpKey)}
                          >
                            <td
                              style={{
                                ...tdStyle(),
                                paddingLeft: 8 + groupIndent,
                                fontWeight: 510,
                                color: C.text,
                              }}
                            >
                              <BreakdownDisclosure
                                collapsed={isGrpCollapsed}
                                onToggle={() => toggleTag(grpKey)}
                              >
                                {grp.group}
                                {w < 1 && (
                                  <span style={{ color: C.muted, marginLeft: 4, fontSize: 11 }}>
                                    ({Math.round(w * 100)}%)
                                  </span>
                                )}
                              </BreakdownDisclosure>
                            </td>
                            {renderTagCells({
                              keyPrefix: `tag-group-${grpKey}`,
                              totals: Object.fromEntries(
                                currencies.map((cur) => [
                                  cur,
                                  weightedFinancialValue(grp.groupTotal[cur], w),
                                ])
                              ),
                              aggregate: groupAggregate,
                              pct: financialRatio(
                                weightedFinancialValue(grp.groupTotal[primaryCur], w),
                                grandTotal
                              ),
                              color: C.textDim,
                              fontWeight: 510,
                              tags: grp.tags || [tag],
                            })}
                          </tr>
                        )}
                        {!(isMultiGroup && isGrpCollapsed) &&
                          grp.categories.map((cat) => {
                            const showCategory = grp.categories.length > 1 || isMultiGroup;
                            const catKey = tupleIdentityKey(
                              `${sectionKey}-category`,
                              tag,
                              grp.identity || grp.group,
                              cat.identity || cat.name
                            );
                            const isCatCollapsed = getRecordValue(collapsedTags, catKey, false);
                            const catPct = financialRatio(
                              weightedFinancialValue(cat.total[primaryCur], w),
                              grandTotal
                            );
                            const dirtyCategoryKey = categoryIdentityKey(
                              cat.person || grp.person || grp.group,
                              cat.sourceName ?? cat.name
                            );
                            const isCategoryDirty = !!dirtyMap?.categories?.[dirtyCategoryKey];
                            const categoryAggregate = scaleAggregate(cat.aggregate, w);

                            return (
                              <React.Fragment key={catKey}>
                                {showCategory && (
                                  <tr
                                    style={{
                                      cursor: "pointer",
                                      ...(isCategoryDirty ? DIRTY_ROW_STYLE() : {}),
                                    }}
                                    onClick={() => toggleTag(catKey)}
                                  >
                                    <td
                                      style={{
                                        ...tdStyle(),
                                        paddingLeft: 8 + catIndent,
                                        color: C.textDim,
                                      }}
                                    >
                                      <BreakdownDisclosure
                                        collapsed={isCatCollapsed}
                                        onToggle={() => toggleTag(catKey)}
                                      >
                                        {cat.name}
                                        {!isMultiGroup && w < 1 && (
                                          <span
                                            style={{
                                              color: C.muted,
                                              marginLeft: 4,
                                              fontSize: 11,
                                            }}
                                          >
                                            ({Math.round(w * 100)}%)
                                          </span>
                                        )}
                                      </BreakdownDisclosure>
                                    </td>
                                    {renderTagCells({
                                      keyPrefix: `tag-category-${catKey}`,
                                      totals: Object.fromEntries(
                                        currencies.map((cur) => [
                                          cur,
                                          weightedFinancialValue(cat.total[cur], w),
                                        ])
                                      ),
                                      aggregate: categoryAggregate,
                                      pct: catPct,
                                      color: C.textDim,
                                      tags: cat.tags || [tag],
                                    })}
                                  </tr>
                                )}
                                {!(showCategory && isCatCollapsed) &&
                                  cat.accounts.map((acct, ai) => {
                                    const indent = showCategory
                                      ? acctIndent
                                      : isMultiGroup
                                        ? catIndent
                                        : groupIndent + 16;
                                    const acctPct = financialRatio(
                                      weightedFinancialValue(acct.totals[primaryCur], w),
                                      grandTotal
                                    );
                                    const isAccountDirty = !!dirtyMap?.accounts?.[acct.id];
                                    const accountAggregate = scaleAggregate(acct.aggregate, w);
                                    return (
                                      <tr
                                        key={`${cat.name}-${acct.id || ai}`}
                                        style={isAccountDirty ? DIRTY_ROW_STYLE() : undefined}
                                      >
                                        <td
                                          style={{
                                            ...tdStyle(),
                                            paddingLeft: 8 + indent,
                                            color: C.textDim,
                                          }}
                                        >
                                          {acct.name || "\u2014"}
                                        </td>
                                        {renderTagCells({
                                          keyPrefix: `tag-account-${acct.id || ai}`,
                                          totals: Object.fromEntries(
                                            currencies.map((cur) => [
                                              cur,
                                              weightedFinancialValue(acct.totals[cur], w),
                                            ])
                                          ),
                                          aggregate: accountAggregate,
                                          pct: acctPct,
                                          color: C.textDim,
                                          testPrefix: `tag-account-${acct.id}`,
                                          assetClassContent: acct.assetClass,
                                          tags: acct.tags || [tag],
                                        })}
                                      </tr>
                                    );
                                  })}
                              </React.Fragment>
                            );
                          })}
                      </React.Fragment>
                    );
                  })}
              </React.Fragment>
            );
          })}
          {showTotal &&
            entries.length > 0 &&
            (() => {
              const total = {};
              for (const cur of currencies) {
                total[cur] = sumFinancialValues(
                  entries.flatMap(([, groups]) =>
                    groups.map((group) =>
                      weightedFinancialValue(group.groupTotal[cur], group.weight ?? 1)
                    )
                  )
                );
              }
              const totalAggregate = combineAggregates(Object.values(tagAggregates));
              const totalPct = financialRatio(total[primaryCur], grandTotal);
              return (
                <tr>
                  <td
                    style={{
                      ...tdStyle(),
                      fontWeight: 590,
                      color: C.text,
                      borderTop: `2px solid ${accentColor}44`,
                      padding: "4px 8px",
                    }}
                  >
                    {T.netWorth.accountTree.grandTotal}
                  </td>
                  {renderTagCells({
                    keyPrefix: `tag-${sectionKey}-total`,
                    totals: total,
                    aggregate: totalAggregate,
                    pct: totalPct,
                    color: C.text,
                    fontWeight: 590,
                    testPrefix: `tag-${sectionKey}-total`,
                    cellStyle: { borderTop: `2px solid ${accentColor}44` },
                  })}
                </tr>
              );
            })()}
        </tbody>
      </table>
    </DragDropContext>
  );
}
