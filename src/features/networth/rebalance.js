import {
  finiteAdd,
  finiteDivide,
  finiteMultiply,
  finiteSubtract,
  finiteSum,
} from "../../utils/finiteMath";

export function validatePercentageTargets(rows, tolerance = 1e-6) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { valid: false, reason: "no_targets", sum: 0 };
  }
  let sum = 0;
  for (const row of rows) {
    if (typeof row?.target !== "number" || !Number.isFinite(row.target)) {
      return { valid: false, reason: "non_finite_target", sum: null };
    }
    if (row.target < 0 || row.target > 100) {
      return { valid: false, reason: "target_out_of_range", sum: null };
    }
    sum = finiteAdd(sum, row.target);
    if (sum === null) return { valid: false, reason: "non_finite_target", sum: null };
  }
  return Math.abs(sum - 100) <= tolerance
    ? { valid: true, reason: null, sum }
    : { valid: false, reason: "target_sum", sum };
}

export function validatePercentageExecution(rows, denominator) {
  const targets = validatePercentageTargets(rows);
  if (!targets.valid) return { ...targets, total: null, gross: null };

  let inferredTotal = 0;
  let gross = 0;
  for (const row of rows) {
    const value = row?.value;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { valid: false, reason: "non_finite_value", total: null, gross: null };
    }
    inferredTotal = finiteAdd(inferredTotal, value);
    gross = finiteAdd(gross, Math.abs(value));
    if (inferredTotal === null || gross === null) {
      return { valid: false, reason: "non_finite_total", total: null, gross: null };
    }
  }
  const total = denominator === undefined ? inferredTotal : denominator;
  if (typeof total !== "number" || !Number.isFinite(total)) {
    return { valid: false, reason: "non_finite_total", total: null, gross };
  }
  if (total <= 0) {
    return {
      valid: false,
      reason: total === 0 && gross === 0 ? "zero_total" : "non_positive_net",
      total,
      gross,
    };
  }
  return { valid: true, reason: null, total, gross };
}

export function validateCashTargets(rows, expectedTotal = null, tolerance = 0.01) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { valid: false, reason: "no_targets", sum: 0 };
  }
  let sum = 0;
  for (const row of rows) {
    if (typeof row?.target !== "number" || !Number.isFinite(row.target)) {
      return { valid: false, reason: "non_finite_target", sum: null };
    }
    if (row.target < 0) return { valid: false, reason: "target_out_of_range", sum: null };
    sum = finiteAdd(sum, row.target);
    if (sum === null) return { valid: false, reason: "non_finite_target", sum: null };
  }
  if (expectedTotal != null) {
    if (typeof expectedTotal !== "number" || !Number.isFinite(expectedTotal) || expectedTotal < 0) {
      return { valid: false, reason: "invalid_expected_total", sum };
    }
    if (Math.abs(sum - expectedTotal) > tolerance) {
      return { valid: false, reason: "target_sum", sum };
    }
  }
  return { valid: true, reason: null, sum };
}

export function validateHoldingTargets(assetClass, targetMode) {
  const rows = (assetClass.holdings || []).map((holding) => ({ target: holding.target ?? 0 }));
  if (rows.every((row) => row.target === 0)) return { valid: true, reason: null, sum: 0 };
  return targetMode === "cash"
    ? validateCashTargets(rows, assetClass.target ?? 0)
    : validatePercentageTargets(rows);
}

function targetField(row, targetMode) {
  const target = row?.target == null ? 0 : row.target;
  if (
    typeof target !== "number" ||
    !Number.isFinite(target) ||
    target < 0 ||
    (targetMode === "pct" && target > 100)
  ) {
    return null;
  }
  return target;
}

