import {
  DEFAULT_BR_FII_PERPETUAL_GROWTH,
  DEFAULT_STOCK_SELECTION_PROJECTION_YEARS,
  F_SCORE_CRITERION_KEYS,
  SCREENING_ALGORITHM_VERSION,
  SCREENING_CACHE_SCHEMA_VERSION,
  SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
  fiiHModelPresentValue,
  isSupportedIndexMembershipCount,
  isStockSelectionTickerSupportedForSource,
  publishedFiniteValue,
  publishedValuationCostOfEquity,
  publishedPositiveAverage,
  publishedPositiveRatio,
  publishedPositiveValue,
  stockSelectionSelectionCohort,
  stockSelectionAssetTypeFromIdentity,
  stockSelectionScreeningCacheIdentity,
} from "./stockSelectionContract";

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => value[key] !== undefined)
        .sort()
        .map((key) => [key, canonicalize(value[key])])
    );
  }
  return value;
}

export function stockSelectionRequestKey(operation, payload) {
  const semanticPayload = { ...(payload || {}) };
  delete semanticPayload.request_id;
  delete semanticPayload.force_refresh;
  return `${operation}:${JSON.stringify(canonicalize(semanticPayload))}`;
}

export function stockSelectionSelectionKey({ watchlist, sources, dataSource, smaPeriods }) {
  return JSON.stringify(
    canonicalize({
      watchlist: watchlist || [],
      sources: sources || [],
      data_source: dataSource,
      sma_periods: smaPeriods,
    })
  );
}

const CURRENT_PRICE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function isValidTimestamp(value, maxAgeMs = null) {
  const timestamp = Date.parse(value || "");
  return (
    Number.isFinite(timestamp) &&
    timestamp <= Date.now() &&
    (maxAgeMs == null || Date.now() - timestamp <= maxAgeMs)
  );
}

function isSha256(value) {
  return /^[a-f0-9]{64}$/.test(value || "");
}

async function sha256Text(value) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new globalThis.TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const FII_MANAGER_ARTIFACT_VERSION = "fii-manager-universe-v1";
const FII_MANAGER_SOURCE = "repository-curated manager subsets";

function validateFIIManagerArtifactFields(value, { requireSelected = false } = {}) {
  const managers = value?.managers;
  if (!managers || typeof managers !== "object" || Array.isArray(managers)) return false;
  const expectedFields = [
    "schema_version",
    "artifact_version",
    "source",
    "status",
    "completeness",
    "manager_count",
    "membership_count",
    "artifact_sha256",
    "managers",
    ...(requireSelected ? ["selected_managers"] : []),
  ].sort();
  if (JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(expectedFields)) return false;
  const managerNames = Object.keys(managers);
  if (
    value.schema_version !== 1 ||
    value.artifact_version !== FII_MANAGER_ARTIFACT_VERSION ||
    value.source !== FII_MANAGER_SOURCE ||
    value.status !== "curated_subset" ||
    value.completeness !== "not_claimed" ||
    !Number.isInteger(value.manager_count) ||
    value.manager_count !== managerNames.length ||
    value.manager_count <= 0 ||
    !isSha256(value.artifact_sha256)
  )
    return false;
  let membershipCount = 0;
  for (const manager of managerNames) {
    const tickers = managers[manager];
    if (
      !/^[A-Za-z][A-Za-z0-9 .&-]{0,63}$/.test(manager) ||
      !Array.isArray(tickers) ||
      tickers.length === 0 ||
      new Set(tickers).size !== tickers.length ||
      tickers.some(
        (ticker) => typeof ticker !== "string" || !/^[A-Z0-9][A-Z0-9.^-]{0,19}$/.test(ticker)
      ) ||
      JSON.stringify(tickers) !== JSON.stringify([...tickers].sort())
    )
      return false;
    membershipCount += tickers.length;
  }
  if (value.membership_count !== membershipCount) return false;
  if (!requireSelected) return true;
  return (
    Array.isArray(value.selected_managers) &&
    value.selected_managers.length > 0 &&
    new Set(value.selected_managers).size === value.selected_managers.length &&
    value.selected_managers.every((manager) => managerNames.includes(manager))
  );
}

export async function verifyFIIManagerUniverseArtifact(value) {
  const provenance = value?.provenance ?? value;
  const artifact = { ...provenance, managers: value?.managers ?? provenance?.managers };
  if (!validateFIIManagerArtifactFields(artifact)) return false;
  const payload = {
    schema_version: artifact.schema_version,
    artifact_version: artifact.artifact_version,
    source: artifact.source,
    status: artifact.status,
    completeness: artifact.completeness,
    managers: artifact.managers,
  };
  const digest = await sha256Text(JSON.stringify(canonicalize(payload)));
  return digest != null && digest === artifact.artifact_sha256;
}

async function sha256Canonical(value) {
  return sha256Text(JSON.stringify(canonicalize(value)));
}

export async function verifyIndexUniverseArtifact(data) {
  const provenance = data?.provenance;
  if (
    provenance?.schema_version !== 2 ||
    provenance?.index !== data?.index ||
    provenance?.parser_version !== "wikipedia-constituent-table-v5" ||
    provenance?.cache_ttl_hours !== 24 ||
    provenance?.membership_count !== data?.count ||
    !isSupportedIndexMembershipCount(data?.index, data?.count) ||
    !isSha256(provenance?.artifact_sha256) ||
    !Array.isArray(data?.tickers) ||
    data.count !== data.tickers.length ||
    new Set(data.tickers).size !== data.tickers.length ||
    !data.tickers.every(
      (ticker) => typeof ticker === "string" && /^[A-Z0-9][A-Z0-9.^-]{0,19}$/.test(ticker)
    )
  )
    return false;
  const payload = {
    schema_version: provenance.schema_version,
    index: provenance.index,
    source: provenance.source,
    parser_version: provenance.parser_version,
    fetched_at: provenance.fetched_at,
    cache_ttl_hours: provenance.cache_ttl_hours,
    tickers: data.tickers,
  };
  return (await sha256Canonical(payload)) === provenance.artifact_sha256;
}

const INDEX_SOURCE_URLS = Object.freeze({
  sp500: "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
  nasdaq100: "https://en.wikipedia.org/wiki/Nasdaq-100",
});

export async function verifyPersistedIndexUniverseEvidence(value) {
  const selectedSources = value?._selection_payload?.sources;
  const requestedTickers = value?._request_payload?.tickers;
  const entries = value?._request_payload?.index_universe_provenance;
  if (
    !Array.isArray(selectedSources) ||
    !Array.isArray(requestedTickers) ||
    !Array.isArray(entries)
  ) {
    return false;
  }
  const selectedIndexes = selectedSources.filter((source) =>
    Object.hasOwn(INDEX_SOURCE_URLS, source)
  );
  if (
    new Set(selectedIndexes).size !== selectedIndexes.length ||
    entries.length !== selectedIndexes.length ||
    entries.some((entry, index) => entry?.index !== selectedIndexes[index])
  ) {
    return false;
  }
  const requestedCohort = new Set(requestedTickers);
  return (
    await Promise.all(
      entries.map((entry) =>
        verifyIndexUniverseArtifact({
          index: entry.index,
          count: entry.membership_count,
          tickers: entry.tickers,
          provenance: entry,
        }).then(
          (digestValid) =>
            digestValid &&
            entry.source === INDEX_SOURCE_URLS[entry.index] &&
            entry.tickers.every((ticker) => requestedCohort.has(ticker))
        )
      )
    )
  ).every(Boolean);
}

function isFiniteOrNull(value) {
  return value == null || Number.isFinite(value);
}

const MAX_SECURITY_NAME_CHARACTERS = 200;

function isValidOptionalDisplayText(value) {
  return (
    value == null ||
    (typeof value === "string" &&
      [...value].length <= MAX_SECURITY_NAME_CHARACTERS &&
      [...value].every((character) => character === " " || !/[\p{C}\p{Z}]/u.test(character)))
  );
}

function isCurrentPriceObservationKey(key) {
  if (key === "history") return true;
  if (!key.startsWith("history:")) return false;
  try {
    return String(JSON.parse(key.slice("history:".length))?.period) === "5d";
  } catch {
    return false;
  }
}

function isSafeDiagnostic(error, diagnosticId) {
  return (
    typeof diagnosticId === "string" &&
    /^[a-f0-9]{12}$/.test(diagnosticId) &&
    typeof error === "string" &&
    (error === `Screening inputs are unavailable. Diagnostic ID: ${diagnosticId}.` ||
      new RegExp(`^[A-Za-z ]+ data is unavailable\\. Diagnostic ID: ${diagnosticId}\\.$`).test(
        error
      ))
  );
}

function validateObservation(
  entry,
  { sourceFetchedAt = false, asOf = false, maxAsOfAgeMs = null, allowUnavailable = false } = {}
) {
  const status = entry?.status ?? "observed";
  if (
    !entry ||
    !["observed", "unavailable"].includes(status) ||
    typeof entry.source !== "string" ||
    entry.source.length === 0 ||
    !isSha256(entry.sha256) ||
    !isValidTimestamp(entry.retrieved_at) ||
    (sourceFetchedAt && !isValidTimestamp(entry.source_fetched_at))
  ) {
    return false;
  }
  if (status === "unavailable") {
    return allowUnavailable && entry.as_of == null && (entry.rows === 0 || entry.columns === 0);
  }
  return !asOf || isValidTimestamp(entry.as_of, maxAsOfAgeMs);
}

function validateAuxiliaryObservation(entry) {
  if (
    !entry ||
    !["observed", "unavailable"].includes(entry.status) ||
    typeof entry.source !== "string" ||
    entry.source.length === 0 ||
    !isValidTimestamp(entry.retrieved_at) ||
    !isValidTimestamp(entry.attempted_at)
  ) {
    return false;
  }
  return entry.status === "unavailable"
    ? entry.source_fetched_at == null && entry.sha256 == null
    : isValidTimestamp(entry.source_fetched_at) && isSha256(entry.sha256);
}

