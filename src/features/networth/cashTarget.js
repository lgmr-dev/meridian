import { finiteAdd, finiteMultiply, finiteSubtract, finiteSum } from "../../utils/finiteMath";
import {
  fullRebalanceCash,
  investOnly,
  investOnlyCash,
  validateCashTargets,
  validatePercentageTargets,
} from "./rebalance";

export function validCashTarget(value) {
  return (
    value == null ||
    (typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 2 &&
      typeof value.amount === "number" &&
      Number.isFinite(value.amount) &&
      value.amount >= 0 &&
      typeof value.currency === "string" &&
      /^[A-Z]{3}$/.test(value.currency))
  );
}

export function cashTargetRebalance({ classes, cash, total, reserve, targetMode, mode }) {
  const fail = (reason) => ({ ok: false, reason });
  if (
    ![cash, total, reserve].every(Number.isFinite) ||
    reserve < 0 ||
    classes.some((c) => !Number.isFinite(c.value))
  )
    return fail("valuation");
  if (!["cash", "pct"].includes(targetMode) || !["invest", "full"].includes(mode))
    return fail("targets");
  if (
    classes.length &&
    !(targetMode === "cash"
      ? validateCashTargets(classes).valid
      : validatePercentageTargets(classes).valid)
  )
    return fail("targets");
  const cashDelta = finiteSubtract(reserve, cash);
  const investmentPool = finiteSubtract(total, reserve);
  if (cashDelta === null || investmentPool === null) return fail("arithmetic");
  if (classes.length && targetMode === "pct" && investmentPool <= 0) return fail("allocation");
  const investmentTarget =
    classes.length === 0
      ? 0
      : targetMode === "cash"
        ? finiteSum(classes.map((c) => c.target))
        : Math.max(0, investmentPool);
  const totalTarget = finiteAdd(investmentTarget, reserve);
  const netTransfer = finiteSubtract(totalTarget, total);
  if (totalTarget === null || netTransfer === null) return fail("arithmetic");
  let classActions;
  try {
    if (classes.length === 0) classActions = [];
    else if (mode === "invest")
      classActions =
        targetMode === "cash"
          ? investOnlyCash(classes, Math.max(0, -cashDelta))
          : investOnly(classes, Math.max(0, -cashDelta));
    else if (targetMode === "cash") classActions = fullRebalanceCash(classes);
    else
      classActions = classes.map((c) => ({
        id: c.id,
        amount: finiteSubtract(finiteMultiply(c.target / 100, investmentTarget), c.value),
      }));
  } catch (error) {
    if (error instanceof RangeError) return fail("arithmetic");
    throw error;
  }
  if (classActions.some((action) => !Number.isFinite(action.amount))) return fail("arithmetic");
  return { ok: true, classActions, cashDelta, totalTarget, netTransfer };
}