export function mergeAssetClassTargetGraphs(sourceClass, targetClass, targetMode = "pct") {
  if (!sourceClass || !targetClass || !["pct", "cash"].includes(targetMode)) {
    return { ok: false, reason: "invalid_target_graph" };
  }
  const sourceTarget = targetField(sourceClass, targetMode);
  const targetTarget = targetField(targetClass, targetMode);
  if (sourceTarget == null || targetTarget == null) {
    return { ok: false, reason: "invalid_target_graph" };
  }
  const mergedTarget = sourceTarget + targetTarget;
  if (!Number.isFinite(mergedTarget) || (targetMode === "pct" && mergedTarget > 100)) {
    return { ok: false, reason: "invalid_target_graph" };
  }

  const sourceHoldings = Array.isArray(sourceClass.holdings) ? sourceClass.holdings : [];
  const targetHoldings = Array.isArray(targetClass.holdings) ? targetClass.holdings : [];
  const sourceHoldingTargets = sourceHoldings.map((holding) => targetField(holding, targetMode));
  const targetHoldingTargets = targetHoldings.map((holding) => targetField(holding, targetMode));
  if ([...sourceHoldingTargets, ...targetHoldingTargets].some((target) => target == null)) {
    return { ok: false, reason: "invalid_target_graph" };
  }

  if (targetMode === "cash") {
    const cashLevelIsValid = (holdings, parentTarget) =>
      holdings.length === 0
        ? parentTarget === 0
        : validateCashTargets(holdings, parentTarget).valid;
    if (
      !cashLevelIsValid(sourceHoldings, sourceTarget) ||
      !cashLevelIsValid(targetHoldings, targetTarget)
    ) {
      return { ok: false, reason: "invalid_target_graph" };
    }
    return {
      ok: true,
      merged: {
        ...targetClass,
        target: mergedTarget,
        holdings: [...targetHoldings, ...sourceHoldings],
      },
    };
  }

  const percentageLevelIsValid = (holdings, holdingTargets, parentTarget) => {
    if (holdings.length === 0) return parentTarget === 0;
    if (parentTarget === 0 && holdingTargets.every((target) => target === 0)) return true;
    return validatePercentageTargets(holdings).valid;
  };
  if (
    !percentageLevelIsValid(sourceHoldings, sourceHoldingTargets, sourceTarget) ||
    !percentageLevelIsValid(targetHoldings, targetHoldingTargets, targetTarget)
  ) {
    return { ok: false, reason: "invalid_target_graph" };
  }

  if (mergedTarget === 0) {
    const sourceHasIntent = sourceHoldingTargets.some((target) => target > 0);
    const targetHasIntent = targetHoldingTargets.some((target) => target > 0);
    if (sourceHasIntent && targetHasIntent) {
      return { ok: false, reason: "ambiguous_zero_target" };
    }
    return {
      ok: true,
      merged: {
        ...targetClass,
        target: 0,
        holdings: [...targetHoldings, ...sourceHoldings],
      },
    };
  }

  const weighted = [
    ...targetHoldings.map((holding, index) => ({
      ...holding,
      target: (targetTarget * targetHoldingTargets[index]) / mergedTarget,
    })),
    ...sourceHoldings.map((holding, index) => ({
      ...holding,
      target: (sourceTarget * sourceHoldingTargets[index]) / mergedTarget,
    })),
  ];
  if (weighted.length > 0) {
    const assigned = weighted.slice(0, -1).reduce((sum, holding) => sum + holding.target, 0);
    weighted[weighted.length - 1].target = 100 - assigned;
  }
  if (weighted.length > 0 && !validatePercentageTargets(weighted).valid) {
    return { ok: false, reason: "invalid_target_graph" };
  }
  return {
    ok: true,
    merged: { ...targetClass, target: mergedTarget, holdings: weighted },
  };
}

