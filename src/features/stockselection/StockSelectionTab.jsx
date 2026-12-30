import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { C, sans } from "../../theme";
import { T } from "../../i18n";
import { API } from "../../constants";
import usePersistedState, {
  PRESERVE_PERSISTED_TYPE_MISMATCHES,
} from "../../hooks/usePersistedState";
import ResizableSidebar from "../../components/ui/ResizableSidebar";
import useStockSelectionConfig, { dedupeStockSelectionTickers } from "./useStockSelectionConfig";
import "./stock-selection.css";
import QualitySidebar from "./QualitySidebar";
import ValuationSidebar from "./ValuationSidebar";
import QualityContent from "./QualityContent";
import ValuationContent from "./ValuationContent";
import fetchNDJSON from "../../utils/fetchNDJSON";
import { FormValidityProvider } from "../../components/ui/FormValidity";
import {
  hasInvalidCurrentPriceAge,
  isObsoletePersistedQualityResult,
  isUnboundLegacyStockSelectionResult,
  stockSelectionRequestKey,
  stockSelectionSelectionKey,
  validateLiveQualityResultRow,
  validatePersistedQualityResult,
  validatePersistedValuationResult,
  verifyFIIManagerUniverseArtifact,
  verifyIndexUniverseArtifact,
  verifyPersistedIndexUniverseEvidence,
  verifyQualityResultHash,
  verifyQualityResultHashes,
  verifyStockSelectionRequestHash,
} from "./resultProvenance";
import {
  SCREENING_ALGORITHM_VERSION,
  assertStockSelectionTickerLimit,
  isSupportedIndexMembershipCount,
  isStockSelectionTickerSupportedForSource,
  stockSelectionSelectionCohort,
} from "./stockSelectionContract";

const STOCK_SOURCE_KEYS = new Set([
  "sp500",
  "nasdaq100",
  "fii:Patria",
  "fii:Kinea",
  "fii:Vinci",
  "fii:XP",
]);
const STOCK_TICKER_PATTERN = /^[A-Z0-9][A-Z0-9.^-]{0,19}$/;
const QUALITY_CACHE_KEY = "meridian:stockselection:result:quality";
const VALIDATION_REASON_KEYS = new Map([
  ["Results are not a list.", "resultsNotList"],
  ["A quality result row is malformed.", "qualityRowMalformed"],
  ["A quality error row contains success data.", "qualityErrorHasSuccess"],
  ["A quality result display field is malformed.", "qualityDisplayMalformed"],
  ["An ETF quality row contains statement denomination evidence.", "qualityEtfDenomination"],
  ["A quality row contains cross-currency statement metrics.", "qualityCrossCurrency"],
  ["A quality result score is malformed.", "qualityScoreMalformed"],
  ["A quality FII valuation ratio is malformed.", "qualityFiiRatioMalformed"],
  [
    'Valuation request field "undervalued_threshold" must be a finite number greater than 0.',
    "valuationRequestUndervaluedThreshold",
  ],
  [
    'Valuation request field "overvalued_threshold" must be a finite number less than 2.',
    "valuationRequestOvervaluedThreshold",
  ],
  [
    'Valuation request field "undervalued_threshold" must be less than "overvalued_threshold".',
    "valuationRequestThresholdOrder",
  ],
  [
    'Valuation request field "scenarios_enabled" must be true or false.',
    "valuationRequestScenariosEnabled",
  ],
  [
    'Valuation request field "projection_years" must be an integer from 1 to 50.',
    "valuationRequestProjectionYears",
  ],
  [
    'Valuation request field "perpetual_growth_rate" must be a finite decimal from -0.05 to 0.10.',
    "valuationRequestPerpetualGrowth",
  ],
  [
    'Valuation request field "br_growth_rate" must be a finite decimal from -0.05 to 0.20.',
    "valuationRequestBrazilGrowth",
  ],
  ["A valuation result row is malformed.", "valuationRowMalformed"],
  ["A valuation error row contains success data.", "valuationErrorHasSuccess"],
  ["A valuation row has an inconsistent model.", "valuationModelInconsistent"],
  [
    "A valuation row contains cross-currency statement model inputs.",
    "valuationCrossCurrencyModel",
  ],
  ["An ETF valuation row contains statement denomination evidence.", "valuationEtfDenomination"],
  [
    "A valuation row contains cross-currency statement diagnostics.",
    "valuationCrossCurrencyDiagnostics",
  ],
  ["An ETF valuation row contains prohibited intrinsic-model data.", "etfIntrinsicData"],
  ["A valuation row is missing required model inputs.", "valuationInputsMissing"],
  [
    "A valuation row has a discount rate inconsistent with market evidence.",
    "valuationDiscountInconsistent",
  ],
  ["A valuation row has an invalid signal.", "valuationSignalInvalid"],
  [
    "A valuation row has inconsistent unavailable valuation data.",
    "valuationUnavailableInconsistent",
  ],
  ["A valuation row has inconsistent price-to-fair-value data.", "valuationRatioInconsistent"],
  [
    "A valuation row has a signal inconsistent with the request thresholds.",
    "valuationSignalInconsistent",
  ],
  ["A valuation row contains scenarios disabled by the request.", "valuationScenariosDisabled"],
  ["A valuation row has an inverted scenario range.", "valuationScenarioRange"],
  ["A valuation row has malformed P/E history.", "valuationPeHistory"],
  ["No saved quality result.", "noQualityResult"],
  ["Saved quality run is incomplete.", "qualityRunIncomplete"],
  ['Saved quality field "meta" must be an object.', "qualityMetaObject"],
  ['Saved quality field "meta.total" must be a non-negative integer.', "qualityMetaTotal"],
  ['Saved quality field "meta.cache_hits" must be a non-negative integer.', "qualityMetaCacheHits"],
  ['Saved quality field "meta.computed" must be a non-negative integer.', "qualityMetaComputed"],
  [
    'Saved quality counters must satisfy "meta.cache_hits + meta.computed = meta.total".',
    "qualityMetaCounters",
  ],
  ['Saved quality field "meta.total" must equal the number of result rows.', "qualityMetaRowCount"],
  ['Saved quality field "_request_key" must match "_request_payload".', "qualityRequestKey"],
  ['Saved quality field "_selection_payload" must be an object.', "qualitySelectionPayload"],
  ['Saved quality field "_selection_key" must match "_selection_payload".', "qualitySelectionKey"],
  [
    'Saved quality fields "_selection_payload" and "_request_payload" must agree on tickers, provider, and analysis periods.',
    "qualitySelectionRequestBinding",
  ],
  [
    'Saved quality field "_request_payload.tickers" must match the result row order and provider identity.',
    "qualityRequestedCohort",
  ],
  [
    'Saved quality field "request_id" must match "request_provenance.request_id".',
    "qualityRequestId",
  ],
  [
    'Saved quality field "request_provenance" must contain the complete screening request identity.',
    "qualityRequestProvenance",
  ],
  [
    'Saved quality field "universe_provenance" must match the selected universe evidence.',
    "qualityUniverseProvenance",
  ],
  [
    'Saved quality field "fii_market_data" must match the requested FII cohort and inputs.',
    "qualityFiiMarketData",
  ],
  [
    'Every saved quality field "results[].cached_at" must be a valid non-future timestamp.',
    "qualityCachedAt",
  ],
  ["No saved valuation result.", "noValuationResult"],
  [
    'Saved valuation field "market_data" must satisfy its status-specific provenance contract.',
    "valuationMarketData",
  ],
  [
    'Saved valuation field "market_data.provenance.*.retrieved_at" must be at or after "source_fetched_at".',
    "valuationMarketRetrievalOrder",
  ],
  [
    'Saved valuation field "source_fetched_at" must be a valid non-future timestamp.',
    "valuationSourceFetchedAt",
  ],
  [
    'Saved valuation field "source_fetched_at" must equal the oldest result-defining source timestamp.',
    "valuationOldestSourceFetchedAt",
  ],
  ['Saved valuation field "_request_key" must match "_request_payload".', "valuationRequestKey"],
  [
    'Saved valuation field "_request_payload.tickers" must match the result row order and provider identity.',
    "valuationRequestedCohort",
  ],
  [
    'Saved valuation field "request_id" must match "request_provenance.request_id".',
    "valuationRequestId",
  ],
  [
    'Saved valuation field "request_provenance" must contain the complete valuation request identity.',
    "valuationRequestProvenance",
  ],
]);

