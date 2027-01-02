import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { API } from "../constants";
import usePersistedState from "../hooks/usePersistedState";
import { getActiveLocale } from "../i18n";
import { LOGICAL_TICKS_PER_MILLISECOND, timestampValue } from "../utils/persistedMerge";

export const TAX_TERRITORY = "DE";
export const TAX_ACTION_OPERATIONS = Object.freeze(["putOverride", "deleteOverride"]);

const TERRITORY_CODE = /^[A-Z]{2}$/;
const DEFAULT_TAX_CONFIG = Object.freeze({ activeId: null, analyses: [] });
const READY_STATES = Object.freeze(["ready", "confirmed"]);
const FILE_LISTS = Object.freeze({ statement: "csvFiles", document: "pwcFiles" });
const AUTO_FIELDS = Object.freeze([
  "csvFiles",
  "pwcFiles",
  "owner_key",
  "owner_type",
  "year",
  "auto",
]);
const CANDIDATE_FIELDS = Object.freeze(["id", "name", "territory", "csvFiles", "pwcFiles"]);
const YEAR_MAP_KINDS = Object.freeze(["by_year", "by_year_rows"]);

export class TaxRequestError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function taxErrorCode(failure) {
  return failure instanceof TaxRequestError ? failure.code : "unexpected_error";
}

export function taxRequestLocale() {
  return getActiveLocale() === "pt-BR" ? "pt-BR" : "en";
}

export function taxSourceUrl(name) {
  const path = `/api/territories/${TAX_TERRITORY}/tax/sources/${encodeURIComponent(name)}/content`;
  const url = new URL(`${API}${path}`, globalThis.location.href);
  return url.origin === globalThis.location.origin ? url.href : null;
}

async function readAnswer(response) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const code = typeof payload?.detail === "string" ? payload.detail : `http_${response.status}`;
    throw new TaxRequestError(code);
  }
  if (!isPlainObject(payload)) throw new TaxRequestError("invalid_response");
  return payload;
}

async function send(operation, init) {
  let response;
  try {
    response = await fetch(`${API}/api/territories/${TAX_TERRITORY}/tax/${operation}`, {
      method: "POST",
      ...init,
    });
  } catch {
    throw new TaxRequestError("network_error");
  }
  return readAnswer(response);
}

