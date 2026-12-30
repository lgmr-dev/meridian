import { C, sans } from "../../theme";
import { formatFixed, formatNumber } from "../../utils/localeNumber";
import { T } from "../../i18n";
import { RESULT_INFO } from "../../constants";
import InfoTip from "../../components/ui/InfoTip";

export function ResultChip({ title, label, info, color = C.textDim }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", minWidth: 0, maxWidth: "100%" }}>
      <span
        title={title}
        style={{
          background: color + "22",
          border: `1px solid ${color}44`,
          color,
          fontSize: 13,
          padding: "2px 8px",
          borderRadius: 9999,
          minWidth: 0,
          ...sans,
          fontWeight: 510,
          letterSpacing: "normal",
        }}
      >
        <span style={{ fontVariantNumeric: "tabular-nums" }}>{label}</span>
      </span>
      <InfoTip text={info} />
    </span>
  );
}

function chipMoney(value, denomination) {
  return formatNumber(Number(value ?? 0), {
    style: "currency",
    currency: denomination === "EUR" ? "EUR" : "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

function exactMoney(value, denomination) {
  return formatNumber(Number(value ?? 0), {
    style: "currency",
    currency: denomination === "EUR" ? "EUR" : "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function modelNote(assumptions, denomination) {
  const spread = Number(assumptions?.spread_pct ?? 0) * 100;
  const fixed = Number(assumptions?.fixed_per_order ?? 0);
  return T.optimize.transactionCostModelNote
    .replace("{spread}", formatFixed(spread, 2))
    .replace("{fixed}", exactMoney(fixed, denomination));
}

export default function TransactionCostCard({ result, denomination }) {
  if (!result?.transaction_cost_assumptions) {
    return (
      <ResultChip
        title={T.optimize.transactionCostUnavailableInfo}
        label={`${T.optimize.transactionCostChipLabel} ${T.optimize.transactionCostChipUnavailable}`}
        info={T.optimize.transactionCostUnavailableInfo}
      />
    );
  }
  const orderCount = Number(result.transaction_order_count ?? 0);
  const months = Array.isArray(result.dates) ? result.dates.length : 0;
  const initialAmount = Number(result.initial_amount ?? 0);
  const annualCostPct =
    months > 0 && initialAmount > 0
      ? (Number(result.transaction_costs ?? 0) / (months / 12) / initialAmount) * 100
      : null;
  const segments = [
    chipMoney(result.transaction_costs, denomination),
    ...(annualCostPct == null
      ? []
      : [T.optimize.transactionCostRatePerYear.replace("{rate}", formatFixed(annualCostPct, 2))]),
    `${formatNumber(orderCount)} ${T.optimize.transactionOrders}`,
  ];
  return (
    <ResultChip
      title={`${RESULT_INFO.transactionCosts}\n${modelNote(result.transaction_cost_assumptions, denomination)}`}
      label={`${T.optimize.transactionCostChipLabel} ${segments.join(" · ")}`}
      info={T.optimize.transactionCostChipInfo}
    />
  );
}

export function ProjectedTransactionCostCard({
  summary,
  denomination,
  years,
  initialAmount,
  hasCostModel,
  assumptions,
}) {
  if (!hasCostModel) {
    return (
      <ResultChip
        title={T.optimize.transactionCostUnavailableInfo}
        label={`${T.optimize.projectedTransactionCostChipLabel} ${T.optimize.transactionCostChipUnavailable}`}
        info={T.optimize.transactionCostUnavailableInfo}
      />
    );
  }
  const median = Number(summary?.p50 ?? 0);
  const projectionYears = Number(years ?? 0);
  const startingValue = Number(initialAmount ?? 0);
  const annualCostPct =
    projectionYears > 0 && startingValue > 0 ? (median / projectionYears / startingValue) * 100 : 0;
  const ordersPerYear =
    projectionYears > 0 ? Number(summary?.mean_order_count ?? 0) / projectionYears : 0;
  const yearLabel = Number.isInteger(projectionYears)
    ? formatNumber(projectionYears)
    : formatFixed(projectionYears, 1);
  const segments = [
    chipMoney(median, denomination),
    T.optimize.transactionCostRatePerYear.replace("{rate}", formatFixed(annualCostPct, 2)),
    T.optimize.transactionCostOrdersPerYear.replace("{orders}", formatFixed(ordersPerYear, 1)),
  ];
  const title = [
    T.optimize.projectedTransactionCostInfo.replace("{years}", yearLabel),
    ...(assumptions ? [modelNote(assumptions, denomination)] : []),
  ].join("\n");
  return (
    <ResultChip
      title={title}
      label={`${T.optimize.projectedTransactionCostChipLabel} ${segments.join(" · ")}`}
      info={T.optimize.projectedTransactionCostChipInfo}
    />
  );
}