function hasExactKeys(value, expected) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...expected].sort())
  );
}

function isCanonicalSourceStart(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value &&
    value <= new Date().toISOString().slice(0, 10)
  );
}

function shiftCalendarDate(value, { years = 0, months = 0, days = 0 } = {}) {
  const [year, month, day] = value.split("-").map(Number);
  const monthIndex = year * 12 + month - 1 + years * 12 + months;
  const shiftedYear = Math.floor(monthIndex / 12);
  const shiftedMonthIndex = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(shiftedYear, shiftedMonthIndex + 1, 0)).getUTCDate();
  const shifted = new Date(Date.UTC(shiftedYear, shiftedMonthIndex, Math.min(day, lastDay)));
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

function sharadarHistoryExpectedStart(observationKey, requestDate, analysisPeriods = null) {
  if (!observationKey.startsWith("history:")) return null;
  let query;
  try {
    query = JSON.parse(observationKey.slice("history:".length));
  } catch {
    return null;
  }
  if (!query || typeof query !== "object" || Array.isArray(query)) return null;
  if (query.auto_adjust !== false || query.timeout !== 10) return null;
  if (hasExactKeys(query, ["auto_adjust", "period", "timeout"]) && query.period === "5d") {
    return shiftCalendarDate(requestDate, { days: -15 });
  }
  if (hasExactKeys(query, ["auto_adjust", "period", "timeout"]) && query.period === "6y") {
    return shiftCalendarDate(requestDate, { years: -6, days: -7 });
  }
  if (
    hasExactKeys(query, ["auto_adjust", "interval", "period", "timeout"]) &&
    Number.isInteger(analysisPeriods) &&
    analysisPeriods >= 2 &&
    analysisPeriods <= 20 &&
    query.period === `${analysisPeriods}y` &&
    query.interval === "1mo"
  ) {
    return shiftCalendarDate(requestDate, { years: -analysisPeriods, days: -7 });
  }
  return null;
}

function queryStartMatches(observationKey, start, analysisPeriods, ...timestamps) {
  const startTime = new Date(`${start}T00:00:00.000Z`).getTime();
  return timestamps.every((timestamp) => {
    const parsed = new Date(timestamp);
    const requestDate = new Date(
      Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate())
    )
      .toISOString()
      .slice(0, 10);
    const expected = sharadarHistoryExpectedStart(observationKey, requestDate, analysisPeriods);
    if (expected == null) return false;
    return (
      Math.abs(startTime - new Date(`${expected}T00:00:00.000Z`).getTime()) <= 24 * 60 * 60 * 1000
    );
  });
}

function validateSharadarSourceObservations(row, provenance, operation) {
  const entries = provenance?.source_observations;
  const observations = provenance?.observations;
  if (
    provenance?.source_observation_schema_version !== SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION ||
    !Array.isArray(entries) ||
    entries.length === 0 ||
    !observations ||
    typeof observations !== "object" ||
    Array.isArray(observations) ||
    Object.keys(observations).length === 0
  ) {
    return false;
  }
  const requestedTicker = row.ticker.endsWith(".SA") ? row.ticker.slice(0, -3) : row.ticker;
  const requiresBeta = ["fcfe", "ddm", "excess_return"].includes(row.model);
  if (row.type === "etf" && requiresBeta) return false;
  const requiresSf1 =
    requiresBeta ||
    ["financials", "balance_sheet", "cashflow", "dividends"].some(
      (key) =>
        provenance.observations?.[key]?.status !== "unavailable" && provenance.observations?.[key]
    );
  const priceTable = row.type === "etf" ? "SFP" : "SEP";
  const required = new Set([`TICKERS:${requestedTicker}`, `${priceTable}:${requestedTicker}`]);
  if (requiresSf1) required.add(`SF1:${requestedTicker}`);
  if (requiresBeta) {
    required.add(`SEP:${requestedTicker}`);
    required.add("SFP:SPY");
  }
  const allowed = new Set([
    `TICKERS:${requestedTicker}`,
    `SF1:${requestedTicker}`,
    `${priceTable}:${requestedTicker}`,
    "SFP:SPY",
  ]);
  const observed = new Set();
  const rawByIdentity = new Map();
  for (const entry of entries) {
    if (!hasExactKeys(entry, ["source", "identity", "source_fetched_at", "sha256"])) {
      return false;
    }
    const identity = entry.identity;
    const table = identity?.table;
    const expectedIdentityKeys =
      table === "TICKERS"
        ? ["provider", "table", "ticker"]
        : table === "SF1"
          ? ["provider", "table", "ticker", "dimension"]
          : ["SEP", "SFP"].includes(table)
            ? ["provider", "table", "ticker", "start"]
            : null;
    if (
      !expectedIdentityKeys ||
      !hasExactKeys(identity, expectedIdentityKeys) ||
      identity.provider !== "sharadar" ||
      typeof identity.ticker !== "string" ||
      identity.ticker !== identity.ticker.toUpperCase() ||
      entry.source !== `SHARADAR/${table}` ||
      !isSha256(entry.sha256) ||
      !isValidTimestamp(entry.source_fetched_at) ||
      (table === "SF1" && identity.dimension !== "MRY") ||
      (["SEP", "SFP"].includes(table) && !isCanonicalSourceStart(identity.start))
    ) {
      return false;
    }
    const relation = `${table}:${identity.ticker}`;
    const canonicalIdentity = JSON.stringify(canonicalize(identity));
    if (!allowed.has(relation) || rawByIdentity.has(canonicalIdentity)) return false;
    rawByIdentity.set(canonicalIdentity, {
      identity,
      relation,
      sourceFetchedAt: entry.source_fetched_at,
    });
    observed.add(relation);
  }

  const statementKeys = new Set(["financials", "balance_sheet", "cashflow", "dividends"]);
  const boundIdentities = new Set();
  for (const [observationKey, observation] of Object.entries(observations)) {
    const sourceIdentities = observation?.source_identities;
    if (!Array.isArray(sourceIdentities)) return false;
    const unavailable = observation.status === "unavailable";
    if (!unavailable && sourceIdentities.length === 0) return false;

    let allowedForObservation;
    let requiredForObservation;
    if (statementKeys.has(observationKey)) {
      if (row.type === "etf") return false;
      allowedForObservation = new Set([`SF1:${requestedTicker}`]);
      requiredForObservation = allowedForObservation;
    } else if (observationKey === "info") {
      allowedForObservation =
        row.type === "etf"
          ? new Set([`TICKERS:${requestedTicker}`])
          : new Set([
              `TICKERS:${requestedTicker}`,
              `SF1:${requestedTicker}`,
              ...(requiresBeta ? [`SEP:${requestedTicker}`, "SFP:SPY"] : []),
            ]);
      requiredForObservation = new Set([`TICKERS:${requestedTicker}`]);
    } else if (observationKey === "history" || observationKey.startsWith("history:")) {
      allowedForObservation = new Set([
        `TICKERS:${requestedTicker}`,
        `${priceTable}:${requestedTicker}`,
      ]);
      requiredForObservation = allowedForObservation;
    } else {
      return false;
    }

    const observationSources = [];
    const observationRelations = new Set();
    const observationIdentities = new Set();
    for (const identity of sourceIdentities) {
      if (!identity || typeof identity !== "object" || Array.isArray(identity)) return false;
      const canonicalIdentity = JSON.stringify(canonicalize(identity));
      const source = rawByIdentity.get(canonicalIdentity);
      const relation = source?.relation;
      if (
        relation == null ||
        !allowedForObservation.has(relation) ||
        observationIdentities.has(canonicalIdentity)
      ) {
        return false;
      }
      observationIdentities.add(canonicalIdentity);
      observationRelations.add(relation);
      observationSources.push(source);
      boundIdentities.add(canonicalIdentity);
    }
    if (
      !unavailable &&
      [...requiredForObservation].some((relation) => !observationRelations.has(relation))
    ) {
      return false;
    }
    if (unavailable) continue;

    if (statementKeys.has(observationKey)) {
      if (observationSources.length !== 1) return false;
    } else if (observationKey === "info") {
      const metadataSources = observationSources.filter(
        (source) => source.relation === `TICKERS:${requestedTicker}`
      );
      const targetBetaSources = observationSources.filter(
        (source) => source.relation === `SEP:${requestedTicker}`
      );
      const benchmarkSources = observationSources.filter((source) => source.relation === "SFP:SPY");
      if (metadataSources.length !== 1) return false;
      if (row.type === "etf") {
        if (observationSources.length !== 1) return false;
      } else if (requiresBeta) {
        if (targetBetaSources.length !== 1 || benchmarkSources.length !== 1) return false;
        const targetStart = targetBetaSources[0].identity.start;
        const benchmarkStart = benchmarkSources[0].identity.start;
        if (targetStart !== benchmarkStart) return false;
        const betaStartMatches = [
          targetBetaSources[0].sourceFetchedAt,
          benchmarkSources[0].sourceFetchedAt,
        ].every((timestamp) => {
          const parsed = new Date(timestamp);
          const requestDate = new Date(
            Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate())
          )
            .toISOString()
            .slice(0, 10);
          const expected = shiftCalendarDate(requestDate, { years: -5, months: -2 });
          return (
            Math.abs(
              new Date(`${targetStart}T00:00:00.000Z`).getTime() -
                new Date(`${expected}T00:00:00.000Z`).getTime()
            ) <=
            24 * 60 * 60 * 1000
          );
        });
        if (!betaStartMatches) {
          return false;
        }
      }
    } else {
      const priceSources = observationSources.filter(
        (source) => source.relation === `${priceTable}:${requestedTicker}`
      );
      const metadataSources = observationSources.filter(
        (source) => source.relation === `TICKERS:${requestedTicker}`
      );
      if (
        observationSources.length !== 2 ||
        metadataSources.length !== 1 ||
        priceSources.length !== 1
      ) {
        return false;
      }
      const priceSource = priceSources[0];
      if (
        !queryStartMatches(
          observationKey,
          priceSource.identity.start,
          operation === "quality" ? row.cache_identity?.sma_periods : null,
          priceSource.sourceFetchedAt,
          observation.retrieved_at
        )
      ) {
        return false;
      }
    }
  }
  return (
    [...required].every((identity) => observed.has(identity)) &&
    boundIdentities.size === rawByIdentity.size &&
    [...rawByIdentity.keys()].every((identity) => boundIdentities.has(identity))
  );
}