function convertConservingLevel(rows, sourceMode, targetMode, sourceTotal, targetTotal) {
  const validation =
    sourceMode === "cash"
      ? validateCashTargets(rows, sourceTotal)
      : validatePercentageTargets(rows);
  if (!validation.valid) return { ok: false, reason: validation.reason };
  if (targetMode === "pct" && !(sourceTotal > 0)) {
    return { ok: false, reason: "zero_parent_target" };
  }

  let assigned = 0;
  const converted = rows.map((row, index) => {
    const target =
      index === rows.length - 1
        ? targetTotal - assigned
        : sourceMode === "cash"
          ? (row.target / sourceTotal) * targetTotal
          : (row.target / 100) * targetTotal;
    assigned += target;
    return { ...row, target };
  });
  const convertedValidation =
    targetMode === "cash"
      ? validateCashTargets(converted, targetTotal)
      : validatePercentageTargets(converted);
  return convertedValidation.valid
    ? { ok: true, rows: converted }
    : { ok: false, reason: convertedValidation.reason };
}

export function convertTargetModeTargets(classes, sourceMode, targetMode, totalValue) {
  if (!Array.isArray(classes) || classes.length === 0) {
    return { ok: false, reason: "no_targets" };
  }
  if (!Number.isFinite(totalValue) || totalValue <= 0) {
    return { ok: false, reason: "invalid_expected_total" };
  }
  if (!["pct", "cash"].includes(sourceMode) || !["pct", "cash"].includes(targetMode)) {
    return { ok: false, reason: "invalid_mode" };
  }
  if (sourceMode === targetMode) return { ok: true, classes };

  const classTargetTotal = sourceMode === "cash" ? totalValue : 100;
  const convertedClassTotal = targetMode === "cash" ? totalValue : 100;
  const convertedClasses = convertConservingLevel(
    classes,
    sourceMode,
    targetMode,
    classTargetTotal,
    convertedClassTotal
  );
  if (!convertedClasses.ok) return convertedClasses;

  const result = [];
  for (let index = 0; index < classes.length; index += 1) {
    const sourceClass = classes[index];
    const convertedClass = convertedClasses.rows[index];
    const holdings = sourceClass.holdings || [];
    if (holdings.length === 0) {
      result.push({ ...convertedClass, holdings: [] });
      continue;
    }
    const sourceParentTarget = sourceMode === "cash" ? sourceClass.target : 100;
    const convertedParentTarget = targetMode === "cash" ? convertedClass.target : 100;
    const convertedHoldings = convertConservingLevel(
      holdings,
      sourceMode,
      targetMode,
      sourceParentTarget,
      convertedParentTarget
    );
    if (!convertedHoldings.ok) return convertedHoldings;
    result.push({ ...convertedClass, holdings: convertedHoldings.rows });
  }
  return { ok: true, classes: result };
}

function requirePercentageTargets(rows) {
  const validation = validatePercentageTargets(rows);
  if (!validation.valid) throw new RangeError(`invalid percentage targets: ${validation.reason}`);
}

function requirePercentageExecution(rows, denominator) {
  const validation = validatePercentageExecution(rows, denominator);
  if (!validation.valid) {
    throw new RangeError(`invalid percentage execution: ${validation.reason}`);
  }
}

function checkedAction(value) {
  if (!Number.isFinite(value)) throw new RangeError("financial arithmetic overflow");
  return value;
}

function requireFiniteValues(rows) {
  if ((rows || []).some((row) => !Number.isFinite(row?.value))) {
    throw new RangeError("non-finite portfolio value");
  }
}

export function investOnly(classes, cash) {
  const totalCurrent = classes.reduce((s, c) => s + (c.value || 0), 0);
  const totalAfter = totalCurrent + cash;
  requirePercentageExecution(classes, totalAfter);
  if (cash <= 0) return classes.map((c) => ({ id: c.id, amount: 0 }));

  const gaps = classes.map((c) => {
    const ideal = (c.target / 100) * totalAfter;
    const difference = finiteSubtract(ideal, c.value || 0);
    const gap = checkedAction(difference === null ? NaN : Math.max(0, difference));
    return { id: c.id, gap };
  });

  const totalGap = checkedAction(finiteSum(gaps.map((g) => g.gap)));

  if (totalGap === 0) {
    return classes.map((c) => ({
      id: c.id,
      amount: (c.target / 100) * cash,
    }));
  }

  if (totalGap <= cash) {
    const excess = checkedAction(finiteSubtract(cash, totalGap));
    return gaps.map((g) => ({
      id: g.id,
      amount: checkedAction(finiteAdd(g.gap, totalGap > 0 ? (g.gap / totalGap) * excess : 0)),
    }));
  }

  const scale = cash / totalGap;
  return gaps.map((g) => ({
    id: g.id,
    amount: checkedAction(finiteMultiply(g.gap, scale)),
  }));
}

