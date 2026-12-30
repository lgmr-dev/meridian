import { formatNumber } from "../../utils/localeNumber";
export const STRATEGY_PRIMARY_ACTION_WIDTH = 180;

function progressCount(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? formatNumber(numeric) : "0";
}

export function formatStrategyProgress(template, progress) {
  return template
    .replace("{ticker}", String(progress?.ticker || ""))
    .replace("{current}", progressCount(progress?.current))
    .replace("{total}", progressCount(progress?.total));
}
