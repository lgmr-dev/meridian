import {
  finiteAdd,
  finiteDivide,
  finiteMultiply,
  finiteSubtract,
  finiteSum,
} from "../../utils/finiteMath";

const MS_PER_DAY = 86400000;
const DAYS_PER_YEAR = 365;
const MIN_ANNUALIZE_DAYS = 30;
const XIRR_MIN_RATE = -0.999;
const XIRR_MAX_RATE = 10;
const XIRR_MIN_MAGNITUDE = 2 ** -900;
const XIRR_MAX_MAGNITUDE = 2 ** 900;
const XIRR_RATE_TOLERANCE = 1e-10;

function daysBetween(a, b) {
  return dayOrdinal(b) - dayOrdinal(a);
}

function dayOrdinal(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return NaN;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / MS_PER_DAY;
}

function dateFromDayOrdinal(ord) {
  return new Date(ord * MS_PER_DAY);
}

/** Modified Dietz return (CFA Institute, GIPS 2020 §IV.A.1). */
function modifiedDietzResult({ openValue, closeValue, openDate, closeDate, cashflows }) {
  const T = daysBetween(openDate, closeDate);
  if (!(T > 0) || !Number.isFinite(openValue) || !Number.isFinite(closeValue)) {
    return { value: null, reason: "undefined_return" };
  }
  if (!(openValue > 0)) return { value: null, reason: "undefined_return" };

  let totalFlow = 0;
  let weightedFlow = 0;
  for (const cf of cashflows || []) {
    const t = daysBetween(openDate, cf.date);
    if (!(t >= 0 && t <= T)) continue;
    if (!Number.isFinite(cf.amount)) return { value: null, reason: "undefined_return" };
    const w = (T - t) / T;
    const weightedAmount = finiteMultiply(w, cf.amount);
    const nextTotalFlow = finiteAdd(totalFlow, cf.amount);
    const nextWeightedFlow = finiteAdd(weightedFlow, weightedAmount);
    if (weightedAmount === null || nextTotalFlow === null || nextWeightedFlow === null) {
      return { value: null, reason: "numeric_overflow" };
    }
    totalFlow = nextTotalFlow;
    weightedFlow = nextWeightedFlow;
  }

  const denom = finiteAdd(openValue, weightedFlow);
  if (denom === null) return { value: null, reason: "numeric_overflow" };
  if (!(denom > 0)) return { value: null, reason: "undefined_return" };
  const change = finiteSubtract(closeValue, openValue);
  const numerator = finiteSubtract(change, totalFlow);
  const value = finiteDivide(numerator, denom);
  return change === null || numerator === null || value === null
    ? { value: null, reason: "numeric_overflow" }
    : { value, reason: null };
}

export function modifiedDietzReturn(args) {
  return modifiedDietzResult(args).value;
}

export function chainLinkTwr(subPeriods) {
  if (!subPeriods || subPeriods.length === 0) {
    return { twrCum: null, twrAnn: null };
  }
  let product = 1;
  let totalDays = 0;
  for (const p of subPeriods) {
    if (p.r === null || p.r === undefined || !Number.isFinite(p.r)) {
      return { twrCum: null, twrAnn: null, reason: "sub_period_undefined" };
    }
    const nextProduct = finiteMultiply(product, 1 + p.r);
    const nextTotalDays = finiteAdd(totalDays, p.days);
    if (nextProduct === null || nextTotalDays === null) {
      return { twrCum: null, twrAnn: null, reason: "numeric_overflow" };
    }
    if (!(nextProduct > 0)) {
      return { twrCum: null, twrAnn: null, reason: "wipeout_or_negative_base" };
    }
    product = nextProduct;
    totalDays = nextTotalDays;
  }
  const twrCum = finiteSubtract(product, 1);
  if (twrCum === null) {
    return { twrCum: null, twrAnn: null, reason: "numeric_overflow" };
  }
  if (!(product > 0)) {
    return { twrCum: null, twrAnn: null, reason: "wipeout_or_negative_base" };
  }
  let twrAnn = null;
  if (totalDays >= MIN_ANNUALIZE_DAYS) {
    const years = totalDays / DAYS_PER_YEAR;
    twrAnn = Math.pow(1 + twrCum, 1 / years) - 1;
    if (!Number.isFinite(twrAnn)) {
      return { twrCum: null, twrAnn: null, reason: "numeric_overflow" };
    }
  }
  return { twrCum, twrAnn };
}

function exactScaledDouble(value) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const high = view.getUint32(0);
  const exponent = (high >>> 20) & 0x7ff;
  let mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(view.getUint32(4));
  if (exponent > 0) mantissa |= 1n << 52n;
  const scaled = mantissa << BigInt(Math.max(exponent - 1, 0));
  return high >>> 31 ? -scaled : scaled;
}

