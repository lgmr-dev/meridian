export const RETIREMENT_CHART_MARGIN = Object.freeze({
  top: 8,
  right: 16,
  bottom: 0,
  left: 0,
});

export const RETIREMENT_CHART_Y_AXIS_WIDTH = 76;

export function sortChartTooltipEntries(entries) {
  return [...(entries || [])].sort((left, right) => {
    const leftValue = Number.isFinite(left?.value) ? left.value : Number.NEGATIVE_INFINITY;
    const rightValue = Number.isFinite(right?.value) ? right.value : Number.NEGATIVE_INFINITY;
    return rightValue - leftValue;
  });
}
