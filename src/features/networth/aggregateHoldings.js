import {
  finiteAdd,
  finiteDivide,
  finiteMultiply,
  finiteSubtract,
  roundFiniteToCents,
} from "../../utils/finiteMath";

function normalizeCurrencyCode(code) {
  return typeof code === "string" ? code.trim().toUpperCase() : code;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function findDirectBalanceSource(acct, currencies) {
  const preferred = normalizeCurrencyCode(acct.baseCurrency);
  const manualBalances =
    acct.manualBalances &&
    typeof acct.manualBalances === "object" &&
    !Array.isArray(acct.manualBalances)
      ? acct.manualBalances
      : null;
  const candidates = [
    ...new Set(
      [
        preferred,
        ...currencies,
        ...Object.keys(manualBalances || {}),
        "EUR",
        "BRL",
        "USD",
        "GBP",
      ].filter(Boolean)
    ),
  ];
  if (manualBalances) {
    if (preferred) {
      const preferredValue = finiteOrNull(manualBalances[preferred]);
      if (preferredValue !== null) return { cur: preferred, value: preferredValue };
    }
    for (const cur of Object.keys(manualBalances).sort()) {
      const value = finiteOrNull(manualBalances[cur]);
      if (value !== null) return { cur, value };
    }
    return null;
  }
  if (preferred) {
    const preferredValue = finiteOrNull(acct[preferred]);
    if (preferredValue !== null && preferredValue !== 0) {
      return { cur: preferred, value: preferredValue };
    }
  }
  for (const cur of candidates) {
    const value = finiteOrNull(acct[cur]);
    if (value !== null && value !== 0) return { cur, value };
  }
  for (const cur of candidates) {
    const value = finiteOrNull(acct[cur]);
    if (value !== null) return { cur, value };
  }
  return null;
}

export function holdingHasKnownCostBasis(holding) {
  const costNative = finiteOrNull(holding?.costBasis);
  if (costNative === null) return false;
  return costNative !== 0 || holding?.costBasisKnown === true;
}

function rateValue(rate) {
  return typeof rate === "number" ? rate : rate?.rate;
}

const FX_PATH_RELATIVE_TOLERANCE = 1e-12;

function fxFactorsAgree(left, right) {
  const scale = Math.max(Math.abs(left), Math.abs(right), Number.MIN_VALUE);
  return Math.abs(left - right) <= FX_PATH_RELATIVE_TOLERANCE * scale;
}

export function isUnprovenFxReason(reason) {
  return reason === "missing_fx" || reason === "ambiguous_fx";
}

function canonicalObservedDayOnOrBefore(observedDay, requestedDay) {
  if (
    typeof observedDay !== "string" ||
    typeof requestedDay !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(observedDay) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(requestedDay)
  ) {
    return false;
  }
  const observed = new Date(`${observedDay}T00:00:00Z`);
  const requested = new Date(`${requestedDay}T00:00:00Z`);
  return (
    Number.isFinite(observed.getTime()) &&
    Number.isFinite(requested.getTime()) &&
    observed.toISOString().slice(0, 10) === observedDay &&
    requested.toISOString().slice(0, 10) === requestedDay &&
    observed <= requested
  );
}

export function assetClassKey(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function isSpecifiedHolding(holding) {
  return (
    String(holding?.ticker || "").trim() !== "" ||
    Number(holding?.qty || 0) !== 0 ||
    Number(holding?.costBasis || 0) !== 0 ||
    Number(holding?.currentValue || 0) !== 0
  );
}

export function hasNonZeroAccountCash(account) {
  const cash = finiteOrNull(account?.cash);
  return cash !== null && cash !== 0;
}

export function hasAccountCashSource(account) {
  const cash = finiteOrNull(account?.cash);
  if (cash === null) return account?.cashKnown === true;
  return cash !== 0 || account?.cashKnown === true;
}

export function accountSourceMode(account) {
  if (account?.mode === "manual" || account?.mode === "structured") return account.mode;
  const hasStructuredSource =
    hasAccountCashSource(account) ||
    (account?.assetClasses || []).some((assetClass) =>
      (assetClass.holdings || []).some(isSpecifiedHolding)
    );
  return hasStructuredSource ? "structured" : "manual";
}

export function convertAmount(amount, from, to, fxRates = {}, { includeQuotePairs = false } = {}) {
  const provenance = (pairs) => (includeQuotePairs ? { quotePairs: [...pairs].sort() } : {});
  const value = finiteOrNull(amount);
  if (value === null) return { ok: false, value: null, reason: "invalid_amount" };

  const fromCur = normalizeCurrencyCode(from);
  const toCur = normalizeCurrencyCode(to);
  if (!fromCur || !toCur) return { ok: false, value: null, reason: "invalid_currency" };
  if (fromCur === toCur) return { ok: true, value, ...provenance([]) };

  const direct = rateValue(fxRates?.[`${fromCur}/${toCur}`]);
  if (Number.isFinite(direct) && direct > 0) {
    const converted = finiteMultiply(value, direct);
    return converted === null
      ? { ok: false, value: null, reason: "numeric_overflow" }
      : { ok: true, value: converted, ...provenance([`${fromCur}/${toCur}`]) };
  }

  const inverse = rateValue(fxRates?.[`${toCur}/${fromCur}`]);
  if (Number.isFinite(inverse) && inverse > 0) {
    const converted = finiteDivide(value, inverse);
    return converted === null
      ? { ok: false, value: null, reason: "numeric_overflow" }
      : { ok: true, value: converted, ...provenance([`${toCur}/${fromCur}`]) };
  }

  const graph = new Map();
  const addEdge = (source, target, rate, pair) => {
    if (!graph.has(source)) graph.set(source, []);
    graph.get(source).push([target, rate, pair]);
  };
  for (const [pair, entry] of Object.entries(fxRates || {})) {
    const [source, target] = String(pair).split("/").map(normalizeCurrencyCode);
    const rate = rateValue(entry);
    if (!source || !target || !Number.isFinite(rate) || rate <= 0) continue;
    addEdge(source, target, rate, pair);
    const reciprocal = finiteDivide(1, rate);
    if (reciprocal !== null && reciprocal > 0) addEdge(target, source, reciprocal, pair);
  }
  for (const edges of graph.values()) {
    edges.sort(
      ([leftCurrency, leftRate], [rightCurrency, rightRate]) =>
        leftCurrency.localeCompare(rightCurrency) || leftRate - rightRate
    );
  }

  let frontier = new Map([[fromCur, { factor: 1, ambiguous: false, pairs: [] }]]);
  const visitedDepth = new Map([[fromCur, 0]]);
  let depth = 0;
  let overflowSeen = false;
  while (frontier.size > 0) {
    const nextDepth = depth + 1;
    const nextFrontier = new Map();
    for (const [currency, state] of [...frontier.entries()].sort(([left], [right]) =>
      left.localeCompare(right)
    )) {
      for (const [next, edgeRate, pair] of graph.get(currency) || []) {
        const earlierDepth = visitedDepth.get(next);
        if (earlierDepth !== undefined && earlierDepth < nextDepth) continue;
        const nextFactor = finiteMultiply(state.factor, edgeRate);
        if (nextFactor === null) {
          overflowSeen = true;
          continue;
        }
        const existing = nextFrontier.get(next);
        const pairs = includeQuotePairs ? [...state.pairs, pair] : [];
        if (!existing) {
          nextFrontier.set(next, { factor: nextFactor, ambiguous: state.ambiguous, pairs });
        } else {
          nextFrontier.set(next, {
            factor: Math.min(existing.factor, nextFactor),
            ambiguous:
              existing.ambiguous || state.ambiguous || !fxFactorsAgree(existing.factor, nextFactor),
            pairs: includeQuotePairs ? [...new Set([...existing.pairs, ...pairs])] : [],
          });
        }
      }
    }

    const target = nextFrontier.get(toCur);
    if (target) {
      if (target.ambiguous) {
        return { ok: false, value: null, reason: "ambiguous_fx" };
      }
      const converted = finiteMultiply(value, target.factor);
      if (converted === null) {
        overflowSeen = true;
      } else {
        return { ok: true, value: converted, ...provenance(new Set(target.pairs)) };
      }
    }

    for (const currency of nextFrontier.keys()) {
      if (!visitedDepth.has(currency)) visitedDepth.set(currency, nextDepth);
    }
    frontier = nextFrontier;
    depth = nextDepth;
  }

  return {
    ok: false,
    value: null,
    reason: overflowSeen ? "numeric_overflow" : "missing_fx",
  };
}

export function trustedFxRatesForSnapshot(snapshot) {
  const requestedDate = snapshot?.date;
  const trusted = {};
  if (!requestedDate) return trusted;
  for (const [pair, entry] of Object.entries(snapshot?.fxRates || {})) {
    const rate = rateValue(entry);
    if (
      Number.isFinite(rate) &&
      rate > 0 &&
      typeof entry === "object" &&
      entry?.requestedDate === requestedDate &&
      canonicalObservedDayOnOrBefore(entry?.date, requestedDate)
    ) {
      trusted[pair] = entry;
    }
  }
  return trusted;
}

function assetClassNameForHolding(holding, options = {}) {
  return options.assetClassName ?? holding?.assetClassName ?? holding?.className ?? "";
}

export function holdingHasCostBasisGap(holding, assetClassName) {
  void assetClassName;
  const valueNative = finiteOrNull(holding?.currentValue);
  return valueNative !== null && isSpecifiedHolding(holding) && !holdingHasKnownCostBasis(holding);
}

export function holdingMetrics(holding, baseCurrency, fxRates = {}, options = {}) {
  const base = normalizeCurrencyCode(baseCurrency || "EUR");
  const hCurrency = normalizeCurrencyCode(holding?.currency || base);
  const valueNative = finiteOrNull(holding?.currentValue);
  const costNative = finiteOrNull(holding?.costBasis);
  const costBasisKnown = holdingHasKnownCostBasis(holding);
  const assetClassName = assetClassNameForHolding(holding, options);
  const costBasisDerived = false;
  const effectiveCostNative = costBasisKnown ? costNative : null;
  const value = convertAmount(valueNative, hCurrency, base, fxRates);

  if (effectiveCostNative === null) {
    return {
      value: value.ok ? value.value : null,
      costBasis: null,
      pl: null,
      fxMissing: isUnprovenFxReason(value.reason),
      valueUnavailable: !value.ok,
      hasValue: value.ok,
      costBasisDerived: false,
      missingCostBasis: holdingHasCostBasisGap(holding, assetClassName),
    };
  }

  const costBasis = convertAmount(effectiveCostNative, hCurrency, base, fxRates);
  const fxMissing = isUnprovenFxReason(value.reason) || isUnprovenFxReason(costBasis.reason);

  if (!value.ok || !costBasis.ok) {
    return {
      value: null,
      costBasis: null,
      pl: null,
      fxMissing,
      valueUnavailable: !value.ok,
      hasValue: false,
      costBasisDerived,
      missingCostBasis: false,
    };
  }

  const pl = finiteSubtract(value.value, costBasis.value);
  return {
    value: value.value,
    costBasis: costBasis.value,
    pl,
    fxMissing: false,
    valueUnavailable: false,
    hasValue: true,
    costBasisDerived,
    missingCostBasis: false,
  };
}

export function aggregateHoldings(holdings, baseCurrency, fxRates = {}, options = {}) {
  let sumValue = 0;
  let sumCost = 0;
  let anyMissingCost = false;
  let missingCostBasisCount = 0;
  let anyCostBasisDerived = false;
  let anyFxMissing = false;
  let anyValueUnavailable = false;
  let hasValue = false;
  let seen = false;

  for (const holding of holdings || []) {
    seen = true;
    const metrics = holdingMetrics(holding, baseCurrency, fxRates, options);
    if (metrics.costBasisDerived) anyCostBasisDerived = true;
    if (metrics.missingCostBasis) missingCostBasisCount += 1;
    if (metrics.fxMissing) {
      anyFxMissing = true;
    }
    if (metrics.valueUnavailable) anyValueUnavailable = true;
    if (metrics.value !== null) {
      const nextValue = finiteAdd(sumValue, metrics.value);
      if (nextValue === null) anyValueUnavailable = true;
      else sumValue = nextValue;
      hasValue = true;
    }
    if (metrics.costBasis === null) {
      anyMissingCost = true;
    } else {
      const nextCost = finiteAdd(sumCost, metrics.costBasis);
      if (nextCost === null) anyMissingCost = true;
      else sumCost = nextCost;
    }
  }

  const value = anyValueUnavailable ? null : sumValue;
  const costBasis = !seen || anyMissingCost ? null : sumCost;

  return {
    value,
    costBasis,
    pl: value === null || costBasis === null ? null : finiteSubtract(value, costBasis),
    fxMissing: anyFxMissing,
    valueUnavailable: anyValueUnavailable,
    hasValue,
    costBasisDerived: anyCostBasisDerived,
    missingCostBasisCount,
  };
}

export function combineAggregates(aggregates) {
  let sumValue = 0;
  let sumCost = 0;
  let anyMissingCost = false;
  let missingCostBasisCount = 0;
  let anyCostBasisDerived = false;
  let anyFxMissing = false;
  let anyValueUnavailable = false;
  let hasValue = false;

  for (const aggregate of aggregates || []) {
    if (!aggregate) continue;
    if (aggregate.fxMissing) anyFxMissing = true;
    if (aggregate.valueUnavailable) anyValueUnavailable = true;
    if (aggregate.costBasisDerived) anyCostBasisDerived = true;
    missingCostBasisCount += aggregate.missingCostBasisCount || 0;
    if (aggregate.value !== null && aggregate.value !== undefined) {
      const nextValue = finiteAdd(sumValue, aggregate.value);
      if (nextValue === null) anyValueUnavailable = true;
      else sumValue = nextValue;
      hasValue = aggregate.hasValue !== false || aggregate.value !== 0 || hasValue;
    }
    if (aggregate.hasValue && aggregate.costBasis === null) {
      anyMissingCost = true;
    } else if (aggregate.costBasis !== null && aggregate.costBasis !== undefined) {
      const nextCost = finiteAdd(sumCost, aggregate.costBasis);
      if (nextCost === null) anyMissingCost = true;
      else sumCost = nextCost;
    }
  }

  const value = anyValueUnavailable ? null : sumValue;
  const costBasis = !hasValue || anyMissingCost ? null : sumCost;

  return {
    value,
    costBasis,
    pl: value === null || costBasis === null ? null : finiteSubtract(value, costBasis),
    fxMissing: anyFxMissing,
    valueUnavailable: anyValueUnavailable,
    hasValue,
    costBasisDerived: anyCostBasisDerived,
    missingCostBasisCount,
  };
}

export function scaleAggregate(aggregate, weight = 1) {
  const w = Number.isFinite(Number(weight)) ? Number(weight) : 1;
  const value = aggregate?.value == null ? null : finiteMultiply(aggregate.value, w);
  const costBasis = aggregate?.costBasis == null ? null : finiteMultiply(aggregate.costBasis, w);
  const pl = aggregate?.pl == null ? null : finiteMultiply(aggregate.pl, w);
  return {
    value,
    costBasis,
    pl,
    fxMissing: !!aggregate?.fxMissing,
    valueUnavailable: !!aggregate?.valueUnavailable || (aggregate?.value != null && value === null),
    hasValue: !!aggregate?.hasValue,
    costBasisDerived: !!aggregate?.costBasisDerived,
    missingCostBasisCount: aggregate?.missingCostBasisCount || 0,
  };
}

export function cashAggregate(amount, currency, baseCurrency, fxRates = {}) {
  const converted = convertAmount(amount, currency, baseCurrency, fxRates);
  if (!converted.ok) {
    return {
      value: null,
      costBasis: null,
      pl: null,
      fxMissing: isUnprovenFxReason(converted.reason),
      valueUnavailable: true,
      hasValue: false,
      costBasisDerived: false,
      missingCostBasisCount: 0,
    };
  }
  return {
    value: converted.value,
    costBasis: converted.value,
    pl: 0,
    fxMissing: false,
    valueUnavailable: false,
    hasValue: true,
    costBasisDerived: false,
    missingCostBasisCount: 0,
  };
}

function applyAccountCostBasis(valueAggregate, account, acctBase, base, fxRates, options = {}) {
  const costNative = finiteOrNull(account?.costBasis);
  const hasValue = valueAggregate?.hasValue && valueAggregate.value !== null;

  if (costNative === null) {
    if (options.defaultToValue && hasValue) {
      return {
        ...valueAggregate,
        costBasis: valueAggregate.value,
        pl: 0,
        missingCostBasisCount: 0,
      };
    }
    return {
      ...valueAggregate,
      costBasis: null,
      pl: null,
      missingCostBasisCount: options.warnWhenMissing && hasValue ? 1 : 0,
    };
  }

  const costBasis = convertAmount(costNative, acctBase, base, fxRates);
  const fxMissing = !!valueAggregate?.fxMissing || isUnprovenFxReason(costBasis.reason);
  if (!hasValue || !costBasis.ok) {
    return {
      ...valueAggregate,
      costBasis: null,
      pl: null,
      fxMissing,
      missingCostBasisCount: 0,
    };
  }

  return {
    ...valueAggregate,
    costBasis: costBasis.value,
    pl: finiteSubtract(valueAggregate.value, costBasis.value),
    fxMissing: false,
    missingCostBasisCount: 0,
  };
}

export function aggregateAccount(account, baseCurrency, fxRates = {}) {
  const base = normalizeCurrencyCode(baseCurrency || account?.baseCurrency || "EUR");
  const acctBase = normalizeCurrencyCode(account?.baseCurrency || base);
  const specifiedHoldings = (account?.assetClasses || []).flatMap((cls) =>
    (cls.holdings || []).filter(isSpecifiedHolding).map((holding) => ({
      ...holding,
      assetClassName: cls.name,
      currency: holding.currency || acctBase,
    }))
  );
  const hasCashSource = hasAccountCashSource(account);
  const aggregates = [];

  if (accountSourceMode(account) === "manual") {
    const source = findDirectBalanceSource(account, [base]);
    const balances = account?.manualBalances ?? account;
    const candidate = finiteOrNull(balances?.[base]);
    const authored =
      !account?.manualBalances && candidate === 0 && source?.value !== 0 ? null : candidate;
    const amount =
      authored !== null
        ? { ok: true, value: authored }
        : source?.value === 0
          ? { ok: true, value: 0 }
          : convertAmount(source?.value, source?.cur, base, fxRates);
    const rounded = amount.ok ? roundFiniteToCents(amount.value) : null;
    const direct =
      rounded === null ? { ...amount, ok: false, value: null } : { ...amount, value: rounded };
    return applyAccountCostBasis(
      {
        value: direct.ok ? direct.value : null,
        costBasis: null,
        pl: null,
        fxMissing: isUnprovenFxReason(direct.reason),
        valueUnavailable: !direct.ok,
        hasValue: direct.ok,
        costBasisDerived: false,
        missingCostBasisCount: 0,
      },
      account,
      acctBase,
      base,
      fxRates,
      { warnWhenMissing: true }
    );
  }

  if (specifiedHoldings.length > 0) {
    aggregates.push(aggregateHoldings(specifiedHoldings, base, fxRates));
  }

  if (hasCashSource) {
    const cash = cashAggregate(account.cash, account.cashCurrency || acctBase, base, fxRates);
    aggregates.push(cash);
  }

  if (specifiedHoldings.length === 0 && !hasCashSource) {
    return {
      value: null,
      costBasis: null,
      pl: null,
      fxMissing: false,
      valueUnavailable: true,
      hasValue: false,
      costBasisDerived: false,
      missingCostBasisCount: 0,
    };
  }

  if (specifiedHoldings.length === 0 && hasCashSource) {
    return combineAggregates(aggregates);
  }

  return combineAggregates(aggregates);
}