function exactSignChanges(values) {
  let changes = 0;
  let previous = 0n;
  for (const value of values) {
    if (value === 0n) continue;
    if (previous !== 0n && value > 0n !== previous > 0n) changes += 1;
    previous = value;
  }
  return changes;
}

/** Norström, "A Sufficient Condition for a Unique Nonnegative Internal Rate of Return", JFQA 7(3), 1972. */
function xirrRootCertificate(amounts) {
  const exact = amounts.map(exactScaledDouble);
  const forward = [];
  let forwardTotal = 0n;
  for (const amount of exact) {
    forwardTotal += amount;
    forward.push(forwardTotal);
  }
  const backward = [];
  let backwardTotal = 0n;
  for (let index = exact.length - 1; index >= 0; index--) {
    backwardTotal += exact[index];
    backward.push(backwardTotal);
  }
  const zeroTotal = forwardTotal === 0n;
  return {
    bound: exactSignChanges(forward) + exactSignChanges(backward) + (zeroTotal ? 1 : 0),
    zeroTotal,
  };
}

/** Sign bisection of NPV with Neumaier compensated summation. */
function bisectSingleRoot(amounts, days) {
  const noRoot = { rate: null, converged: false, reason: "no_root" };
  const imprecise = { rate: null, converged: false, reason: "imprecise_xirr" };
  if (
    amounts.some(
      (amount) =>
        !(Math.abs(amount) >= XIRR_MIN_MAGNITUDE && Math.abs(amount) <= XIRR_MAX_MAGNITUDE)
    )
  ) {
    return { rate: null, converged: false, reason: "unsupported_magnitude" };
  }
  const lastDay = days[days.length - 1];
  const signAt = (r) => {
    const base = 1 + r;
    const shift = base < 1 ? lastDay : 0;
    const logBase = Math.abs(Math.log(base));
    let sum = 0;
    let compensation = 0;
    let magnitude = 0;
    let termError = 0;
    for (let i = 0; i < amounts.length; i++) {
      const exponent = (shift - days[i]) / DAYS_PER_YEAR;
      const halfPower = Math.pow(base, exponent / 2);
      const term = amounts[i] * halfPower * halfPower;
      const next = sum + term;
      compensation += Math.abs(sum) >= Math.abs(term) ? sum - next + term : term - next + sum;
      sum = next;
      magnitude += Math.abs(term);
      termError += (4 + Math.abs(exponent) * (1 + logBase)) * Math.abs(term);
    }
    const value = sum + compensation;
    const errorBound =
      Number.EPSILON * (Math.abs(value) + termError) +
      4 * amounts.length * Number.EPSILON * Number.EPSILON * magnitude;
    if (!Number.isFinite(value) || !Number.isFinite(errorBound)) return null;
    if (Math.abs(value) <= errorBound) return 0;
    return value > 0 ? 1 : -1;
  };
  const tolerance = (r) => XIRR_RATE_TOLERANCE * Math.max(1, Math.abs(r));
  const converged = (rate, iterations) => ({
    rate,
    converged: true,
    iterations,
    method: "bisection",
  });
  const endpointSign = (r) => {
    const sign = signAt(r);
    if (sign !== 0) return sign;
    const below = signAt(r - tolerance(r));
    const above = signAt(r + tolerance(r));
    if (below === null || above === null) return null;
    if (below === 0 || above === 0) return "imprecise";
    return below === above ? below : "root";
  };
  let lo = XIRR_MIN_RATE;
  let hi = XIRR_MAX_RATE;
  const loSign = endpointSign(lo);
  const hiSign = endpointSign(hi);
  if (loSign === null || hiSign === null) return noRoot;
  if (loSign === "imprecise" || hiSign === "imprecise") return imprecise;
  if (loSign === "root") return converged(lo, 0);
  if (hiSign === "root") return converged(hi, 0);
  if (loSign === hiSign) {
    const outsideLo = signAt(lo - tolerance(lo));
    const outsideHi = signAt(hi + tolerance(hi));
    if (outsideLo === null || outsideHi === null) return noRoot;
    if (outsideLo === 0 || outsideHi === 0) return imprecise;
    if (outsideLo !== loSign) return converged(lo, 0);
    if (outsideHi !== hiSign) return converged(hi, 0);
    return noRoot;
  }
  let iterations = 0;
  while (hi - lo > Number.EPSILON * Math.max(1, Math.abs(lo), Math.abs(hi))) {
    const mid = 0.5 * (lo + hi);
    if (mid <= lo || mid >= hi) break;
    iterations += 1;
    const midSign = signAt(mid);
    if (midSign === null) return noRoot;
    if (midSign !== 0) {
      if (midSign === loSign) lo = mid;
      else hi = mid;
      continue;
    }
    const left = Math.max(lo, mid - tolerance(mid));
    const right = Math.min(hi, mid + tolerance(mid));
    const leftSign = left === lo ? loSign : signAt(left);
    const rightSign = right === hi ? hiSign : signAt(right);
    if (leftSign === null || rightSign === null) return noRoot;
    if (leftSign === 0 || rightSign === 0) return imprecise;
    if (leftSign !== rightSign) return converged(mid, iterations);
    if (leftSign === loSign) lo = right;
    else hi = left;
  }
  return converged(0.5 * (lo + hi), iterations);
}

