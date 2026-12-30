import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatFixed, formatPlainValue } from "../../utils/localeNumber";
import { LineChart, Line, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { C, mono, sans, fmtCcy } from "../../theme";
import { getActiveLocale, getTranslationRevision, T } from "../../i18n";
import { API } from "../../constants";
import InfoTip from "../../components/ui/InfoTip";
import usePersistedState from "../../hooks/usePersistedState";
import { prepareRetirementConfig } from "./useConfig";
import { buildSimulationPayload } from "./buildSimulationPayload";
import { resolveFireCashFlowAssumptions } from "./fireAssumptions";
import { isRetirementResultForRequest, RETIREMENT_RESULT_SCHEMA_VERSION } from "./resultProvenance";

export const COMPARISON_SEED = 0x4d455249;
export const COMPARISON_SIMULATION_CAP = 1000;
const pct = (v) => (v == null || isNaN(v) ? "—" : formatFixed(v * 100, 1) + "%");

const SectionHead = ({ children, info, collapsed, onToggle }) => {
  const style = {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
    minHeight: 24,
    ...mono,
    fontSize: 13,
    color: C.textDim,
    letterSpacing: "normal",
    marginBottom: 8,
    marginTop: 32,
    cursor: onToggle ? "pointer" : "default",
    userSelect: "none",
    width: onToggle ? "100%" : undefined,
    padding: 0,
    background: "transparent",
    border: "none",
    textAlign: "left",
  };
  const content = (
    <>
      {onToggle != null && (
        <span
          aria-hidden="true"
          style={{
            fontSize: 11,
            color: C.textDim,
            display: "inline-block",
            width: 10,
            letterSpacing: "normal",
          }}
        >
          {collapsed ? "\u25B8" : "\u25BE"}
        </span>
      )}
      {children}
      {info && <InfoTip text={info} />}
    </>
  );
  return onToggle ? (
    <button type="button" aria-expanded={!collapsed} onClick={onToggle} style={style}>
      {content}
    </button>
  ) : (
    <div role="heading" aria-level={2} style={style}>
      {content}
    </div>
  );
};

let _cachedSelected = [];
let _cachedEntries = [];

export function getScenarioDataSource(sc) {
  return sc?.data_source || sc?.config?.dataSource || sc?.config?.data_source || "yfinance";
}

export function getScenarioDenomination(sc) {
  if (sc?.denomination === "USD" || sc?.denomination === "EUR") {
    if (sc?.config && typeof sc.config === "object" && !Array.isArray(sc.config)) {
      const legacyConfigDenomination = Object.prototype.hasOwnProperty.call(
        sc.config,
        "denomination"
      )
        ? sc.config.denomination
        : "USD";
      if (
        (legacyConfigDenomination !== "USD" && legacyConfigDenomination !== "EUR") ||
        legacyConfigDenomination !== sc.denomination
      ) {
        throw new TypeError(T.retirement.scenarios.conflictingDenomination);
      }
    }
    return sc.denomination;
  }
  if (sc && Object.prototype.hasOwnProperty.call(sc, "denomination")) {
    throw new TypeError(T.retirement.scenarios.invalidDenomination);
  }
  if (sc?.config && typeof sc.config === "object" && !Array.isArray(sc.config)) {
    if (sc.config.denomination === "USD" || sc.config.denomination === "EUR") {
      return sc.config.denomination;
    }
    if (Object.prototype.hasOwnProperty.call(sc.config, "denomination")) {
      throw new TypeError(T.retirement.scenarios.invalidDenomination);
    }
    return "USD";
  }
  throw new TypeError(T.retirement.scenarios.missingDenomination);
}

function validateScenarioListDenomination(sc) {
  if (!sc || !Object.prototype.hasOwnProperty.call(sc, "denomination")) {
    throw new TypeError(T.retirement.scenarios.missingDenomination);
  }
  return getScenarioDenomination(sc);
}

export function withComparisonSeed(config) {
  return config?.seed == null ? { ...config, seed: COMPARISON_SEED } : config;
}

export function getRetirementMetricIndex(retireMonth, percentileValues) {
  if (!Array.isArray(percentileValues) || percentileValues.length === 0) return null;
  if (!Number.isSafeInteger(retireMonth) || retireMonth < 0) return null;
  return retireMonth < percentileValues.length ? retireMonth : null;
}

export function getResultTerminalIndex(result, percentileValues) {
  if (!Array.isArray(percentileValues) || percentileValues.length === 0) return null;
  const schemaVersion = result?.schema_version;
  if (schemaVersion == null || schemaVersion <= 2) return percentileValues.length - 1;
  if (schemaVersion !== RETIREMENT_RESULT_SCHEMA_VERSION) return null;
  const terminalMonth = result?.display_months;
  if (!Number.isSafeInteger(terminalMonth) || terminalMonth < 0) return null;
  return terminalMonth < percentileValues.length ? terminalMonth : null;
}

export function buildComparisonSummary(config, result) {
  const percentiles = result?.percentiles;
  const p50 = percentiles?.p50 || [];
  if (!p50.length) return null;
  const last = getResultTerminalIndex(result, p50);
  if (last == null) throw new TypeError(T.retirement.scenarios.noResult);
  const retireMonth = result?.retire_month ?? (config?.retirement?.startYear ?? 0) * 12;
  const retireIdx = getRetirementMetricIndex(retireMonth, p50);
  const yieldMode = config?.fire?.yieldMode ?? "portfolio";
  const resolvedYield =
    yieldMode === "portfolio"
      ? (config?.tax?.divYield ?? 2) / 100
      : yieldMode === "fii"
        ? 0.09
        : yieldMode === "reit"
          ? 0.04
          : (config?.fire?.customYield ?? 5) / 100;
  const allocation = (config?.fire?.incomeAllocation ?? 100) / 100;
  const { monthlyExpenses } = resolveFireCashFlowAssumptions(config);
  const fiMultiple = config?.fire?.fiMultiple ?? 30;
  const fiNumber = Math.round(monthlyExpenses * 12 * fiMultiple);
  const nowPassiveIncome = Math.round((p50[0] * allocation * resolvedYield) / 12);
  const retireWealth = retireIdx == null ? null : p50[retireIdx];
  const retirePassiveIncome =
    retireWealth == null ? null : Math.round((retireWealth * allocation * resolvedYield) / 12);
  return {
    medianFinal: p50[last],
    ruinRate: result.ruin_rate,
    p10Final: percentiles?.p10?.[last],
    p90Final: percentiles?.p90?.[last],
    retireMonth,
    nPhases: (config?.phases || []).length,
    nowPassiveIncome,
    retirePassiveIncome,
    retireExpCoverage:
      retirePassiveIncome == null
        ? null
        : monthlyExpenses > 0
          ? retirePassiveIncome / monthlyExpenses
          : null,
    retireFiRatio: retireWealth == null ? null : fiNumber > 0 ? retireWealth / fiNumber : null,
    fiNumber,
    monthlyExpenses,
    resolvedYield,
  };
}

async function responseError(response) {
  const body = await response.json().catch(() => null);
  return new Error(body?.detail || `HTTP ${response.status}`);
}

export function buildComparisonChartData(entries) {
  if (entries.length === 0) return [];
  const maxLen = Math.max(...entries.map((entry) => entry.result?.percentiles?.p50?.length || 0));
  if (maxLen === 0) return [];
  const step = Math.max(1, Math.floor(maxLen / 120));
  const months = [];
  for (let month = 0; month < maxLen; month += step) months.push(month);
  if (months.at(-1) !== maxLen - 1) months.push(maxLen - 1);
  return months.map((month) => {
    const row = { month };
    entries.forEach((entry, index) => {
      const p50 = entry.result?.percentiles?.p50 || [];
      if (month < p50.length) row[`s${index}`] = Math.round(p50[month]);
    });
    return row;
  });
}

export default function ScenarioCompare({ onLoadScenario }) {
  const [scenarios, setScenarios] = useState([]);
  const [selected, setSelected] = useState(_cachedSelected);
  const [entries, setEntries] = useState(_cachedEntries);
  const [loading, setLoading] = useState(false);
  const [compareErrors, setCompareErrors] = useState([]);
  const [operationError, setOperationError] = useState(null);
  const comparisonRequestRef = useRef(null);
  const loadRequestRef = useRef(null);
  const renameQueueRef = useRef(new Map());
  const colors = [C.accent, C.accent3, C.accent2, C.iris, C.danger];
  const comparisonText = T.retirement.scenarios.comparison;
  const [diffOnly, setDiffOnly] = usePersistedState("meridian:compareConfigDiffOnly", false);
  const [collapsed, setCollapsed] = usePersistedState("meridian:compareCollapsed", {
    saved: false,
    select: false,
  });
  const toggleCollapsed = useCallback(
    (key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] })),
    [setCollapsed]
  );
  const selectionKey = useMemo(() => JSON.stringify(selected), [selected]);
  const selectionKeyRef = useRef(selectionKey);
  const abortComparison = useCallback(() => {
    comparisonRequestRef.current?.controller.abort();
    comparisonRequestRef.current = null;
  }, []);
  const abortLoad = useCallback(() => {
    loadRequestRef.current?.controller.abort();
    loadRequestRef.current = null;
  }, []);
  const invalidateComparison = useCallback(() => {
    abortComparison();
    setLoading(false);
    setEntries([]);
    setCompareErrors([]);
  }, [abortComparison]);

  useEffect(() => {
    _cachedSelected = selected;
  }, [selected]);
  useEffect(() => {
    _cachedEntries = entries;
  }, [entries]);
  useEffect(() => {
    if (selectionKeyRef.current === selectionKey) return;
    selectionKeyRef.current = selectionKey;
    invalidateComparison();
  }, [invalidateComparison, selectionKey]);

  useEffect(
    () => () => {
      abortComparison();
      abortLoad();
    },
    [abortComparison, abortLoad]
  );

  useEffect(() => {
    setOperationError(null);
    fetch(`${API}/api/scenarios`)
      .then(async (response) => {
        if (!response.ok) throw await responseError(response);
        return response.json();
      })
      .then((d) => {
        const nextScenarios = d.scenarios || [];
        nextScenarios.forEach(validateScenarioListDenomination);
        const availableIds = new Set(nextScenarios.map((scenario) => scenario.id));
        setScenarios(nextScenarios);
        setSelected((current) => current.filter((id) => availableIds.has(id)));
        setEntries((current) => current.filter((entry) => availableIds.has(entry.id)));
      })
      .catch((failure) =>
        setOperationError(
          `${T.retirement.scenarios.listFailed}: ${failure?.message || T.common.error}`
        )
      );
  }, []);

  const toggle = useCallback(
    (id) => {
      setOperationError(null);
      if (selected.includes(id)) {
        invalidateComparison();
        setSelected(selected.filter((value) => value !== id));
        return;
      }
      const candidate = scenarios.find((scenario) => scenario.id === id);
      const selectedScenarios = scenarios.filter((scenario) => selected.includes(scenario.id));
      if (
        candidate &&
        selectedScenarios.some(
          (scenario) => getScenarioDenomination(scenario) !== getScenarioDenomination(candidate)
        )
      ) {
        setOperationError(T.retirement.scenarios.mixedDenomination);
        return;
      }
      invalidateComparison();
      setSelected([...selected, id].slice(-4));
    },
    [invalidateComparison, scenarios, selected]
  );

  const remove = useCallback(async (id) => {
    setOperationError(null);
    try {
      const response = await fetch(`${API}/api/scenarios/${id}`, { method: "DELETE" });
      if (!response.ok) throw await responseError(response);
      setScenarios((prev) => prev.filter((s) => s.id !== id));
      setSelected((prev) => prev.filter((x) => x !== id));
      setEntries((prev) => prev.filter((e) => e.id !== id));
    } catch (failure) {
      setOperationError(
        `${T.retirement.scenarios.deleteFailed}: ${failure?.message || T.common.error}`
      );
    }
  }, []);

  const rename = useCallback((id, newName, previousName) => {
    let queue = renameQueueRef.current.get(id);
    if (!queue) {
      queue = {
        authoritativeName: previousName,
        latestSequence: 0,
        pending: 0,
        tail: Promise.resolve(),
      };
      renameQueueRef.current.set(id, queue);
    }
    const sequence = ++queue.latestSequence;
    queue.pending += 1;
    setOperationError(null);
    setScenarios((prev) => prev.map((s) => (s.id === id ? { ...s, name: newName } : s)));
    const operation = queue.tail.then(async () => {
      try {
        const res = await fetch(`${API}/api/scenarios/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: newName }),
        });
        if (!res.ok) throw await responseError(res);
        const accepted = await res.json();
        if (
          !accepted ||
          accepted.id !== id ||
          typeof accepted.name !== "string" ||
          !accepted.name.trim()
        ) {
          throw new Error(T.retirement.scenarios.invalidRenameResponse);
        }
        queue.authoritativeName = accepted.name;
        if (sequence === queue.latestSequence) {
          setScenarios((current) =>
            current.map((scenario) =>
              scenario.id === id && scenario.name === newName
                ? { ...scenario, name: accepted.name }
                : scenario
            )
          );
          setOperationError(null);
        }
      } catch (failure) {
        if (sequence === queue.latestSequence) {
          setScenarios((current) =>
            current.map((scenario) =>
              scenario.id === id && scenario.name === newName
                ? { ...scenario, name: queue.authoritativeName }
                : scenario
            )
          );
          setOperationError(
            `${T.retirement.scenarios.renameFailed}: ${failure?.message || T.common.error}`
          );
        }
      } finally {
        queue.pending -= 1;
        if (queue.pending === 0 && renameQueueRef.current.get(id) === queue) {
          renameQueueRef.current.delete(id);
        }
      }
    });
    queue.tail = operation;
    return operation;
  }, []);

  const load = useCallback(
    async (sc) => {
      if (!onLoadScenario) return;
      abortLoad();
      const controller = new AbortController();
      const request = { controller, id: sc.id };
      loadRequestRef.current = request;
      const isActive = () => loadRequestRef.current === request && !controller.signal.aborted;
      setOperationError(null);
      try {
        const res = await fetch(`${API}/api/scenarios/${sc.id}`, { signal: controller.signal });
        if (!isActive()) return;
        if (!res.ok) throw await responseError(res);
        const full = await res.json();
        if (!isActive()) return;
        const prepared = prepareRetirementConfig(full.config);
        if (!prepared.valid) {
          const futureSchema = prepared.validation.errors.some(
            (error) => error.code === "future_schema"
          );
          throw new TypeError(
            futureSchema ? T.retirement.futureSchemaIncompatible : T.retirement.invalidInputsReason
          );
        }
        const loaded = onLoadScenario(full.config, null, getScenarioDataSource(full), sc.name);
        if (loaded === false) throw new TypeError(T.retirement.invalidInputsReason);
      } catch (failure) {
        if (failure?.name !== "AbortError" && isActive()) {
          setOperationError(
            `${T.retirement.scenarios.loadFailed}: ${failure?.message || T.common.error}`
          );
        }
      } finally {
        if (loadRequestRef.current === request) loadRequestRef.current = null;
      }
    },
    [abortLoad, onLoadScenario]
  );

  const compare = useCallback(async () => {
    if (selected.length < 2) return;
    abortComparison();
    const controller = new AbortController();
    const request = { controller, key: selectionKey };
    comparisonRequestRef.current = request;
    const isActive = () =>
      comparisonRequestRef.current === request &&
      selectionKeyRef.current === request.key &&
      !controller.signal.aborted;
    const selectedIds = [...selected];
    setLoading(true);
    setOperationError(null);
    setCompareErrors([]);
    const newEntries = [];
    const failures = [];
    try {
      const selectedScenarios = [];
      for (const id of selectedIds) {
        const response = await fetch(`${API}/api/scenarios/${id}`, {
          signal: controller.signal,
        });
        if (!isActive()) return;
        if (!response.ok) throw await responseError(response);
        selectedScenarios.push(await response.json());
        if (!isActive()) return;
      }
      const preparedScenarios = [];
      for (const sc of selectedScenarios) {
        if (!sc.config) {
          failures.push({ name: sc.name || sc.id, status: T.retirement.scenarios.missingConfig });
          continue;
        }
        const prepared = prepareRetirementConfig(sc.config);
        if (!prepared.valid) {
          const futureSchema = prepared.validation.errors.some(
            (error) => error.code === "future_schema"
          );
          failures.push({
            name: sc.name || sc.id,
            status: futureSchema
              ? T.retirement.futureSchemaIncompatible
              : T.retirement.invalidInputsReason,
          });
          continue;
        }
        preparedScenarios.push({
          ...sc,
          comparisonConfig: withComparisonSeed(prepared.config),
        });
      }
      if (failures.length > 0) {
        if (!isActive()) return;
        setEntries([]);
        setCompareErrors(failures);
        return;
      }

      const denominations = new Set(preparedScenarios.map(getScenarioDenomination));
      if (denominations.size !== 1) {
        if (!isActive()) return;
        setEntries([]);
        setOperationError(T.retirement.scenarios.mixedDenomination);
        return;
      }

      for (const sc of preparedScenarios) {
        try {
          const scenarioDataSource = getScenarioDataSource(sc);
          const comparisonConfig = sc.comparisonConfig;
          const comparisonPayload = buildSimulationPayload(comparisonConfig, {
            nSimsCap: COMPARISON_SIMULATION_CAP,
            dataSource: scenarioDataSource,
          });
          const res = await fetch(`${API}/api/simulate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(comparisonPayload),
            signal: controller.signal,
          });
          if (!isActive()) return;
          if (!res.ok) throw await responseError(res);
          const result = await res.json();
          if (!isActive()) return;
          if (!isRetirementResultForRequest(result, comparisonPayload)) {
            throw new Error(T.retirement.scenarios.noResult);
          }
          newEntries.push({
            id: sc.id,
            name: sc.name,
            config: comparisonConfig,
            denomination: getScenarioDenomination(sc),
            dataSource: scenarioDataSource,
            result,
            summary: buildComparisonSummary(comparisonConfig, result),
          });
        } catch (failure) {
          if (failure?.name === "AbortError" || !isActive()) throw failure;
          failures.push({ name: sc.name || sc.id, status: failure?.message || T.common.error });
        }
      }
      if (!isActive()) return;
      setEntries(newEntries);
      setCompareErrors(failures);
    } catch (failure) {
      if (failure?.name === "AbortError" || !isActive()) return;
      setEntries([]);
      setOperationError(
        `${T.retirement.scenarios.compareFailed}: ${failure?.message || T.common.error}`
      );
    } finally {
      if (comparisonRequestRef.current === request) {
        comparisonRequestRef.current = null;
        setLoading(false);
      }
    }
  }, [abortComparison, selected, selectionKey]);

  const chartData = useMemo(() => buildComparisonChartData(entries), [entries]);

  return (
    <div>
      {operationError && (
        <div
          role="alert"
          style={{
            marginTop: 16,
            padding: "10px 12px",
            borderRadius: 6,
            border: `1px solid ${C.danger}55`,
            background: C.danger + "12",
            color: C.danger,
            ...sans,
            fontSize: 13,
            lineHeight: 1.5,
          }}
        >
          {operationError}
        </div>
      )}
      <SectionHead collapsed={collapsed.saved} onToggle={() => toggleCollapsed("saved")}>
        {comparisonText.savedScenarios}
        <span
          style={{ ...sans, fontSize: 12, color: C.muted, marginLeft: 6, letterSpacing: "normal" }}
        >
          ({scenarios.length})
        </span>
      </SectionHead>
      {!collapsed.saved &&
        (scenarios.length === 0 ? (
          <div
            style={{
              ...sans,
              fontSize: 13,
              color: C.textDim,
              lineHeight: 1.5,
              padding: "10px 12px",
              background: C.panel,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
            }}
          >
            {T.retirement.scenarios.empty}
          </div>
        ) : (
          scenarios.map((sc) => (
            <ManagementRow
              key={sc.id}
              sc={sc}
              onLoad={() => load(sc)}
              onRename={rename}
              onRemove={() => remove(sc.id)}
              canLoad={!!onLoadScenario}
            />
          ))
        ))}

      {scenarios.length > 0 && (
        <>
          <SectionHead collapsed={collapsed.select} onToggle={() => toggleCollapsed("select")}>
            {comparisonText.selectScenarios}
            {selected.length > 0 && (
              <span
                style={{
                  ...sans,
                  fontSize: 12,
                  color: C.muted,
                  marginLeft: 6,
                  letterSpacing: "normal",
                }}
              >
                ({comparisonText.selectedCount.replace("{count}", selected.length)})
              </span>
            )}
          </SectionHead>
          {!collapsed.select && (
            <>
              <div
                style={{
                  ...sans,
                  fontSize: 12,
                  color: C.textDim,
                  marginBottom: 8,
                  display: "flex",
                  alignItems: "center",
                }}
              >
                {comparisonText.instruction}
                <InfoTip text={comparisonText.instructionInfo} />
              </div>
              {scenarios.map((sc) => {
                const checked = selected.includes(sc.id);
                return (
                  <label
                    key={sc.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 12px",
                      marginBottom: 4,
                      borderRadius: 6,
                      cursor: "pointer",
                      background: checked ? C.accent + "15" : C.panel,
                      border: `1px solid ${checked ? C.accent + "44" : C.border}`,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(sc.id)}
                      aria-label={`${T.retirement.scenarios.select}: ${sc.name}`}
                      style={{ width: 18, height: 18, accentColor: C.accent, flexShrink: 0 }}
                    />
                    <div style={{ flex: 1 }}>
                      <div style={{ ...sans, fontSize: 13, fontWeight: 510, color: C.text }}>
                        {sc.name}
                      </div>
                      {sc.summary && (
                        <div style={{ ...mono, fontSize: 12, color: C.textDim, marginTop: 2 }}>
                          {comparisonText.median}:{" "}
                          {fmtCcy(sc.summary.medianFinal, getScenarioDenomination(sc))} ·{" "}
                          {comparisonText.ruin}: {pct(sc.summary.ruinRate)}
                          <InfoTip text={comparisonText.summaryInfo} label={sc.name} />
                        </div>
                      )}
                    </div>
                  </label>
                );
              })}
              <button
                type="button"
                onClick={compare}
                disabled={selected.length < 2 || loading}
                style={{
                  ...mono,
                  fontSize: 14,
                  fontWeight: 590,
                  letterSpacing: "normal",
                  padding: "8px 24px",
                  borderRadius: 6,
                  marginTop: 8,
                  cursor: selected.length >= 2 ? "pointer" : "not-allowed",
                  background: selected.length >= 2 ? C.accent : C.muted,
                  color: selected.length >= 2 ? C.bg : C.textDim,
                  border: "none",
                  width: "100%",
                }}
              >
                {loading
                  ? comparisonText.loading
                  : comparisonText.compareCount.replace("{count}", selected.length)}
              </button>
            </>
          )}
        </>
      )}

      {compareErrors.length > 0 && (
        <div
          role="alert"
          style={{
            marginTop: 16,
            background: C.danger + "12",
            border: `1px solid ${C.danger}44`,
            borderRadius: 6,
            padding: "10px 12px",
            ...sans,
            fontSize: 12,
            color: C.danger,
            lineHeight: 1.5,
          }}
        >
          <strong style={{ fontWeight: 600 }}>
            {compareErrors.length === 1
              ? comparisonText.failureOne
              : comparisonText.failureMany.replace("{count}", compareErrors.length)}
          </strong>
          <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
            {compareErrors.map((f, i) => (
              <li key={i}>
                {f.name} <span style={{ color: C.textDim }}>({f.status})</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {entries.length >= 2 && (
        <>
          <SectionHead>{comparisonText.chartTitle}</SectionHead>
          <div role="group" aria-label={comparisonText.chartTitle}>
            <ResponsiveContainer width="100%" height={300}>
              <LineChart
                accessibilityLayer
                aria-label={comparisonText.chartTitle}
                data={chartData}
                margin={{ top: 5, right: 10, left: 10, bottom: 5 }}
              >
                <XAxis
                  dataKey="month"
                  tick={{ ...mono, fontSize: 12, fill: C.textDim }}
                  tickFormatter={(m) =>
                    comparisonText.yearTick.replace("{year}", Math.round(m / 12))
                  }
                  ticks={chartData.filter((d) => d.month % 60 === 0).map((d) => d.month)}
                />
                <YAxis
                  tick={{ ...mono, fontSize: 12, fill: C.textDim }}
                  tickFormatter={(v) => fmtCcy(v, entries[0]?.denomination || "USD")}
                  width={70}
                />
                <Tooltip
                  isAnimationActive={false}
                  itemSorter={null}
                  contentStyle={{
                    background: C.panel,
                    border: `1px solid ${C.border}`,
                    borderRadius: 6,
                    ...mono,
                    fontSize: 13,
                  }}
                  labelFormatter={(m) =>
                    comparisonText.year.replace("{year}", formatFixed(m / 12, 1))
                  }
                  formatter={(v, name) => [
                    fmtCcy(v, entries[0]?.denomination || "USD"),
                    entries[parseInt(name.replace("s", ""), 10)]?.name || name,
                  ]}
                />
                <Legend
                  itemSorter={null}
                  formatter={(v) => entries[parseInt(v.replace("s", ""), 10)]?.name || v}
                  wrapperStyle={{ ...sans, fontSize: 13 }}
                />
                {entries.map((_, i) => (
                  <Line
                    key={i}
                    type="monotone"
                    dataKey={`s${i}`}
                    stroke={colors[i % colors.length]}
                    strokeWidth={2}
                    dot={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <details style={{ marginTop: 8, color: C.textDim, ...sans, fontSize: 12 }}>
            <summary style={{ cursor: "pointer", lineHeight: "24px" }}>
              {comparisonText.chartTitle} — {T.common.data}
            </summary>
            <div style={{ overflowX: "auto", marginTop: 8 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", ...mono, fontSize: 12 }}>
                <caption style={{ textAlign: "left", marginBottom: 6 }}>
                  {comparisonText.chartTitle}
                </caption>
                <thead>
                  <tr>
                    <th scope="col" style={{ textAlign: "left", padding: "4px 6px" }}>
                      {T.common.year}
                    </th>
                    {entries.map((entry) => (
                      <th
                        key={entry.id}
                        scope="col"
                        style={{ textAlign: "right", padding: "4px 6px" }}
                      >
                        {entry.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {chartData.map((row) => (
                    <tr key={row.month}>
                      <th scope="row" style={{ textAlign: "left", padding: "4px 6px" }}>
                        {comparisonText.year.replace("{year}", formatFixed(row.month / 12, 1))}
                      </th>
                      {entries.map((entry, index) => (
                        <td key={entry.id} style={{ textAlign: "right", padding: "4px 6px" }}>
                          {row[`s${index}`] == null
                            ? "—"
                            : fmtCcy(row[`s${index}`], entries[0]?.denomination || "USD")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>

          <SectionHead>{comparisonText.keyMetrics}</SectionHead>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", ...mono, fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                  <th
                    style={{
                      ...sans,
                      fontSize: 12,
                      color: C.textDim,
                      textAlign: "left",
                      padding: "6px 8px",
                    }}
                  >
                    {comparisonText.metric}
                  </th>
                  {entries.map((e, i) => (
                    <th
                      key={i}
                      style={{
                        ...sans,
                        fontSize: 12,
                        color: colors[i % colors.length],
                        textAlign: "right",
                        padding: "6px 8px",
                      }}
                    >
                      {e.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {buildMetricRows(entries[0]?.denomination || "USD").map(
                  ([label, fn, colorFn], j) => {
                    if (!fn)
                      return (
                        <tr key={j}>
                          <td colSpan={entries.length + 1} style={{ height: 8 }} />
                        </tr>
                      );
                    return (
                      <tr key={j} style={{ borderBottom: `1px solid ${C.border}22` }}>
                        <td style={{ padding: "5px 8px", color: C.textDim, ...sans }}>{label}</td>
                        {entries.map((e, i) => (
                          <td
                            key={i}
                            style={{
                              padding: "5px 8px",
                              textAlign: "right",
                              color: colorFn ? colorFn(e) : C.text,
                            }}
                          >
                            {fn(e)}
                          </td>
                        ))}
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          </div>

          <ConfigDetails
            entries={entries}
            diffOnly={diffOnly}
            setDiffOnly={setDiffOnly}
            colors={colors}
          />
        </>
      )}
    </div>
  );
}

const NOT_SET = "—";

function formatWeights(weights) {
  if (!Array.isArray(weights) || weights.length === 0) return NOT_SET;
  return weights.map((w) => `${w.ticker} ${formatFixed(Number(w.weight) * 100, 0)}%`).join(", ");
}

export function formatPhases(phases, denomination) {
  if (!phases || phases.length === 0) return NOT_SET;
  const text = T.retirement.scenarios.comparison;
  return phases
    .map((p, j) => {
      const name = p.name || text.phaseName.replace("{index}", j + 1);
      const range = `${p.startYear ?? 0}–${p.endYear ?? "∞"} ${text.yearShort}`;
      const cf = [];
      if (p.monthlyContribution > 0) {
        cf.push(`+${fmtCcy(p.monthlyContribution, denomination)}${text.perMonth}`);
      }
      const withdrawalMethod = p.withdrawalMethod ?? "fixed_real";
      if (withdrawalMethod === "fixed_real" && p.monthlyWithdrawal > 0) {
        cf.push(`−${fmtCcy(p.monthlyWithdrawal, denomination)}${text.perMonth}`);
      } else if (withdrawalMethod === "pct_portfolio") {
        cf.push(`${formatPlainValue(p.withdrawalRate ?? 4)}% ${text.perYear}`);
      } else if (withdrawalMethod === "guyton_klinger") {
        cf.push(formatGuardrails(p.guardrails));
      }
      const method = withdrawalMethod !== "fixed_real" ? ` (${methodLabel(withdrawalMethod)})` : "";
      const allocation = Array.isArray(p.portfolioWeights)
        ? `${text.phaseAllocation}: ${formatWeights(p.portfolioWeights)}`
        : `${text.phaseAllocation}: ${text.phaseAllocationInherited}`;
      return `${name}: ${range}${cf.length ? " " + cf.join(" ") : ""}${method} · ${allocation}`;
    })
    .join(" · ");
}

function formatGuardrails(g) {
  if (!g) return NOT_SET;
  const text = T.retirement.scenarios.comparison;
  const adj = g.cutPct ?? g.raisePct ?? g.adjustmentPct ?? 10;
  return `${text.guardrailInitial} ${formatPlainValue(g.initialRate ?? 3.5)}% · ±${formatPlainValue(g.upperGuardPct ?? 20)}/${formatPlainValue(g.lowerGuardPct ?? 20)} · ${text.guardrailAdjustment} ${formatPlainValue(adj)}% · ${text.guardrailNoCut} ${g.noCutLastYears ?? 10} ${text.yearShort}`;
}

const methodLabel = (method) => {
  const text = T.retirement.scenarios.comparison;
  return (
    {
      fixed_real: text.methodFixedReal,
      pct_portfolio: text.methodPortfolioPct,
      guyton_klinger: text.methodGuytonKlinger,
    }[method] ||
    method ||
    NOT_SET
  );
};

const yieldModeLabel = (mode) => {
  const text = T.retirement.scenarios.comparison;
  return (
    {
      portfolio: text.yieldPortfolio,
      fii: text.yieldFii,
      reit: text.yieldReit,
      custom: text.yieldCustom,
    }[mode] || mode
  );
};

export const buildConfigRows = (_translationRevision) => {
  const text = T.retirement.scenarios.comparison;
  return [
    { header: text.sectionWealth },
    {
      label: text.initialWealth,
      value: (c) => fmtCcy(c.initialWealth ?? 0, c.denomination || "USD"),
    },
    {
      label: text.simulationYears,
      value: (c) => `${c.simulationYears ?? "?"} ${text.yearShort}`,
    },
    {
      label: text.displayWindow,
      value: (c) => `${c.displayYears ?? "?"} ${text.yearShort}`,
    },
    {
      label: text.savedSimulations,
      value: (c) => (c.nSims ?? 0).toLocaleString(text.dateLocale),
    },
    {
      label: text.comparisonSimulationCap,
      value: () => COMPARISON_SIMULATION_CAP.toLocaleString(text.dateLocale),
    },
    {
      label: text.executedSimulations,
      value: (_c, entry) => entry.result.n_simulations.toLocaleString(text.dateLocale),
    },
    {
      label: text.simulationSeed,
      value: (c) => (c.seed == null ? NOT_SET : String(c.seed)),
    },
    {
      label: text.dataProvider,
      value: (_c, entry) => entry.dataSource || NOT_SET,
    },
    {
      label: text.blockBootstrap,
      value: (c) => `${c.blockMin ?? 6}–${c.blockMax ?? 24} ${text.monthShort}`,
    },

    { header: text.sectionCashFlow },
    {
      label: text.mode,
      value: (c) => ((c.phases ?? []).length > 0 ? text.multiPhase : text.twoPhase),
    },
    {
      label: text.monthlySaving,
      value: (c) =>
        (c.phases ?? []).length > 0
          ? NOT_SET
          : `${fmtCcy(c.savings?.monthlyContribution ?? 0, c.denomination || "USD")}${text.perMonth}`,
    },
    {
      label: text.savingStart,
      value: (c) =>
        (c.phases ?? []).length > 0 ? NOT_SET : `${c.savings?.startYear ?? 0} ${text.yearShort}`,
    },
    {
      label: text.retirementStart,
      value: (c) =>
        (c.phases ?? []).length > 0
          ? NOT_SET
          : `${c.retirement?.startYear ?? "?"} ${text.yearShort}`,
    },
    {
      label: text.phases,
      value: (c) => formatPhases(c.phases, c.denomination || "USD"),
    },

    { header: text.sectionWithdrawal },
    {
      label: text.method,
      value: (c) => ((c.phases ?? []).length > 0 ? NOT_SET : methodLabel(c.retirement?.method)),
    },
    {
      label: text.monthlyWithdrawal,
      value: (c) =>
        (c.phases ?? []).length > 0
          ? NOT_SET
          : c.retirement?.method === "fixed_real"
            ? `${fmtCcy(c.retirement?.monthlyWithdrawal ?? 0, c.denomination || "USD")}${text.perMonth}`
            : NOT_SET,
    },
    {
      label: text.withdrawalRate,
      value: (c) =>
        (c.phases ?? []).length > 0
          ? NOT_SET
          : c.retirement?.method === "pct_portfolio"
            ? `${formatPlainValue(c.retirement?.withdrawalRate ?? 4)}% ${text.perYear}`
            : NOT_SET,
    },
    {
      label: text.guardrails,
      value: (c) =>
        (c.phases ?? []).length > 0
          ? NOT_SET
          : c.retirement?.method === "guyton_klinger"
            ? formatGuardrails(c.retirement?.guardrails)
            : NOT_SET,
    },

    { header: text.sectionGlide },
    { label: text.startPortfolio, value: (c) => formatWeights(c.glide?.startWeights) },
    { label: text.endPortfolio, value: (c) => formatWeights(c.glide?.endWeights) },
    {
      label: text.glideYears,
      value: (c) => `${c.glide?.glideYears ?? 0} ${text.yearShort}`,
    },

    { header: text.sectionTax },
    {
      label: text.capitalGainsRate,
      value: (c) => `${formatPlainValue(c.tax?.capitalGains ?? "?")}%`,
    },
    { label: text.dividendRate, value: (c) => `${formatPlainValue(c.tax?.dividend ?? "?")}%` },
    { label: text.dividendYield, value: (c) => `${formatPlainValue(c.tax?.divYield ?? "?")}%` },
    { label: text.gainFraction, value: (c) => `${formatPlainValue(c.tax?.gainFraction ?? "?")}%` },

    { header: text.sectionCosts },
    {
      label: text.orderCostFlat,
      value: (c) => `${fmtCcy(c.orderCost ?? 0, c.denomination || "USD")}${text.perYear}`,
    },
    {
      label: text.orderCostPct,
      value: (c) => `${formatPlainValue(c.orderCostPct ?? 0)}%${text.perYear}`,
    },

    { header: text.sectionFire },
    {
      label: text.monthlyExpenses,
      value: (c) =>
        `${fmtCcy(resolveFireCashFlowAssumptions(c).monthlyExpenses, c.denomination || "USD")}${text.perMonth}`,
    },
    {
      label: text.monthlySaving,
      value: (c) =>
        `${fmtCcy(resolveFireCashFlowAssumptions(c).monthlySavings, c.denomination || "USD")}${text.perMonth}`,
    },
    { label: text.fiMultiple, value: (c) => `${formatPlainValue(c.fire?.fiMultiple ?? 30)}×` },
    {
      label: text.targetExpenseCoverage,
      value: (c) => `${formatPlainValue(c.fire?.targetExpenseCoverage ?? 1.5)}×`,
    },
    {
      label: text.incomeYieldMode,
      value: (c) => yieldModeLabel(c.fire?.yieldMode ?? "portfolio"),
    },
    {
      label: text.customYield,
      value: (c) =>
        c.fire?.yieldMode === "custom"
          ? `${formatPlainValue(c.fire?.customYield ?? "?")}%`
          : NOT_SET,
    },
    {
      label: text.comparisonYieldModes,
      value: (c) =>
        Array.isArray(c.fire?.comparisonYieldModes) && c.fire.comparisonYieldModes.length
          ? c.fire.comparisonYieldModes.map(yieldModeLabel).join(", ")
          : NOT_SET,
    },
    {
      label: text.incomeAllocation,
      value: (c) => `${formatPlainValue(c.fire?.incomeAllocation ?? 100)}% ${text.ofPortfolio}`,
    },
    {
      label: text.customMilestones,
      value: (c) =>
        (c.customMilestones ?? []).length === 0
          ? NOT_SET
          : c.customMilestones.map((m) => fmtCcy(m, c.denomination || "USD")).join(", "),
    },
  ];
};

function ConfigDetails({ entries, diffOnly, setDiffOnly, colors }) {
  const translationRevision = getTranslationRevision();
  const rowsWithValues = useMemo(() => {
    const rows = buildConfigRows(translationRevision).map((row) => {
      if (row.header) return row;
      const values = entries.map((e) => (e.config ? row.value(e.config, e) : NOT_SET));
      const isSame = values.every((v) => v === values[0]);
      return { ...row, values, isSame };
    });
    if (!diffOnly) return rows;
    const filtered = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.header) {
        let hasDiff = false;
        for (let j = i + 1; j < rows.length && !rows[j].header; j++) {
          if (!rows[j].isSame) {
            hasDiff = true;
            break;
          }
        }
        if (hasDiff) filtered.push(r);
      } else if (!r.isSame) {
        filtered.push(r);
      }
    }
    return filtered;
  }, [entries, diffOnly, translationRevision]);

  return (
    <>
      <SectionHead info={T.retirement.scenarios.comparison.configDetailsInfo}>
        <span>{T.retirement.scenarios.comparison.configDetails}</span>
        <DiffToggle on={diffOnly} setOn={setDiffOnly} />
      </SectionHead>

      {rowsWithValues.length === 0 ? (
        <div
          style={{
            ...sans,
            fontSize: 13,
            color: C.textDim,
            padding: "10px 12px",
            background: C.panel,
            border: `1px solid ${C.border}`,
            borderRadius: 6,
          }}
        >
          {T.retirement.scenarios.comparison.allIdentical}
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table
            style={{
              width: "100%",
              minWidth: 200 + entries.length * 120,
              borderCollapse: "collapse",
              ...mono,
              fontSize: 13,
              tableLayout: "fixed",
            }}
          >
            <thead>
              <tr style={{ borderBottom: `1px solid ${C.border}` }}>
                <th
                  style={{
                    ...sans,
                    fontSize: 12,
                    color: C.textDim,
                    textAlign: "left",
                    padding: "6px 8px",
                    width: 200,
                  }}
                >
                  {T.retirement.scenarios.comparison.field}
                </th>
                {entries.map((e, i) => (
                  <th
                    key={i}
                    style={{
                      ...sans,
                      fontSize: 12,
                      color: colors[i % colors.length],
                      textAlign: "right",
                      padding: "6px 8px",
                      overflowWrap: "anywhere",
                    }}
                    title={e.name}
                  >
                    {e.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rowsWithValues.map((row, j) =>
                row.header ? (
                  <tr key={`h-${j}`}>
                    <td
                      colSpan={entries.length + 1}
                      style={{
                        ...sans,
                        fontSize: 11,
                        letterSpacing: "0.06em",
                        textTransform: "uppercase",
                        color: C.muted,
                        padding: "16px 8px 6px",
                        borderBottom: `1px solid ${C.border}`,
                      }}
                    >
                      {row.header}
                    </td>
                  </tr>
                ) : (
                  <tr
                    key={`r-${j}`}
                    style={{
                      borderBottom: `1px solid ${C.border}22`,
                      background: !row.isSame ? C.accent2 + "0c" : "transparent",
                    }}
                  >
                    <td style={{ padding: "5px 8px", color: C.textDim, ...sans }}>{row.label}</td>
                    {row.values.map((v, i) => (
                      <td
                        key={i}
                        style={{
                          padding: "5px 8px",
                          textAlign: "right",
                          color: row.isSame ? C.text : colors[i % colors.length],
                          fontWeight: row.isSame ? 400 : 590,
                          overflowWrap: "anywhere",
                        }}
                        title={v}
                      >
                        {v}
                      </td>
                    ))}
                  </tr>
                )
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function DiffToggle({ on, setOn }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        setOn(!on);
      }}
      style={{
        ...sans,
        fontSize: 11,
        fontWeight: 590,
        letterSpacing: "0.04em",
        textTransform: "uppercase",
        marginLeft: "auto",
        padding: "3px 10px",
        minHeight: 24,
        borderRadius: 999,
        border: `1px solid ${on ? C.accent : C.border}`,
        background: on ? C.accent + "1f" : "transparent",
        color: on ? C.accent : C.textDim,
        cursor: "pointer",
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
      }}
      title={T.retirement.scenarios.comparison.differencesOnlyTitle}
    >
      <span
        style={{
          width: 8,
          height: 8,
          borderRadius: "50%",
          background: on ? C.accent : C.muted,
          display: "inline-block",
        }}
      />
      {T.retirement.scenarios.comparison.differencesOnly}
    </button>
  );
}

const fiColor = (v) => (v == null ? C.text : v >= 1 ? C.accent3 : v >= 0.75 ? C.accent2 : C.danger);

const buildMetricRows = (denomination) => {
  const text = T.retirement.scenarios.comparison;
  return [
    [
      text.metricMedianFinal,
      (e) =>
        fmtCcy(
          e.summary?.medianFinal ??
            e.result?.percentiles?.p50?.[(e.result?.percentiles?.p50?.length || 1) - 1] ??
            0,
          denomination
        ),
    ],
    [text.metricRuinRate, (e) => pct(e.summary?.ruinRate ?? e.result?.ruin_rate)],
    [
      text.metricP10Final,
      (e) =>
        fmtCcy(
          e.summary?.p10Final ??
            e.result?.percentiles?.p10?.[(e.result?.percentiles?.p10?.length || 1) - 1] ??
            0,
          denomination
        ),
    ],
    [
      text.metricP90Final,
      (e) =>
        fmtCcy(
          e.summary?.p90Final ??
            e.result?.percentiles?.p90?.[(e.result?.percentiles?.p90?.length || 1) - 1] ??
            0,
          denomination
        ),
    ],
    ["", null],
    [
      text.metricPassiveNow,
      (e) =>
        e.summary?.nowPassiveIncome != null
          ? `${fmtCcy(e.summary.nowPassiveIncome, denomination)}${text.perMonth}`
          : "—",
    ],
    ["", null],
    [
      text.metricFiNumber,
      (e) => (e.summary?.fiNumber != null ? fmtCcy(e.summary.fiNumber, denomination) : "—"),
    ],
    [
      text.metricFiRatioRetirement,
      (e) => (e.summary?.retireFiRatio != null ? formatFixed(e.summary.retireFiRatio, 2) : "—"),
      (e) => fiColor(e.summary?.retireFiRatio),
    ],
    [
      text.metricPassiveRetirement,
      (e) =>
        e.summary?.retirePassiveIncome != null
          ? `${fmtCcy(e.summary.retirePassiveIncome, denomination)}${text.perMonth}`
          : "—",
    ],
    [
      text.metricCoverageRetirement,
      (e) => (e.summary?.retireExpCoverage != null ? pct(e.summary.retireExpCoverage) : "—"),
      (e) => fiColor(e.summary?.retireExpCoverage),
    ],
    [
      text.metricMonthlyExpenses,
      (e) =>
        e.summary?.monthlyExpenses != null
          ? `${fmtCcy(e.summary.monthlyExpenses, denomination)}${text.perMonth}`
          : "—",
    ],
    ["", null],
    [
      text.metricPhases,
      (e) => {
        const phases = e.summary?.nPhases ?? (e.result?.phases || []).length;
        return phases > 0 ? phases : 2;
      },
    ],
  ];
};

function ManagementRow({ sc, onLoad, onRename, onRemove, canLoad }) {
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(sc.name);
  const [confirming, setConfirming] = useState(null);

  const pillBase = {
    ...sans,
    fontSize: 13,
    fontWeight: 510,
    letterSpacing: "normal",
    padding: "2px 10px",
    borderRadius: 9999,
    cursor: "pointer",
    whiteSpace: "nowrap",
    userSelect: "none",
    minHeight: 32,
  };

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
        padding: "8px 12px",
        marginBottom: 4,
        borderRadius: 6,
        background: C.panel,
        border: `1px solid ${C.border}`,
      }}
    >
      <div style={{ flex: "1 1 160px", minWidth: 0 }}>
        {editing ? (
          <input
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            onBlur={() => {
              if (editName && editName !== sc.name) onRename(sc.id, editName, sc.name);
              setEditing(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (editName && editName !== sc.name) onRename(sc.id, editName, sc.name);
                setEditing(false);
              }
              if (e.key === "Escape") {
                setEditName(sc.name);
                setEditing(false);
              }
            }}
            autoFocus
            style={{
              ...sans,
              fontSize: 13,
              fontWeight: 510,
              color: C.text,
              background: C.bg,
              border: `1px solid ${C.accent}`,
              borderRadius: 6,
              padding: "2px 6px",
              width: "100%",
              minHeight: 24,
              outline: "none",
            }}
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setEditName(sc.name);
              setEditing(true);
            }}
            aria-label={`${T.retirement.scenarios.rename}: ${sc.name}`}
            style={{
              ...sans,
              fontSize: 13,
              fontWeight: 510,
              color: C.text,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              width: "100%",
              minHeight: 24,
              padding: 0,
              border: "none",
              background: "transparent",
              textAlign: "left",
              cursor: "text",
            }}
          >
            {sc.name}
          </button>
        )}
        {sc.summary && (
          <div style={{ ...mono, fontSize: 11, color: C.textDim, marginTop: 2 }}>
            {T.retirement.scenarios.comparison.median}{" "}
            {fmtCcy(sc.summary.medianFinal, getScenarioDenomination(sc))} ·{" "}
            {T.retirement.scenarios.comparison.ruin} {pct(sc.summary.ruinRate)}
            {sc.created && ` · ${new Date(sc.created).toLocaleDateString(getActiveLocale())}`}
            <InfoTip text={T.retirement.scenarios.comparison.summaryInfo} label={sc.name} />
          </div>
        )}
      </div>
      {confirming ? (
        <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span style={{ ...sans, fontSize: 12, color: C.textDim }}>
            {confirming === "delete"
              ? T.retirement.scenarios.comparison.deleteConfirm
              : T.retirement.scenarios.comparison.replaceConfirm}
          </span>
          <MiniBtn
            label={T.retirement.scenarios.comparison.yes}
            color={confirming === "delete" ? C.danger : C.accent3}
            onClick={() => {
              if (confirming === "delete") onRemove();
              else onLoad();
              setConfirming(null);
            }}
          />
          <MiniBtn
            label={T.retirement.scenarios.comparison.no}
            color={C.textDim}
            onClick={() => setConfirming(null)}
          />
        </span>
      ) : (
        <>
          {canLoad && (
            <button
              type="button"
              onClick={() => setConfirming("load")}
              title={T.retirement.scenarios.comparison.loadTitle}
              aria-label={`${T.retirement.scenarios.load}: ${sc.name}`}
              style={{
                ...pillBase,
                background: C.accent3 + "22",
                border: `1px solid ${C.accent3}44`,
                color: C.accent3,
              }}
            >
              {T.retirement.scenarios.load}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setEditName(sc.name);
              setEditing(true);
            }}
            title={T.retirement.scenarios.rename}
            aria-label={`${T.retirement.scenarios.rename}: ${sc.name}`}
            style={{
              ...pillBase,
              background: C.textDim + "22",
              border: `1px solid ${C.textDim}44`,
              color: C.textDim,
            }}
          >
            {T.retirement.scenarios.rename}
          </button>
          <button
            type="button"
            onClick={() => setConfirming("delete")}
            title={T.retirement.scenarios.delete}
            aria-label={`${T.retirement.scenarios.delete}: ${sc.name}`}
            style={{
              ...pillBase,
              background: C.danger + "18",
              border: `1px solid ${C.danger}44`,
              color: C.danger,
            }}
          >
            {T.retirement.scenarios.delete}
          </button>
        </>
      )}
    </div>
  );
}

function MiniBtn({ label, color, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        padding: "2px 6px",
        minWidth: 24,
        minHeight: 24,
        background: color + "22",
        border: `1px solid ${color}44`,
        borderRadius: 6,
        color,
        cursor: "pointer",
        ...sans,
        fontSize: 11,
        fontWeight: 590,
      }}
    >
      {label}
    </button>
  );
}
