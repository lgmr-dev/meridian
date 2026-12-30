import { STOCK_SELECTION_IDENTITY as stockSelectionIdentity } from "./stockSelectionIdentity.generated.js";

if (
  JSON.stringify(Object.keys(stockSelectionIdentity).sort()) !==
    JSON.stringify(["screening_algorithm_version", "screening_cache_schema_version"]) ||
  !Number.isInteger(stockSelectionIdentity.screening_cache_schema_version) ||
  stockSelectionIdentity.screening_cache_schema_version < 1 ||
  !/^stock-selection-[0-9]{4}-[0-9]{2}-[0-9]{2}-r[1-9][0-9]*$/.test(
    stockSelectionIdentity.screening_algorithm_version || ""
  )
) {
  throw new Error("Stock Selection screening identity is malformed");
}

export const MAX_STOCK_SELECTION_TICKERS = 1000;
export const DEFAULT_BR_FII_PERPETUAL_GROWTH = 0.05;
export const DEFAULT_STOCK_SELECTION_PROJECTION_YEARS = 5;
export const SCREENING_CACHE_SCHEMA_VERSION = stockSelectionIdentity.screening_cache_schema_version;
export const SCREENING_ALGORITHM_VERSION = stockSelectionIdentity.screening_algorithm_version;
export const INDEX_UNIVERSE_MEMBERSHIP_BOUNDS = Object.freeze({
  sp500: Object.freeze({ minimum: 500, maximum: 550 }),
  nasdaq100: Object.freeze({ minimum: 100, maximum: 110 }),
});
export const SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION = 2;
export const F_SCORE_CRITERION_KEYS = Object.freeze({
  stock: Object.freeze([
    "roa_positive",
    "cfo_positive",
    "delta_roa_positive",
    "accruals_quality",
    "delta_leverage_neg",
    "current_ratio_above_thresh",
    "delta_current_ratio_pos",
    "no_dilution",
    "net_debt_ebitda_ok",
    "gross_margin_above_thresh",
    "delta_gross_margin_pos",
    "delta_asset_turnover_pos",
    "equity_positive",
    "delta_equity_pos",
    "eps_positive",
    "delta_eps_pos",
    "net_income_positive",
    "delta_net_income_pos",
  ]),
  financial: Object.freeze([
    "roe_positive",
    "delta_roe_pos",
    "no_dilution",
    "equity_positive",
    "delta_equity_pos",
    "eps_positive",
    "delta_eps_pos",
    "net_income_positive",
    "delta_net_income_pos",
  ]),
});

const FII_MARKET_CACHE_IDENTITY_FIELDS = Object.freeze([
  "us_rf",
  "us_erp",
  "selic",
  "erp",
  "beta_re",
  "perpetual_growth",
  "fetched_at",
  "coe_10y",
  "coe_5y",
  "coe_damo",
  "provenance",
]);

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function stockSelectionFIIMarketCacheIdentity(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    FII_MARKET_CACHE_IDENTITY_FIELDS.some((field) => !hasOwn(value, field)) ||
    !value.provenance ||
    typeof value.provenance !== "object" ||
    Array.isArray(value.provenance)
  ) {
    return null;
  }
  const provenance = {};
  for (const key of Object.keys(value.provenance).sort()) {
    const entry = value.provenance[key];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    provenance[key] = {
      source: entry.source ?? null,
      status: entry.status ?? null,
    };
  }
  return {
    us_rf: value.us_rf,
    us_erp: value.us_erp,
    selic: value.selic,
    erp: value.erp,
    beta_re: value.beta_re,
    perpetual_growth: value.perpetual_growth,
    fetched_at: value.fetched_at,
    coe_10y: value.coe_10y,
    coe_5y: value.coe_5y,
    coe_damo: value.coe_damo,
    provenance,
  };
}

export function stockSelectionScreeningCacheIdentity(row, requestPayload, fiiMarketData) {
  if (
    !row ||
    typeof row !== "object" ||
    typeof row.ticker !== "string" ||
    !["yfinance", "sharadar"].includes(requestPayload?.data_source) ||
    !Number.isInteger(requestPayload?.sma_periods) ||
    requestPayload.sma_periods < 2 ||
    requestPayload.sma_periods > 20
  ) {
    return null;
  }
  const fiiParams = row.type === "fii" ? stockSelectionFIIMarketCacheIdentity(fiiMarketData) : null;
  if (row.type === "fii" && fiiParams == null) return null;
  return {
    schema_version: SCREENING_CACHE_SCHEMA_VERSION,
    algorithm_version: SCREENING_ALGORITHM_VERSION,
    ticker: row.ticker,
    data_source: row.type === "fii" ? "yfinance" : requestPayload.data_source,
    sma_periods: requestPayload.sma_periods,
    fii_params: fiiParams,
  };
}

