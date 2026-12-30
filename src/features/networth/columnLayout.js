export const ATOMIC_COL_IDS = ["agg:costBasis", "agg:value", "agg:pl", "pct", "assetClass", "tags"];
export const META_COL_IDS = ["assetClass", "tags"];

const ATOMIC_COL_ID_SET = new Set(ATOMIC_COL_IDS);
const META_COL_ID_SET = new Set(META_COL_IDS);

function normalizeDisplayCurrencies(displayCurrencies = []) {
  const result = [];
  for (const raw of displayCurrencies || []) {
    const cur = String(raw || "").trim();
    if (cur && !result.includes(cur)) result.push(cur);
  }
  return result;
}

export function defaultColumnOrder(displayCurrencies = []) {
  return [
    ...normalizeDisplayCurrencies(displayCurrencies).map((currency) => `cur:${currency}`),
    ...ATOMIC_COL_IDS,
  ];
}

export function defaultColumnVisibility() {
  return {
    "agg:costBasis": true,
    "agg:value": true,
    "agg:pl": true,
    pct: true,
    assetClass: true,
    tags: true,
  };
}

export function resolveColumnOrder(savedOrder, displayCurrencies = []) {
  const order = [];
  const seen = new Set();
  const source = Array.isArray(savedOrder) ? savedOrder : defaultColumnOrder(displayCurrencies);

  for (const rawId of source) {
    if (typeof rawId !== "string") continue;
    const id = rawId.trim();
    if (!id) continue;

    if (id.startsWith("cur:")) {
      const cur = id.slice(4).trim();
      const curId = cur ? `cur:${cur}` : "";
      if (!curId || seen.has(curId)) continue;
      order.push(curId);
      seen.add(curId);
      continue;
    }

    if (ATOMIC_COL_ID_SET.has(id) && !seen.has(id)) {
      order.push(id);
      seen.add(id);
    }
  }

  for (const cur of normalizeDisplayCurrencies(displayCurrencies)) {
    const id = `cur:${cur}`;
    if (!seen.has(id)) {
      order.push(id);
      seen.add(id);
    }
  }

  for (const id of ATOMIC_COL_IDS) {
    if (!seen.has(id)) {
      order.push(id);
      seen.add(id);
    }
  }

  return order;
}

export function isColumnVisible(id, visibility = {}, displayCurrencies = []) {
  if (typeof id !== "string") return false;
  if (id.startsWith("cur:")) {
    const cur = id.slice(4);
    return (
      normalizeDisplayCurrencies(displayCurrencies).includes(cur) && visibility?.[id] !== false
    );
  }
  return ATOMIC_COL_ID_SET.has(id) && visibility?.[id] !== false;
}

export function isMetaColumn(id) {
  return META_COL_ID_SET.has(id);
}

export function visibleColumnsInOrder(
  resolvedOrder,
  visibility = {},
  displayCurrencies = [],
  { includeMeta = true } = {}
) {
  const order = Array.isArray(resolvedOrder)
    ? resolvedOrder
    : resolveColumnOrder(resolvedOrder, displayCurrencies);
  return order.filter(
    (id) => isColumnVisible(id, visibility, displayCurrencies) && (includeMeta || !isMetaColumn(id))
  );
}
