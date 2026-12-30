import { getActiveLocale } from "../../i18n";

export default function formatCashAmount(value) {
  if (!Number.isFinite(value)) return "—";
  const compact = Math.abs(value) >= 1000;
  return new Intl.NumberFormat(getActiveLocale(), {
    notation: compact ? "compact" : "standard",
    minimumFractionDigits: compact ? 1 : 0,
    maximumFractionDigits: compact ? 1 : 2,
  }).format(value);
}