const TICKER_PATTERN = /^[A-Z0-9][A-Z0-9.^-]{0,19}$/;
const B3_FII_OR_ETF_CANDIDATE_PATTERN = /^[A-Z]{4}11[BF]?\.SA$/;
const REIT_INDUSTRIES = Object.freeze([
  "reit",
  "real estate investment trust",
  "reit—diversified",
  "reit—industrial",
  "reit—office",
  "reit—residential",
  "reit—retail",
  "reit—specialty",
  "reit—healthcare facilities",
  "reit—hotel & motel",
  "reit—mortgage",
]);

function decimalIntegerRatio(value) {
  const [mantissa, exponentText = "0"] = value.toString().toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const coefficient = BigInt(`${whole}${fraction}`);
  const power = Number(exponentText) - fraction.length;
  return power >= 0
    ? [coefficient * 10n ** BigInt(power), 1n]
    : [coefficient, 10n ** BigInt(-power)];
}

export function comparePositiveDecimalRatios(
  leftNumerator,
  leftDenominator,
  rightNumerator,
  rightDenominator
) {
  if (
    ![leftNumerator, leftDenominator, rightNumerator, rightDenominator].every(
      (value) => Number.isFinite(value) && value > 0
    )
  ) {
    return null;
  }
  const [leftNumeratorValue, leftNumeratorScale] = decimalIntegerRatio(leftNumerator);
  const [leftDenominatorValue, leftDenominatorScale] = decimalIntegerRatio(leftDenominator);
  const [rightNumeratorValue, rightNumeratorScale] = decimalIntegerRatio(rightNumerator);
  const [rightDenominatorValue, rightDenominatorScale] = decimalIntegerRatio(rightDenominator);
  const leftRatioNumerator = leftNumeratorValue * leftDenominatorScale;
  const leftRatioDenominator = leftNumeratorScale * leftDenominatorValue;
  const rightRatioNumerator = rightNumeratorValue * rightDenominatorScale;
  const rightRatioDenominator = rightNumeratorScale * rightDenominatorValue;
  const leftCrossProduct = leftRatioNumerator * rightRatioDenominator;
  const rightCrossProduct = rightRatioNumerator * leftRatioDenominator;
  return leftCrossProduct < rightCrossProduct ? -1 : leftCrossProduct > rightCrossProduct ? 1 : 0;
}

export function publishedFiniteValue(value, decimalPlaces) {
  if (
    !Number.isInteger(decimalPlaces) ||
    decimalPlaces < 0 ||
    decimalPlaces > 12 ||
    !Number.isFinite(value)
  ) {
    return null;
  }
  const [valueInteger, valueScale] = decimalIntegerRatio(value);
  const sign = valueInteger < 0n ? -1n : 1n;
  const scale = 10n ** BigInt(decimalPlaces);
  const absoluteValue = valueInteger < 0n ? -valueInteger : valueInteger;
  let quotient = (absoluteValue * scale) / valueScale;
  const remainder = (absoluteValue * scale) % valueScale;
  if (remainder * 2n >= valueScale) quotient += 1n;
  const published = Number(sign * quotient) / Number(scale);
  return Number.isFinite(published) ? published : null;
}

export function publishedValuationCostOfEquity(beta, ticker, usRiskFreeRate, usErp, brCountryRisk) {
  if (
    typeof ticker !== "string" ||
    ![beta, usRiskFreeRate, usErp, brCountryRisk].every(Number.isFinite)
  ) {
    return null;
  }
  const raw = usRiskFreeRate + beta * usErp + (ticker.endsWith(".SA") ? brCountryRisk : 0);
  return publishedFiniteValue(raw, 4);
}

export function publishedPositiveValue(value, decimalPlaces) {
  const published = publishedFiniteValue(value, decimalPlaces);
  return published != null && published > 0 ? published : null;
}