function validateDataProvenance(row, operation) {
  const provenance = row?.data_provenance;
  const requiredTemporal = new Set(
    operation === "quality" && row?.type === "stock"
      ? ["financials", "balance_sheet", "cashflow"]
      : operation === "quality" && row?.type === "financial"
        ? ["financials", "balance_sheet"]
        : operation === "quality" && row?.type === "fii" && row?.annual_dividend != null
          ? ["dividends"]
          : operation === "valuation" && ["fcfe", "excess_return"].includes(row?.model)
            ? ["financials", "balance_sheet", "cashflow"]
            : operation === "valuation" && row?.model === "ddm"
              ? ["dividends"]
              : []
  );
  const observations = provenance?.observations;
  const denominations = provenance?.denominations;
  if (/^[A-Z]{4}11[BF]?\.SA$/.test(row?.ticker || "")) {
    const evidencedType = stockSelectionAssetTypeFromIdentity(
      row.ticker,
      provenance?.asset_identity
    );
    if (evidencedType !== row.type || !["fii", "etf"].includes(evidencedType)) return false;
  }
  if (
    !provenance ||
    !["yfinance", "sharadar"].includes(provenance.provider) ||
    provenance.ticker !== row.ticker ||
    !hasExactKeys(denominations, ["price_currency", "statement_currency"]) ||
    denominations.price_currency !== row.currency ||
    denominations.statement_currency !== row.statement_currency ||
    !observations ||
    typeof observations !== "object" ||
    Array.isArray(observations) ||
    Object.keys(observations).length === 0 ||
    [...requiredTemporal].some(
      (key) => !observations[key] || observations[key].status === "unavailable"
    ) ||
    !Object.entries(observations).some(
      ([key, entry]) => isCurrentPriceObservationKey(key) && entry?.status !== "unavailable"
    ) ||
    !Object.entries(observations).every(([key, entry]) => {
      const currentPrice = isCurrentPriceObservationKey(key);
      const temporal =
        ["financials", "balance_sheet", "cashflow", "dividends", "history"].includes(key) ||
        key.startsWith("history:");
      const optionalUnavailable =
        entry?.status === "unavailable" && temporal && !requiredTemporal.has(key) && !currentPrice;
      return (
        validateObservation(entry, {
          asOf: temporal && !optionalUnavailable,
          maxAsOfAgeMs: currentPrice ? CURRENT_PRICE_MAX_AGE_MS : null,
          allowUnavailable: optionalUnavailable,
        }) && entry.source === provenance.provider
      );
    })
  ) {
    return false;
  }
  if (provenance.provider === "sharadar") {
    if (!validateSharadarSourceObservations(row, provenance, operation)) return false;
  }
  const auxiliary = provenance.auxiliary;
  if (operation === "quality" && row.type === "fii") {
    const expectedSource = `https://www.fundsexplorer.com.br/funds/${row.ticker
      .replace(/\.SA$/, "")
      .toLowerCase()}`;
    if (
      !auxiliary ||
      typeof auxiliary !== "object" ||
      Array.isArray(auxiliary) ||
      JSON.stringify(Object.keys(auxiliary).sort()) !== JSON.stringify(["fii_fundamentals"]) ||
      auxiliary.fii_fundamentals?.source !== expectedSource
    ) {
      return false;
    }
  }
  if (auxiliary != null) {
    if (!auxiliary || typeof auxiliary !== "object" || Array.isArray(auxiliary)) return false;
    if (!Object.values(auxiliary).every(validateAuxiliaryObservation)) return false;
  }
  return true;
}

const QUALITY_NUMERIC_FIELDS = [
  "price",
  "f_score",
  "f_score_max",
  "f_score_sma",
  "eps_momentum",
  "price_momentum",
  "ffo_per_share",
  "ffo_momentum",
  "earnings_plus_da_per_share",
  "earnings_plus_da_momentum",
  "market_cap",
  "pe_ratio",
  "peg_ratio",
  "roe",
  "roic",
  "debt_to_equity",
  "current_ratio",
  "revenue_growth_yoy",
  "revenue_growth_3y_cagr",
  "gross_margin",
  "operating_margin",
  "net_margin",
  "gross_margin_trend",
  "operating_margin_trend",
  "free_cash_flow_yield",
  "valor_patrimonial",
  "dy_12m",
  "annual_dividend",
  "dividend_growth",
  "perpetual_growth",
  "projection_years",
  "beta",
  "coe_10y",
  "coe_5y",
  "coe_damo",
  "pv_10y",
  "pv_5y",
  "pv_damo",
  "p_pv_10y",
  "p_pv_5y",
  "p_pv_damo",
  "avg_p_pv",
  "quality_score",
];

const VALUATION_NUMERIC_FIELDS = [
  "price",
  "fair_value",
  "price_to_fair_value",
  "cost_of_equity",
  "beta",
  "dividend_yield",
  "pe_ratio",
  "peg_ratio",
  "implied_growth",
  "implied_coe",
  "implied_cap_years",
  "fcfe_growth",
  "earnings_growth",
  "roe",
  "roic",
  "fcfe",
  "fcfe_shares",
  "net_income",
  "fair_value_bear",
  "fair_value_bull",
  "pfv_bear",
  "pfv_bull",
  "price_to_book",
  "annual_dividend",
  "dividend_growth",
  "book_value_per_share",
  "tangible_book_per_share",
  "price_to_tangible_book",
  "excess_return_spread",
  "normalized_roe",
  "retention_ratio",
  "ffo_per_share",
  "p_ffo",
  "earnings_plus_da_per_share",
  "p_earnings_plus_da",
];

function validateCommonRow(row, seen, numericFields, operation) {
  if (
    !row ||
    typeof row !== "object" ||
    typeof row.ticker !== "string" ||
    !row.ticker ||
    seen.has(row.ticker) ||
    !isValidOptionalDisplayText(row.name) ||
    !["stock", "financial", "reit", "fii", "etf", "unknown"].includes(row.type) ||
    !Array.isArray(row.warnings) ||
    !row.warnings.every((warning) => typeof warning === "string") ||
    numericFields.some((field) => !isFiniteOrNull(row[field]))
  ) {
    return false;
  }
  seen.add(row.ticker);
  if (row.error != null) {
    return isSafeDiagnostic(row.error, row.diagnostic_id);
  }
  return (
    Number.isFinite(row.price) &&
    row.price > 0 &&
    /^[A-Z]{3}$/.test(row.currency || "") &&
    (row.statement_currency == null || /^[A-Z]{3}$/.test(row.statement_currency)) &&
    row.diagnostic_id == null &&
    validateDataProvenance(row, operation)
  );
}

const SCREENING_CACHE_IDENTITY_KEYS = [
  "schema_version",
  "algorithm_version",
  "ticker",
  "data_source",
  "sma_periods",
  "fii_params",
];

const QUALITY_BROWSER_DERIVED_FIELDS = new Set([
  "p_fv",
  "rank",
  "rank_quality",
  "rank_growth",
  "rank_momentum",
  "rank_value",
  "p_vp_computed",
  "p_vp_score",
  "p_pv_score",
  "total_score",
  "total_rank",
]);

const RESULT_PROVENANCE_KEYS = ["schema_version", "result_canonical", "result_sha256"];

function qualityResultContent(row) {
  const content = { ...(row || {}) };
  delete content.result_provenance;
  return content;
}

function validateQualityResultProvenance(row) {
  const provenance = row?.result_provenance;
  if (
    !hasExactKeys(provenance, RESULT_PROVENANCE_KEYS) ||
    provenance.schema_version !== 1 ||
    typeof provenance.result_canonical !== "string" ||
    !isSha256(provenance.result_sha256)
  ) {
    return false;
  }
  let serverResult;
  try {
    serverResult = JSON.parse(provenance.result_canonical);
  } catch {
    return false;
  }
  return (
    JSON.stringify(canonicalize(serverResult)) ===
    JSON.stringify(canonicalize(qualityResultContent(row)))
  );
}

function validateQualityScreeningIdentity(row, requestPayload, fiiMarketData) {
  if (row.error != null) return row.cache_identity == null;
  const identity = row.cache_identity;
  if (
    !hasExactKeys(identity, SCREENING_CACHE_IDENTITY_KEYS) ||
    identity.schema_version !== SCREENING_CACHE_SCHEMA_VERSION ||
    identity.algorithm_version !== SCREENING_ALGORITHM_VERSION ||
    identity.ticker !== row.ticker ||
    identity.data_source !== row.data_provenance?.provider ||
    !Number.isInteger(identity.sma_periods) ||
    identity.sma_periods < 2 ||
    identity.sma_periods > 20 ||
    (row.type === "fii"
      ? !identity.fii_params ||
        typeof identity.fii_params !== "object" ||
        Array.isArray(identity.fii_params)
      : identity.fii_params != null)
  ) {
    return false;
  }
  if (requestPayload == null) return true;
  const expected = stockSelectionScreeningCacheIdentity(row, requestPayload, fiiMarketData);
  return (
    expected != null &&
    JSON.stringify(canonicalize(identity)) === JSON.stringify(canonicalize(expected))
  );
}