export function fullRebalance(classes, cash) {
  const total = classes.reduce((s, c) => s + (c.value || 0), 0) + (cash ?? 0);
  requirePercentageExecution(classes, total);

  return classes.map((c) => {
    const ideal = (c.target / 100) * total;
    return { id: c.id, amount: checkedAction(finiteSubtract(ideal, c.value || 0)) };
  });
}

export function computeImbalance(classes, denominator) {
  const total =
    denominator === undefined ? classes.reduce((s, c) => s + (c.value || 0), 0) : denominator;
  if (!validatePercentageExecution(classes, total).valid) return null;

  const absDeviation = classes.reduce((s, c) => {
    const actual = ((c.value || 0) / total) * 100;
    return s + Math.abs(actual - c.target);
  }, 0);

  return absDeviation / 2;
}

export function holdingDrift(holdings) {
  const total = holdings.reduce((s, h) => s + (h.value || 0), 0);
  if (!validatePercentageExecution(holdings, total).valid) {
    return holdings.map(() => ({ actual: null, drift: null }));
  }
  return holdings.map((h) => {
    const actual = ((h.value || 0) / total) * 100;
    return { actual, drift: actual - (h.target || 0) };
  });
}

export function holdingRebalance(holdings, classAction, executionMode = "invest") {
  requirePercentageTargets(holdings);
  if (!["invest", "full"].includes(executionMode)) {
    throw new RangeError("invalid holding rebalance execution mode");
  }
  const totalTarget = holdings.reduce((s, h) => s + (h.target || 0), 0);
  if (totalTarget === 0) {
    const n = holdings.length || 1;
    return holdings.map((h) => ({ id: h.id, amount: classAction / n }));
  }

  const totalValue = holdings.reduce((s, h) => s + (h.value || 0), 0);
  const totalAfter = totalValue + classAction;

  if (executionMode === "full" && totalAfter === 0) {
    if (holdings.some((row) => typeof row?.value !== "number" || !Number.isFinite(row.value))) {
      throw new RangeError("invalid percentage execution: non_finite_value");
    }
  } else {
    requirePercentageExecution(holdings, totalAfter);
  }

  if (executionMode === "invest") {
    const gaps = holdings.map((h) => {
      const ideal = ((h.target || 0) / totalTarget) * totalAfter;
      const difference = finiteSubtract(ideal, h.value || 0);
      return {
        id: h.id,
        gap: checkedAction(difference === null ? NaN : Math.max(0, difference)),
      };
    });
    const totalGap = checkedAction(finiteSum(gaps.map((g) => g.gap)));
    if (totalGap === 0) {
      return holdings.map((h) => ({
        id: h.id,
        amount: ((h.target || 0) / totalTarget) * classAction,
      }));
    }
    const scale = classAction / totalGap;
    return gaps.map((g) => ({
      id: g.id,
      amount: checkedAction(finiteMultiply(g.gap, Math.min(scale, 1))),
    }));
  }

  return holdings.map((h) => {
    const ideal = ((h.target || 0) / totalTarget) * totalAfter;
    return { id: h.id, amount: checkedAction(finiteSubtract(ideal, h.value || 0)) };
  });
}

