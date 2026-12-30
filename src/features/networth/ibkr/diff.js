import { holdingHasKnownCostBasis } from "../aggregateHoldings";

const MONEY_EPSILON = 0.01;
const QTY_EPSILON = 1e-6;

function normalize(value) {
  return String(value || "")
    .trim()
    .toUpperCase();
}

function keyFor(row) {
  return `${normalize(row?.ticker)}|${normalize(row?.currency)}`;
}

function finiteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function moneyDiffers(left, right) {
  return Math.abs(finiteNumber(left) - finiteNumber(right)) > MONEY_EPSILON;
}

export function knownZeroCostBasisDiffers(holding, csv) {
  const incomingCost = Number(csv?.costBasis);
  return Number.isFinite(incomingCost) && incomingCost === 0 && !holdingHasKnownCostBasis(holding);
}

export function qtyDiffers(left, right) {
  return Math.abs(finiteNumber(left) - finiteNumber(right)) > QTY_EPSILON;
}

export function importChangeFlags(holding, csv) {
  return {
    quantity: qtyDiffers(holding?.qty, csv?.qty),
    costBasis:
      moneyDiffers(holding?.costBasis, csv?.costBasis) || knownZeroCostBasisDiffers(holding, csv),
    currentValue: moneyDiffers(holding?.currentValue, csv?.currentValue),
  };
}

export function computeImportDiff(parsedPositions, existingHoldings) {
  const existingByKey = new Map();
  for (const holding of existingHoldings || []) {
    const key = keyFor(holding);
    if (!existingByKey.has(key)) existingByKey.set(key, []);
    existingByKey.get(key).push(holding);
  }

  const usedHoldings = new Set();
  const matched = [];
  const fresh = [];

  for (const csv of parsedPositions || []) {
    const candidates = existingByKey.get(keyFor(csv)) || [];
    const holding = candidates.find((candidate) => !usedHoldings.has(candidate));
    if (!holding) {
      fresh.push({ csv });
      continue;
    }

    const duplicateHoldings = candidates.filter((candidate) => candidate !== holding);
    for (const candidate of candidates) usedHoldings.add(candidate);
    const changes = importChangeFlags(holding, csv);
    matched.push({
      holding,
      csv,
      duplicateHoldingIds: duplicateHoldings.map((candidate) => candidate.id),
      duplicateHoldings: duplicateHoldings.map((candidate) => ({
        id: candidate.id,
        classId: candidate.classId,
        className: candidate.className,
      })),
      hasDelta:
        duplicateHoldings.length > 0 ||
        changes.quantity ||
        changes.costBasis ||
        changes.currentValue,
      changes,
    });
  }

  const removed = [];
  for (const holding of existingHoldings || []) {
    if (!usedHoldings.has(holding)) removed.push({ holding });
  }

  return { matched, new: fresh, removed };
}