function validateFIIPublishedRatios(row) {
  if (row.type !== "fii") return true;
  const hasModelEvidence = [
    row.annual_dividend,
    row.dividend_growth,
    row.perpetual_growth,
    row.projection_years,
  ].some((value) => value != null);
  if (
    hasModelEvidence &&
    (!(row.annual_dividend > 0) ||
      (row.dividend_growth != null &&
        (!Number.isFinite(row.dividend_growth) || row.dividend_growth <= -1)) ||
      !Number.isFinite(row.perpetual_growth) ||
      row.perpetual_growth <= -1 ||
      row.projection_years !== DEFAULT_STOCK_SELECTION_PROJECTION_YEARS)
  ) {
    return false;
  }
  const valuationFields = ["10y", "5y", "damo"].flatMap((suffix) => [
    row[`coe_${suffix}`],
    row[`pv_${suffix}`],
    row[`p_pv_${suffix}`],
  ]);
  if (!hasModelEvidence) {
    return [...valuationFields, row.avg_p_pv].every((value) => value == null);
  }
  const ratios = [];
  for (const suffix of ["10y", "5y", "damo"]) {
    const publishedCoe = row[`coe_${suffix}`];
    const presentValue = row[`pv_${suffix}`];
    const ratio = row[`p_pv_${suffix}`];
    if (publishedCoe == null) {
      if (presentValue != null || ratio != null) return false;
      continue;
    }
    if (!Number.isFinite(publishedCoe)) return false;
    const modelValue = fiiHModelPresentValue(
      row.annual_dividend,
      publishedCoe,
      row.perpetual_growth,
      row.dividend_growth,
      row.projection_years
    );
    const expectedPresentValue = publishedPositiveValue(modelValue, 2);
    const expectedRatio = publishedPositiveRatio(row.price, expectedPresentValue, 4);
    if (presentValue !== expectedPresentValue || ratio !== expectedRatio) return false;
    if (ratio != null) ratios.push(ratio);
  }
  const expectedAverage = publishedPositiveAverage(ratios, 4);
  return expectedAverage == null ? row.avg_p_pv == null : row.avg_p_pv === expectedAverage;
}

function validateQualityRows(rows, requestPayload = null, fiiMarketData = null) {
  if (!Array.isArray(rows)) return "Results are not a list.";
  const seen = new Set();
  for (const row of rows) {
    if (
      Object.prototype.hasOwnProperty.call(row || {}, "model") ||
      Object.keys(row || {}).some((key) => QUALITY_BROWSER_DERIVED_FIELDS.has(key)) ||
      !validateQualityResultProvenance(row) ||
      !validateCommonRow(row, seen, QUALITY_NUMERIC_FIELDS, "quality") ||
      !validateQualityScreeningIdentity(row, requestPayload, fiiMarketData)
    )
      return "A quality result row is malformed.";
    if (
      row.error &&
      (QUALITY_NUMERIC_FIELDS.some((field) => row[field] != null) ||
        [
          row.currency,
          row.statement_currency,
          row.sector,
          row.segmento,
          row.gestor,
          row.f_breakdown,
          row.data_provenance,
        ].some((value) => value != null))
    )
      return "A quality error row contains success data.";
    if (![row.sector, row.segmento, row.gestor].every(isValidOptionalDisplayText))
      return "A quality result display field is malformed.";
    if (!row.error && row.type === "etf" && row.statement_currency != null)
      return "An ETF quality row contains statement denomination evidence.";
    if (
      !row.error &&
      row.statement_currency !== row.currency &&
      [
        "pe_ratio",
        "peg_ratio",
        "free_cash_flow_yield",
        "ffo_per_share",
        "ffo_momentum",
        "earnings_plus_da_per_share",
        "earnings_plus_da_momentum",
      ].some((field) => row[field] != null)
    )
      return "A quality row contains cross-currency statement metrics.";
    const expectedCriteria = F_SCORE_CRITERION_KEYS[row.type];
    const expectedMaximum = expectedCriteria?.length;
    if (
      !row.error &&
      (expectedMaximum
        ? !Number.isInteger(row.f_score) ||
          row.f_score_max !== expectedMaximum ||
          typeof row.f_breakdown !== "object" ||
          row.f_breakdown == null ||
          Array.isArray(row.f_breakdown) ||
          Object.keys(row.f_breakdown).length !== expectedMaximum ||
          !hasExactKeys(row.f_breakdown, expectedCriteria) ||
          !Object.entries(row.f_breakdown).every(
            ([key, value]) => key.length > 0 && Number.isInteger(value) && [0, 1].includes(value)
          ) ||
          Object.values(row.f_breakdown).reduce((sum, value) => sum + value, 0) !== row.f_score ||
          row.f_score < 0 ||
          row.f_score > expectedMaximum ||
          (row.f_score_sma != null &&
            (!Number.isFinite(row.f_score_sma) ||
              row.f_score_sma < 0 ||
              row.f_score_sma > expectedMaximum))
        : [row.f_score, row.f_score_max, row.f_breakdown, row.f_score_sma].some(
            (value) => value != null
          ))
    )
      return "A quality result score is malformed.";
    if (!row.error && !validateFIIPublishedRatios(row))
      return "A quality FII valuation ratio is malformed.";
  }
  return null;
}

export function validateQualityResultRow(row) {
  return validateQualityRows([row]) == null;
}

export function validateLiveQualityResultRow(row, requestPayload, fiiMarketData) {
  return validateQualityRows([row], requestPayload, fiiMarketData) == null;
}

export async function verifyQualityResultHash(row) {
  if (!validateQualityResultProvenance(row)) return false;
  const provenance = row.result_provenance;
  return (await sha256Text(provenance.result_canonical)) === provenance.result_sha256;
}

export async function verifyQualityResultHashes(value) {
  if (!Array.isArray(value?.results) || value.results.length === 0) return false;
  const verified = await Promise.all(value.results.map(verifyQualityResultHash));
  return verified.every(Boolean);
}