export function investOnlyCash(classes, cash) {
  const validation = validateCashTargets(classes);
  if (!validation.valid) throw new RangeError(`invalid cash targets: ${validation.reason}`);
  requireFiniteValues(classes);
  if (!Number.isFinite(cash)) throw new RangeError("non-finite cash amount");
  if (cash <= 0) return classes.map((c) => ({ id: c.id, amount: 0 }));

  const gaps = classes.map((c) => {
    const difference = finiteSubtract(c.target || 0, c.value || 0);
    return { id: c.id, gap: checkedAction(difference === null ? NaN : Math.max(0, difference)) };
  });

  const totalGap = checkedAction(finiteSum(gaps.map((g) => g.gap)));

  if (totalGap === 0) {
    return classes.map((c) => ({ id: c.id, amount: 0 }));
  }

  if (totalGap <= cash) {
    return gaps.map((g) => ({ id: g.id, amount: g.gap }));
  }

  const scale = cash / totalGap;
  return gaps.map((g) => ({ id: g.id, amount: checkedAction(finiteMultiply(g.gap, scale)) }));
}

export function fullRebalanceCash(classes, expectedTotal = null) {
  const validation = validateCashTargets(classes, expectedTotal);
  if (!validation.valid) throw new RangeError(`invalid cash targets: ${validation.reason}`);
  requireFiniteValues(classes);
  return classes.map((c) => ({
    id: c.id,
    amount: checkedAction(finiteSubtract(c.target || 0, c.value || 0)),
  }));
}

export function computeImbalanceCash(classes) {
  if (!validateCashTargets(classes).valid) return null;
  if (!classes.every((c) => Number.isFinite(c.value))) return null;
  const total = classes.reduce((s, c) => s + (c.value || 0), 0);
  if (!Number.isFinite(total) || total <= 0) return null;

  let absDeviation = 0;
  for (const row of classes) {
    const difference = finiteSubtract(row.value || 0, row.target || 0);
    absDeviation = finiteAdd(absDeviation, difference === null ? NaN : Math.abs(difference));
    if (absDeviation === null) return null;
  }

  return finiteMultiply(finiteDivide(absDeviation, total), 50);
}

export function holdingDriftCash(holdings) {
  if (!validateCashTargets(holdings).valid) {
    return holdings.map(() => ({ actual: null, drift: null }));
  }
  return holdings.map((h) => {
    const actual = Number.isFinite(h.value) ? h.value : null;
    return {
      actual,
      drift: actual === null ? null : finiteSubtract(actual, h.target || 0),
    };
  });
}

export function holdingRebalanceCash(
  holdings,
  classAction,
  expectedTarget = null,
  executionMode = "invest"
) {
  const validation = validateCashTargets(holdings, expectedTarget);
  if (!validation.valid) throw new RangeError(`invalid cash targets: ${validation.reason}`);
  requireFiniteValues(holdings);
  if (!Number.isFinite(classAction)) throw new RangeError("non-finite class action");
  if (!["invest", "full"].includes(executionMode)) {
    throw new RangeError("invalid holding rebalance execution mode");
  }
  if (executionMode === "invest") {
    const gaps = holdings.map((h) => {
      const difference = finiteSubtract(h.target || 0, h.value || 0);
      return {
        id: h.id,
        gap: checkedAction(difference === null ? NaN : Math.max(0, difference)),
      };
    });
    const totalGap = checkedAction(finiteSum(gaps.map((g) => g.gap)));
    if (totalGap === 0) {
      const n = holdings.length || 1;
      return holdings.map((h) => ({ id: h.id, amount: classAction / n }));
    }
    if (classAction >= totalGap) {
      return gaps.map((g) => ({ id: g.id, amount: g.gap }));
    }
    const scale = classAction / totalGap;
    return gaps.map((g) => ({
      id: g.id,
      amount: checkedAction(finiteMultiply(g.gap, scale)),
    }));
  }

  return holdings.map((h) => ({
    id: h.id,
    amount: checkedAction(finiteSubtract(h.target || 0, h.value || 0)),
  }));
}