/** XIRR with the Excel 365-day convention. Descartes' rule of signs bounds the number of roots. */
export function xirr(flows) {
  if (!flows || flows.length < 2) {
    return { rate: null, converged: false, reason: "insufficient_flows" };
  }

  const groupedByDay = new Map();
  for (const flow of flows) {
    const ord = dayOrdinal(flow?.date);
    if (!Number.isFinite(ord) || !Number.isFinite(flow?.amount)) {
      return { rate: null, converged: false, reason: "invalid_flows" };
    }
    const dayAmounts = groupedByDay.get(ord) || [];
    dayAmounts.push(flow.amount);
    groupedByDay.set(ord, dayAmounts);
  }
  const groupedFlows = [...groupedByDay.entries()]
    .map(([ord, dayAmounts]) => {
      const ordered = [...dayAmounts].sort(
        (left, right) => Math.abs(left) - Math.abs(right) || left - right
      );
      let total = 0;
      let correction = 0;
      for (const amount of ordered) {
        const next = total + amount;
        correction +=
          Math.abs(total) >= Math.abs(amount) ? total - next + amount : amount - next + total;
        total = next;
      }
      return [ord, total + correction];
    })
    .sort(([left], [right]) => left - right);
  if (groupedFlows.length < 2) {
    return { rate: null, converged: false, reason: "zero_duration" };
  }
  const canonicalFlows = groupedFlows.filter(([, amount]) => amount !== 0);
  if (canonicalFlows.length < 2) {
    return { rate: null, converged: false, reason: "insufficient_flows" };
  }

  const positives = canonicalFlows.filter(([, amount]) => amount > 0).length;
  const negatives = canonicalFlows.filter(([, amount]) => amount < 0).length;
  if (positives === 0 || negatives === 0) {
    return { rate: null, converged: false, reason: "no_sign_change" };
  }

  const t0Ordinal = canonicalFlows[0][0];
  const dayOffsets = canonicalFlows.map(([ord]) => ord - t0Ordinal);
  const amounts = canonicalFlows.map(([, amount]) => amount);
  let signChanges = 0;
  let prevSign = 0;
  for (const amount of amounts) {
    const sign = amount > 0 ? 1 : amount < 0 ? -1 : 0;
    if (sign === 0) continue;
    if (prevSign && sign !== prevSign) signChanges += 1;
    prevSign = sign;
  }
  const certificate = signChanges >= 2 ? xirrRootCertificate(amounts) : null;
  if (certificate && certificate.bound > 1) {
    return { rate: null, converged: false, reason: "ambiguous_xirr" };
  }
  if (certificate && certificate.bound === 0) {
    return { rate: null, converged: false, reason: "no_root" };
  }
  if (certificate?.zeroTotal) {
    return { rate: 0, converged: true, iterations: 0, method: "exact" };
  }
  return bisectSingleRoot(amounts, dayOffsets);
}