function percentile(values, quantile) {
  const sorted = [...values].sort((left, right) => left - right);
  const position = (sorted.length - 1) * quantile;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const lower = sorted[lowerIndex];
  const upper = sorted[upperIndex];
  const fraction = position - lowerIndex;
  return fraction >= 0.5
    ? upper - (upper - lower) * (1 - fraction)
    : lower + (upper - lower) * fraction;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function validatePeHistory(history, row) {
  if (history == null) return true;
  const expectedFields = ["current", "current_percentile", "median", "p25", "p75", "values"];
  if (
    row.type !== "stock" ||
    !history ||
    typeof history !== "object" ||
    Array.isArray(history) ||
    JSON.stringify(Object.keys(history).sort()) !== JSON.stringify(expectedFields) ||
    !Array.isArray(history.values) ||
    history.values.length < 3 ||
    !history.values.every((value) => Number.isFinite(value) && value > 0 && value <= 1000)
  ) {
    return false;
  }
  const expectedQuantiles = {
    p25: publishedFiniteValue(percentile(history.values, 0.25), 2),
    median: publishedFiniteValue(median(history.values), 2),
    p75: publishedFiniteValue(percentile(history.values, 0.75), 2),
  };
  if (
    !Object.entries(expectedQuantiles).every(
      ([field, expected]) => Number.isFinite(history[field]) && history[field] === expected
    ) ||
    (history.current == null) !== (history.current_percentile == null)
  ) {
    return false;
  }
  if (history.current == null) return true;
  const current = history.current;
  const expectedPercentile = publishedFiniteValue(
    (history.values.filter((value) => value < current).length +
      0.5 * history.values.filter((value) => value === current).length) /
      history.values.length,
    2
  );
  return (
    current > 0 &&
    current <= 1000 &&
    current === row.pe_ratio &&
    history.current_percentile >= 0 &&
    history.current_percentile <= 1 &&
    history.current_percentile === expectedPercentile
  );
}

function expectedExcessReturnFairValue(row, projectionYears) {
  if (row.model !== "excess_return") return { valid: true, fairValue: null };
  if (!Number.isInteger(projectionYears) || projectionYears < 1 || projectionYears > 50)
    return { valid: false, fairValue: null };
  if (
    !Number.isFinite(row.book_value_per_share) ||
    !(row.book_value_per_share > 0) ||
    !Number.isFinite(row.normalized_roe) ||
    !Number.isFinite(row.cost_of_equity) ||
    !Number.isFinite(row.retention_ratio) ||
    row.retention_ratio < 0 ||
    row.retention_ratio > 1 ||
    !(1 + row.cost_of_equity > 0)
  )
    return { valid: false, fairValue: null };
  let projectedBook = row.book_value_per_share;
  let presentValueExcess = 0;
  for (let year = 1; year <= projectionYears; year += 1) {
    const fade = (year - 1) / Math.max(projectionYears - 1, 1);
    const roe = row.normalized_roe * (1 - fade) + row.cost_of_equity * fade;
    const growthFactor = 1 + roe * row.retention_ratio;
    const discountFactor = (1 + row.cost_of_equity) ** year;
    presentValueExcess += ((roe - row.cost_of_equity) * projectedBook) / discountFactor;
    projectedBook *= growthFactor;
    if (
      !(growthFactor > 0) ||
      !(discountFactor > 0) ||
      !Number.isFinite(presentValueExcess) ||
      !Number.isFinite(projectedBook) ||
      !(projectedBook > 0)
    )
      return { valid: false, fairValue: null };
  }
  const totalValue = row.book_value_per_share + presentValueExcess;
  if (!Number.isFinite(totalValue) || !(totalValue > 0)) return { valid: true, fairValue: null };
  return { valid: true, fairValue: publishedPositiveValue(totalValue, 2) };
}

const SCENARIO_GROWTH_DELTA = 0.25;
const SCENARIO_COE_DELTA = 0.05;
const SCENARIO_CAP_DELTA = 0.25;

function fcfePresentValue(fcfe, growthRate, costOfEquity, perpetualGrowth, years) {
  if (
    ![fcfe, growthRate, costOfEquity, perpetualGrowth].every(Number.isFinite) ||
    !Number.isInteger(years) ||
    years < 1 ||
    costOfEquity <= -1
  )
    return null;
  let projected = fcfe;
  let presentValue = 0;
  for (let year = 1; year <= years; year += 1) {
    const fade = (year - 1) / Math.max(years - 1, 1);
    const growth = growthRate * (1 - fade) + perpetualGrowth * fade;
    if (growth <= -1) return null;
    projected *= 1 + growth;
    presentValue += projected / (1 + costOfEquity) ** year;
    if (!Number.isFinite(projected) || !Number.isFinite(presentValue)) return null;
  }
  const denominator = costOfEquity - perpetualGrowth;
  if (denominator <= 0.005) return null;
  const terminalValue = (projected * (1 + perpetualGrowth)) / denominator;
  const totalValue = presentValue + terminalValue / (1 + costOfEquity) ** years;
  return Number.isFinite(totalValue) ? totalValue : null;
}

function scenarioFadeHorizons(years, bearGrowth, bullGrowth, terminalGrowth) {
  const shortHorizon = Math.max(1, Math.trunc(years * (1 - SCENARIO_CAP_DELTA)));
  const longHorizon = Math.max(1, Math.ceil(years * (1 + SCENARIO_CAP_DELTA)));
  const bearYears =
    bearGrowth < terminalGrowth ? longHorizon : bearGrowth > terminalGrowth ? shortHorizon : years;
  const bullYears =
    bullGrowth > terminalGrowth ? longHorizon : bullGrowth < terminalGrowth ? shortHorizon : years;
  return [bearYears, bullYears];
}

function publishedFairValueIdentity(price, value) {
  const fairValue = publishedPositiveValue(value, 2);
  return publishedPositiveRatio(price, fairValue, 3) == null ? null : fairValue;
}

function expectedIntrinsicFairValues(row, requestPayload) {
  const projectionYears = requestPayload?.projection_years;
  const perpetualGrowth = requestPayload?.perpetual_growth_rate;
  const brGrowth = requestPayload?.br_growth_rate;
  const scenariosEnabled = requestPayload?.scenarios_enabled;
  if (row.model === "excess_return") {
    const projection = expectedExcessReturnFairValue(row, projectionYears);
    return {
      ...projection,
      fairValue:
        projection.fairValue == null
          ? null
          : publishedFairValueIdentity(row.price, projection.fairValue),
      bearValue: null,
      bullValue: null,
    };
  }
  if (row.model === "fcfe") {
    if (
      ![row.fcfe, row.fcfe_growth, row.cost_of_equity, row.fcfe_shares].every(Number.isFinite) ||
      !(row.fcfe_shares > 0)
    )
      return { valid: false, fairValue: null, bearValue: null, bullValue: null };
    const presentValue = fcfePresentValue(
      row.fcfe,
      row.fcfe_growth,
      row.cost_of_equity,
      perpetualGrowth,
      projectionYears
    );
    const fairValue = publishedFairValueIdentity(row.price, presentValue / row.fcfe_shares);
    if (fairValue == null || !scenariosEnabled)
      return { valid: true, fairValue, bearValue: null, bullValue: null };
    const growthDelta = Math.abs(row.fcfe_growth) * SCENARIO_GROWTH_DELTA;
    const bearGrowth = row.fcfe_growth - growthDelta;
    const bullGrowth = row.fcfe_growth + growthDelta;
    const coeDelta = Math.abs(row.cost_of_equity) * SCENARIO_COE_DELTA;
    const [bearYears, bullYears] = scenarioFadeHorizons(
      projectionYears,
      bearGrowth,
      bullGrowth,
      perpetualGrowth
    );
    const bearValue = publishedFairValueIdentity(
      row.price,
      fcfePresentValue(
        row.fcfe,
        bearGrowth,
        row.cost_of_equity + coeDelta,
        perpetualGrowth,
        bearYears
      ) / row.fcfe_shares
    );
    const bullValue = publishedFairValueIdentity(
      row.price,
      fcfePresentValue(
        row.fcfe,
        bullGrowth,
        row.cost_of_equity - coeDelta,
        perpetualGrowth,
        bullYears
      ) / row.fcfe_shares
    );
    return { valid: true, fairValue, bearValue, bullValue };
  }
  if (row.model === "ddm") {
    if (
      !Number.isFinite(row.annual_dividend) ||
      !Number.isFinite(row.cost_of_equity) ||
      (row.dividend_growth != null &&
        (!Number.isFinite(row.dividend_growth) || row.dividend_growth <= -1))
    )
      return { valid: false, fairValue: null, bearValue: null, bullValue: null };
    const longGrowth = row.ticker.endsWith(".SA") ? brGrowth : perpetualGrowth;
    const presentValue = fiiHModelPresentValue(
      row.annual_dividend,
      row.cost_of_equity,
      longGrowth,
      row.dividend_growth,
      projectionYears
    );
    const fairValue = publishedFairValueIdentity(row.price, presentValue);
    if (fairValue == null || !scenariosEnabled)
      return { valid: true, fairValue, bearValue: null, bullValue: null };
    const shortGrowth = row.dividend_growth ?? longGrowth;
    const growthDelta = Math.abs(shortGrowth) * SCENARIO_GROWTH_DELTA;
    const bearGrowth = row.dividend_growth == null ? longGrowth : shortGrowth - growthDelta;
    const bullGrowth = row.dividend_growth == null ? longGrowth : shortGrowth + growthDelta;
    const coeDelta = Math.abs(row.cost_of_equity) * SCENARIO_COE_DELTA;
    const [bearYears, bullYears] = scenarioFadeHorizons(
      projectionYears,
      bearGrowth,
      bullGrowth,
      longGrowth
    );
    const bearValue = publishedFairValueIdentity(
      row.price,
      fiiHModelPresentValue(
        row.annual_dividend,
        row.cost_of_equity + coeDelta,
        longGrowth,
        bearGrowth,
        bearYears
      )
    );
    const bullValue = publishedFairValueIdentity(
      row.price,
      fiiHModelPresentValue(
        row.annual_dividend,
        row.cost_of_equity - coeDelta,
        longGrowth,
        bullGrowth,
        bullYears
      )
    );
    return { valid: true, fairValue, bearValue, bullValue };
  }
  return { valid: true, fairValue: null, bearValue: null, bullValue: null };
}

function validateValuationRequest(requestPayload) {
  const undervaluedThreshold = requestPayload?.undervalued_threshold;
  const overvaluedThreshold = requestPayload?.overvalued_threshold;
  const scenariosEnabled = requestPayload?.scenarios_enabled;
  const projectionYears = requestPayload?.projection_years;
  const perpetualGrowth = requestPayload?.perpetual_growth_rate;
  const brGrowth = requestPayload?.br_growth_rate;
  if (!Number.isFinite(undervaluedThreshold) || !(undervaluedThreshold > 0)) {
    return 'Valuation request field "undervalued_threshold" must be a finite number greater than 0.';
  }
  if (!Number.isFinite(overvaluedThreshold) || !(overvaluedThreshold < 2)) {
    return 'Valuation request field "overvalued_threshold" must be a finite number less than 2.';
  }
  if (!(undervaluedThreshold < overvaluedThreshold)) {
    return 'Valuation request field "undervalued_threshold" must be less than "overvalued_threshold".';
  }
  if (typeof scenariosEnabled !== "boolean") {
    return 'Valuation request field "scenarios_enabled" must be true or false.';
  }
  if (!Number.isInteger(projectionYears) || projectionYears < 1 || projectionYears > 50) {
    return 'Valuation request field "projection_years" must be an integer from 1 to 50.';
  }
  if (!Number.isFinite(perpetualGrowth) || perpetualGrowth < -0.05 || perpetualGrowth > 0.1) {
    return 'Valuation request field "perpetual_growth_rate" must be a finite decimal from -0.05 to 0.10.';
  }
  if (!Number.isFinite(brGrowth) || brGrowth < -0.05 || brGrowth > 0.2) {
    return 'Valuation request field "br_growth_rate" must be a finite decimal from -0.05 to 0.20.';
  }
  return null;
}

function validateValuationRows(rows, requestPayload, marketData) {
  if (!Array.isArray(rows)) return "Results are not a list.";
  const requestError = validateValuationRequest(requestPayload);
  if (requestError) return requestError;
  const undervaluedThreshold = requestPayload.undervalued_threshold;
  const overvaluedThreshold = requestPayload.overvalued_threshold;
  const scenariosEnabled = requestPayload.scenarios_enabled;
  const seen = new Set();
  const expectedModels = {
    stock: "fcfe",
    financial: "excess_return",
    reit: "ddm",
    fii: "ddm",
    etf: "none",
  };
  const requiredModelInputs = {
    fcfe: ["beta", "cost_of_equity", "fcfe", "fcfe_growth", "fcfe_shares", "net_income"],
    ddm: ["beta", "cost_of_equity", "annual_dividend"],
    excess_return: [
      "beta",
      "cost_of_equity",
      "book_value_per_share",
      "normalized_roe",
      "retention_ratio",
      "roe",
      "excess_return_spread",
    ],
    none: [],
  };
  const intrinsicModelInputs = [
    "beta",
    "cost_of_equity",
    "fcfe",
    "fcfe_growth",
    "fcfe_shares",
    "net_income",
    "annual_dividend",
    "dividend_growth",
    "book_value_per_share",
    "normalized_roe",
    "retention_ratio",
    "roe",
    "excess_return_spread",
  ];
  for (const row of rows) {
    if (!validateCommonRow(row, seen, VALUATION_NUMERIC_FIELDS, "valuation"))
      return "A valuation result row is malformed.";
    if (
      row.error &&
      (row.signal !== "unknown" ||
        VALUATION_NUMERIC_FIELDS.some((field) => row[field] != null) ||
        [row.currency, row.statement_currency, row.pe_history, row.data_provenance].some(
          (value) => value != null
        ))
    )
      return "A valuation error row contains success data.";
    const requestedModel = requestPayload?.model_overrides?.[row.ticker] || "auto";
    const expectedModel =
      row.type === "etf"
        ? "none"
        : requestedModel === "auto"
          ? expectedModels[row.type]
          : requestedModel;
    const intrinsicProjection = expectedIntrinsicFairValues(row, requestPayload);
    if (!row.error && expectedModel !== row.model)
      return "A valuation row has an inconsistent model.";
    if (
      !row.error &&
      ["fcfe", "excess_return"].includes(row.model) &&
      row.statement_currency !== row.currency
    )
      return "A valuation row contains cross-currency statement model inputs.";
    if (!row.error && row.type === "etf" && row.statement_currency != null)
      return "An ETF valuation row contains statement denomination evidence.";
    if (
      !row.error &&
      row.model === "ddm" &&
      row.statement_currency !== row.currency &&
      [
        "price_to_book",
        "tangible_book_per_share",
        "price_to_tangible_book",
        "ffo_per_share",
        "p_ffo",
        "earnings_plus_da_per_share",
        "p_earnings_plus_da",
      ].some((field) => row[field] != null)
    )
      return "A valuation row contains cross-currency statement diagnostics.";
    if (
      !row.error &&
      row.type === "etf" &&
      (row.signal !== "n/a" ||
        row.fair_value != null ||
        row.price_to_fair_value != null ||
        row.fair_value_bear != null ||
        row.fair_value_bull != null ||
        row.pfv_bear != null ||
        row.pfv_bull != null ||
        intrinsicModelInputs.some((field) => row[field] != null))
    )
      return "An ETF valuation row contains prohibited intrinsic-model data.";
    if (
      !row.error &&
      (!requiredModelInputs[row.model] ||
        !requiredModelInputs[row.model].every((field) => Number.isFinite(row[field])) ||
        (row.model === "ddm" && !(row.annual_dividend > 0)) ||
        (row.model === "excess_return" &&
          (!(row.book_value_per_share > 0) ||
            row.excess_return_spread !==
              publishedFiniteValue(row.normalized_roe - row.cost_of_equity, 4))) ||
        !intrinsicProjection.valid)
    )
      return "A valuation row is missing required model inputs.";
    if (
      !row.error &&
      ["fcfe", "ddm", "excess_return"].includes(row.model) &&
      row.cost_of_equity !==
        publishedValuationCostOfEquity(
          row.beta,
          row.ticker,
          marketData?.us_risk_free_rate,
          marketData?.us_erp,
          marketData?.br_country_risk
        )
    )
      return "A valuation row has a discount rate inconsistent with market evidence.";
    if (!row.error && !["undervalued", "fair", "overvalued", "n/a"].includes(row.signal))
      return "A valuation row has an invalid signal.";
    if (!row.error) {
      if (
        ["fcfe", "ddm", "excess_return"].includes(row.model) &&
        row.fair_value !== intrinsicProjection.fairValue
      )
        return `A ${row.model} row is inconsistent with its published model inputs.`;
      if (row.fair_value == null) {
        if (row.price_to_fair_value != null || row.signal !== "n/a")
          return "A valuation row has inconsistent unavailable valuation data.";
      } else {
        if (
          !(row.fair_value > 0) ||
          !Number.isFinite(row.price_to_fair_value) ||
          row.price_to_fair_value !== publishedPositiveRatio(row.price, row.fair_value, 3)
        )
          return "A valuation row has inconsistent price-to-fair-value data.";
        const expectedSignal =
          row.price_to_fair_value < undervaluedThreshold
            ? "undervalued"
            : row.price_to_fair_value > overvaluedThreshold
              ? "overvalued"
              : "fair";
        if (row.signal !== expectedSignal)
          return "A valuation row has a signal inconsistent with the request thresholds.";
      }
      const scenarios = [
        ["bear", row.fair_value_bear, row.pfv_bear, intrinsicProjection.bearValue],
        ["bull", row.fair_value_bull, row.pfv_bull, intrinsicProjection.bullValue],
      ];
      if (
        !scenariosEnabled &&
        scenarios.some(([, fairValue, ratio]) => fairValue != null || ratio != null)
      )
        return "A valuation row contains scenarios disabled by the request.";
      for (const [label, scenarioFairValue, scenarioRatio, expectedScenarioValue] of scenarios) {
        if ((scenarioFairValue == null) !== (scenarioRatio == null))
          return `A valuation row has an incomplete ${label} scenario.`;
        if (scenarioFairValue == null) {
          if (expectedScenarioValue != null)
            return `A valuation row omits the expected ${label} scenario.`;
          continue;
        }
        if (
          row.fair_value == null ||
          !(scenarioFairValue > 0) ||
          !(scenarioRatio > 0) ||
          scenarioFairValue !== expectedScenarioValue ||
          scenarioRatio !== publishedPositiveRatio(row.price, scenarioFairValue, 3) ||
          (label === "bear" && scenarioFairValue > row.fair_value) ||
          (label === "bull" && scenarioFairValue < row.fair_value)
        )
          return `A valuation row has an inconsistent ${label} scenario.`;
      }
      if (
        row.fair_value_bear != null &&
        row.fair_value_bull != null &&
        row.fair_value_bear > row.fair_value_bull
      )
        return "A valuation row has an inverted scenario range.";
    }
    if (!validatePeHistory(row.pe_history, row))
      return "A valuation row has malformed P/E history.";
  }
  return null;
}

export function hasInvalidCurrentPriceAge(row) {
  const observations = row?.data_provenance?.observations;
  if (!observations || typeof observations !== "object" || Array.isArray(observations)) return true;
  const currentPriceEntries = Object.entries(observations).filter(([key]) =>
    isCurrentPriceObservationKey(key)
  );
  return (
    currentPriceEntries.length === 0 ||
    currentPriceEntries.some(
      ([, entry]) => !isValidTimestamp(entry?.as_of, CURRENT_PRICE_MAX_AGE_MS)
    )
  );
}

function validateRequestedCohort(value) {
  const tickers = value?._request_payload?.tickers;
  const requestedProvider = value?._request_payload?.data_source;
  if (
    !Array.isArray(tickers) ||
    tickers.length === 0 ||
    new Set(tickers).size !== tickers.length ||
    !tickers.every((ticker) => typeof ticker === "string" && ticker.length > 0) ||
    !["yfinance", "sharadar"].includes(requestedProvider) ||
    !tickers.every((ticker) =>
      isStockSelectionTickerSupportedForSource(ticker, requestedProvider)
    ) ||
    tickers.length !== value.results.length
  ) {
    return false;
  }
  return tickers.every((ticker, index) => {
    const row = value.results[index];
    if (row?.ticker !== ticker) return false;
    if (row.error) return true;
    const expectedProvider = row.type === "fii" ? "yfinance" : requestedProvider;
    return row.data_provenance?.provider === expectedProvider;
  });
}

function validateSelectionRequestBinding(value) {
  const selection = value?._selection_payload;
  const request = value?._request_payload;
  const cohort = stockSelectionSelectionCohort(selection, value?.universe_provenance);
  return (
    Array.isArray(cohort) &&
    JSON.stringify(cohort) === JSON.stringify(request?.tickers) &&
    selection?.dataSource === request?.data_source &&
    selection?.smaPeriods === request?.sma_periods
  );
}

function validateObservedMarketEntry(entry) {
  if (entry?.status !== "observed" || !validateObservation(entry, { sourceFetchedAt: true }))
    return false;
  return Date.parse(entry.source_fetched_at) <= Date.parse(entry.retrieved_at);
}

function equalsOldestTimestamp(value, candidates) {
  const timestamp = Date.parse(value || "");
  const parsed = candidates.map((candidate) => Date.parse(candidate || ""));
  return (
    Number.isFinite(timestamp) &&
    parsed.length > 0 &&
    parsed.every(Number.isFinite) &&
    timestamp === Math.min(...parsed)
  );
}

function validateMarketData(value, rows) {
  if (!Array.isArray(rows)) return false;
  if (value?.status === "not_required") {
    return (
      hasExactKeys(value, ["status", "fetched_at", "provenance"]) &&
      rows.every((row) => row.error || row.type === "etf") &&
      value.fetched_at == null &&
      hasExactKeys(value.provenance, [])
    );
  }
  if (value?.status === "unavailable") {
    return (
      hasExactKeys(value, ["status", "diagnostic_id", "fetched_at", "provenance"]) &&
      /^[a-f0-9]{12}$/.test(value.diagnostic_id || "") &&
      rows.every((row) => row.error || row.type === "etf") &&
      value.fetched_at == null &&
      hasExactKeys(value.provenance, [])
    );
  }
  const provenance = value?.provenance;
  const needsBrazil = rows.some(
    (row) => !["etf", "unknown"].includes(row.type) && row.ticker.endsWith(".SA")
  );
  if (
    value?.status !== "observed" ||
    !hasExactKeys(value, [
      "status",
      "us_risk_free_rate",
      "us_erp",
      "br_country_risk",
      "br_risk_free_rate",
      "fetched_at",
      "provenance",
    ]) ||
    !hasExactKeys(provenance, [
      "us_risk_free_rate",
      "us_erp",
      "br_country_risk",
      "br_risk_free_rate",
    ]) ||
    !Number.isFinite(value?.us_risk_free_rate) ||
    value.us_risk_free_rate <= 0 ||
    !Number.isFinite(value?.us_erp) ||
    value.us_erp <= 0 ||
    !Number.isFinite(value?.br_country_risk) ||
    value.br_country_risk < 0 ||
    !isValidTimestamp(value?.fetched_at) ||
    !validateObservedMarketEntry(provenance?.us_risk_free_rate) ||
    !validateObservedMarketEntry(provenance?.us_erp)
  ) {
    return false;
  }
  const brazilEvidenceIsValid = needsBrazil
    ? value.br_country_risk > 0 && validateObservedMarketEntry(provenance?.br_country_risk)
    : value.br_country_risk === 0 &&
      hasExactKeys(provenance?.br_country_risk, [
        "status",
        "source",
        "retrieved_at",
        "source_fetched_at",
        "sha256",
      ]) &&
      provenance.br_country_risk.status === "not_required" &&
      ["source", "retrieved_at", "source_fetched_at", "sha256"].every(
        (field) => provenance.br_country_risk[field] == null
      );
  const brRiskFreeEvidence = provenance?.br_risk_free_rate;
  const brRiskFreeEvidenceIsValid =
    brRiskFreeEvidence?.status === "observed"
      ? Number.isFinite(value.br_risk_free_rate) &&
        value.br_risk_free_rate >= 0 &&
        validateObservedMarketEntry(brRiskFreeEvidence)
      : needsBrazil
        ? value.br_risk_free_rate == null &&
          hasExactKeys(brRiskFreeEvidence, [
            "status",
            "source",
            "retrieved_at",
            "source_fetched_at",
            "sha256",
            "reason",
          ]) &&
          brRiskFreeEvidence?.status === "unavailable" &&
          typeof brRiskFreeEvidence.source === "string" &&
          brRiskFreeEvidence.source.length > 0 &&
          isValidTimestamp(brRiskFreeEvidence.retrieved_at) &&
          brRiskFreeEvidence.source_fetched_at == null &&
          brRiskFreeEvidence.sha256 == null &&
          brRiskFreeEvidence.reason === "provider_unavailable"
        : value.br_risk_free_rate == null &&
          hasExactKeys(brRiskFreeEvidence, [
            "status",
            "source",
            "retrieved_at",
            "source_fetched_at",
            "sha256",
          ]) &&
          brRiskFreeEvidence.status === "not_required" &&
          ["source", "retrieved_at", "source_fetched_at", "sha256"].every(
            (field) => brRiskFreeEvidence[field] == null
          );
  const requiredSourceTimes = [
    provenance.us_risk_free_rate.source_fetched_at,
    provenance.us_erp.source_fetched_at,
    ...(needsBrazil ? [provenance.br_country_risk?.source_fetched_at] : []),
  ];
  return (
    brazilEvidenceIsValid &&
    brRiskFreeEvidenceIsValid &&
    equalsOldestTimestamp(value.fetched_at, requiredSourceTimes)
  );
}

function valuationMarketHasCausalTimestampInversion(value) {
  if (value?.status !== "observed" || !value.provenance || typeof value.provenance !== "object")
    return false;
  return Object.values(value.provenance).some(
    (entry) =>
      entry?.status === "observed" &&
      Number.isFinite(Date.parse(entry.source_fetched_at || "")) &&
      Number.isFinite(Date.parse(entry.retrieved_at || "")) &&
      Date.parse(entry.source_fetched_at) > Date.parse(entry.retrieved_at)
  );
}

function validateValuationSourceTimestamp(value) {
  const candidates = [];
  for (const row of value.results) {
    if (row.error) continue;
    const provenance = row.data_provenance;
    if (provenance.provider === "sharadar") {
      candidates.push(...provenance.source_observations.map((entry) => entry.source_fetched_at));
    } else {
      candidates.push(...Object.values(provenance.observations).map((entry) => entry.retrieved_at));
    }
  }
  if (value.market_data?.status === "observed") candidates.push(value.market_data.fetched_at);
  return candidates.length === 0 || equalsOldestTimestamp(value.source_fetched_at, candidates);
}

function hasMatchingOverrideProvenance(provenance, field, requestedValue) {
  const status = provenance?.[field]?.status;
  return requestedValue == null ? status !== "user_override" : status === "user_override";
}

function validateFIIModelIdentity(value, rows, requestPayload) {
  const requested = requestPayload?.fii_params;
  if (
    requested != null &&
    (!requested || typeof requested !== "object" || Array.isArray(requested))
  ) {
    return false;
  }
  const overrides = requested ?? {};
  const overrideFields = ["coe_10y", "coe_5y", "coe_damo", "beta_re", "perpetual_growth"];
  if (
    overrideFields.some((field) => overrides[field] != null && !Number.isFinite(overrides[field]))
  ) {
    return false;
  }
  const provenance = value.provenance;
  if (
    !overrideFields.every((field) =>
      hasMatchingOverrideProvenance(provenance, field, overrides[field])
    ) ||
    value.perpetual_growth !== (overrides.perpetual_growth ?? DEFAULT_BR_FII_PERPETUAL_GROWTH) ||
    value.beta_re !== (overrides.beta_re ?? null) ||
    value.coe_10y !== (overrides.coe_10y ?? null) ||
    value.coe_5y !== (overrides.coe_5y ?? null)
  ) {
    return false;
  }
  const expectedSummaryDamo =
    overrides.coe_damo ??
    (overrides.beta_re == null ? null : value.us_rf + overrides.beta_re * value.us_erp + value.erp);
  if (value.coe_damo !== expectedSummaryDamo) return false;

  for (const row of rows.filter((candidate) => !candidate.error && candidate.type === "fii")) {
    const hasModelEvidence = [
      row.annual_dividend,
      row.dividend_growth,
      row.perpetual_growth,
      row.projection_years,
    ].some((entry) => entry != null);
    if (
      hasModelEvidence &&
      (row.perpetual_growth !== value.perpetual_growth ||
        row.projection_years !== DEFAULT_STOCK_SELECTION_PROJECTION_YEARS)
    ) {
      return false;
    }
    if (
      overrides.beta_re != null &&
      hasModelEvidence &&
      (!Number.isFinite(row.beta) || row.beta !== overrides.beta_re)
    )
      return false;
    for (const suffix of ["10y", "5y"]) {
      const expectedCoe = overrides[`coe_${suffix}`] ?? null;
      const publishedExpectedCoe =
        expectedCoe == null ? null : publishedFiniteValue(expectedCoe, 6);
      if (
        hasModelEvidence &&
        (publishedExpectedCoe == null
          ? row[`coe_${suffix}`] != null
          : row[`coe_${suffix}`] !== publishedExpectedCoe)
      ) {
        return false;
      }
    }
    if (hasModelEvidence) {
      const beta = overrides.beta_re ?? row.beta;
      const expectedDamo =
        overrides.coe_damo ??
        (Number.isFinite(beta) ? value.us_rf + beta * value.us_erp + value.erp : null);
      const publishedExpectedDamo =
        expectedDamo == null ? null : publishedFiniteValue(expectedDamo, 6);
      if (
        publishedExpectedDamo == null
          ? row.coe_damo != null
          : row.coe_damo !== publishedExpectedDamo
      ) {
        return false;
      }
    }
  }
  return true;
}

function validateFIIMarketData(value, rows, requestPayload) {
  const needsFII = rows.some((row) => row.type === "fii");
  if (!needsFII) return value == null;
  const provenance = value?.provenance;
  const requiredSourceTimes = [
    provenance?.us_rf?.source_fetched_at,
    provenance?.us_erp?.source_fetched_at,
    provenance?.erp?.source_fetched_at,
  ];
  return (
    Number.isFinite(value?.us_rf) &&
    value.us_rf > 0 &&
    Number.isFinite(value?.us_erp) &&
    value.us_erp > 0 &&
    Number.isFinite(value?.erp) &&
    value.erp > 0 &&
    Number.isFinite(value?.perpetual_growth) &&
    isValidTimestamp(value?.fetched_at) &&
    validateObservedMarketEntry(provenance?.us_rf) &&
    validateObservedMarketEntry(provenance?.us_erp) &&
    validateObservedMarketEntry(provenance?.erp) &&
    equalsOldestTimestamp(value.fetched_at, requiredSourceTimes) &&
    validateFIIModelIdentity(value, rows, requestPayload)
  );
}

function validateRequestProvenance(value, operation) {
  return (
    value?.schema_version === 1 &&
    value?.operation === operation &&
    typeof value?.request_id === "string" &&
    value.request_id.length > 0 &&
    typeof value?.request_canonical === "string" &&
    value.request_canonical.length > 0 &&
    isSha256(value?.request_sha256)
  );
}

function validateUniverseProvenance(
  entries,
  requestedIndexEntries,
  requestedFiiEvidence,
  selectedSources
) {
  if (!Array.isArray(entries)) return false;
  const indexEntries = entries.filter((entry) => typeof entry?.index === "string");
  const fiiEntries = entries.filter((entry) => Array.isArray(entry?.selected_managers));
  const requestedEntries = requestedIndexEntries ?? [];
  if (
    !Array.isArray(requestedEntries) ||
    JSON.stringify(canonicalize(indexEntries)) !== JSON.stringify(canonicalize(requestedEntries))
  )
    return false;
  const requestedManagers = (selectedSources ?? [])
    .filter((source) => typeof source === "string" && source.startsWith("fii:"))
    .map((source) => source.slice(4));
  if (requestedManagers.length === 0) {
    if (requestedFiiEvidence != null || fiiEntries.length !== 0) return false;
  } else if (
    fiiEntries.length !== 1 ||
    !requestedFiiEvidence ||
    !validateFIIManagerArtifactFields(requestedFiiEvidence, { requireSelected: true }) ||
    JSON.stringify(requestedFiiEvidence.selected_managers) !== JSON.stringify(requestedManagers) ||
    JSON.stringify(canonicalize(fiiEntries[0])) !==
      JSON.stringify(canonicalize(requestedFiiEvidence))
  ) {
    return false;
  }
  return entries.every((entry) => {
    if (!entry || typeof entry !== "object" || typeof entry.source !== "string") return false;
    if (typeof entry.index === "string") {
      return (
        entry.schema_version === 2 &&
        ["sp500", "nasdaq100"].includes(entry.index) &&
        entry.status === "observed" &&
        entry.source ===
          {
            sp500: "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
            nasdaq100: "https://en.wikipedia.org/wiki/Nasdaq-100",
          }[entry.index] &&
        entry.parser_version === "wikipedia-constituent-table-v5" &&
        entry.cache_ttl_hours === 24 &&
        isValidTimestamp(entry.fetched_at) &&
        Number.isInteger(entry.membership_count) &&
        isSupportedIndexMembershipCount(entry.index, entry.membership_count) &&
        Array.isArray(entry.tickers) &&
        entry.membership_count === entry.tickers.length &&
        new Set(entry.tickers).size === entry.tickers.length &&
        entry.tickers.every(
          (ticker) => typeof ticker === "string" && /^[A-Z0-9][A-Z0-9.^-]{0,19}$/.test(ticker)
        ) &&
        isSha256(entry.artifact_sha256)
      );
    }
    return validateFIIManagerArtifactFields(entry, { requireSelected: true });
  });
}

function validateRequestKeys(value, operation) {
  if (!value?._request_payload || typeof value._request_payload !== "object") return false;
  const keyOperation = operation === "screen_stream" ? "screen" : operation;
  return value._request_key === stockSelectionRequestKey(keyOperation, value._request_payload);
}

export function validatePersistedQualityResult(value) {
  if (!value || typeof value !== "object")
    return { valid: false, reason: "No saved quality result." };
  if (!Array.isArray(value.results)) return { valid: false, reason: "Results are not a list." };
  if (value.status !== "complete")
    return { valid: false, reason: "Saved quality run is incomplete." };
  if (!value.meta || typeof value.meta !== "object" || Array.isArray(value.meta))
    return { valid: false, reason: 'Saved quality field "meta" must be an object.' };
  if (!Number.isInteger(value.meta.total) || value.meta.total < 0)
    return {
      valid: false,
      reason: 'Saved quality field "meta.total" must be a non-negative integer.',
    };
  if (!Number.isInteger(value.meta.cache_hits) || value.meta.cache_hits < 0)
    return {
      valid: false,
      reason: 'Saved quality field "meta.cache_hits" must be a non-negative integer.',
    };
  if (!Number.isInteger(value.meta.computed) || value.meta.computed < 0)
    return {
      valid: false,
      reason: 'Saved quality field "meta.computed" must be a non-negative integer.',
    };
  if (value.meta.cache_hits + value.meta.computed !== value.meta.total)
    return {
      valid: false,
      reason: 'Saved quality counters must satisfy "meta.cache_hits + meta.computed = meta.total".',
    };
  if (value.meta.total !== value.results.length)
    return {
      valid: false,
      reason: 'Saved quality field "meta.total" must equal the number of result rows.',
    };
  if (!validateRequestKeys(value, "screen_stream"))
    return {
      valid: false,
      reason: 'Saved quality field "_request_key" must match "_request_payload".',
    };
  if (
    !value._selection_payload ||
    typeof value._selection_payload !== "object" ||
    Array.isArray(value._selection_payload)
  )
    return { valid: false, reason: 'Saved quality field "_selection_payload" must be an object.' };
  if (value._selection_key !== stockSelectionSelectionKey(value._selection_payload))
    return {
      valid: false,
      reason: 'Saved quality field "_selection_key" must match "_selection_payload".',
    };
  if (!validateSelectionRequestBinding(value))
    return {
      valid: false,
      reason:
        'Saved quality fields "_selection_payload" and "_request_payload" must agree on tickers, provider, and analysis periods.',
    };
  if (!validateRequestedCohort(value))
    return {
      valid: false,
      reason:
        'Saved quality field "_request_payload.tickers" must match the result row order and provider identity.',
    };
  if (value.request_id !== value.request_provenance?.request_id)
    return {
      valid: false,
      reason: 'Saved quality field "request_id" must match "request_provenance.request_id".',
    };
  if (!validateRequestProvenance(value.request_provenance, "screen_stream"))
    return {
      valid: false,
      reason:
        'Saved quality field "request_provenance" must contain the complete screening request identity.',
    };
  if (
    !validateUniverseProvenance(
      value.universe_provenance,
      value._request_payload?.index_universe_provenance,
      value._request_payload?.fii_manager_universe_provenance,
      value._selection_payload?.sources
    )
  )
    return {
      valid: false,
      reason:
        'Saved quality field "universe_provenance" must match the selected universe evidence.',
    };
  if (!validateFIIMarketData(value.fii_market_data, value.results, value._request_payload))
    return {
      valid: false,
      reason:
        'Saved quality field "fii_market_data" must match the requested FII cohort and inputs.',
    };
  if (value.results.some((row) => !isValidTimestamp(row.cached_at)))
    return {
      valid: false,
      reason:
        'Every saved quality field "results[].cached_at" must be a valid non-future timestamp.',
    };
  const rowError = validateQualityRows(
    value.results,
    value._request_payload,
    value.fii_market_data
  );
  if (rowError) return { valid: false, reason: rowError };
  return { valid: true, reason: null };
}

export function isUnboundLegacyStockSelectionResult(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    Array.isArray(value.results) &&
    !Object.hasOwn(value, "_request_key") &&
    !Object.hasOwn(value, "_request_payload")
  );
}

