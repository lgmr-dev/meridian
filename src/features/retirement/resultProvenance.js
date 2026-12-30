import { buildSimulationPayload } from "./buildSimulationPayload";
import {
  RETIREMENT_RESULT_PERSISTENCE_SCHEMA_VERSION,
  RETIREMENT_SESSION_ONLY_FIELDS,
} from "./resultPersistence";

export const RETIREMENT_RESULT_SCHEMA_VERSION = 6;

function canonicalize(value) {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("Retirement identity contains a non-finite number");
  }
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

export const immutableSnapshot = (value) => canonicalize(value);

export const retirementIdentityKey = (value) => JSON.stringify(canonicalize(value));

const REQUIRED_PERCENTILES = ["p5", "p10", "p25", "p50", "p75", "p90", "p95"];
const MAX_DISPLAY_MONTHS = 200 * 12;
export const NO_RETIREMENT_MONTH = 999999;
const MAX_HISTORY_MONTHS = 1_000_000;
const MAX_SIMULATIONS = 20_000;
const MAX_SAMPLE_PATHS = 32;
const DEFAULT_WITHDRAWAL_MILESTONES = [3000, 5000, 7500, 10000];

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

const isBoundedNumber = (value, min, max) => isFiniteNumber(value) && value >= min && value <= max;

const isBoundedInteger = (value, min, max) =>
  Number.isSafeInteger(value) && value >= min && value <= max;

const isNullableIndex = (value, max) => value === null || isBoundedInteger(value, 0, max);

