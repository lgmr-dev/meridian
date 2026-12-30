import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { formatRounded } from "../../utils/localeNumber";
import { API, DEFAULT_CFG } from "../../constants";
import { T } from "../../i18n";
import { prepareRetirementConfig, useConfig } from "./useConfig";
import { useRealEstateConfig } from "./useRealEstateConfig";
import { useFxRates } from "../../hooks/useFxRates";
import usePersistedState from "../../hooks/usePersistedState";
import useDenomination from "../../hooks/useDenomination";
import ResizableSidebar from "../../components/ui/ResizableSidebar";
import { FormValidityProvider, useFormValidity } from "../../components/ui/FormValidity";
import RetirementSidebar from "./RetirementSidebar";
import RetirementContent from "./RetirementContent";
import { retirementConfigBlockingErrors } from "./inputValidation";
import {
  buildSimulationResultIdentity,
  isCompleteSimulationResultEnvelope,
  isRetirementResultForRequest,
  simulationResultMatchesIdentity,
} from "./resultProvenance";
import {
  buildRealEstateRequestPlan,
  findNonFiniteNumber,
  isCompleteRealEstateResultEnvelope,
  isRealEstateMainResultForRequest,
  isRealEstateSweepResultForRequest,
  realEstateResultMatchesPlan,
} from "./realEstateRequestPlan";
import { RETIREMENT_RESULT_PERSISTENCE_OPTIONS } from "./resultPersistence";

const newRequestId = () =>
  globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;

async function readJsonResponse(response, label) {
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(
      response.ok
        ? T.common.responseInvalidJson.replace("{label}", label)
        : T.common.requestHttpFailed.replace("{label}", label).replace("{status}", response.status)
    );
  }
  if (!response.ok) {
    throw new Error(
      data?.detail ||
        T.common.requestHttpFailed.replace("{label}", label).replace("{status}", response.status)
    );
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(T.common.invalidResponse.replace("{label}", label));
  }
  return data;
}

const EMPTY_RESULTS = {
  result: null,
  resultCompletedAt: null,
  resultKey: null,
  resultInputKey: null,
  resultRequestPayload: null,
  resultConfig: null,
  resultDataSource: null,
  resultDenomination: null,
  resultsByCountry: {},
  sweepResults: null,
  resultCurrency: null,
  realEstateResultKey: null,
  realEstateRequestPlan: null,
  realEstateResultConfig: null,
  realEstateResultRetirementConfig: null,
  realEstateResultCurrency: null,
};

export { findNonFiniteNumber };

function validationMessage(errors) {
  const error = errors?.[0];
  if (!error) return T.retirement.invalidInputsReason;
  if (error.code === "future_schema") return T.retirement.futureSchemaIncompatible;
  return T.retirement.invalidConfigAtPath
    .replace("{path}", error.path || "config")
    .replace("{code}", error.code || "invalid_value");
}

export function portfolioCagrFreshness({
  reCfg,
  persistedResults,
  simulationIdentity,
  resultDenomination = persistedResults?.resultDenomination,
}) {
  if (!reCfg?.usePortfolioCagr) return { ok: true };
  const result = persistedResults?.result;
  if (!Number.isFinite(result?.total_cagr)) return { ok: false, reason: "missing" };
  if (resultDenomination !== reCfg.baseCurrency) {
    return { ok: false, reason: "denomination" };
  }
  if (!simulationResultMatchesIdentity(persistedResults, simulationIdentity, true)) {
    return { ok: false, reason: "stale" };
  }
  return { ok: true };
}

export default function RetirementTab(props) {
  return (
    <FormValidityProvider>
      <RetirementTabContent {...props} />
    </FormValidityProvider>
  );
}