export function isObsoletePersistedQualityResult(value) {
  if (!Array.isArray(value?.results) || value.results.length === 0) return false;

  let sawObsoleteIdentity = false;
  const normalizedRows = [];
  for (const row of value.results) {
    if (row?.error != null) {
      normalizedRows.push(row);
      continue;
    }
    if (!validateQualityResultProvenance(row)) return false;

    const identity = row.cache_identity;
    const expected = stockSelectionScreeningCacheIdentity(
      row,
      value._request_payload,
      value.fii_market_data
    );
    if (
      !hasExactKeys(identity, SCREENING_CACHE_IDENTITY_KEYS) ||
      expected == null ||
      (identity.schema_version === expected.schema_version &&
        identity.algorithm_version === expected.algorithm_version)
    ) {
      return false;
    }

    const normalizedIdentity = {
      ...identity,
      schema_version: expected.schema_version,
      algorithm_version: expected.algorithm_version,
    };
    if (
      JSON.stringify(canonicalize(normalizedIdentity)) !== JSON.stringify(canonicalize(expected))
    ) {
      return false;
    }

    sawObsoleteIdentity = true;
    const normalizedRow = { ...row, cache_identity: normalizedIdentity };
    normalizedRow.result_provenance = {
      ...row.result_provenance,
      result_canonical: JSON.stringify(canonicalize(qualityResultContent(normalizedRow))),
    };
    normalizedRows.push(normalizedRow);
  }

  return (
    sawObsoleteIdentity &&
    validatePersistedQualityResult({ ...value, results: normalizedRows }).valid
  );
}

