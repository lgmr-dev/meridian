import { convertAmount } from "../aggregateHoldings";
import { finiteAdd, finiteSubtract } from "../../../utils/finiteMath";

const NAV_ROUNDING_TOLERANCE = 1;

function finiteOrNull(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeCurrency(value) {
  return String(value || "")
    .trim()
    .toUpperCase();
}

function addMissingCurrency(missing, currency) {
  const cur = normalizeCurrency(currency);
  if (cur && !missing.includes(cur)) missing.push(cur);
}

export function reconcileNav({ nav, positions, cashBase, baseCurrency, fxRates }) {
  const expected = finiteOrNull(nav?.expected);
  const cash = finiteOrNull(cashBase);
  const normalizedBaseCurrency = normalizeCurrency(baseCurrency);
  const tolerance = NAV_ROUNDING_TOLERANCE;

  if (expected == null || cash == null || !/^[A-Z]{3}$/.test(normalizedBaseCurrency)) {
    return {
      status: "indeterminate",
      ourSubtotal: null,
      expected,
      delta: null,
      tolerance,
      missingFxCurrencies: [],
      ambiguousFxCurrencies: [],
      missingCash: cash == null,
      missingBaseCurrency: !/^[A-Z]{3}$/.test(normalizedBaseCurrency),
    };
  }

  const missingFxCurrencies = [];
  const ambiguousFxCurrencies = [];
  let positionsTotal = 0;
  let conversionFailed = false;

  for (const position of positions || []) {
    const converted = convertAmount(
      position?.currentValue,
      position?.currency,
      normalizedBaseCurrency,
      fxRates || {}
    );
    if (!converted.ok) {
      conversionFailed = true;
      if (converted.reason === "missing_fx") {
        addMissingCurrency(missingFxCurrencies, position?.currency);
      } else if (converted.reason === "ambiguous_fx") {
        addMissingCurrency(ambiguousFxCurrencies, position?.currency);
      }
      continue;
    }
    const nextTotal = finiteAdd(positionsTotal, converted.value);
    if (nextTotal === null) {
      conversionFailed = true;
      continue;
    }
    positionsTotal = nextTotal;
  }

  if (conversionFailed) {
    return {
      status: "indeterminate",
      ourSubtotal: null,
      expected,
      delta: null,
      tolerance,
      missingFxCurrencies,
      ambiguousFxCurrencies,
      missingCash: false,
      missingBaseCurrency: false,
    };
  }

  const ourSubtotal = finiteAdd(cash, positionsTotal);
  const delta = finiteSubtract(ourSubtotal, expected);
  if (ourSubtotal === null || delta === null) {
    return {
      status: "indeterminate",
      ourSubtotal: null,
      expected,
      delta: null,
      tolerance,
      missingFxCurrencies: [],
      ambiguousFxCurrencies: [],
      missingCash: false,
      missingBaseCurrency: false,
    };
  }

  return {
    status: Math.abs(delta) <= tolerance ? "ok" : "warn",
    ourSubtotal,
    expected,
    delta,
    tolerance,
    missingFxCurrencies: [],
    ambiguousFxCurrencies: [],
    missingCash: false,
    missingBaseCurrency: false,
  };
}