export function localizeValidationReason(reason) {
  const key = VALIDATION_REASON_KEYS.get(reason);
  if (key) return T.stockSelection.validationErrors[key];
  const modelMatch =
    /^A (fcfe|ddm|excess_return) row is inconsistent with its published model inputs\.$/.exec(
      reason || ""
    );
  if (modelMatch) {
    return T.stockSelection.validationErrors.valuationPublishedInputs.replace(
      "{model}",
      modelMatch[1].toUpperCase()
    );
  }
  const scenarioMatch =
    /^A valuation row (has an incomplete|omits the expected|has an inconsistent) (bear|bull) scenario\.$/.exec(
      reason || ""
    );
  if (scenarioMatch) {
    const actionKey = {
      "has an incomplete": "valuationScenarioIncomplete",
      "omits the expected": "valuationScenarioMissing",
      "has an inconsistent": "valuationScenarioInconsistent",
    }[scenarioMatch[1]];
    const scenario = T.stockSelection.validationErrors[`${scenarioMatch[2]}Scenario`];
    return T.stockSelection.validationErrors[actionKey].replace("{scenario}", scenario);
  }
  return reason;
}

export function localizeStockSelectionError(error) {
  if (error?.name !== "NDJSONProtocolError") return error.message;
  const key = {
    malformed_frame: "streamMalformedFrame",
    malformed_final_frame: "streamMalformedFinalFrame",
    invalid_utf8: "streamInvalidUtf8",
    invalid_final_utf8: "streamInvalidFinalUtf8",
    non_finite_frame: "streamNonFiniteFrame",
  }[error.code];
  return key ? T.stockSelection.errors[key] : T.stockSelection.errors.screeningFailed;
}

function persistedStateIssue(label, issue) {
  if (!issue) return null;
  return (
    issue === "malformed"
      ? T.stockSelection.persistence.malformed
      : T.stockSelection.persistence.saveFailed
  ).replace("{label}", label);
}