export function validatePersistedValuationResult(value) {
  if (!value || typeof value !== "object")
    return { valid: false, reason: "No saved valuation result." };
  if (!Array.isArray(value.results)) return { valid: false, reason: "Results are not a list." };
  const requestError = validateValuationRequest(value._request_payload);
  if (requestError) return { valid: false, reason: requestError };
  if (valuationMarketHasCausalTimestampInversion(value.market_data))
    return {
      valid: false,
      reason:
        'Saved valuation field "market_data.provenance.*.retrieved_at" must be at or after "source_fetched_at".',
    };
  if (!validateMarketData(value.market_data, value.results))
    return {
      valid: false,
      reason:
        'Saved valuation field "market_data" must satisfy its status-specific provenance contract.',
    };
  if (!isValidTimestamp(value.source_fetched_at))
    return {
      valid: false,
      reason: 'Saved valuation field "source_fetched_at" must be a valid non-future timestamp.',
    };
  if (!validateValuationSourceTimestamp(value))
    return {
      valid: false,
      reason:
        'Saved valuation field "source_fetched_at" must equal the oldest result-defining source timestamp.',
    };
  const rowError = validateValuationRows(value.results, value._request_payload, value.market_data);
  if (rowError) return { valid: false, reason: rowError };
  if (!validateRequestKeys(value, "valuation"))
    return {
      valid: false,
      reason: 'Saved valuation field "_request_key" must match "_request_payload".',
    };
  if (!validateRequestedCohort(value))
    return {
      valid: false,
      reason:
        'Saved valuation field "_request_payload.tickers" must match the result row order and provider identity.',
    };
  if (value.request_id !== value.request_provenance?.request_id)
    return {
      valid: false,
      reason: 'Saved valuation field "request_id" must match "request_provenance.request_id".',
    };
  if (!validateRequestProvenance(value.request_provenance, "valuation"))
    return {
      valid: false,
      reason:
        'Saved valuation field "request_provenance" must contain the complete valuation request identity.',
    };
  return { valid: true, reason: null };
}

export async function verifyStockSelectionRequestHash(value) {
  const payload = value?._request_payload;
  const expected = value?.request_provenance?.request_sha256;
  const canonical = value?.request_provenance?.request_canonical;
  if (
    !payload ||
    typeof canonical !== "string" ||
    !isSha256(expected) ||
    !globalThis.crypto?.subtle
  )
    return false;
  let serverPayload;
  try {
    serverPayload = JSON.parse(canonical);
  } catch {
    return false;
  }
  if (JSON.stringify(canonicalize(serverPayload)) !== JSON.stringify(canonicalize(payload))) {
    return false;
  }
  const actual = await sha256Text(canonical);
  return actual === expected;
}
