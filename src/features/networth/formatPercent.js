import { getActiveLocale } from "../../i18n";

export function formatPercent(
  value,
  { fractionDigits = 1, showPositiveSign = false, valueIsPercent = false } = {}
) {
  if (value === null || value === undefined || value === "") return "\u2014";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "\u2014";
  return new Intl.NumberFormat(getActiveLocale(), {
    style: "percent",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    signDisplay: showPositiveSign ? "exceptZero" : "auto",
  }).format(valueIsPercent ? numeric / 100 : numeric);
}