export function publishedPositiveAverage(values, decimalPlaces) {
  if (
    !Number.isInteger(decimalPlaces) ||
    decimalPlaces < 0 ||
    decimalPlaces > 12 ||
    !Array.isArray(values) ||
    values.length === 0
  ) {
    return null;
  }
  const scale = 10n ** BigInt(decimalPlaces);
  const scaledValues = [];
  for (const value of values) {
    if (!Number.isFinite(value) || value <= 0) return null;
    const [valueInteger, valueScale] = decimalIntegerRatio(value);
    const scaledNumerator = valueInteger * scale;
    if (scaledNumerator % valueScale !== 0n) return null;
    const scaled = scaledNumerator / valueScale;
    if (scaled <= 0n) return null;
    scaledValues.push(scaled);
  }
  const count = BigInt(scaledValues.length);
  const total = scaledValues.reduce((sum, value) => sum + value, 0n);
  let quotient = total / count;
  const remainder = total % count;
  if (remainder * 2n >= count) quotient += 1n;
  const published = Number(quotient) / Number(scale);
  return Number.isFinite(published) && published > 0 ? published : null;
}

function hasControlCharacters(value) {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint <= 31 || codePoint === 127;
  });
}

export function publishedPositiveRatio(numerator, denominator, decimalPlaces) {
  if (
    !Number.isInteger(decimalPlaces) ||
    decimalPlaces < 0 ||
    decimalPlaces > 12 ||
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    numerator <= 0 ||
    denominator <= 0
  ) {
    return null;
  }
  const [numeratorValue, numeratorScale] = decimalIntegerRatio(numerator);
  const [denominatorValue, denominatorScale] = decimalIntegerRatio(denominator);
  const scale = 10n ** BigInt(decimalPlaces);
  const scaledNumerator = numeratorValue * denominatorScale * scale;
  const scaledDenominator = numeratorScale * denominatorValue;
  let quotient = scaledNumerator / scaledDenominator;
  const remainder = scaledNumerator % scaledDenominator;
  if (remainder * 2n >= scaledDenominator) quotient += 1n;
  const published = Number(quotient) / Number(scale);
  return Number.isFinite(published) && published > 0 ? published : null;
}

export function isSupportedIndexMembershipCount(index, count) {
  const bounds = INDEX_UNIVERSE_MEMBERSHIP_BOUNDS[index];
  return (
    bounds != null && Number.isInteger(count) && count >= bounds.minimum && count <= bounds.maximum
  );
}

export function formatSourcePrice(value, locales) {
  if (Number.isFinite(value) && value > 0 && value < 1e-20) {
    return value.toString();
  }
  return value.toLocaleString(locales, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 20,
  });
}

export function fiiHModelPresentValue(
  annualDividend,
  costOfEquity,
  perpetualGrowth,
  dividendGrowth,
  projectionYears
) {
  const shortGrowth = dividendGrowth ?? perpetualGrowth;
  if (
    ![annualDividend, costOfEquity, perpetualGrowth, shortGrowth].every(Number.isFinite) ||
    !(annualDividend > 0) ||
    shortGrowth <= -1 ||
    perpetualGrowth <= -1 ||
    !Number.isInteger(projectionYears) ||
    projectionYears < 1
  ) {
    return null;
  }
  const denominator = costOfEquity - perpetualGrowth;
  if (denominator <= 0.005) return null;
  const gordonValue = (annualDividend * (1 + perpetualGrowth)) / denominator;
  const hPremium =
    shortGrowth === perpetualGrowth
      ? 0
      : (annualDividend * (projectionYears / 2) * (shortGrowth - perpetualGrowth)) / denominator;
  const presentValue = gordonValue + hPremium;
  return Number.isFinite(presentValue) ? presentValue : null;
}

export function stockSelectionAssetTypeFromIdentity(ticker, identity) {
  const expectedKeys = ["industry", "quote_type", "schema_version", "sector"];
  if (
    !B3_FII_OR_ETF_CANDIDATE_PATTERN.test(ticker || "") ||
    !identity ||
    typeof identity !== "object" ||
    Array.isArray(identity) ||
    JSON.stringify(Object.keys(identity).sort()) !== JSON.stringify(expectedKeys) ||
    identity.schema_version !== 1 ||
    typeof identity.quote_type !== "string" ||
    identity.quote_type !== identity.quote_type.toUpperCase() ||
    identity.quote_type.length > 40 ||
    typeof identity.sector !== "string" ||
    identity.sector !== identity.sector.toLowerCase() ||
    identity.sector.length > 200 ||
    hasControlCharacters(identity.sector) ||
    typeof identity.industry !== "string" ||
    identity.industry !== identity.industry.toLowerCase() ||
    identity.industry.length > 200 ||
    hasControlCharacters(identity.industry) ||
    hasControlCharacters(identity.quote_type)
  ) {
    return null;
  }
  if (identity.quote_type === "ETF") return "etf";
  if (
    identity.quote_type === "EQUITY" &&
    REIT_INDUSTRIES.some((marker) => identity.industry.includes(marker))
  ) {
    return "fii";
  }
  return "unknown";
}