const newRequestId = () => {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.random() * 256;
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const isOlderThan24Hours = (value) => {
  const timestamp = Date.parse(value || "");
  return !Number.isFinite(timestamp) || Date.now() - timestamp > 24 * 60 * 60 * 1000;
};

function validateUniverseTickers(tickers, count, index = null) {
  return (
    Array.isArray(tickers) &&
    Number.isInteger(count) &&
    count === tickers.length &&
    (index == null || isSupportedIndexMembershipCount(index, count)) &&
    new Set(tickers).size === tickers.length &&
    tickers.every((ticker) => typeof ticker === "string" && STOCK_TICKER_PATTERN.test(ticker))
  );
}

async function validateIndexUniverse(data, expectedIndex) {
  const fetchedAt = Date.parse(data?.provenance?.fetched_at || "");
  const expectedSource = {
    sp500: "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
    nasdaq100: "https://en.wikipedia.org/wiki/Nasdaq-100",
  }[expectedIndex];
  return (
    data?.index === expectedIndex &&
    validateUniverseTickers(data?.tickers, data?.count, expectedIndex) &&
    data?.provenance?.index === expectedIndex &&
    data?.provenance?.status === "observed" &&
    data?.provenance?.source === expectedSource &&
    data?.provenance?.cache_ttl_hours === 24 &&
    Number.isFinite(fetchedAt) &&
    fetchedAt <= Date.now() &&
    Date.now() - fetchedAt <= 24 * 60 * 60 * 1000 &&
    (await verifyIndexUniverseArtifact(data))
  );
}

async function validateFIIUniverse(data, requestedManagers) {
  if (
    !data?.managers ||
    typeof data.managers !== "object" ||
    Array.isArray(data.managers) ||
    !(await verifyFIIManagerUniverseArtifact(data))
  ) {
    return false;
  }
  return requestedManagers.every((manager) => {
    const tickers = data.managers[manager];
    return validateUniverseTickers(tickers, tickers?.length);
  });
}

function fiiManagerEvidence(data, selectedManagers) {
  return {
    ...data.provenance,
    managers: data.managers,
    selected_managers: selectedManagers,
  };
}

async function verifyCurrentFIIManagerEvidence(result, signal) {
  const evidence = result?._request_payload?.fii_manager_universe_provenance;
  if (!evidence) return true;
  const response = await fetch(`${API}/api/fii-managers`, { signal });
  if (!response.ok) throw new Error(T.stockSelection.errors.currentFiiArtifactUnavailable);
  const data = await response.json();
  if (!(await validateFIIUniverse(data, evidence.selected_managers))) return false;
  return (
    stockSelectionRequestKey("fii-universe", evidence) ===
    stockSelectionRequestKey("fii-universe", fiiManagerEvidence(data, evidence.selected_managers))
  );
}

export function isPersistableQualityResult(result) {
  return (
    validatePersistedQualityResult(result).valid &&
    result?.status === "complete" &&
    result.results?.length > 0 &&
    result.meta?.total === result.results.length
  );
}

function loadPersistedQualityResult() {
  try {
    const saved = localStorage.getItem(QUALITY_CACHE_KEY);
    if (!saved) return { value: null, error: null };
    const parsed = JSON.parse(saved);
    if (isUnboundLegacyStockSelectionResult(parsed)) return { value: null, error: null };
    if (isObsoletePersistedQualityResult(parsed)) {
      try {
        localStorage.removeItem(QUALITY_CACHE_KEY);
        return { value: null, error: null };
      } catch {
        return { value: null, error: T.stockSelection.errors.qualityClear };
      }
    }
    const validation = validatePersistedQualityResult(parsed);
    return validation.valid
      ? { value: parsed, error: null }
      : { value: null, error: localizeValidationReason(validation.reason) };
  } catch {
    return { value: null, error: T.stockSelection.errors.savedQualityMalformed };
  }
}

function StockSelectionTabBody({ dataSource }) {
  const [rawMode, setMode, modePersistence] = usePersistedState(
    "meridian:stockSelectionMode",
    "quality",
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );
  const mode = rawMode === "valuation" || rawMode === "quality" ? rawMode : "quality";

  const ss = useStockSelectionConfig();

  const [qualityHydration] = useState(loadPersistedQualityResult);
  const [qualityResult, setQualityResult] = useState(null);
  const [qualityPersistenceError, setQualityPersistenceError] = useState(qualityHydration.error);
  const [qualityLoading, setQualityLoading] = useState(false);
  const [qualityError, setQualityError] = useState(null);
  const [qualityStatus, setQualityStatus] = useState("");
  const [rawSelectedSources, setSelectedSources, selectedSourcesPersistence] = usePersistedState(
    "meridian:selectedSources",
    [],
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );
  const selectedSources = useMemo(
    () =>
      Array.isArray(rawSelectedSources)
        ? rawSelectedSources.filter(
            (source, index) =>
              typeof source === "string" &&
              STOCK_SOURCE_KEYS.has(source) &&
              rawSelectedSources.indexOf(source) === index
          )
        : [],
    [rawSelectedSources]
  );
  const selectedSourcesError =
    Array.isArray(rawSelectedSources) && selectedSources.length === rawSelectedSources.length
      ? null
      : T.stockSelection.errors.savedSourceMalformed;
  const defaultSmaPeriods = dataSource === "sharadar" ? 10 : 3;
  const [rawSmaPeriods, setSmaPeriods, smaPersistence] = usePersistedState(
    "meridian:smaPeriods",
    null,
    PRESERVE_PERSISTED_TYPE_MISMATCHES
  );
  const smaPeriods =
    rawSmaPeriods == null ||
    (Number.isInteger(rawSmaPeriods) && rawSmaPeriods >= 2 && rawSmaPeriods <= 20)
      ? rawSmaPeriods
      : null;
  const smaPeriodsError =
    rawSmaPeriods === smaPeriods ? null : T.stockSelection.errors.savedSmaInvalid;
  const abortRef = useRef(null);
  const qualityRequestRef = useRef(null);
  const qualityHydrationGenerationRef = useRef(0);
  const valuationRequestRef = useRef(null);
  const valuationAbortRef = useRef(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const hydrationGeneration = qualityHydrationGenerationRef.current;
    if (!qualityHydration.value) return () => undefined;
    Promise.all([
      verifyStockSelectionRequestHash(qualityHydration.value),
      verifyQualityResultHashes(qualityHydration.value),
      verifyPersistedIndexUniverseEvidence(qualityHydration.value),
      verifyCurrentFIIManagerEvidence(qualityHydration.value, controller.signal),
    ])
      .then(([digestValid, resultHashesValid, indexEvidenceValid, fiiEvidenceCurrent]) => {
        if (
          !active ||
          qualityHydrationGenerationRef.current !== hydrationGeneration ||
          qualityRequestRef.current != null
        )
          return;
        if (digestValid && resultHashesValid && indexEvidenceValid && fiiEvidenceCurrent)
          setQualityResult(qualityHydration.value);
        else if (!digestValid)
          setQualityPersistenceError(T.stockSelection.errors.savedQualityRequestDigest);
        else if (!resultHashesValid)
          setQualityPersistenceError(T.stockSelection.errors.savedQualityResultDigest);
        else if (!indexEvidenceValid)
          setQualityPersistenceError(T.stockSelection.errors.savedIndexArtifact);
        else setQualityPersistenceError(T.stockSelection.errors.savedFiiArtifact);
      })
      .catch((error) => {
        if (
          error?.name !== "AbortError" &&
          active &&
          qualityHydrationGenerationRef.current === hydrationGeneration &&
          qualityRequestRef.current == null
        )
          setQualityPersistenceError(T.stockSelection.errors.savedQualityProvenance);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [qualityHydration]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      valuationAbortRef.current?.abort();
    },
    []
  );

  const persistQualityResult = useCallback(async (result, isActive = () => true) => {
    if (!isPersistableQualityResult(result)) return false;
    const digestValid = await verifyStockSelectionRequestHash(result);
    if (!isActive()) return false;
    if (!digestValid) {
      try {
        localStorage.removeItem(QUALITY_CACHE_KEY);
      } catch {}
      setQualityPersistenceError(T.stockSelection.errors.qualityRequestDigest);
      return false;
    }
    const resultHashesValid = await verifyQualityResultHashes(result);
    if (!isActive()) return false;
    if (!resultHashesValid) {
      try {
        localStorage.removeItem(QUALITY_CACHE_KEY);
      } catch {}
      setQualityPersistenceError(T.stockSelection.errors.qualityResultDigest);
      return false;
    }
    try {
      localStorage.setItem(QUALITY_CACHE_KEY, JSON.stringify(result));
      setQualityPersistenceError(null);
      return true;
    } catch (error) {
      try {
        localStorage.removeItem(QUALITY_CACHE_KEY);
      } catch {}
      console.warn("failed to persist quality result", error);
      setQualityPersistenceError(T.stockSelection.errors.qualitySave);
      return false;
    }
  }, []);

  useEffect(() => {
    if (qualityLoading) return;
    if (!isPersistableQualityResult(qualityResult)) return;
    let active = true;
    persistQualityResult(qualityResult, () => active).then(() => undefined);
    return () => {
      active = false;
    };
  }, [persistQualityResult, qualityLoading, qualityResult]);

  const purgeQualityResult = useCallback(() => {
    qualityHydrationGenerationRef.current += 1;
    setQualityResult(null);
    try {
      localStorage.removeItem(QUALITY_CACHE_KEY);
      setQualityPersistenceError(null);
    } catch (error) {
      console.warn("failed to remove quality result", error);
      setQualityPersistenceError(T.stockSelection.errors.qualityClear);
    }
  }, []);

  const [storedValuationResult, setValuationResult, valuationStoragePersistence] =
    usePersistedState("meridian:stockselection:result:valuation", null, {
      ...PRESERVE_PERSISTED_TYPE_MISMATCHES,
      discardStoredOnFailure: true,
    });
  const rawValuationResult = isUnboundLegacyStockSelectionResult(storedValuationResult)
    ? null
    : storedValuationResult;
  const valuationValidation = rawValuationResult
    ? validatePersistedValuationResult(rawValuationResult)
    : { valid: true, reason: null };
  const [valuationHashStatus, setValuationHashStatus] = useState(
    rawValuationResult ? "pending" : "none"
  );
  const verifiedValuationResultRef = useRef(null);
  useEffect(() => {
    let active = true;
    setValuationHashStatus(rawValuationResult ? "pending" : "none");
    if (!rawValuationResult || !valuationValidation.valid) {
      verifiedValuationResultRef.current = null;
      return () => undefined;
    }
    if (verifiedValuationResultRef.current === rawValuationResult) {
      setValuationHashStatus("valid");
      return () => undefined;
    }
    verifyStockSelectionRequestHash(rawValuationResult)
      .then((valid) => {
        if (active) {
          verifiedValuationResultRef.current = valid ? rawValuationResult : null;
          setValuationHashStatus(valid ? "valid" : "invalid");
        }
      })
      .catch(() => {
        if (active) setValuationHashStatus("invalid");
      });
    return () => {
      active = false;
    };
  }, [rawValuationResult, valuationValidation.valid]);
  const valuationResult =
    valuationValidation.valid &&
    valuationHashStatus === "valid" &&
    verifiedValuationResultRef.current === rawValuationResult
      ? rawValuationResult
      : null;
  const valuationDataError = !valuationValidation.valid
    ? localizeValidationReason(valuationValidation.reason)
    : valuationHashStatus === "invalid"
      ? T.stockSelection.errors.savedValuationDigest
      : null;
  const valuationPersistenceError = valuationStoragePersistence.persistenceIssue
    ? persistedStateIssue(
        T.stockSelection.stateLabels.valuationResult,
        valuationStoragePersistence.persistenceIssue
      )
    : valuationDataError;
  const [valuationLoading, setValuationLoading] = useState(false);
  const [valuationError, setValuationError] = useState(null);

  const effectiveSmaPeriods = smaPeriods ?? defaultSmaPeriods;
  const currentSelectionPayload = useMemo(
    () => ({
      watchlist: ss.cfg.watchlist.map((item) => (typeof item === "string" ? item : item.ticker)),
      sources: selectedSources,
      dataSource,
      smaPeriods: effectiveSmaPeriods,
    }),
    [dataSource, effectiveSmaPeriods, selectedSources, ss.cfg.watchlist]
  );
  const currentSelectionKey = stockSelectionSelectionKey(currentSelectionPayload);
  const currentValuationPayload = useMemo(
    () => ({
      ...ss.toValuationPayload(),
      data_source: dataSource,
    }),
    [dataSource, ss]
  );
  const currentValuationRequestKey = stockSelectionRequestKey("valuation", currentValuationPayload);
  const qualityStale =
    !!qualityResult &&
    (qualityResult._selection_key !== currentSelectionKey ||
      qualityResult.results?.some((row) => isOlderThan24Hours(row.cached_at)) ||
      qualityResult.results?.some((row) => !row.error && hasInvalidCurrentPriceAge(row)) ||
      (qualityResult.fii_market_data &&
        isOlderThan24Hours(qualityResult.fii_market_data.fetched_at)) ||
      qualityResult.universe_provenance?.some(
        (entry) => entry.status === "observed" && isOlderThan24Hours(entry.fetched_at)
      ));
  const valuationStale =
    !!valuationResult &&
    (valuationResult.algorithm_version !== SCREENING_ALGORITHM_VERSION ||
      valuationResult._request_key !== currentValuationRequestKey ||
      isOlderThan24Hours(valuationResult.source_fetched_at) ||
      valuationResult.results?.some((row) => !row.error && hasInvalidCurrentPriceAge(row)) ||
      (valuationResult.market_data?.status === "observed" &&
        isOlderThan24Hours(valuationResult.market_data?.fetched_at)));
  const persistedStateErrors = [
    ss.configError,
    ss.persistenceError,
    rawMode === mode ? null : T.stockSelection.errors.savedModeInvalid,
    persistedStateIssue(T.stockSelection.stateLabels.mode, modePersistence.persistenceIssue),
    selectedSourcesError,
    persistedStateIssue(
      T.stockSelection.stateLabels.sourceSelection,
      selectedSourcesPersistence.persistenceIssue
    ),
    smaPeriodsError,
    persistedStateIssue(T.stockSelection.stateLabels.smaPeriod, smaPersistence.persistenceIssue),
    qualityPersistenceError,
    valuationPersistenceError,
  ].filter(Boolean);
  const persistedStateError = persistedStateErrors.length ? persistedStateErrors.join(" ") : null;
  const incompatibleWatchlistTickers = useMemo(
    () =>
      ss.cfg.watchlist
        .map((item) => (typeof item === "string" ? item : item?.ticker))
        .filter((ticker) => !isStockSelectionTickerSupportedForSource(ticker, dataSource)),
    [dataSource, ss.cfg.watchlist]
  );
  const providerTickerError = incompatibleWatchlistTickers.length
    ? T.stockSelection.providerTickerUnsupported
        .replace("{tickers}", incompatibleWatchlistTickers.join(", "))
        .replace("{provider}", dataSource || T.stockSelection.stateLabels.selectedProvider)
    : null;
  const executionError = persistedStateError || providerTickerError;

  const repairPersistedState = useCallback(() => {
    if (ss.configError) ss.resetConfig();
    if (ss.persistenceError) ss.retryPersistence();
    if (rawMode !== mode) setMode("quality");
    if (modePersistence.persistenceIssue) modePersistence.retryPersistence();
    if (selectedSourcesError) setSelectedSources([]);
    if (selectedSourcesPersistence.persistenceIssue) selectedSourcesPersistence.retryPersistence();
    if (smaPeriodsError) setSmaPeriods(null);
    if (smaPersistence.persistenceIssue) smaPersistence.retryPersistence();
    if (qualityPersistenceError) {
      if (isPersistableQualityResult(qualityResult)) persistQualityResult(qualityResult);
      else purgeQualityResult();
    }
    if (valuationStoragePersistence.persistenceIssue)
      valuationStoragePersistence.retryPersistence();
    else if (valuationDataError) setValuationResult(null);
  }, [
    mode,
    modePersistence,
    persistQualityResult,
    purgeQualityResult,
    qualityPersistenceError,
    qualityResult,
    rawMode,
    selectedSourcesError,
    selectedSourcesPersistence,
    setMode,
    setSelectedSources,
    setSmaPeriods,
    setValuationResult,
    smaPeriodsError,
    smaPersistence,
    ss,
    valuationDataError,
    valuationStoragePersistence,
  ]);

  const purgeValuationResult = useCallback(() => {
    setValuationResult(null);
  }, [setValuationResult]);

  const extractError = async (res) => {
    try {
      const data = await res.json();
      return data.detail || `HTTP ${res.status}`;
    } catch {
      try {
        const text = await res.text();
        return text.length > 200 ? `HTTP ${res.status}: Server error` : text;
      } catch {
        return `HTTP ${res.status}`;
      }
    }
  };

  const cancelScreening = useCallback(() => {
    if (abortRef.current) {
      qualityHydrationGenerationRef.current += 1;
      setQualityResult({ results: [], status: "cancelled" });
      setQualityLoading(false);
      setQualityStatus("");
      qualityRequestRef.current = null;
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const cancelValuation = useCallback(() => {
    if (!valuationAbortRef.current) return;
    valuationRequestRef.current = null;
    valuationAbortRef.current.abort();
    valuationAbortRef.current = null;
    setValuationLoading(false);
  }, []);

  const toggleSource = useCallback(
    (source) => {
      setSelectedSources((prev) => {
        if (!Array.isArray(prev)) return prev;
        const arr = prev;
        return arr.includes(source) ? arr.filter((s) => s !== source) : [...arr, source];
      });
    },
    [setSelectedSources]
  );

  const streamScreening = useCallback(
    async (tickerList, forceRefresh, controller, requestId, universeProvenance = []) => {
      if (controller.signal.aborted || qualityRequestRef.current !== requestId) return;
      const normalizedTickers = dedupeStockSelectionTickers(tickerList);
      assertStockSelectionTickerLimit(normalizedTickers);
      const payload = {
        tickers: normalizedTickers,
        force_refresh: forceRefresh,
        fii_params: null,
        data_source: dataSource,
        sma_periods: effectiveSmaPeriods,
        index_universe_provenance: universeProvenance.filter(
          (entry) => typeof entry?.index === "string"
        ),
        fii_manager_universe_provenance:
          universeProvenance.find((entry) => Array.isArray(entry?.selected_managers)) ?? null,
        request_id: requestId,
      };
      const requestPayload = { ...payload, request_id: undefined };
      const requestKey = stockSelectionRequestKey("screen", payload);
      setQualityStatus(T.common.screeningNSymbols.replace("{n}", normalizedTickers.length));
      qualityRequestRef.current = requestId;
      setQualityResult({
        results: [],
        meta: null,
        status: "running",
        _request_key: requestKey,
        _selection_key: currentSelectionKey,
        _selection_payload: currentSelectionPayload,
        _request_payload: requestPayload,
      });

      let meta = null;
      let elapsed = null;
      let fiiMarketData = null;
      let terminal = null;
      let serverRequestHash = null;
      let requestProvenance = null;
      const collectedResults = [];
      const progressed = new Set();
      const seenResults = new Set();
      const expectedTickers = new Set(normalizedTickers);

      await fetchNDJSON(`${API}/api/screen-stream`, payload, {
        context: "Stock Selection",
        signal: controller.signal,
        onLine: async (msg) => {
          if (controller.signal.aborted || qualityRequestRef.current !== requestId) return;
          if (!msg || typeof msg !== "object" || msg.request_id !== requestId) {
            throw new Error(T.stockSelection.errors.streamIdentity);
          }
          if (
            msg.schema_version !== 1 ||
            msg.operation !== "screen_stream" ||
            !/^[a-f0-9]{64}$/.test(msg.request_sha256 || "")
          ) {
            throw new Error(T.stockSelection.errors.streamProvenance);
          }
          if (!serverRequestHash) {
            if (msg.type !== "started" || typeof msg.request_canonical !== "string") {
              throw new Error(T.stockSelection.errors.streamStart);
            }
            const candidateProvenance = {
              schema_version: msg.schema_version,
              operation: msg.operation,
              request_id: msg.request_id,
              request_canonical: msg.request_canonical,
              request_sha256: msg.request_sha256,
            };
            const requestValid = await verifyStockSelectionRequestHash({
              _request_payload: requestPayload,
              request_provenance: candidateProvenance,
            });
            if (controller.signal.aborted || qualityRequestRef.current !== requestId) return;
            if (!requestValid) {
              throw new Error(T.stockSelection.errors.streamRequestDigest);
            }
            serverRequestHash = msg.request_sha256;
            requestProvenance = candidateProvenance;
            fiiMarketData = msg.fii_market_data ?? null;
            return;
          } else if (
            serverRequestHash !== msg.request_sha256 ||
            Object.prototype.hasOwnProperty.call(msg, "request_canonical")
          ) {
            throw new Error(T.stockSelection.errors.streamMixedIdentity);
          }
          if (terminal) throw new Error(T.stockSelection.errors.streamAfterTerminal);

          if (msg.type === "progress") {
            if (
              msg.ticker !== normalizedTickers[progressed.size] ||
              progressed.has(msg.ticker) ||
              msg.total !== normalizedTickers.length ||
              msg.current !== progressed.size + 1
            ) {
              throw new Error(T.stockSelection.errors.streamProgress);
            }
            progressed.add(msg.ticker);
            const tag = msg.cached ? ` (${T.common.cached})` : "";
            setQualityStatus(
              T.common.processingProgress
                .replace("{current}", msg.current)
                .replace("{total}", msg.total)
                .replace("{ticker}", msg.ticker) + tag
            );
          } else if (msg.type === "result") {
            const ticker = msg.data?.ticker;
            if (
              !expectedTickers.has(ticker) ||
              !progressed.has(ticker) ||
              seenResults.has(ticker) ||
              !validateLiveQualityResultRow(msg.data, requestPayload, fiiMarketData)
            ) {
              throw new Error(T.stockSelection.errors.streamResultSequence);
            }
            const resultHashValid = await verifyQualityResultHash(msg.data);
            if (controller.signal.aborted || qualityRequestRef.current !== requestId) return;
            if (!resultHashValid) {
              throw new Error(T.stockSelection.errors.streamResultDigest);
            }
            seenResults.add(ticker);
            collectedResults.push(msg.data);
            setQualityResult((prev) => ({ ...prev, results: [...collectedResults] }));
          } else if (msg.type === "done") {
            if (
              !msg.meta ||
              msg.meta.total !== normalizedTickers.length ||
              collectedResults.length !== normalizedTickers.length ||
              msg.meta.cache_hits + msg.meta.computed !== msg.meta.total
            ) {
              throw new Error(T.stockSelection.errors.streamCompletion);
            }
            terminal = "done";
            meta = msg.meta;
            elapsed = msg.elapsed_seconds;
            if (JSON.stringify(msg.fii_market_data ?? null) !== JSON.stringify(fiiMarketData)) {
              throw new Error(T.stockSelection.errors.streamFiiIdentity);
            }
          } else if (msg.type === "failed" || msg.type === "cancelled" || msg.type === "error") {
            terminal = msg.type === "cancelled" ? "cancelled" : "failed";
            setQualityError(msg.detail || T.stockSelection.errors.screeningFailed);
          } else {
            throw new Error(
              T.stockSelection.errors.unknownStreamFrame.replace("{type}", String(msg.type))
            );
          }
        },
      });

      if (qualityRequestRef.current !== requestId || controller.signal.aborted) return;
      if (!terminal) throw new Error(T.stockSelection.errors.streamNoTerminal);
      if (terminal !== "done") {
        setQualityResult((prev) => ({ ...prev, results: [], status: terminal }));
        setQualityStatus("");
        return;
      }
      const completeResult = {
        results: collectedResults,
        meta,
        elapsed_seconds: elapsed,
        fii_market_data: fiiMarketData,
        status: "complete",
        request_id: requestId,
        request_provenance: requestProvenance,
        universe_provenance: universeProvenance,
        _request_key: requestKey,
        _selection_key: currentSelectionKey,
        _selection_payload: currentSelectionPayload,
        _request_payload: requestPayload,
      };
      if (!validatePersistedQualityResult(completeResult).valid) {
        throw new Error(T.stockSelection.errors.screeningCompleteness);
      }
      if (!(await verifyStockSelectionRequestHash(completeResult))) {
        throw new Error(T.stockSelection.errors.screeningValidatedDigest);
      }
      if (qualityRequestRef.current !== requestId || controller.signal.aborted) return;
      setQualityResult(completeResult);
      setQualityPersistenceError(null);
      setQualityStatus("");
    },
    [currentSelectionKey, currentSelectionPayload, dataSource, effectiveSmaPeriods]
  );

  const resolveSources = useCallback(
    async (controller, requestId) => {
      const assertCurrentRequest = () => {
        if (!controller.signal.aborted && qualityRequestRef.current === requestId) return;
        const error = new Error(T.stockSelection.errors.sourceSuperseded);
        error.name = "AbortError";
        throw error;
      };
      assertCurrentRequest();
      const sources = Array.isArray(selectedSources) ? selectedSources : [];
      const watchlistTickers = ss.cfg.watchlist.map((item) =>
        typeof item === "string" ? item : item.ticker
      );
      const universeProvenance = [];

      const indexSources = sources.filter((s) => s === "sp500" || s === "nasdaq100");
      for (const source of indexSources) {
        setQualityStatus(source === "sp500" ? T.common.fetchingSP500 : T.common.fetchingNasdaq100);
        const res = await fetch(
          `${API}/api/index-constituents?index=${encodeURIComponent(source)}`,
          { signal: controller.signal }
        );
        assertCurrentRequest();
        if (!res.ok) {
          const detail = await extractError(res);
          assertCurrentRequest();
          throw new Error(detail);
        }
        const data = await res.json();
        assertCurrentRequest();
        const valid = await validateIndexUniverse(data, source);
        assertCurrentRequest();
        if (!valid) throw new Error(T.stockSelection.errors.indexProvenance);
        universeProvenance.push({ ...data.provenance, tickers: data.tickers });
      }

      const fiiSources = sources.filter((s) => s.startsWith("fii:"));
      if (fiiSources.length > 0) {
        setQualityStatus(T.common.fetchingFII);
        const res = await fetch(`${API}/api/fii-managers`, { signal: controller.signal });
        assertCurrentRequest();
        if (!res.ok) {
          const detail = await extractError(res);
          assertCurrentRequest();
          throw new Error(detail);
        }
        const data = await res.json();
        assertCurrentRequest();
        const requestedManagers = fiiSources.map((source) => source.slice(4));
        const valid = await validateFIIUniverse(data, requestedManagers);
        assertCurrentRequest();
        if (!valid) throw new Error(T.stockSelection.errors.fiiProvenance);
        universeProvenance.push(fiiManagerEvidence(data, requestedManagers));
      }

      assertCurrentRequest();
      const tickers = stockSelectionSelectionCohort(
        { watchlist: watchlistTickers, sources },
        universeProvenance
      );
      if (!tickers) throw new Error(T.stockSelection.errors.cohortEvidence);
      return { tickers, universeProvenance };
    },
    [ss, selectedSources]
  );

  const runAnalysis = useCallback(
    async (forceRefresh = false) => {
      if (executionError) {
        setQualityError(executionError);
        return;
      }
      qualityHydrationGenerationRef.current += 1;
      if (abortRef.current) abortRef.current.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const requestId = newRequestId();
      qualityRequestRef.current = requestId;

      setQualityLoading(true);
      setQualityError(null);
      setQualityStatus(T.common.resolvingSources);

      try {
        const { tickers: uniqueTickers, universeProvenance } = await resolveSources(
          controller,
          requestId
        );

        if (controller.signal.aborted || qualityRequestRef.current !== requestId) return;

        if (uniqueTickers.length === 0) {
          setQualityError(T.common.selectSourcesFirst);
          setQualityLoading(false);
          setQualityStatus("");
          return;
        }

        await streamScreening(
          uniqueTickers,
          forceRefresh,
          controller,
          requestId,
          universeProvenance
        );
      } catch (e) {
        if (e.name === "AbortError") {
          if (qualityRequestRef.current === requestId) {
            setQualityResult((prev) => ({ ...(prev || {}), results: [], status: "cancelled" }));
          }
          return;
        }
        if (qualityRequestRef.current === requestId) {
          setQualityError(localizeStockSelectionError(e));
          setQualityStatus("");
          setQualityResult((prev) => ({ ...(prev || {}), results: [], status: "failed" }));
        }
      } finally {
        if (abortRef.current === controller) {
          setQualityLoading(false);
          abortRef.current = null;
        }
      }
    },
    [executionError, resolveSources, streamScreening]
  );

  const runScreening = useCallback(
    async (forceRefresh = false) => {
      if (executionError) {
        setQualityError(executionError);
        return;
      }
      await runAnalysis(forceRefresh);
    },
    [executionError, runAnalysis]
  );

  const runValuation = useCallback(async () => {
    if (executionError) {
      setValuationError(executionError);
      return;
    }
    if (ss.cfg.watchlist.length === 0) {
      setValuationError(T.common.addTickerFirst);
      return;
    }
    setValuationLoading(true);
    setValuationError(null);
    valuationAbortRef.current?.abort();
    const controller = new AbortController();
    valuationAbortRef.current = controller;
    const requestId = newRequestId();
    valuationRequestRef.current = requestId;
    try {
      const payload = {
        ...currentValuationPayload,
        request_id: requestId,
      };
      const requestKey = stockSelectionRequestKey("valuation", payload);
      const res = await fetch(`${API}/api/valuation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) {
        const e = await res.json();
        throw new Error(e.detail || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (
        valuationRequestRef.current !== requestId ||
        data.request_id !== requestId ||
        data.request_provenance?.request_id !== requestId ||
        data.request_provenance?.operation !== "valuation" ||
        typeof data.request_provenance?.request_canonical !== "string" ||
        !/^[a-f0-9]{64}$/.test(data.request_provenance?.request_sha256 || "")
      )
        throw new Error(T.stockSelection.errors.valuationIdentity);
      const completeResult = {
        ...data,
        _request_key: requestKey,
        _request_payload: { ...payload, request_id: undefined },
      };
      const validation = validatePersistedValuationResult(completeResult);
      if (!validation.valid) throw new Error(localizeValidationReason(validation.reason));
      if (!(await verifyStockSelectionRequestHash(completeResult))) {
        throw new Error(T.stockSelection.errors.valuationValidatedDigest);
      }
      if (valuationRequestRef.current !== requestId || controller.signal.aborted) return;
      verifiedValuationResultRef.current = completeResult;
      setValuationResult(completeResult);
    } catch (e) {
      if (e.name === "AbortError") return;
      if (valuationRequestRef.current === requestId) setValuationError(e.message);
    } finally {
      if (valuationRequestRef.current === requestId && valuationAbortRef.current === controller) {
        setValuationLoading(false);
        valuationAbortRef.current = null;
      }
    }
  }, [currentValuationPayload, executionError, setValuationResult, ss.cfg.watchlist.length]);

  const liveStatus =
    mode === "quality"
      ? qualityLoading
        ? qualityStatus || T.common.screeningQuality
        : ""
      : valuationLoading
        ? T.common.runningValuation
        : "";

  return (
    <div
      className="stock-selection-layout"
      style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}
    >
      <ResizableSidebar className="stock-selection-sidebar">
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            height: "100%",
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", borderBottom: `1px solid ${C.border}` }}>
            {[
              [T.stockSelection.quality, "quality"],
              [T.stockSelection.valuation, "valuation"],
            ].map(([label, key]) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                onClick={() => setMode(key)}
                style={{
                  flex: 1,
                  padding: "10px 4px",
                  background: mode === key ? C.accent + "15" : "none",
                  border: "none",
                  borderBottom: `3px solid ${mode === key ? C.accent : "transparent"}`,
                  color: mode === key ? C.accent : C.textDim,
                  cursor: "pointer",
                  fontSize: 13,
                  fontWeight: 590,
                  letterSpacing: "normal",
                  outlineOffset: -2,
                  ...sans,
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === "quality" ? (
            <QualitySidebar
              cfg={ss.cfg}
              addTicker={ss.addTicker}
              removeTicker={ss.removeTicker}
              selectedSources={selectedSources}
              toggleSource={toggleSource}
              loading={qualityLoading}
              error={qualityError}
              status={qualityStatus}
              onCancel={cancelScreening}
              dataSource={dataSource}
              smaPeriods={smaPeriods}
              setSmaPeriods={setSmaPeriods}
              defaultSmaPeriods={defaultSmaPeriods}
            />
          ) : (
            <ValuationSidebar
              cfg={ss.cfg}
              upd={ss.upd}
              setValuationThresholds={ss.setValuationThresholds}
              addTicker={ss.addTicker}
              removeTicker={ss.removeTicker}
              toggleStar={ss.toggleStar}
              setModel={ss.setModel}
              dataSource={dataSource}
            />
          )}
        </div>
      </ResizableSidebar>

      <div
        className="stock-selection-content"
        aria-busy={mode === "quality" ? qualityLoading : valuationLoading}
        style={{ flex: 1, overflow: "auto", padding: "0 28px 24px", overscrollBehavior: "contain" }}
      >
        <div
          className="stock-selection-live-status"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {liveStatus}
        </div>
        {mode === "quality" ? (
          <QualityContent
            result={qualityResult}
            valuationResult={valuationStale ? null : valuationResult}
            loading={qualityLoading}
            run={runScreening}
            error={qualityError || ss.actionError || executionError}
            status={qualityStatus}
            starred={ss.cfg.starred}
            onToggleStar={ss.toggleStar}
            onCancel={cancelScreening}
            onPurge={purgeQualityResult}
            stale={qualityStale}
            valuationStale={valuationStale}
            runDisabled={!!executionError}
            runDisabledReason={persistedStateError || providerTickerError || undefined}
            onRepair={persistedStateError ? repairPersistedState : undefined}
          />
        ) : (
          <ValuationContent
            result={valuationResult}
            loading={valuationLoading}
            run={runValuation}
            error={valuationError || ss.actionError || executionError}
            starred={ss.cfg.starred}
            onToggleStar={ss.toggleStar}
            onCancel={cancelValuation}
            onPurge={purgeValuationResult}
            stale={valuationStale}
            runDisabled={!!executionError}
            runDisabledReason={persistedStateError || providerTickerError || undefined}
            onRepair={persistedStateError ? repairPersistedState : undefined}
          />
        )}
      </div>
    </div>
  );
}

export default function StockSelectionTab(props) {
  return (
    <FormValidityProvider>
      <StockSelectionTabBody {...props} />
    </FormValidityProvider>
  );
}
