import { Component, useState, useCallback, useEffect, useMemo, useRef } from "react";
import { C, sans } from "../../theme";
import { T } from "../../i18n";
import { API } from "../../constants";
import { fetchPluginRegistry } from "../../utils/pluginRegistry";
import usePersistedState from "../../hooks/usePersistedState";
import useDenomination from "../../hooks/useDenomination";
import ResizableSidebar from "../../components/ui/ResizableSidebar";
import { FormValidityProvider, useFormValidity } from "../../components/ui/FormValidity";
import useBacktestConfig from "./useBacktestConfig";
import useOptimizeConfig from "./useOptimizeConfig";
import useExploreConfig, { effectiveRepresentativeMethod } from "./useExploreConfig";
import useExploreResult from "./useExploreResult";
import BacktestSidebar from "./BacktestSidebar";
import OptimizeSidebar from "./OptimizeSidebar";
import ExploreSidebar from "./ExploreSidebar";
import BacktestContent from "./BacktestContent";
import OptimizeContent from "./OptimizeContent";
import ExploreContent from "./ExploreContent";
import {
  exploreComputationKey,
  exploreResultMatchesRequest,
  resultUsesProviderPlugins,
  strategyResultMatchesRequest,
  strategyResultPluginStatus,
  strategyResultWarnings,
  withStrategyProvenance,
} from "./resultProvenance";
import {
  STRATEGY_RESULT_PERSISTENCE_OPTIONS,
  STRATEGY_RESULT_STORAGE_KEYS,
} from "./strategyResultPersistence";
import { collectStrategyResult } from "./strategyStream";

function persistenceWarning(issue, mode) {
  if (issue === "size") return T.common.strategyResultCacheSizeWarning;
  if (issue === "storage") return T.common.strategyResultCacheStorageWarning;
  if (issue === "invalid")
    return mode === "explore"
      ? T.common.exploreResultCacheInvalidWarning
      : T.common.strategyResultCacheInvalidWarning;
  if (issue === "incomplete") return T.common.exploreResultCacheIncompleteWarning;
  if (issue === "unreadable") return T.common.exploreResultCacheUnreadableWarning;
  return undefined;
}

export class StrategyTabErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failure: null, recoveryBlocked: false };
  }

  static getDerivedStateFromError(failure) {
    return { failure, recoveryBlocked: false };
  }

  recover = () => {
    try {
      for (const key of Object.values(STRATEGY_RESULT_STORAGE_KEYS)) {
        localStorage.removeItem(key);
      }
    } catch {
      this.setState({ recoveryBlocked: true });
      return;
    }
    this.setState({ failure: null, recoveryBlocked: false });
  };

  render() {
    if (!this.state.failure) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
        }}
      >
        <div
          style={{
            maxWidth: 560,
            padding: 20,
            background: C.danger + "11",
            border: `1px solid ${C.danger}44`,
            borderRadius: 8,
          }}
        >
          <div style={{ ...sans, color: C.danger, fontWeight: 590, marginBottom: 8 }}>
            {T.common.strategyTabStoppedSafely || "Strategy tab stopped safely"}
          </div>
          <div style={{ ...sans, color: C.text, fontSize: 13, lineHeight: 1.5, marginBottom: 12 }}>
            {this.state.recoveryBlocked
              ? T.common.strategyTabStorageRecoveryFailed ||
                "Saved Strategy results could not be cleared. Check browser storage access and retry."
              : T.common.strategyTabRecoveryMessage ||
                "A saved or newly returned result could not be displayed safely. Clear only the saved Strategy results and retry."}
          </div>
          <button
            type="button"
            onClick={this.recover}
            style={{
              ...sans,
              color: C.text,
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: "6px 12px",
              cursor: "pointer",
            }}
          >
            {T.common.strategyTabClearAndRetry || "Clear saved results and retry"}
          </button>
        </div>
      </div>
    );
  }
}

export default function PortfolioTab(props) {
  return (
    <StrategyTabErrorBoundary>
      <FormValidityProvider>
        <PortfolioTabContent {...props} />
      </FormValidityProvider>
    </StrategyTabErrorBoundary>
  );
}