export function normalizeStockSelectionTicker(ticker) {
  const value = String(ticker || "")
    .toUpperCase()
    .trim();
  if (/^[A-Z]{4}11[BF]?$/.test(value)) return `${value}.SA`;
  if (/^[A-Z]{4}\d{1,2}$/.test(value)) return `${value}.SA`;
  return value;
}

function appendCanonicalTicker(cohort, seen, rawTicker) {
  if (typeof rawTicker !== "string") return false;
  const ticker = normalizeStockSelectionTicker(rawTicker);
  if (!ticker || !TICKER_PATTERN.test(ticker)) return false;
  if (!seen.has(ticker)) {
    seen.add(ticker);
    cohort.push(ticker);
  }
  return true;
}

export function stockSelectionSelectionCohort(selection, universeProvenance = []) {
  if (
    !selection ||
    typeof selection !== "object" ||
    Array.isArray(selection) ||
    !Array.isArray(selection.watchlist) ||
    !Array.isArray(selection.sources) ||
    new Set(selection.sources).size !== selection.sources.length ||
    !Array.isArray(universeProvenance)
  ) {
    return null;
  }

  const indexEntries = universeProvenance.filter((entry) => typeof entry?.index === "string");
  const fiiEntries = universeProvenance.filter((entry) => Array.isArray(entry?.selected_managers));
  const selectedIndexes = selection.sources.filter(
    (source) => source === "sp500" || source === "nasdaq100"
  );
  const selectedManagers = selection.sources
    .filter((source) => typeof source === "string" && source.startsWith("fii:"))
    .map((source) => source.slice(4));
  if (
    indexEntries.length !== selectedIndexes.length ||
    fiiEntries.length !== (selectedManagers.length > 0 ? 1 : 0) ||
    indexEntries.some((entry, index) => entry.index !== selectedIndexes[index]) ||
    selection.sources.some(
      (source) =>
        typeof source !== "string" ||
        (!(source === "sp500" || source === "nasdaq100") && !source.startsWith("fii:"))
    )
  ) {
    return null;
  }

  const cohort = [];
  const seen = new Set();
  for (const item of selection.watchlist) {
    const ticker = typeof item === "string" ? item : item?.ticker;
    if (!appendCanonicalTicker(cohort, seen, ticker)) return null;
  }
  for (const entry of indexEntries) {
    if (!Array.isArray(entry.tickers)) return null;
    for (const ticker of entry.tickers) {
      if (!appendCanonicalTicker(cohort, seen, ticker)) return null;
    }
  }
  if (selectedManagers.length > 0) {
    const evidence = fiiEntries[0];
    if (
      JSON.stringify(evidence.selected_managers) !== JSON.stringify(selectedManagers) ||
      !evidence.managers ||
      typeof evidence.managers !== "object" ||
      Array.isArray(evidence.managers)
    ) {
      return null;
    }
    for (const manager of selectedManagers) {
      const tickers = evidence.managers[manager];
      if (!Array.isArray(tickers)) return null;
      for (const ticker of tickers) {
        if (!appendCanonicalTicker(cohort, seen, ticker)) return null;
      }
    }
  }
  return cohort;
}

export function isStockSelectionTickerSupportedForSource(ticker, dataSource = null) {
  const value = normalizeStockSelectionTicker(ticker);
  if (!TICKER_PATTERN.test(value)) return false;
  if (value.includes(".SA") && (!value.endsWith(".SA") || value.split(".SA").length !== 2)) {
    return false;
  }
  return !(
    dataSource === "sharadar" &&
    value.endsWith(".SA") &&
    !B3_FII_OR_ETF_CANDIDATE_PATTERN.test(value)
  );
}

export function assertStockSelectionTickerLimit(tickers) {
  const count = Array.isArray(tickers) ? tickers.length : 0;
  if (count > MAX_STOCK_SELECTION_TICKERS) {
    throw new Error(
      `The selected universe contains ${count} tickers; the supported limit is ${MAX_STOCK_SELECTION_TICKERS}. Remove a source or watchlist ticker and run again.`
    );
  }
}