export function computeReturnsTimeline({ snapshots, cashflows }) {
  const unavailable = (reason) => ({
    perPeriod: [],
    twrCum: null,
    twrAnn: null,
    xirr: null,
    simpleAllTimeReturn: null,
    totalDeposits: 0,
    totalWithdrawals: 0,
    netContributions: 0,
    reason,
  });
  if (!snapshots || snapshots.length < 2) {
    return unavailable("insufficient_snapshots");
  }

  const normalizedSnapshots = [];
  const snapshotDays = new Set();
  for (const snap of snapshots || []) {
    const ord = dayOrdinal(snap.date);
    if (!Number.isFinite(ord)) continue;
    if (!Number.isFinite(snap.totalEquity)) return unavailable("invalid_snapshot_total");
    if (snapshotDays.has(ord)) {
      return unavailable("duplicate_snapshot_date");
    }
    snapshotDays.add(ord);
    const normalized = { ...snap, date: dateFromDayOrdinal(ord), dayOrdinal: ord };
    normalizedSnapshots.push(normalized);
  }
  if (normalizedSnapshots.length < 2) {
    return unavailable("same_date_snapshots");
  }

  const normalizedCashflows = [];
  for (const cashflow of cashflows || []) {
    const ord = dayOrdinal(cashflow?.date);
    if (!Number.isFinite(ord) || !Number.isFinite(cashflow?.amount)) {
      return unavailable("invalid_cashflows");
    }
    normalizedCashflows.push({
      ...cashflow,
      date: dateFromDayOrdinal(ord),
      dayOrdinal: ord,
    });
  }
  normalizedCashflows.sort((a, b) => a.dayOrdinal - b.dayOrdinal);

  const perPeriod = [];
  for (let i = 1; i < normalizedSnapshots.length; i++) {
    const open = normalizedSnapshots[i - 1];
    const close = normalizedSnapshots[i];
    const inPeriod = normalizedCashflows.filter(
      (cf) => cf.dayOrdinal > open.dayOrdinal && cf.dayOrdinal <= close.dayOrdinal
    );
    const dietz = modifiedDietzResult({
      openValue: open.totalEquity,
      closeValue: close.totalEquity,
      openDate: open.date,
      closeDate: close.date,
      cashflows: inPeriod,
    });
    if (dietz.reason === "numeric_overflow") return unavailable("numeric_overflow");
    const r = dietz.value;
    const days = daysBetween(open.date, close.date);
    const flowSum = finiteSum(inPeriod.map((cf) => cf.amount));
    const simpleChange = finiteSubtract(close.totalEquity, open.totalEquity);
    const simpleReturn = open.totalEquity > 0 ? finiteDivide(simpleChange, open.totalEquity) : null;
    if (
      flowSum === null ||
      simpleChange === null ||
      (open.totalEquity > 0 && simpleReturn === null)
    ) {
      return unavailable("numeric_overflow");
    }
    perPeriod.push({
      openDate: open.date,
      closeDate: close.date,
      openValue: open.totalEquity,
      closeValue: close.totalEquity,
      netFlow: flowSum,
      days,
      r,
      simpleReturn,
    });
  }

  const twrResult = chainLinkTwr(perPeriod.map((p) => ({ r: p.r, days: p.days })));
  const { twrCum, twrAnn } = twrResult;

  const t0 = normalizedSnapshots[0].date;
  const tN = normalizedSnapshots[normalizedSnapshots.length - 1].date;
  const t0Ord = normalizedSnapshots[0].dayOrdinal;
  const tNOrd = normalizedSnapshots[normalizedSnapshots.length - 1].dayOrdinal;
  const V0 = normalizedSnapshots[0].totalEquity;
  const VN = normalizedSnapshots[normalizedSnapshots.length - 1].totalEquity;
  const xirrFlows = [
    { date: t0, amount: -V0 },
    ...normalizedCashflows
      .filter((cf) => cf.dayOrdinal > t0Ord && cf.dayOrdinal <= tNOrd)
      .map((cf) => ({ date: cf.date, amount: -cf.amount })),
    { date: tN, amount: VN },
  ];
  const xirrResult =
    V0 > 0 && VN > 0
      ? xirr(xirrFlows)
      : { rate: null, converged: false, reason: "non_positive_capital_base" };

  const allTimeChange = finiteSubtract(VN, V0);
  const simpleAllTimeReturn = V0 > 0 ? finiteDivide(allTimeChange, V0) : null;
  if (allTimeChange === null || (V0 > 0 && simpleAllTimeReturn === null)) {
    return unavailable("numeric_overflow");
  }

  let totalDeposits = 0;
  let totalWithdrawals = 0;
  for (const cf of normalizedCashflows) {
    if (!(cf.dayOrdinal > t0Ord && cf.dayOrdinal <= tNOrd)) continue;
    if (cf.amount > 0) {
      totalDeposits = finiteAdd(totalDeposits, cf.amount);
    } else {
      totalWithdrawals = finiteAdd(totalWithdrawals, -cf.amount);
    }
    if (totalDeposits === null || totalWithdrawals === null) {
      return unavailable("numeric_overflow");
    }
  }

  const netContributions = finiteSubtract(totalDeposits, totalWithdrawals);
  if (netContributions === null) return unavailable("numeric_overflow");

  return {
    perPeriod,
    twrCum,
    twrAnn,
    xirr: xirrResult,
    simpleAllTimeReturn,
    totalDeposits,
    totalWithdrawals,
    netContributions,
    ...(twrResult.reason ? { reason: twrResult.reason } : {}),
  };
}