export function taxRequest(operation, body) {
  return send(operation, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function uploadSources(files) {
  const form = new FormData();
  for (const file of files) form.append("files", file);
  return send("putSource", { body: form });
}

async function readTaxPlugin({ start = false } = {}) {
  try {
    const response = await fetch(`${API}/api/plugins`);
    if (!response.ok) return { status: "unreachable" };
    const data = await response.json();
    if (data?.registry === "unreadable") return { status: "registry_unreadable" };
    const entry = (Array.isArray(data?.plugins) ? data.plugins : []).find(
      (item) => item?.family === "tax" && item?.binding?.territory === TAX_TERRITORY
    );
    if (!entry) return { status: "not_installed" };
    if (READY_STATES.includes(entry.state)) return { status: "ready" };
    if (start) {
      const health = await fetch(`${API}/api/plugins/${encodeURIComponent(entry.id)}/health`);
      const answer = health.ok ? await health.json() : null;
      if (answer?.state === "ready") return { status: "ready" };
    }
    return { status: "state", state: String(entry.state) };
  } catch {
    return { status: "unreachable" };
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function analysisTerritory(analysis) {
  const value = analysis?.territory;
  if (value === undefined || value === null || value === "") return TAX_TERRITORY;
  return typeof value === "string" && TERRITORY_CODE.test(value) ? value : null;
}

function isTerritoryAnalysis(analysis) {
  return isPlainObject(analysis) && analysisTerritory(analysis) === TAX_TERRITORY;
}

function requestAnalysis({
  fileTombstones: _fileTombstones,
  fileAddedAt: _fileAddedAt,
  ...analysis
}) {
  return { ...analysis, territory: TAX_TERRITORY };
}

function timestampAfter(now, ...earlier) {
  const times = earlier.map((value) => timestampValue(value) / LOGICAL_TICKS_PER_MILLISECOND);
  return new Date(Math.max(now, ...times.map((time) => Number(time) + 1))).toISOString();
}

function keepsFile(analysis, name) {
  const removed = timestampValue(analysis.fileTombstones?.[name]);
  return !removed || timestampValue(analysis.fileAddedAt?.[name]) > removed;
}

function withoutRemovedFiles(analysis) {
  const next = { ...analysis };
  for (const list of Object.values(FILE_LISTS)) {
    if (Array.isArray(next[list])) {
      next[list] = next[list].filter((name) => keepsFile(analysis, name));
    }
  }
  return next;
}

function withAddedFile(analysis, name, now) {
  const added = analysis.fileAddedAt?.[name];
  const removed = analysis.fileTombstones?.[name];
  return {
    ...analysis,
    fileAddedAt: { ...analysis.fileAddedAt, [name]: timestampAfter(now, added, removed) },
  };
}

function territoryAnalyses(config) {
  return listOf(config?.analyses).filter(isTerritoryAnalysis).map(requestAnalysis);
}

function hasStatements(analysis) {
  return Array.isArray(analysis.csvFiles) && analysis.csvFiles.length > 0;
}

function computeMode(config, forceBatch) {
  const analyses = territoryAnalyses(config);
  const active = analyses.find((analysis) => analysis.id === config?.activeId) || null;
  if (!active) return null;
  const eligible = analyses.filter(hasStatements);
  const batch = forceBatch || active.married === true || eligible.length > 1;
  return { analyses, active, batch, eligibleIds: eligible.map((analysis) => analysis.id) };
}

function flatShapeConfig(stored, candidate, form) {
  const defaults = isPlainObject(form.defaults) ? cloneJson(form.defaults) : {};
  const names = new Set([
    ...listOf(form.fields).map((field) => field?.id),
    ...Object.keys(defaults),
  ]);
  const copied = {};
  for (const name of names) {
    if (typeof name !== "string" || CANDIDATE_FIELDS.includes(name)) continue;
    const value = stored[name];
    if (value !== undefined && value !== null) copied[name] = cloneJson(value);
  }
  return { activeId: candidate.id, analyses: [{ ...defaults, ...copied, ...candidate }] };
}

function hasFile(analysis, name) {
  return Object.values(FILE_LISTS).some((list) => listOf(analysis[list]).includes(name));
}

function filesAwaitingDiscovery(analysis) {
  return Object.entries(analysis?.fileTombstones || {})
    .filter(([name, removed]) => analysis.fileAddedAt?.[name] === removed)
    .map(([name]) => name);
}

function awaitsDiscovery(config) {
  return listOf(config?.analyses).some(
    (analysis) => isTerritoryAnalysis(analysis) && filesAwaitingDiscovery(analysis).length > 0
  );
}

function withReplacedFile(analysis, name, now) {
  const added = analysis.fileAddedAt?.[name];
  const removed = analysis.fileTombstones?.[name];
  if (!hasFile(analysis, name) && !added && !removed) return analysis;
  const replaced = { [name]: timestampAfter(now, added, removed) };
  return withoutRemovedFiles({
    ...analysis,
    fileAddedAt: { ...analysis.fileAddedAt, ...replaced },
    fileTombstones: { ...analysis.fileTombstones, ...replaced },
  });
}

function withReplacedFiles(config, names, now) {
  const before = listOf(config?.analyses);
  const analyses = before.map((analysis) =>
    isTerritoryAnalysis(analysis) && analysis.auto
      ? names.reduce((next, name) => withReplacedFile(next, name, now), analysis)
      : analysis
  );
  return sameJson(analyses, before) ? config : { ...config, analyses };
}

function withDiscoveredFiles(analysis) {
  return filesAwaitingDiscovery(analysis).reduce((next, name) => {
    const field = hasFile(analysis, name) ? "fileAddedAt" : "fileTombstones";
    const decidedAt = timestampAfter(0, next[field][name]);
    return { ...next, [field]: { ...next[field], [name]: decidedAt } };
  }, analysis);
}

function applyDiscovery(config, answer, normalizedFields) {
  const analyses = listOf(config.analyses).map((analysis) => {
    if (!isTerritoryAnalysis(analysis)) return analysis;
    const id = String(analysis.id);
    const next = { ...analysis };
    const normalized = answer.write_back === true ? answer.normalized?.[id] : null;
    if (isPlainObject(normalized)) {
      for (const [field, value] of Object.entries(normalized)) {
        if (normalizedFields.includes(field) || !Object.hasOwn(analysis, field)) {
          next[field] = value;
        }
      }
    }
    const auto = answer.auto?.[id];
    if (isPlainObject(auto)) {
      for (const field of AUTO_FIELDS) {
        if (Object.hasOwn(auto, field)) next[field] = auto[field];
      }
    }
    return withoutRemovedFiles(withDiscoveredFiles(next));
  });
  const known = new Set([
    ...analyses.map((analysis) => analysis?.id),
    ...Object.keys(config.analysisTombstones || {}),
  ]);
  for (const added of listOf(answer.added)) {
    if (!isPlainObject(added) || known.has(added.id)) continue;
    analyses.push({ ...added, territory: TAX_TERRITORY });
    known.add(added.id);
  }
  const next = { ...config, analyses };
  if (!analyses.some((analysis) => analysis?.id === config.activeId)) {
    const first = analyses[0]?.id ?? null;
    if (first !== (config.activeId ?? null)) next.activeId = first;
  }
  return sameJson(next, config) ? config : next;
}

function withField(analysis, fieldId, value) {
  const next = { ...analysis };
  if (value === undefined) delete next[fieldId];
  else next[fieldId] = cloneJson(value);
  return next;
}

function mergedYearMap(active, owners, fieldId, value) {
  const before = isPlainObject(active[fieldId]) ? active[fieldId] : {};
  const after = isPlainObject(value) ? value : {};
  const merged = { ...before };
  for (const owner of owners) {
    const map = isPlainObject(owner[fieldId]) ? owner[fieldId] : {};
    for (const [year, item] of Object.entries(map)) {
      if (!Object.hasOwn(merged, year)) merged[year] = item;
    }
  }
  for (const year of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (sameJson(before[year], after[year])) continue;
    if (Object.hasOwn(after, year)) merged[year] = after[year];
    else delete merged[year];
  }
  return merged;
}

function applyFieldChange(config, field, value) {
  const analyses = listOf(config?.analyses);
  const active = analyses.find((analysis) => analysis?.id === config.activeId);
  if (!isTerritoryAnalysis(active)) return config;
  const ownerWide = field.scope === "owner" && Boolean(active.auto) && Boolean(active.owner_key);
  const targets = ownerWide
    ? analyses.filter(
        (analysis) =>
          isTerritoryAnalysis(analysis) &&
          Boolean(analysis.auto) &&
          analysis.owner_key === active.owner_key
      )
    : [active];
  const stored =
    ownerWide && YEAR_MAP_KINDS.includes(field.kind)
      ? mergedYearMap(active, targets, field.id, value)
      : value;
  const ids = new Set(targets.map((analysis) => analysis.id));
  const next = {
    ...config,
    analyses: analyses.map((analysis) =>
      ids.has(analysis?.id) ? withField(analysis, field.id, stored) : analysis
    ),
  };
  return sameJson(next, config) ? config : next;
}

function updateAnalysis(config, id, change) {
  const analyses = listOf(config?.analyses);
  const next = {
    ...config,
    analyses: analyses.map((analysis) => (analysis?.id === id ? change(analysis) : analysis)),
  };
  return sameJson(next, config) ? config : next;
}

function withoutFile(analysis, name, now) {
  if (!hasFile(analysis, name) && !filesAwaitingDiscovery(analysis).includes(name)) return analysis;
  const added = analysis.fileAddedAt?.[name];
  const removed = analysis.fileTombstones?.[name];
  return withoutRemovedFiles({
    ...analysis,
    fileTombstones: { ...analysis.fileTombstones, [name]: timestampAfter(now, added, removed) },
  });
}

function sameIds(received, expected) {
  if (!Array.isArray(received) || received.length !== expected.length) return false;
  const wanted = new Set(expected);
  return received.every((id) => wanted.has(id)) && new Set(received).size === wanted.size;
}

function fingerprintsMatch(received, known, required) {
  return (
    isPlainObject(received) &&
    Object.entries(received).every(
      ([name, sha256]) => Object.hasOwn(known, name) && known[name] === sha256
    ) &&
    required.every((name) => Object.hasOwn(received, name))
  );
}

function presentationMatches(presentation, version, fingerprints, plan) {
  return (
    isPlainObject(presentation) &&
    Array.isArray(presentation.views) &&
    presentation.classification_version === version &&
    fingerprintsMatch(presentation.source_fingerprints, fingerprints, plan.statements) &&
    sameIds(presentation.analysis_ids, plan.ids)
  );
}

function acceptedPresentations(answer, plan, version, fingerprints) {
  if (!plan.batch) {
    const valid =
      answer.analysis_id === plan.ids[0] &&
      presentationMatches(answer, version, fingerprints, plan);
    return valid ? { [answer.analysis_id]: answer } : null;
  }
  const presentations = answer.presentations;
  const valid =
    answer.classification_version === version &&
    fingerprintsMatch(answer.source_fingerprints, fingerprints, plan.statements) &&
    sameIds(answer.analysis_ids, plan.ids) &&
    Array.isArray(presentations) &&
    sameIds(
      presentations.map((presentation) => presentation?.analysis_id),
      plan.ids
    ) &&
    presentations.every((presentation) =>
      presentationMatches(presentation, version, fingerprints, plan)
    );
  return valid
    ? Object.fromEntries(
        presentations.map((presentation) => [presentation.analysis_id, presentation])
      )
    : null;
}

function statementsOf(analyses, ids) {
  const wanted = new Set(ids);
  const names = analyses
    .filter((analysis) => wanted.has(analysis.id))
    .flatMap((analysis) => analysis.csvFiles);
  return [...new Set(names)];
}

function computePlan(config, { forceBatch, cacheOnly, locale }) {
  const mode = computeMode(config, forceBatch);
  if (!mode) return null;
  if (mode.batch) {
    return {
      batch: true,
      ids: mode.eligibleIds,
      statements: statementsOf(mode.analyses, mode.eligibleIds),
      operation: "computeBatch",
      body: {
        analyses: mode.analyses,
        analysis_ids: mode.eligibleIds,
        locale,
        cache_only: cacheOnly,
      },
    };
  }
  return {
    batch: false,
    ids: hasStatements(mode.active) ? [mode.active.id] : [],
    statements: hasStatements(mode.active) ? statementsOf([mode.active], [mode.active.id]) : [],
    operation: "computeChain",
    body: { analysis: mode.active, locale, cache_only: cacheOnly },
  };
}

function exportBody(config, year, locale) {
  const mode = computeMode(config, false);
  if (!mode) return null;
  const body = { mode: mode.batch ? "batch" : "single", analysis_id: mode.active.id, year, locale };
  if (mode.batch) body.analyses = mode.analyses;
  else body.analysis = mode.active;
  return body;
}

function defaultYear(analysis, years) {
  if (!years.length) return null;
  if (analysis?.auto && years.includes(analysis.year)) return analysis.year;
  return years[years.length - 1];
}

export default function useTaxTerritory() {
  const [cfg, setCfg] = usePersistedState("meridian:tax", DEFAULT_TAX_CONFIG, {
    mergeDefaultsOnHydrate: false,
  });
  const locale = taxRequestLocale();
  const [plugin, setPlugin] = useState({ status: "loading" });
  const [discovered, setDiscovered] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [sources, setSources] = useState(null);
  const [uploadResults, setUploadResults] = useState([]);
  const [recordEditor, setRecordEditor] = useState(null);
  const [classificationKnown, setClassificationKnown] = useState(false);
  const [activeForm, setActiveForm] = useState(null);
  const [failedFormKey, setFailedFormKey] = useState(null);
  const [presentations, setPresentationState] = useState({});
  const [exportResult, setExportResult] = useState(null);
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  const [yearChoice, setYearChoice] = useState({ id: null, year: null });

  const cfgRef = useRef(cfg);
  const revisionRef = useRef(0);
  const localeRef = useRef(locale);
  const generationRef = useRef(0);
  const presentationsRef = useRef({});
  const exportRef = useRef(null);
  const classificationVersionRef = useRef(null);
  const listedFingerprintsRef = useRef(null);
  const sourcesTrustedRef = useRef(false);
  const runningSourceWritesRef = useRef(0);
  const runningOverrideWritesRef = useRef(0);
  const sourceReadRef = useRef(0);
  const overrideReadRef = useRef(0);
  const [formAttempt, setFormAttempt] = useState(0);
  const overrideWriteEpochRef = useRef(0);
  const sourceWriteEpochRef = useRef(0);
  const normalizedFieldsRef = useRef(null);
  const discoveryStaleRef = useRef(false);

  useLayoutEffect(() => {
    cfgRef.current = cfg;
    revisionRef.current += 1;
  }, [cfg]);
  useLayoutEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  const config = isPlainObject(cfg) ? cfg : DEFAULT_TAX_CONFIG;
  const flat = isPlainObject(cfg) && !Array.isArray(cfg.analyses);
  const analyses = useMemo(() => listOf(config.analyses).filter(isPlainObject), [config.analyses]);
  const activeId = config.activeId ?? null;
  const activeAnalysis = analyses.find((analysis) => analysis.id === activeId) || null;
  const activeAvailable = isTerritoryAnalysis(activeAnalysis);
  const ready = plugin.status === "ready";
  const discoveryPending = awaitsDiscovery(config);
  const computable = ready && initialized && !discoveryPending;

  const showPresentations = useCallback((next) => {
    presentationsRef.current = next;
    setPresentationState(next);
  }, []);

  const showExport = useCallback((next) => {
    exportRef.current = next;
    setExportResult(next);
  }, []);

  const clearPresentations = useCallback(() => {
    generationRef.current += 1;
    showPresentations({});
    showExport(null);
  }, [showExport, showPresentations]);

  const analysesKey = JSON.stringify(isPlainObject(cfg) ? listOf(cfg.analyses) : null);
  const shownAnalysesKeyRef = useRef(analysesKey);
  useLayoutEffect(() => {
    if (shownAnalysesKeyRef.current === analysesKey) return;
    shownAnalysesKeyRef.current = analysesKey;
    clearPresentations();
  }, [analysesKey, clearPresentations]);

  const report = useCallback((error) => setFailure(taxErrorCode(error)), []);

  const retry = useCallback(async () => {
    setFailure(null);
    setFormAttempt((attempt) => attempt + 1);
    setInitialized(false);
    setDiscovered(false);
    setPlugin({ status: "loading" });
    setPlugin(await readTaxPlugin({ start: true }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    readTaxPlugin().then((next) => {
      if (!cancelled) setPlugin(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const normalizedFields = useCallback(async () => {
    if (normalizedFieldsRef.current) return normalizedFieldsRef.current;
    const form = await taxRequest("analysisForm", {
      analysis: { territory: TAX_TERRITORY },
      locale: localeRef.current,
    });
    normalizedFieldsRef.current = listOf(form.normalized_fields).filter(
      (field) => typeof field === "string"
    );
    return normalizedFieldsRef.current;
  }, []);

  const runFlatShape = useCallback(async () => {
    for (;;) {
      const sent = cfgRef.current;
      if (!isPlainObject(sent) || Array.isArray(sent.analyses)) return;
      const revision = revisionRef.current;
      const candidate = {
        id: crypto.randomUUID(),
        name: "Default",
        territory: TAX_TERRITORY,
        csvFiles: [],
        pwcFiles: [],
      };
      const form = await taxRequest("analysisForm", {
        analysis: candidate,
        locale: localeRef.current,
      });
      if (revisionRef.current !== revision || cfgRef.current !== sent) continue;
      const next = flatShapeConfig(sent, candidate, form);
      setCfg((previous) => (previous === sent ? next : previous));
      return;
    }
  }, [setCfg]);

  const discover = useCallback(async () => {
    const fields = await normalizedFields();
    for (;;) {
      const sent = cfgRef.current;
      if (!isPlainObject(sent) || !Array.isArray(sent.analyses)) return;
      const revision = revisionRef.current;
      const answer = await taxRequest("discoverAnalyses", {
        analyses: territoryAnalyses(sent),
        dismissed: listOf(sent.dismissed),
        revision,
        locale: localeRef.current,
      });
      if (revisionRef.current !== revision || cfgRef.current !== sent) continue;
      if (answer.revision !== revision) throw new TaxRequestError("invalid_response");
      setCfg((previous) => {
        if (previous !== sent) {
          discoveryStaleRef.current = true;
          return previous;
        }
        return applyDiscovery(previous, answer, fields);
      });
      return;
    }
  }, [normalizedFields, setCfg]);

  const refreshSources = useCallback(async () => {
    const epoch = sourceWriteEpochRef.current;
    const writingAtStart = runningSourceWritesRef.current > 0;
    const read = ++sourceReadRef.current;
    const answer = await taxRequest("listSources", { locale: localeRef.current });
    if (read !== sourceReadRef.current) return;
    const listed = listOf(answer.sources).filter(isPlainObject);
    const fingerprints = Object.fromEntries(listed.map((source) => [source.name, source.sha256]));
    const previous = listedFingerprintsRef.current;
    if (previous && !sameJson(previous, fingerprints)) clearPresentations();
    listedFingerprintsRef.current = fingerprints;
    sourcesTrustedRef.current =
      !writingAtStart &&
      runningSourceWritesRef.current === 0 &&
      epoch === sourceWriteEpochRef.current;
    setSources(listed);
  }, [clearPresentations]);

  const refreshOverrides = useCallback(async () => {
    const epoch = overrideWriteEpochRef.current;
    const writingAtStart = runningOverrideWritesRef.current > 0;
    const read = ++overrideReadRef.current;
    const answer = await taxRequest("listOverrides", { locale: localeRef.current });
    if (read !== overrideReadRef.current) return;
    const version = answer.classification_version;
    if (typeof version !== "string" || version === "") {
      throw new TaxRequestError("invalid_response");
    }
    const previous = classificationVersionRef.current;
    if (previous && previous !== version) clearPresentations();
    const trusted =
      !writingAtStart &&
      runningOverrideWritesRef.current === 0 &&
      epoch === overrideWriteEpochRef.current;
    classificationVersionRef.current = trusted ? version : null;
    setClassificationKnown(trusted);
    setRecordEditor(isPlainObject(answer.record_editor) ? answer.record_editor : null);
  }, [clearPresentations]);

  useEffect(() => {
    if (!ready || !flat) return;
    runFlatShape().catch(report);
  }, [flat, ready, report, runFlatShape]);

  useEffect(() => {
    if (!ready || flat || discovered) return;
    let cancelled = false;
    discover()
      .then(() => {
        if (!cancelled) setDiscovered(true);
      })
      .catch((error) => {
        if (!cancelled) report(error);
      });
    return () => {
      cancelled = true;
    };
  }, [discover, discovered, flat, ready, report]);

  useEffect(() => {
    if (!discoveryStaleRef.current || !discovered) return;
    discoveryStaleRef.current = false;
    discover().catch(report);
  }, [cfg, discover, discovered, report]);

  useEffect(() => {
    if (!ready || !discovered) return;
    let cancelled = false;
    Promise.all([refreshSources(), refreshOverrides()])
      .then(() => {
        if (!cancelled) setInitialized(true);
      })
      .catch((error) => {
        if (!cancelled) report(error);
      });
    return () => {
      cancelled = true;
    };
  }, [discovered, ready, refreshOverrides, refreshSources, report]);

  const renderedLocaleRef = useRef(locale);
  useEffect(() => {
    if (renderedLocaleRef.current === locale) return;
    renderedLocaleRef.current = locale;
    clearPresentations();
    if (classificationVersionRef.current) refreshOverrides().catch(report);
  }, [clearPresentations, locale, refreshOverrides, report]);

  const runCompute = useCallback(
    async ({ cacheOnly, forceBatch = false }) => {
      const plan = computePlan(cfgRef.current, {
        forceBatch,
        cacheOnly,
        locale: localeRef.current,
      });
      if (!plan) throw new TaxRequestError("analysis_unavailable");
      if (!plan.ids.length) throw new TaxRequestError("no_statements");
      const version = classificationVersionRef.current;
      if (!version) throw new TaxRequestError("classification_unknown");
      if (!sourcesTrustedRef.current || awaitsDiscovery(cfgRef.current)) {
        throw new TaxRequestError("sources_unknown");
      }
      const fingerprints = listedFingerprintsRef.current;
      const generation = generationRef.current;
      const revision = revisionRef.current;
      const answer = await taxRequest(plan.operation, plan.body);
      const current =
        generation === generationRef.current &&
        revision === revisionRef.current &&
        version === classificationVersionRef.current &&
        runningOverrideWritesRef.current === 0 &&
        sourcesTrustedRef.current &&
        runningSourceWritesRef.current === 0 &&
        fingerprints === listedFingerprintsRef.current;
      if (!current) {
        if (!cacheOnly) throw new TaxRequestError("stale_result");
        return;
      }
      if (answer.status === "not_cached") {
        if (!cacheOnly) throw new TaxRequestError("invalid_response");
        return;
      }
      const accepted = acceptedPresentations(answer, plan, version, fingerprints);
      if (!accepted) {
        clearPresentations();
        throw new TaxRequestError("result_mismatch");
      }
      showPresentations({ ...presentationsRef.current, ...accepted });
    },
    [clearPresentations, showPresentations]
  );

  useEffect(() => {
    if (!initialized || !activeId || presentationsRef.current[activeId]) return;
    if (!isTerritoryAnalysis(cfgRef.current?.analyses?.find?.((item) => item?.id === activeId))) {
      return;
    }
    runCompute({ cacheOnly: true }).catch((error) => {
      if (!["no_statements", "analysis_unavailable"].includes(taxErrorCode(error))) report(error);
    });
  }, [activeId, initialized, locale, report, runCompute]);

  const compute = useCallback(
    async (forceBatch = false) => {
      setBusy("compute");
      setFailure(null);
      try {
        await refreshSources();
        await refreshOverrides();
        await runCompute({ cacheOnly: false, forceBatch });
      } catch (error) {
        if (taxErrorCode(error) === "stale_result") {
          await runCompute({ cacheOnly: true }).catch(() => {});
          if (presentationsRef.current[cfgRef.current?.activeId]) return;
        }
        report(error);
      } finally {
        setBusy(null);
      }
    },
    [refreshOverrides, refreshSources, report, runCompute]
  );

  const clearActivePresentation = useCallback(() => {
    if (!activeId) return;
    generationRef.current += 1;
    const next = { ...presentationsRef.current };
    delete next[activeId];
    showPresentations(next);
    if (exportRef.current?.analysisId === activeId) showExport(null);
  }, [activeId, showExport, showPresentations]);

  const runExport = useCallback(
    async (year) => {
      setBusy("export");
      setFailure(null);
      try {
        showExport(null);
        const body = exportBody(cfgRef.current, year, localeRef.current);
        if (!body) throw new TaxRequestError("analysis_unavailable");
        const shown = presentationsRef.current[body.analysis_id];
        if (!listOf(shown?.years).includes(year)) throw new TaxRequestError("no_result");
        const generation = generationRef.current;
        const revision = revisionRef.current;
        const answer = await taxRequest("export", body);
        if (generation !== generationRef.current || revision !== revisionRef.current) {
          throw new TaxRequestError("stale_result");
        }
        if (!Array.isArray(answer.sections)) throw new TaxRequestError("invalid_response");
        showExport({
          analysisId: body.analysis_id,
          year,
          sections: answer.sections,
          formatLocale: shown.format_locale,
        });
      } catch (error) {
        report(error);
      } finally {
        setBusy(null);
      }
    },
    [report, showExport]
  );

  const writeOverride = useCallback(
    async (action) => {
      const isin = action?.parameters?.isin;
      const body =
        action?.operation === "putOverride"
          ? { isin, values: action.parameters.values ?? {} }
          : { isin };
      setBusy("override");
      setFailure(null);
      clearPresentations();
      classificationVersionRef.current = null;
      setClassificationKnown(false);
      runningOverrideWritesRef.current += 1;
      overrideWriteEpochRef.current += 1;
      let error = null;
      try {
        await taxRequest(action.operation, body);
      } catch (failed) {
        error = failed;
      } finally {
        runningOverrideWritesRef.current -= 1;
      }
      try {
        await refreshOverrides();
      } catch (failed) {
        error = error || failed;
      }
      if (error) report(error);
      setBusy(null);
    },
    [clearPresentations, refreshOverrides, report]
  );

  const runAction = useCallback(
    (action) => {
      if (TAX_ACTION_OPERATIONS.includes(action?.operation)) writeOverride(action);
    },
    [writeOverride]
  );

  const writeSources = useCallback(
    async (write) => {
      clearPresentations();
      sourcesTrustedRef.current = false;
      runningSourceWritesRef.current += 1;
      sourceWriteEpochRef.current += 1;
      try {
        await write();
      } catch (error) {
        report(error);
      } finally {
        runningSourceWritesRef.current -= 1;
      }
    },
    [clearPresentations, report]
  );

  const upload = useCallback(
    async (files) => {
      if (!files.length) return;
      setBusy("upload");
      setFailure(null);
      await writeSources(async () => {
        const answer = await uploadSources(files);
        const results = listOf(answer.results).filter(isPlainObject);
        const stored = results
          .filter((result) => result.status === "stored")
          .map((result) => result.name);
        const now = Date.now();
        setCfg((previous) => withReplacedFiles(previous, stored, now));
        setUploadResults(results);
      });
      try {
        await refreshSources();
        await discover();
      } catch (error) {
        report(error);
      } finally {
        setBusy(null);
      }
    },
    [discover, refreshSources, report, setCfg, writeSources]
  );

  const deleteSource = useCallback(
    async (name) => {
      setBusy("delete");
      setFailure(null);
      await writeSources(async () => {
        const answer = await taxRequest("deleteSource", { name });
        if (answer.done !== true) throw new TaxRequestError("invalid_response");
        const now = Date.now();
        setCfg((previous) => {
          const next = {
            ...previous,
            analyses: listOf(previous?.analyses).map((analysis) =>
              isTerritoryAnalysis(analysis) ? withoutFile(analysis, name, now) : analysis
            ),
          };
          return sameJson(next, previous) ? previous : next;
        });
        setUploadResults((results) => results.filter((result) => result.name !== name));
      });
      try {
        await refreshSources();
      } catch (error) {
        report(error);
      } finally {
        setBusy(null);
      }
    },
    [refreshSources, report, setCfg, writeSources]
  );

  const createAnalysis = useCallback(
    async (name) => {
      setFailure(null);
      try {
        const candidate = { id: crypto.randomUUID(), name, territory: TAX_TERRITORY };
        const form = await taxRequest("analysisForm", {
          analysis: candidate,
          locale: localeRef.current,
        });
        const defaults = isPlainObject(form.defaults) ? cloneJson(form.defaults) : {};
        const analysis = { ...defaults, ...candidate };
        setCfg((previous) => ({
          ...previous,
          analyses: [...listOf(previous?.analyses), analysis],
          activeId: candidate.id,
        }));
        clearPresentations();
      } catch (error) {
        report(error);
      }
    },
    [clearPresentations, report, setCfg]
  );

  const deleteAnalysis = useCallback(
    (id) => {
      const now = Date.now();
      setCfg((previous) => {
        const remaining = listOf(previous?.analyses).filter((analysis) => analysis?.id !== id);
        const removed = previous?.analysisTombstones?.[id];
        const next = {
          ...previous,
          analyses: remaining,
          analysisTombstones: {
            ...previous?.analysisTombstones,
            [id]: timestampAfter(now, removed),
          },
        };
        if (previous?.activeId === id) next.activeId = remaining[0]?.id ?? null;
        return next;
      });
      clearPresentations();
    },
    [clearPresentations, setCfg]
  );

  const renameAnalysis = useCallback(
    (id, name) => {
      const next = updateAnalysis(cfgRef.current, id, (analysis) => ({ ...analysis, name }));
      if (next === cfgRef.current) return;
      setCfg((previous) => updateAnalysis(previous, id, (analysis) => ({ ...analysis, name })));
      clearPresentations();
    },
    [clearPresentations, setCfg]
  );

  const selectAnalysis = useCallback(
    (id) => {
      setCfg((previous) => (previous?.activeId === id ? previous : { ...previous, activeId: id }));
    },
    [setCfg]
  );

  const updateField = useCallback(
    (field, value) => {
      if (applyFieldChange(cfgRef.current, field, value) === cfgRef.current) return;
      setCfg((previous) => applyFieldChange(previous, field, value));
      clearPresentations();
    },
    [clearPresentations, setCfg]
  );

  const changeMembership = useCallback(
    (change) => {
      if (!activeId) return;
      if (updateAnalysis(cfgRef.current, activeId, change) === cfgRef.current) return;
      setCfg((previous) => updateAnalysis(previous, activeId, change));
      clearPresentations();
    },
    [activeId, clearPresentations, setCfg]
  );

  const associateFile = useCallback(
    (source) => {
      const list = FILE_LISTS[source?.kind];
      if (!list) return;
      const now = Date.now();
      changeMembership((analysis) => {
        const files = listOf(analysis[list]);
        return files.includes(source.name)
          ? analysis
          : withAddedFile({ ...analysis, [list]: [...files, source.name] }, source.name, now);
      });
    },
    [changeMembership]
  );

  const disassociateFile = useCallback(
    (name) => {
      const now = Date.now();
      changeMembership((analysis) => withoutFile(analysis, name, now));
    },
    [changeMembership]
  );

  const activeKey = activeAvailable ? JSON.stringify(requestAnalysis(activeAnalysis)) : null;
  useEffect(() => {
    if (!ready || !activeKey) return;
    let cancelled = false;
    const analysis = JSON.parse(activeKey);
    setFailedFormKey(null);
    taxRequest("analysisForm", { analysis, locale })
      .then((form) => {
        if (!cancelled) setActiveForm({ id: analysis.id, form });
      })
      .catch((error) => {
        if (cancelled) return;
        setFailedFormKey(activeKey);
        report(error);
      });
    return () => {
      cancelled = true;
    };
  }, [activeKey, formAttempt, locale, ready, report]);

  const form =
    activeAvailable && activeForm?.id === activeId && failedFormKey !== activeKey
      ? activeForm.form
      : null;
  const years = useMemo(
    () => listOf(form?.years).filter((year) => Number.isInteger(year)),
    [form?.years]
  );
  const selectedYear =
    yearChoice.id === activeId && years.includes(yearChoice.year)
      ? yearChoice.year
      : defaultYear(activeAnalysis, years);
  const selectYear = useCallback((year) => setYearChoice({ id: activeId, year }), [activeId]);

  const mode = computeMode(config, false);

  return {
    plugin,
    retry,
    ready,
    initialized,
    flat,
    analyses,
    activeId,
    activeAnalysis,
    activeAvailable,
    isAvailable: isTerritoryAnalysis,
    form,
    years,
    selectedYear,
    selectYear,
    sources,
    uploadResults,
    recordEditor,
    classificationKnown,
    formFailed: activeAvailable && failedFormKey === activeKey,
    presentation: activeId ? presentations[activeId] || null : null,
    exportResult:
      exportResult?.analysisId === activeId && exportResult.year === selectedYear
        ? exportResult
        : null,
    discoveryPending,
    canCompute: computable && Boolean(mode && hasStatements(mode.active)),
    canBatch: computable && Boolean(mode?.eligibleIds.length),
    busy,
    failure,
    compute,
    clearActivePresentation,
    runExport,
    runAction,
    upload,
    deleteSource,
    createAnalysis,
    deleteAnalysis,
    renameAnalysis,
    selectAnalysis,
    updateField,
    associateFile,
    disassociateFile,
  };
}