function canonicalRequestIdentity(request) {
  if (!isPlainObject(request)) return null;
  try {
    const identity = immutableSnapshot(request);
    delete identity.request_id;
    if (Array.isArray(identity.milestones_equity)) {
      identity.milestones_equity.sort((left, right) => left - right);
    }
    if (Array.isArray(identity.milestones_withdrawal)) {
      identity.milestones_withdrawal.sort((left, right) => left - right);
    }
    return identity;
  } catch {
    return null;
  }
}

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function isMonthEnd(value) {
  if (!isIsoDate(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return new Date(timestamp + 24 * 60 * 60 * 1000).getUTCDate() === 1;
}

function hasValidHistoryWindow(result) {
  if (!isMonthEnd(result.history_start) || !isMonthEnd(result.history_end)) return false;
  const [startYear, startMonth] = result.history_start.split("-").map(Number);
  const [endYear, endMonth] = result.history_end.split("-").map(Number);
  const inclusiveMonths = (endYear - startYear) * 12 + (endMonth - startMonth) + 1;
  return inclusiveMonths === result.history_months;
}

const isFiniteNumberArray = (value, length) =>
  Array.isArray(value) &&
  value.length === length &&
  value.every((entry) => isFiniteNumber(entry) && entry >= 0);

function hasRenderableResultArrays(result, expectedLength, nSimulations, requireSamplePaths) {
  if (!isPlainObject(result?.percentiles)) return false;
  if (
    !REQUIRED_PERCENTILES.every((key) =>
      isFiniteNumberArray(result.percentiles[key], expectedLength)
    )
  ) {
    return false;
  }
  for (let index = 0; index < expectedLength; index += 1) {
    for (let percentile = 1; percentile < REQUIRED_PERCENTILES.length; percentile += 1) {
      if (
        result.percentiles[REQUIRED_PERCENTILES[percentile - 1]][index] >
        result.percentiles[REQUIRED_PERCENTILES[percentile]][index]
      ) {
        return false;
      }
    }
  }
  if (!isFiniteNumberArray(result.survival, expectedLength)) return false;
  if (result.survival.some((value) => value < 0 || value > 1)) return false;
  if (!Object.prototype.hasOwnProperty.call(result, "sample_paths")) {
    if (requireSamplePaths) return false;
  } else {
    if (
      !Array.isArray(result.sample_paths) ||
      result.sample_paths.length === 0 ||
      result.sample_paths.length > Math.min(MAX_SAMPLE_PATHS, nSimulations)
    ) {
      return false;
    }
    if (!result.sample_paths.every((path) => isFiniteNumberArray(path, expectedLength))) {
      return false;
    }
  }
  if (
    !isPlainObject(result.extreme_paths) ||
    Object.keys(result.extreme_paths).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(result.extreme_paths, "best") ||
    !Object.prototype.hasOwnProperty.call(result.extreme_paths, "worst") ||
    !isFiniteNumberArray(result.extreme_paths.best, expectedLength) ||
    !isFiniteNumberArray(result.extreme_paths.worst, expectedLength)
  ) {
    return false;
  }
  const terminalIndex = expectedLength - 1;
  if (
    result.extreme_paths.worst[terminalIndex] > result.percentiles.p5[terminalIndex] ||
    result.extreme_paths.best[terminalIndex] < result.percentiles.p95[terminalIndex]
  ) {
    return false;
  }
  return true;
}

function hasRequestDerivedOpeningState(result) {
  const request = result.request_identity;
  if (
    !isPlainObject(request) ||
    canonicalRequestIdentity(request) == null ||
    Object.prototype.hasOwnProperty.call(request, "request_id") ||
    !isBoundedNumber(request.initial_wealth, 0, 1e12) ||
    !isBoundedInteger(request.simulation_years, 1, 200) ||
    result.simulation_months !== request.simulation_years * 12
  ) {
    return false;
  }
  const openingWealth = request.initial_wealth;
  if (REQUIRED_PERCENTILES.some((key) => result.percentiles[key][0] !== openingWealth)) {
    return false;
  }
  if (
    Array.isArray(result.sample_paths) &&
    result.sample_paths.some((path) => path[0] !== openingWealth)
  ) {
    return false;
  }
  if (
    result.extreme_paths.best[0] !== openingWealth ||
    result.extreme_paths.worst[0] !== openingWealth
  ) {
    return false;
  }
  return result.survival[0] === (openingWealth >= 1 ? 1 : 0);
}

function hasValidMilestoneStats(stats, maxMilestoneMonth, requirePortfolioNeeded) {
  if (!isPlainObject(stats)) return false;
  if (!isBoundedNumber(stats.probability, 0, 1)) return false;
  if (!isBoundedNumber(stats.never_pct, 0, 1)) return false;
  if (Math.abs(stats.never_pct - (1 - stats.probability)) > 1e-12) return false;
  if (!isNullableIndex(stats.p90_months, maxMilestoneMonth)) return false;
  if (!isNullableIndex(stats.p50_months, maxMilestoneMonth)) return false;
  if (!isNullableIndex(stats.p10_months, maxMilestoneMonth)) return false;
  const crossings = [stats.p90_months, stats.p50_months, stats.p10_months];
  const indices = crossings.filter((value) => value != null);
  if (stats.probability === 0 ? indices.length !== 0 : indices.length !== crossings.length) {
    return false;
  }
  if (indices.some((value, index) => index > 0 && value < indices[index - 1])) return false;
  if (requirePortfolioNeeded) {
    if (!isFiniteNumber(stats.portfolio_needed) || stats.portfolio_needed < 0) return false;
  } else if (stats.portfolio_needed !== undefined) {
    return false;
  }
  return true;
}

function hasValidMilestones(milestones, maxMilestoneMonth) {
  if (!isPlainObject(milestones)) return false;
  if (!isPlainObject(milestones.equity) || !isPlainObject(milestones.withdrawal)) return false;
  if (!Object.keys(milestones).every((key) => key === "equity" || key === "withdrawal")) {
    return false;
  }
  for (const [kind, values] of Object.entries(milestones)) {
    const entries = Object.entries(values);
    if (entries.length > 100) return false;
    for (const [target, stats] of entries) {
      if (!/^(0|[1-9]\d*)$/.test(target)) return false;
      const targetValue = Number(target);
      if (!Number.isSafeInteger(targetValue) || targetValue < 0 || targetValue > 1e12) {
        return false;
      }
      if (!hasValidMilestoneStats(stats, maxMilestoneMonth, kind === "withdrawal")) return false;
    }
  }
  return true;
}

function hasValidPhases(phases, retireMonth) {
  if (!Array.isArray(phases) || phases.length === 0 || phases.length > 100) return false;
  let previousStart = -1;
  for (const phase of phases) {
    if (!isPlainObject(phase)) return false;
    if (typeof phase.name !== "string" || Array.from(phase.name).length > 100) return false;
    if (!isBoundedInteger(phase.start_month, 0, MAX_DISPLAY_MONTHS)) return false;
    if (phase.start_month < previousStart) return false;
    if (phase.type !== "saving" && phase.type !== "withdrawal") return false;
    previousStart = phase.start_month;
  }
  const firstWithdrawal = phases.find((phase) => phase.type === "withdrawal");
  return retireMonth === (firstWithdrawal?.start_month ?? NO_RETIREMENT_MONTH);
}

function hasValidRetirementHorizons(result) {
  const retireMonth = result.retire_month;
  if (
    retireMonth !== NO_RETIREMENT_MONTH &&
    !isBoundedInteger(retireMonth, 0, MAX_DISPLAY_MONTHS)
  ) {
    return false;
  }
  const retirementIsDisplayed = retireMonth <= result.display_months;
  const expectedSurvivalMonth = retirementIsDisplayed
    ? Math.min(retireMonth + 360, result.display_months)
    : null;
  const expectedSurvivalClipped = retirementIsDisplayed
    ? retireMonth + 360 > result.display_months
    : false;
  if (result.survival_retire_plus_30_month !== expectedSurvivalMonth) return false;
  if (result.survival_retire_plus_30_clipped !== expectedSurvivalClipped) return false;
  if (
    retirementIsDisplayed
      ? !isBoundedNumber(result.cumulative_survival_retire_plus_30, 0, 1)
      : result.cumulative_survival_retire_plus_30 !== null
  ) {
    return false;
  }
  if (
    retirementIsDisplayed &&
    (result.cumulative_survival_retire_plus_30 >
      result.survival[result.survival_retire_plus_30_month] + 1e-12 ||
      result.cumulative_survival_retire_plus_30 < 1 - result.ruin_rate - 1e-12)
  ) {
    return false;
  }

  if (!isBoundedInteger(result.vulnerability_horizon_months, 0, MAX_DISPLAY_MONTHS)) {
    return false;
  }
  const expectedVulnerabilityTarget = retirementIsDisplayed
    ? Math.min(retireMonth + result.vulnerability_horizon_months, result.display_months)
    : null;
  const expectedVulnerabilityActual = retirementIsDisplayed
    ? expectedVulnerabilityTarget - retireMonth
    : null;
  const expectedVulnerabilityClipped = retirementIsDisplayed
    ? retireMonth + result.vulnerability_horizon_months > result.display_months
    : false;
  if (!isNullableIndex(result.vulnerability_target_month, result.display_months)) return false;
  if (!isNullableIndex(result.vulnerability_horizon_months_actual, result.display_months)) {
    return false;
  }
  if (result.vulnerability_target_month !== expectedVulnerabilityTarget) return false;
  if (result.vulnerability_horizon_months_actual !== expectedVulnerabilityActual) return false;
  if (result.vulnerability_horizon_clipped !== expectedVulnerabilityClipped) return false;
  if (
    retirementIsDisplayed
      ? !isBoundedNumber(result.vulnerability_score, 0, 1)
      : result.vulnerability_score !== null
  ) {
    return false;
  }
  if (!Array.isArray(result.vulnerability_progression)) return false;
  if (retirementIsDisplayed) {
    if (
      result.vulnerability_progression.length !== expectedVulnerabilityActual + 1 ||
      result.vulnerability_progression.some((value) => !isBoundedNumber(value, 0, 1)) ||
      result.vulnerability_progression[0] !== 0 ||
      result.vulnerability_progression.at(-1) !== result.vulnerability_score
    ) {
      return false;
    }
  } else if (result.vulnerability_progression.length !== 0) {
    return false;
  }
  return true;
}

function hasSupportedRetirementResult(result, requireSamplePaths) {
  if (!isPlainObject(result)) return false;
  if (result?.schema_version !== RETIREMENT_RESULT_SCHEMA_VERSION) return false;
  if (!isBoundedInteger(result.display_months, 0, MAX_DISPLAY_MONTHS)) return false;
  if (!isBoundedInteger(result.n_simulations, 1, MAX_SIMULATIONS)) return false;
  if (!isBoundedInteger(result.history_months, 1, MAX_HISTORY_MONTHS)) return false;
  if (!hasValidHistoryWindow(result)) return false;
  if (!isBoundedInteger(result.simulation_months, 12, MAX_DISPLAY_MONTHS)) return false;
  const expectedLength = result.display_months + 1;
  if (
    !hasRenderableResultArrays(result, expectedLength, result.n_simulations, requireSamplePaths)
  ) {
    return false;
  }
  if (!hasRequestDerivedOpeningState(result)) return false;
  if (
    !Array.isArray(result.months) ||
    result.months.length !== expectedLength ||
    result.months.some((month, index) => month !== index)
  ) {
    return false;
  }
  if (!isBoundedNumber(result.ruin_rate, 0, 1)) return false;
  if (
    result.retire_month <= result.display_months &&
    result.survival.slice(result.retire_month).some((value) => 1 - value > result.ruin_rate + 1e-12)
  ) {
    return false;
  }
  if (!isFiniteNumber(result.total_cagr) || result.total_cagr < -1) return false;
  if (!hasValidRetirementHorizons(result)) return false;
  if (!hasValidPhases(result.phases, result.retire_month)) return false;
  if (!hasValidMilestones(result.milestones, MAX_DISPLAY_MONTHS)) return false;
  if (
    result.elapsed_seconds !== undefined &&
    (!isFiniteNumber(result.elapsed_seconds) || result.elapsed_seconds < 0)
  ) {
    return false;
  }
  if (
    result.request_id !== undefined &&
    (typeof result.request_id !== "string" ||
      result.request_id.length < 1 ||
      result.request_id.length > 128)
  ) {
    return false;
  }
  return true;
}

export function isSupportedRetirementResult(result) {
  return hasSupportedRetirementResult(result, true);
}

export function isRenderableRetirementResult(result) {
  return isSupportedRetirementResult(result);
}

function hasValidGuardrails(phase) {
  const guardrails = phase?.guardrails;
  if (!isPlainObject(guardrails)) return false;
  const fieldOrDefault = (key, fallback) =>
    guardrails[key] === undefined ? fallback : guardrails[key];

  const usesApiShape = Object.prototype.hasOwnProperty.call(phase, "withdrawal_method");
  if (usesApiShape) {
    return (
      isBoundedNumber(fieldOrDefault("initial_rate", 0.04), Number.MIN_VALUE, 0.2) &&
      isBoundedNumber(fieldOrDefault("upper_guard_pct", 0.2), 0, 1) &&
      isBoundedNumber(fieldOrDefault("lower_guard_pct", 0.2), 0, 1) &&
      isBoundedNumber(fieldOrDefault("cut_pct", 0.1), 0, 1) &&
      isBoundedNumber(fieldOrDefault("raise_pct", 0.1), 0, 1) &&
      isBoundedInteger(fieldOrDefault("no_cut_last_years", 10), 0, 100)
    );
  }

  const percentageFields = [
    "upperGuardPct",
    "lowerGuardPct",
    "cutPct",
    "raisePct",
    "adjustmentPct",
  ];
  return (
    isBoundedNumber(fieldOrDefault("initialRate", 3.5), Number.MIN_VALUE, 20) &&
    percentageFields.every(
      (field) => guardrails[field] === undefined || isBoundedNumber(guardrails[field], 0, 100)
    ) &&
    isBoundedInteger(fieldOrDefault("noCutLastYears", 10), 0, 100)
  );
}

export function hasActiveWithdrawal(phase) {
  if (!isPlainObject(phase)) return false;
  const usesApiShape = Object.prototype.hasOwnProperty.call(phase, "withdrawal_method");
  const usesPhaseConfigShape = Object.prototype.hasOwnProperty.call(phase, "withdrawalMethod");
  const methodValue = usesApiShape
    ? phase.withdrawal_method
    : usesPhaseConfigShape
      ? phase.withdrawalMethod
      : phase.method;
  const method = methodValue === undefined ? "fixed_real" : methodValue;
  if (method === "fixed_real") {
    const amount = usesApiShape ? phase.monthly_withdrawal : phase.monthlyWithdrawal;
    return isFiniteNumber(amount) && amount > 0;
  }
  if (method === "pct_portfolio") {
    const rate = usesApiShape ? phase.withdrawal_rate : phase.withdrawalRate;
    return isFiniteNumber(rate) && rate > 0;
  }
  return method === "guyton_klinger" && hasValidGuardrails(phase);
}

function phaseType(phase) {
  return hasActiveWithdrawal(phase) ? "withdrawal" : "saving";
}

function toWholeMonth(years) {
  if (!isFiniteNumber(years) || years < 0) return null;
  const rawMonth = years * 12;
  const month = Math.round(rawMonth);
  return Math.abs(rawMonth - month) <= 1e-9 ? month : null;
}

function expectedRequestPhases(request) {
  if (Array.isArray(request.phases) && request.phases.length > 0) {
    const phases = request.phases.map((phase, index) => ({
      index,
      name: phase?.name,
      start_month: toWholeMonth(phase?.start_year),
      type: phaseType(phase || {}),
    }));
    if (
      phases.some(
        (phase) =>
          typeof phase.name !== "string" ||
          phase.start_month == null ||
          (phase.type !== "saving" && phase.type !== "withdrawal")
      )
    ) {
      return null;
    }
    return phases
      .sort((left, right) => left.start_month - right.start_month || left.index - right.index)
      .map(({ index: _index, ...phase }) => phase);
  }

  const savingsMonth = toWholeMonth(request.savings?.start_year);
  const retirementMonth = toWholeMonth(request.retirement?.start_year);
  if (savingsMonth == null || retirementMonth == null) return null;
  return [
    { name: "Savings", start_month: savingsMonth, type: "saving" },
    {
      name: "Retirement",
      start_month: retirementMonth,
      type: phaseType(request.retirement || {}),
    },
  ];
}

function hasRequestBoundMilestones(result, request, simulationMonths) {
  const equityTargets = request.milestones_equity;
  const withdrawalTargets = request.milestones_withdrawal ?? DEFAULT_WITHDRAWAL_MILESTONES;
  const withdrawalMultiplier = request.withdrawal_multiplier ?? 360;
  if (
    !Array.isArray(equityTargets) ||
    !equityTargets.every((value) => Number.isInteger(value) && isBoundedNumber(value, 0, 1e12)) ||
    new Set(equityTargets).size !== equityTargets.length ||
    !Array.isArray(withdrawalTargets) ||
    !withdrawalTargets.every(
      (value) => Number.isInteger(value) && isBoundedNumber(value, 0, 1e12)
    ) ||
    new Set(withdrawalTargets).size !== withdrawalTargets.length ||
    !isBoundedNumber(withdrawalMultiplier, Number.MIN_VALUE, 1200)
  ) {
    return false;
  }

  const equityKeys = new Set(equityTargets.map(String));
  const withdrawalNeeded = new Map();
  for (const target of withdrawalTargets) {
    withdrawalNeeded.set(String(target), target * withdrawalMultiplier);
  }

  const resultEquityKeys = Object.keys(result.milestones.equity);
  if (
    resultEquityKeys.length !== equityKeys.size ||
    !resultEquityKeys.every((key) => equityKeys.has(key))
  ) {
    return false;
  }
  const resultWithdrawalKeys = Object.keys(result.milestones.withdrawal);
  if (
    resultWithdrawalKeys.length !== withdrawalNeeded.size ||
    !resultWithdrawalKeys.every((key) => withdrawalNeeded.has(key))
  ) {
    return false;
  }
  for (const [key, stats] of Object.entries(result.milestones.withdrawal)) {
    if (stats.portfolio_needed !== withdrawalNeeded.get(key)) return false;
  }

  return [result.milestones.equity, result.milestones.withdrawal].every((group) =>
    Object.values(group).every((stats) =>
      [stats.p90_months, stats.p50_months, stats.p10_months].every(
        (month) => month == null || month <= simulationMonths
      )
    )
  );
}

function hasRetirementResultForRequest(result, request, requireSamplePaths) {
  if (!hasSupportedRetirementResult(result, requireSamplePaths) || !isPlainObject(request)) {
    return false;
  }
  if (!isBoundedInteger(request.display_years, 1, 200)) return false;
  if (!isBoundedInteger(request.simulation_years, 1, 200)) return false;
  if (!isBoundedInteger(request.n_simulations, 1, MAX_SIMULATIONS)) return false;
  const expectedIdentity = canonicalRequestIdentity(request);
  const resultIdentity = canonicalRequestIdentity(result.request_identity);
  if (
    expectedIdentity == null ||
    resultIdentity == null ||
    retirementIdentityKey(resultIdentity) !== retirementIdentityKey(expectedIdentity)
  ) {
    return false;
  }
  if (result.simulation_months !== request.simulation_years * 12) return false;
  if (result.display_months !== request.display_years * 12) return false;
  if (result.n_simulations !== request.n_simulations) return false;

  const phases = expectedRequestPhases(request);
  if (!phases || retirementIdentityKey(result.phases) !== retirementIdentityKey(phases)) {
    return false;
  }
  const expectedRetireMonth =
    phases.find((phase) => phase.type === "withdrawal")?.start_month ?? NO_RETIREMENT_MONTH;
  if (result.retire_month !== expectedRetireMonth) return false;
  if (
    result.survival_retire_plus_30_month === request.simulation_years * 12 &&
    Math.abs(result.cumulative_survival_retire_plus_30 - (1 - result.ruin_rate)) > 1e-12
  ) {
    return false;
  }
  if (!hasRequestBoundMilestones(result, request, request.simulation_years * 12)) return false;
  if (request.request_id !== undefined && result.request_id !== request.request_id) return false;
  return true;
}

export function isRetirementResultForRequest(result, request) {
  return hasRetirementResultForRequest(result, request, true);
}

export function buildSimulationResultIdentity(
  cfg,
  { dataSource = "yfinance", denomination = "USD" } = {}
) {
  const displayConfig = immutableSnapshot({ ...cfg, denomination, dataSource });
  const requestPayload = immutableSnapshot(buildSimulationPayload(displayConfig, { dataSource }));
  const requestKey = retirementIdentityKey(requestPayload);
  const key = retirementIdentityKey({
    request: requestPayload,
    display: {
      config: displayConfig,
      dataSource,
      denomination,
    },
  });

  return { key, requestKey, requestPayload, displayConfig, dataSource, denomination };
}

export function isCompleteSimulationResultEnvelope(stored) {
  if (!isPlainObject(stored?.resultConfig) || !isPlainObject(stored?.resultRequestPayload)) {
    return false;
  }
  const samplePathsOmitted =
    isPlainObject(stored?.result) &&
    !Object.prototype.hasOwnProperty.call(stored.result, "sample_paths");
  if (samplePathsOmitted) {
    const persistence = stored?._persistence;
    if (
      !isPlainObject(persistence) ||
      Object.keys(persistence).length !== 2 ||
      persistence.schema_version !== RETIREMENT_RESULT_PERSISTENCE_SCHEMA_VERSION ||
      !Array.isArray(persistence.omitted_fields) ||
      persistence.omitted_fields.length !== RETIREMENT_SESSION_ONLY_FIELDS.length ||
      persistence.omitted_fields.some(
        (field, index) => field !== RETIREMENT_SESSION_ONLY_FIELDS[index]
      )
    ) {
      return false;
    }
  }
  if (
    !hasRetirementResultForRequest(stored?.result, stored.resultRequestPayload, !samplePathsOmitted)
  ) {
    return false;
  }
  if (stored.resultDataSource !== "yfinance" && stored.resultDataSource !== "sharadar") {
    return false;
  }
  if (stored.resultDenomination !== "USD" && stored.resultDenomination !== "EUR") return false;
  if (stored.resultConfig.dataSource !== stored.resultDataSource) return false;
  if (stored.resultConfig.denomination !== stored.resultDenomination) return false;
  if (
    typeof stored.resultKey !== "string" ||
    !stored.resultKey ||
    typeof stored.resultInputKey !== "string" ||
    !stored.resultInputKey
  ) {
    return false;
  }
  try {
    const identity = buildSimulationResultIdentity(stored.resultConfig, {
      dataSource: stored.resultDataSource,
      denomination: stored.resultDenomination,
    });
    return (
      stored.resultKey === identity.key &&
      stored.resultInputKey === identity.requestKey &&
      retirementIdentityKey(stored.resultRequestPayload) ===
        retirementIdentityKey(identity.requestPayload)
    );
  } catch {
    return false;
  }
}

export function simulationResultMatchesIdentity(stored, identity, formIsValid = true) {
  return Boolean(
    formIsValid && isCompleteSimulationResultEnvelope(stored) && stored.resultKey === identity?.key
  );
}