function RetirementTabContent({ dataSource = "yfinance", setDataSource }) {
  const {
    cfg,
    upd,
    replace,
    startSum,
    endSum,
    weightsValid,
    validation: persistedConfigValidation,
  } = useConfig();
  const { isValid: formIsValid } = useFormValidity();
  const [denomination, setDenomination] = useDenomination();
  const simulationCfg = useMemo(() => ({ ...cfg, denomination }), [cfg, denomination]);
  const configValidation = useMemo(() => {
    const denominationErrors = ["USD", "EUR"].includes(denomination)
      ? []
      : [{ code: "invalid_enum", path: "denomination" }];
    const errors = [...(persistedConfigValidation?.errors ?? []), ...denominationErrors];
    return { valid: errors.length === 0, errors };
  }, [denomination, persistedConfigValidation]);
  const simulationBlockingErrors = retirementConfigBlockingErrors(configValidation, {
    simulationMode: true,
  });
  const realEstateBlockingErrors = retirementConfigBlockingErrors(configValidation, {
    simulationMode: false,
  });
  const simulationConfigIsValid = simulationBlockingErrors.length === 0;
  const realEstateSharedConfigIsValid = realEstateBlockingErrors.length === 0;
  const {
    cfg: reCfg,
    upd: reUpd,
    resetCountry: reResetCountry,
    toApiPayload: reToApi,
    allFieldCurrencies,
    persistedConfigErrorPath: realEstatePersistedConfigErrorPath,
  } = useRealEstateConfig();
  const requiredFxCurrencies = useMemo(
    () => [
      ...new Set([
        ...(allFieldCurrencies || []),
        denomination,
        ...(reCfg?.countries?.includes("br") ? ["BRL"] : []),
      ]),
    ],
    [allFieldCurrencies, denomination, reCfg?.countries]
  );
  const {
    convert,
    rates: fxRates,
    loading: fxLoading,
    error: fxError,
  } = useFxRates(reCfg.baseCurrency || "EUR", requiredFxCurrencies);
  const [rawMode, setMode] = usePersistedState("meridian:retirementMode", "simulation");
  const mode = ["simulation", "realestate", "compare"].includes(rawMode) ? rawMode : "simulation";
  const simulationFormIsValid = formIsValid && simulationConfigIsValid;
  const realEstateFormIsValid = formIsValid && realEstateSharedConfigIsValid;
  const activeFormIsValid = mode === "realestate" ? realEstateFormIsValid : simulationFormIsValid;
  const [persistedResults, setPersistedResults, resultPersistence] = usePersistedState(
    "meridian:retirement:result",
    EMPTY_RESULTS,
    RETIREMENT_RESULT_PERSISTENCE_OPTIONS
  );
  const {
    result,
    resultCompletedAt,
    resultKey,
    resultConfig,
    resultDenomination,
    resultsByCountry,
    sweepResults,
    realEstateRequestPlan,
    realEstateResultConfig,
    realEstateResultCurrency,
  } = persistedResults;
  const simulationEnvelopeComplete = useMemo(
    () => isCompleteSimulationResultEnvelope(persistedResults),
    [persistedResults]
  );
  const realEstateEnvelopeComplete = useMemo(
    () => isCompleteRealEstateResultEnvelope(persistedResults),
    [persistedResults]
  );
  const renderableResult = simulationEnvelopeComplete ? result : null;
  const renderableResultsByCountry = realEstateEnvelopeComplete ? resultsByCountry : {};
  const renderableSweepResults = realEstateEnvelopeComplete ? sweepResults : null;
  const renderableRealEstateRequestPlan = realEstateEnvelopeComplete ? realEstateRequestPlan : null;
  const renderableRealEstateConfig = realEstateEnvelopeComplete ? realEstateResultConfig : null;
  const renderableRealEstateCurrency = realEstateEnvelopeComplete ? realEstateResultCurrency : null;
  const [simulationLoading, setSimulationLoading] = useState(false);
  const [realEstateLoading, setRealEstateLoading] = useState(false);
  const [simulationError, setSimulationError] = useState(null);
  const [realEstateError, setRealEstateError] = useState(null);
  const [status, setStatus] = useState(null);
  const simRequestRef = useRef(null);
  const realEstateRequestRef = useRef(null);
  const statusTimeoutRef = useRef(null);

  const simulationIdentityState = useMemo(() => {
    try {
      return {
        identity: buildSimulationResultIdentity(simulationCfg, { dataSource, denomination }),
        error: null,
      };
    } catch (identityError) {
      return { identity: null, error: identityError };
    }
  }, [dataSource, denomination, simulationCfg]);
  const simulationIdentity = simulationIdentityState.identity;
  const simulationResultMatches = simulationResultMatchesIdentity(
    persistedResults,
    simulationIdentity,
    simulationFormIsValid && weightsValid
  );
  const cagrFreshness = portfolioCagrFreshness({
    reCfg,
    persistedResults,
    simulationIdentity,
    resultDenomination,
  });

  const realEstatePlanState = useMemo(() => {
    try {
      return {
        plan: buildRealEstateRequestPlan({
          reCfg,
          simulationCfg,
          simulationResultKey: resultKey,
          portfolioCagr: reCfg.usePortfolioCagr ? result?.total_cagr : null,
          portfolioCagrDenomination: reCfg.usePortfolioCagr ? resultDenomination : null,
          reToApi,
          convert,
          fxRates,
        }),
        error: null,
      };
    } catch (planError) {
      return { plan: null, error: planError };
    }
  }, [
    convert,
    fxRates,
    reCfg,
    reToApi,
    result?.total_cagr,
    resultDenomination,
    resultKey,
    simulationCfg,
  ]);
  const realEstatePlan = realEstatePlanState.plan;
  const realEstateResultMatches = realEstateResultMatchesPlan(
    persistedResults,
    realEstatePlan,
    realEstateFormIsValid
  );

  const abortSimulation = useCallback(() => {
    simRequestRef.current?.controller.abort();
    simRequestRef.current = null;
    setSimulationLoading(false);
  }, []);
  const abortRealEstate = useCallback(() => {
    realEstateRequestRef.current?.controller.abort();
    realEstateRequestRef.current = null;
    setRealEstateLoading(false);
  }, []);
  const abortAll = useCallback(() => {
    abortSimulation();
    abortRealEstate();
  }, [abortRealEstate, abortSimulation]);

  useEffect(() => {
    abortSimulation();
    setSimulationError(null);
  }, [abortSimulation, simulationIdentity?.key]);

  useEffect(() => {
    abortRealEstate();
    setRealEstateError(null);
  }, [abortRealEstate, realEstatePlan?.key]);

  useEffect(() => {
    abortRealEstate();
  }, [abortRealEstate, fxError, fxLoading]);

  useEffect(() => {
    if (activeFormIsValid) return;
    abortAll();
  }, [abortAll, activeFormIsValid]);

  useEffect(() => {
    abortAll();
  }, [abortAll, mode]);

  useEffect(
    () => () => {
      abortAll();
      if (statusTimeoutRef.current != null) clearTimeout(statusTimeoutRef.current);
    },
    [abortAll]
  );

  const announceStatus = useCallback((message) => {
    if (statusTimeoutRef.current != null) clearTimeout(statusTimeoutRef.current);
    setStatus(message);
    statusTimeoutRef.current = setTimeout(() => {
      setStatus(null);
      statusTimeoutRef.current = null;
    }, 3000);
  }, []);

  const run = useCallback(async () => {
    if (!simulationFormIsValid) {
      setSimulationError(validationMessage(simulationBlockingErrors));
      return;
    }
    if (!weightsValid) {
      setSimulationError(
        T.retirement.weightsInvalidReason
          .replace("{start}", formatRounded(startSum, 4))
          .replace("{end}", formatRounded(endSum, 4))
      );
      return;
    }
    if (!simulationIdentity) {
      setSimulationError(simulationIdentityState.error?.message || T.common.strategyInvalidInputs);
      return;
    }

    abortSimulation();
    const controller = new AbortController();
    const request = { controller, id: newRequestId(), key: simulationIdentity.key };
    simRequestRef.current = request;
    setSimulationLoading(true);
    setSimulationError(null);

    try {
      const submittedPayload = { ...simulationIdentity.requestPayload, request_id: request.id };
      const res = await fetch(`${API}/api/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(submittedPayload),
        signal: controller.signal,
      });
      let data;
      try {
        data = await res.json();
      } catch {
        throw new Error(T.retirement.invalidResult);
      }
      if (!res.ok) throw new Error(data?.detail || `HTTP ${res.status}`);
      if (simRequestRef.current !== request || request.key !== simulationIdentity.key) {
        return;
      }
      if (data.request_id !== request.id) throw new Error(T.retirement.responseIdentityMismatch);
      if (!isRetirementResultForRequest(data, submittedPayload)) {
        throw new Error(T.retirement.invalidResult);
      }
      setPersistedResults((current) => ({
        ...current,
        result: data,
        resultCompletedAt: new Date().toISOString(),
        resultKey: simulationIdentity.key,
        resultInputKey: simulationIdentity.requestKey,
        resultRequestPayload: simulationIdentity.requestPayload,
        resultConfig: simulationIdentity.displayConfig,
        resultDataSource: simulationIdentity.dataSource,
        resultDenomination: simulationIdentity.denomination,
      }));
    } catch (runError) {
      if (runError.name !== "AbortError" && simRequestRef.current === request) {
        setSimulationError(runError.message);
      }
    } finally {
      if (simRequestRef.current === request) {
        simRequestRef.current = null;
        setSimulationLoading(false);
      }
    }
  }, [
    abortSimulation,
    simulationFormIsValid,
    simulationBlockingErrors,
    simulationIdentity,
    simulationIdentityState.error,
    startSum,
    endSum,
    weightsValid,
    setPersistedResults,
  ]);

  const runRealEstate = useCallback(async () => {
    if (!realEstateFormIsValid) {
      setRealEstateError(validationMessage(realEstateBlockingErrors));
      return;
    }
    if (fxLoading) {
      setRealEstateError(T.retirement.realEstate.errors.fxLoading);
      return;
    }
    if (fxError) {
      setRealEstateError(T.retirement.realEstate.errors.fxMissing.replace("{error}", fxError));
      return;
    }
    if (!cagrFreshness.ok) {
      setRealEstateError(
        cagrFreshness.reason === "missing"
          ? T.retirement.realEstate.errors.portfolioCagrMissing
          : T.retirement.realEstate.errors.portfolioCagrStale
      );
      return;
    }
    if (!realEstatePlan) {
      setRealEstateError(realEstatePlanState.error?.message || T.common.strategyInvalidInputs);
      return;
    }

    abortRealEstate();
    const controller = new AbortController();
    const request = { controller, id: newRequestId(), key: realEstatePlan.key };
    realEstateRequestRef.current = request;
    setRealEstateLoading(true);
    setRealEstateError(null);
    const headers = { "Content-Type": "application/json" };

    try {
      const promises = realEstatePlan.requests.flatMap(({ country, main, sweep }) => [
        fetch(`${API}/api/realestate`, {
          method: "POST",
          headers,
          body: JSON.stringify({ ...main, request_id: request.id }),
          signal: controller.signal,
        })
          .then((response) =>
            readJsonResponse(
              response,
              T.retirement.realEstate.errors.analysisRequest.replace(
                "{country}",
                country.toUpperCase()
              )
            )
          )
          .then((data) => {
            if (data.request_id !== request.id) {
              throw new Error(T.retirement.responseIdentityMismatch);
            }
            if (!isRealEstateMainResultForRequest(data, main, request.id)) {
              throw new Error(
                T.common.invalidResponse.replace(
                  "{label}",
                  T.retirement.realEstate.errors.analysisRequest.replace(
                    "{country}",
                    country.toUpperCase()
                  )
                )
              );
            }
            return { type: "main", country, data };
          }),
        fetch(`${API}/api/realestate/sweep`, {
          method: "POST",
          headers,
          body: JSON.stringify({ ...sweep, request_id: request.id }),
          signal: controller.signal,
        })
          .then((response) =>
            readJsonResponse(
              response,
              T.retirement.realEstate.errors.sweepRequest.replace(
                "{country}",
                country.toUpperCase()
              )
            )
          )
          .then((data) => {
            if (data.request_id !== request.id) {
              throw new Error(T.retirement.responseIdentityMismatch);
            }
            if (!isRealEstateSweepResultForRequest(data, sweep, request.id)) {
              throw new Error(
                T.common.invalidResponse.replace(
                  "{label}",
                  T.retirement.realEstate.errors.sweepRequest.replace(
                    "{country}",
                    country.toUpperCase()
                  )
                )
              );
            }
            return { type: "sweep", country, data };
          }),
      ]);
      const responses = await Promise.all(promises);
      if (realEstateRequestRef.current !== request || request.key !== realEstatePlan.key) {
        return;
      }
      const mainResults = {};
      const sweepData = {};
      for (const response of responses) {
        if (response.type === "main") mainResults[response.country] = response.data;
        if (response.type === "sweep") sweepData[response.country] = response.data;
      }
      setPersistedResults((current) => ({
        ...current,
        resultsByCountry: mainResults,
        sweepResults: sweepData,
        resultCurrency: realEstatePlan.resultCurrency,
        realEstateResultKey: realEstatePlan.key,
        realEstateRequestPlan: realEstatePlan.requestSnapshot,
        realEstateResultConfig: realEstatePlan.displayConfig,
        realEstateResultRetirementConfig: realEstatePlan.simulationConfig,
        realEstateResultCurrency: realEstatePlan.resultCurrency,
      }));
    } catch (runError) {
      if (runError.name !== "AbortError" && realEstateRequestRef.current === request) {
        controller.abort();
        setRealEstateError(runError.message);
      }
    } finally {
      if (realEstateRequestRef.current === request) {
        realEstateRequestRef.current = null;
        setRealEstateLoading(false);
      }
    }
  }, [
    abortRealEstate,
    cagrFreshness,
    realEstateFormIsValid,
    realEstateBlockingErrors,
    fxError,
    fxLoading,
    realEstatePlan,
    realEstatePlanState.error,
    setPersistedResults,
  ]);

  const onLoadScenario = useCallback(
    (scenarioConfig, _legacyResult, scenarioDataSource, scenarioName) => {
      const prepared = prepareRetirementConfig(scenarioConfig);
      if (!prepared.valid) {
        const futureSchema = prepared.validation.errors.some(
          (validationError) => validationError.code === "future_schema"
        );
        setSimulationError(
          futureSchema ? T.retirement.futureSchemaIncompatible : T.retirement.invalidInputsReason
        );
        return false;
      }
      abortAll();
      const nextConfig = prepared.config;
      const nextDenomination = nextConfig.denomination === "EUR" ? "EUR" : "USD";
      const nextDataSource = scenarioDataSource || nextConfig.dataSource || "yfinance";
      const replacement = replace(nextConfig);
      if (replacement?.valid === false) {
        setSimulationError(T.retirement.invalidInputsReason);
        return false;
      }
      setDenomination(nextDenomination);
      if (nextDataSource !== dataSource && setDataSource) setDataSource(nextDataSource);
      setPersistedResults((current) => ({
        ...current,
        result: null,
        resultCompletedAt: null,
        resultKey: null,
        resultInputKey: null,
        resultRequestPayload: null,
        resultConfig: null,
        resultDataSource: null,
        resultDenomination: null,
        resultsByCountry: {},
        sweepResults: null,
        resultCurrency: null,
        realEstateResultKey: null,
        realEstateRequestPlan: null,
        realEstateResultConfig: null,
        realEstateResultRetirementConfig: null,
        realEstateResultCurrency: null,
      }));
      setSimulationError(null);
      setMode("simulation");
      if (scenarioName) {
        announceStatus(T.retirement.scenarios.comparison.loaded.replace("{name}", scenarioName));
      }
      return true;
    },
    [
      abortAll,
      announceStatus,
      dataSource,
      replace,
      setDataSource,
      setDenomination,
      setMode,
      setPersistedResults,
    ]
  );

  const resetRetirementConfig = useCallback(() => {
    const replacement = replace(DEFAULT_CFG);
    if (replacement?.valid) {
      setDenomination("USD");
      setSimulationError(null);
      setRealEstateError(null);
    }
  }, [replace, setDenomination]);

  const purgeResults = useCallback(() => setPersistedResults(EMPTY_RESULTS), [setPersistedResults]);
  const realEstateInvalidReason = !realEstateFormIsValid
    ? validationMessage(realEstateBlockingErrors)
    : realEstatePersistedConfigErrorPath
      ? T.retirement.realEstate.errors.persistedConfigInvalid.replace(
          "{path}",
          realEstatePersistedConfigErrorPath
        )
      : fxLoading
        ? T.retirement.realEstate.errors.fxLoading
        : fxError
          ? T.retirement.realEstate.errors.fxMissing.replace("{error}", fxError)
          : !cagrFreshness.ok
            ? cagrFreshness.reason === "missing"
              ? T.retirement.realEstate.errors.portfolioCagrMissing
              : cagrFreshness.reason === "denomination"
                ? T.retirement.realEstate.errors.portfolioCagrCurrencyMismatch
                    .replace("{simulationCurrency}", resultDenomination || "—")
                    .replace("{analysisCurrency}", reCfg.baseCurrency || "EUR")
                : T.retirement.realEstate.errors.portfolioCagrStale
            : !realEstatePlan
              ? realEstatePlanState.error?.message || T.common.strategyInvalidInputs
              : null;
  const realEstateInputsValid = realEstateInvalidReason == null;
  const mountedFormIsValid = mode === "realestate" ? realEstateInputsValid : simulationFormIsValid;
  const runInputsValid = mountedFormIsValid && (mode === "realestate" || weightsValid);
  const loading = mode === "realestate" ? realEstateLoading : simulationLoading;
  const error = mode === "realestate" ? realEstateError : simulationError;
  const activeBlockingErrors =
    mode === "realestate" ? realEstateBlockingErrors : simulationBlockingErrors;
  const invalidReason =
    activeBlockingErrors.length > 0
      ? validationMessage(activeBlockingErrors)
      : !formIsValid
        ? T.retirement.invalidInputsReason
        : null;

  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
      <ResizableSidebar>
        <RetirementSidebar
          cfg={cfg}
          upd={upd}
          mode={mode}
          setMode={setMode}
          totalCagr={
            reCfg.usePortfolioCagr && cagrFreshness.ok ? (result?.total_cagr ?? null) : null
          }
          reCfg={reCfg}
          reUpd={reUpd}
          reResetCountry={reResetCountry}
          convert={convert}
          fxLoading={fxLoading}
          fxError={fxError}
          denomination={denomination}
          onDenominationChange={setDenomination}
          dataSource={dataSource}
          configValidation={configValidation}
          onResetConfig={resetRetirementConfig}
        />
      </ResizableSidebar>
      <div
        role="main"
        aria-label={T.retirement.title}
        style={{ flex: 1, overflow: "auto", padding: "0 28px 24px", overscrollBehavior: "contain" }}
      >
        <RetirementContent
          cfg={cfg}
          result={renderableResult}
          resultCompletedAt={simulationEnvelopeComplete ? resultCompletedAt : null}
          resultConfig={simulationEnvelopeComplete ? resultConfig : null}
          resultDenomination={simulationEnvelopeComplete ? resultDenomination : null}
          staleResult={simulationEnvelopeComplete && !simulationResultMatches}
          loading={loading}
          run={mode === "realestate" ? runRealEstate : run}
          cancel={mode === "realestate" ? abortRealEstate : abortSimulation}
          error={error}
          status={status}
          weightsValid={runInputsValid}
          formIsValid={mountedFormIsValid}
          invalidReason={
            mode === "realestate" && realEstateInvalidReason
              ? realEstateInvalidReason
              : invalidReason
          }
          allocationValid={weightsValid}
          startSum={startSum}
          endSum={endSum}
          mode={mode}
          setMode={setMode}
          resultsByCountry={renderableResultsByCountry}
          sweepResults={renderableSweepResults}
          reCfg={reCfg}
          realEstateResultConfig={renderableRealEstateConfig}
          realEstateRequestPlan={renderableRealEstateRequestPlan}
          staleRealEstateResult={realEstateEnvelopeComplete && !realEstateResultMatches}
          baseCurrency={reCfg.baseCurrency || "EUR"}
          resultCurrency={renderableRealEstateCurrency}
          realEstateResultCurrency={renderableRealEstateCurrency}
          convert={convert}
          dataSource={dataSource}
          denomination={denomination}
          onLoadScenario={onLoadScenario}
          onPurge={purgeResults}
          persistenceIssue={resultPersistence?.persistenceIssue ?? null}
        />
      </div>
    </div>
  );
}