function PortfolioTabContent({ dataSource }) {
  const [mode, setMode] = usePersistedState("meridian:portfolioMode", "backtest");
  const [denomination, setDenomination] = useDenomination();
  const { isValid: formIsValid } = useFormValidity();

  const bt = useBacktestConfig();
  const [btResult, setBtResult, btPersistence] = usePersistedState(
    STRATEGY_RESULT_STORAGE_KEYS.backtest,
    null,
    STRATEGY_RESULT_PERSISTENCE_OPTIONS.backtest
  );
  const [btLoading, setBtLoading] = useState(false);
  const [btError, setBtError] = useState(null);

  const opt = useOptimizeConfig();
  const [optResult, setOptResult, optPersistence] = usePersistedState(
    STRATEGY_RESULT_STORAGE_KEYS.optimize,
    null,
    STRATEGY_RESULT_PERSISTENCE_OPTIONS.optimize
  );
  const [optLoading, setOptLoading] = useState(false);
  const [optError, setOptError] = useState(null);

  const exp = useExploreConfig();
  const [expResult, setExpResult, expPersistence] = useExploreResult();
  const [expLoading, setExpLoading] = useState(false);
  const [expError, setExpError] = useState(null);
  const representativeMethod = effectiveRepresentativeMethod(exp.cfg);

  const btAbortRef = useRef(null);
  const optAbortRef = useRef(null);
  const expAbortRef = useRef(null);

  const [progress, setProgress] = useState(null);
  const buildBtPayload = bt.toApiPayload;
  const buildOptPayload = opt.toApiPayload;
  const buildExpPayload = exp.toApiPayload;
  const buildExpResultIdentityPayload = exp.toResultIdentityPayload;
  const btPayload = useMemo(
    () => ({ ...buildBtPayload(denomination), data_source: dataSource, denomination }),
    [buildBtPayload, dataSource, denomination]
  );
  const optPayload = useMemo(
    () => ({ ...buildOptPayload(denomination), data_source: dataSource, denomination }),
    [buildOptPayload, dataSource, denomination]
  );
  const expPayload = useMemo(
    () => ({ ...buildExpPayload(), data_source: dataSource, denomination }),
    [buildExpPayload, dataSource, denomination]
  );
  const expResultIdentityPayload = useMemo(
    () => ({ ...buildExpResultIdentityPayload(), data_source: dataSource, denomination }),
    [buildExpResultIdentityPayload, dataSource, denomination]
  );

  const btRequestMatches =
    formIsValid && strategyResultMatchesRequest(btResult, btPayload, { source: false });
  const optRequestMatches =
    formIsValid && strategyResultMatchesRequest(optResult, optPayload, { source: false });
  const expRequestMatches =
    formIsValid &&
    exploreResultMatchesRequest(expResult, expResultIdentityPayload, { source: false });
  const expComputationKey = exploreComputationKey(expResultIdentityPayload);
  const pluginBoundResults = useMemo(
    () => [btResult, optResult, expResult].filter(resultUsesProviderPlugins),
    [btResult, optResult, expResult]
  );
  const [pluginRegistry, setPluginRegistry] = useState({ checked: null, plugins: undefined });
  useEffect(() => {
    if (!pluginBoundResults.length) return;
    let active = true;
    fetchPluginRegistry().then((plugins) => {
      if (active) setPluginRegistry({ checked: pluginBoundResults, plugins });
    });
    return () => {
      active = false;
    };
  }, [pluginBoundResults]);
  const registryPlugins =
    pluginRegistry.checked === pluginBoundResults ? pluginRegistry.plugins : undefined;
  const btPluginStatus = strategyResultPluginStatus(btResult, registryPlugins);
  const optPluginStatus = strategyResultPluginStatus(optResult, registryPlugins);
  const expPluginStatus = strategyResultPluginStatus(expResult, registryPlugins);
  const btWarnings = strategyResultWarnings(btResult, btRequestMatches, btPluginStatus);
  const optWarnings = strategyResultWarnings(optResult, optRequestMatches, optPluginStatus);
  const expWarnings = strategyResultWarnings(expResult, expRequestMatches, expPluginStatus);
  const resultDenomination = (result) =>
    result?._request_payload?.denomination || result?.denomination || denomination;

  const abortRequest = useCallback((ref) => {
    ref.current?.controller.abort();
    ref.current = null;
  }, []);

  useEffect(() => {
    abortRequest(btAbortRef);
    setBtLoading(false);
    setBtError(null);
    setProgress(null);
  }, [btPayload, abortRequest]);

  useEffect(() => {
    abortRequest(optAbortRef);
    setOptLoading(false);
    setOptError(null);
    setProgress(null);
  }, [optPayload, abortRequest]);

  useEffect(() => {
    abortRequest(expAbortRef);
    setExpLoading(false);
    setExpError(null);
    setProgress(null);
  }, [expComputationKey, abortRequest]);

  useEffect(() => {
    if (formIsValid) return;
    abortRequest(btAbortRef);
    abortRequest(optAbortRef);
    abortRequest(expAbortRef);
    setBtLoading(false);
    setOptLoading(false);
    setExpLoading(false);
    setProgress(null);
  }, [abortRequest, formIsValid]);

  useEffect(() => {
    abortRequest(btAbortRef);
    abortRequest(optAbortRef);
    abortRequest(expAbortRef);
    setBtLoading(false);
    setOptLoading(false);
    setExpLoading(false);
    setProgress(null);
  }, [mode, abortRequest]);

  useEffect(
    () => () => {
      abortRequest(btAbortRef);
      abortRequest(optAbortRef);
      abortRequest(expAbortRef);
    },
    [abortRequest]
  );

  const runBacktest = useCallback(async () => {
    if (!formIsValid) {
      setBtError(T.common.strategyInvalidInputs);
      return;
    }
    abortRequest(btAbortRef);
    const controller = new AbortController();
    const request = { controller };
    btAbortRef.current = request;
    setBtLoading(true);
    setBtError(null);
    setProgress(null);
    try {
      const finalResult = await collectStrategyResult(`${API}/api/backtest`, btPayload, {
        signal: controller.signal,
        onProgress: (msg) => {
          if (btAbortRef.current === request) setProgress(msg);
        },
      });
      if (btAbortRef.current === request) {
        setBtResult(withStrategyProvenance(finalResult, btPayload));
      }
    } catch (e) {
      if (e.name !== "AbortError" && btAbortRef.current === request) setBtError(e);
    } finally {
      if (btAbortRef.current === request) {
        btAbortRef.current = null;
        setBtLoading(false);
        setProgress(null);
      }
    }
  }, [abortRequest, btPayload, formIsValid, setBtResult]);

  const runOptimize = useCallback(async () => {
    if (!formIsValid) {
      setOptError(T.common.strategyInvalidInputs);
      return;
    }
    abortRequest(optAbortRef);
    const controller = new AbortController();
    const request = { controller };
    optAbortRef.current = request;
    setOptLoading(true);
    setOptError(null);
    setProgress(null);
    try {
      const finalResult = await collectStrategyResult(`${API}/api/optimize`, optPayload, {
        signal: controller.signal,
        onProgress: (msg) => {
          if (optAbortRef.current === request) setProgress(msg);
        },
      });
      if (optAbortRef.current === request) {
        setOptResult(withStrategyProvenance(finalResult, optPayload));
      }
    } catch (e) {
      if (e.name !== "AbortError" && optAbortRef.current === request) setOptError(e);
    } finally {
      if (optAbortRef.current === request) {
        optAbortRef.current = null;
        setOptLoading(false);
        setProgress(null);
      }
    }
  }, [abortRequest, formIsValid, optPayload, setOptResult]);

  const runExplore = useCallback(async () => {
    if (!formIsValid) {
      setExpError(T.common.strategyInvalidInputs);
      return;
    }
    if (!exp.canRun) {
      setExpError(T.explore.selectCategoryToRun);
      return;
    }
    abortRequest(expAbortRef);
    const controller = new AbortController();
    const request = { controller };
    expAbortRef.current = request;
    setExpLoading(true);
    setExpError(null);
    setProgress(null);
    try {
      const finalResult = await collectStrategyResult(`${API}/api/cluster`, expPayload, {
        signal: controller.signal,
        onProgress: (msg) => {
          if (expAbortRef.current === request) setProgress(msg);
        },
      });
      if (expAbortRef.current === request) {
        setExpResult(withStrategyProvenance(finalResult, expResultIdentityPayload));
      }
    } catch (e) {
      if (e.name !== "AbortError" && expAbortRef.current === request) {
        setExpError(e);
      }
    } finally {
      if (expAbortRef.current === request) {
        expAbortRef.current = null;
        setExpLoading(false);
        setProgress(null);
      }
    }
  }, [abortRequest, exp.canRun, expPayload, expResultIdentityPayload, formIsValid, setExpResult]);

  const cancelBacktest = useCallback(() => btAbortRef.current?.controller.abort(), []);
  const cancelOptimize = useCallback(() => optAbortRef.current?.controller.abort(), []);
  const cancelExplore = useCallback(() => expAbortRef.current?.controller.abort(), []);

  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
      <ResizableSidebar>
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
              [T.portfolioTab.backtest, "backtest"],
              [T.portfolioTab.optimize, "optimize"],
              [T.portfolioTab.explore || "EXPLORE", "explore"],
            ].map(([label, key]) => (
              <button
                key={key}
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

          {mode === "backtest" ? (
            <BacktestSidebar
              cfg={bt.cfg}
              upd={bt.upd}
              dataSource={dataSource}
              denomination={denomination}
              onDenominationChange={setDenomination}
            />
          ) : mode === "optimize" ? (
            <OptimizeSidebar
              cfg={opt.cfg}
              upd={opt.upd}
              dataSource={dataSource}
              denomination={denomination}
              onDenominationChange={setDenomination}
            />
          ) : (
            <ExploreSidebar
              cfg={exp.cfg}
              upd={exp.upd}
              denomination={denomination}
              onDenominationChange={setDenomination}
            />
          )}
        </div>
      </ResizableSidebar>

      <div
        style={{ flex: 1, overflow: "auto", padding: "0 28px 24px", overscrollBehavior: "contain" }}
      >
        {mode === "backtest" ? (
          <BacktestContent
            result={btResult}
            loading={btLoading}
            run={runBacktest}
            error={btError}
            progress={progress}
            onPurge={() => setBtResult(null)}
            onCancel={cancelBacktest}
            hasCachedResult={!!btResult}
            staleResult={btWarnings.stale}
            unverifiableResult={btWarnings.unverifiable}
            denomination={resultDenomination(btResult)}
            runDisabled={!formIsValid}
            runDisabledReason={!formIsValid ? T.common.strategyInvalidInputs : undefined}
            cacheWarning={persistenceWarning(btPersistence.persistenceIssue)}
          />
        ) : mode === "optimize" ? (
          <OptimizeContent
            result={optResult}
            loading={optLoading}
            run={runOptimize}
            error={optError}
            progress={progress}
            onPurge={() => setOptResult(null)}
            onCancel={cancelOptimize}
            hasCachedResult={!!optResult}
            staleResult={optWarnings.stale}
            unverifiableResult={optWarnings.unverifiable}
            dataSource={dataSource}
            denomination={resultDenomination(optResult)}
            runDisabled={!formIsValid}
            runDisabledReason={!formIsValid ? T.common.strategyInvalidInputs : undefined}
            cacheWarning={persistenceWarning(optPersistence.persistenceIssue)}
          />
        ) : (
          <ExploreContent
            result={expResult}
            representativeMethod={representativeMethod}
            loading={expLoading}
            run={runExplore}
            error={expError}
            progress={progress}
            onPurge={() => setExpResult(null)}
            onCancel={cancelExplore}
            hasCachedResult={!!expResult}
            staleResult={expWarnings.stale}
            unverifiableResult={expWarnings.unverifiable}
            denomination={resultDenomination(expResult)}
            runDisabled={!exp.canRun || !formIsValid}
            runDisabledReason={
              !formIsValid ? T.common.strategyInvalidInputs : T.explore.selectCategoryToRun
            }
            cacheWarning={persistenceWarning(expPersistence.persistenceIssue, "explore")}
          />
        )}
      </div>
    </div>
  );
}
