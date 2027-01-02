import { createContext, useContext, useState, useEffect, useRef, useCallback } from "react";
import { API } from "../constants";
import { isoTimestampMicroseconds } from "../utils/isoTimestamp";
import {
  CURRENT_BUDGET_KEY,
  persistedKeyRules,
  PREVIEW_BUDGET_KEY,
} from "../utils/persistedKeyRegistry";

const budgetRules = () => persistedKeyRules(PREVIEW_BUDGET_KEY);
const validateBudgetConfig = (value) => budgetRules().validate(value);
const budgetDatasetIdentity = (value) => budgetRules().datasetIdentity(value);
const sameBudgetDataset = (left, right) => budgetRules().sameDataset(left, right);
const assertBudgetDatasetKey = (key, value, previous = null) =>
  persistedKeyRules(key).assertDataset(value, previous);

const PERSISTED_KEYS = new Set([
  "meridian:retirement",
  "meridian:realestate",
  "meridian:backtest",
  "meridian:optimize",
  "meridian:explore",
  "meridian:stockselection",
  "meridian:networth",
  "meridian:budget",
  PREVIEW_BUDGET_KEY,
  "meridian:visibleTabs",
  "meridian:dataSource",
  "meridian:denomination",
  "meridian:tax",
]);
const ConfigSyncContext = createContext({
  namespaceId: null,
  budgetPreview: { status: "missing", key: PREVIEW_BUDGET_KEY },
  budgetRetirement: { status: "checking", recoveryAvailable: false, code: null },
  syncReady: true,
  namespaceBlocked: false,
  syncStatus: "idle",
  syncError: null,
  notifyChange: () => {},
  awaitLocalPersistence: async () => false,
  refreshBudgetPreview: async () => false,
  withStorageOwnership: (_key, operation) => operation(),
  hasRemoteChanges: false,
  dismissRemoteChanges: () => {},
  pendingConflictKeys: [],
  pendingOutboxCorrupt: false,
  keepPendingChanges: () => {},
  useSavedConfigs: () => {},
  configIssues: {},
  repairConfig: async () => {},
  reloadSavedConfigs: async () => {
    throw new Error("config sync provider is unavailable");
  },
  corruptConfigKeys: [],
  restoreLocalConfig: async () => false,
  resetCorruptConfig: async () => false,
  retryHydration: () => {},
  dataDirectoryRestartRequired: false,
  prepareDataDirectoryChange: () => false,
  cancelDataDirectoryChange: () => {},
  requireDataDirectoryRestart: () => {},
});

const DEVICE_ID_KEY = "meridian:deviceId";
const VERSION_KEY = "meridian:versions";
const LAST_SYNC_KEY = "meridian:lastSyncAt";
const PENDING_SYNC_KEY = "meridian:pendingSync";
const DATA_NAMESPACE_KEY = "meridian:dataNamespace";
const NAMESPACE_SWITCH_KEY = "meridian:dataNamespaceSwitch";
const NAMESPACE_ARCHIVE_PREFIX = "meridian:dataNamespaceArchive:";
const NAMESPACE_SWITCH_LOCK = "meridian:dataNamespaceSwitchLock";
const DATA_NAMESPACE_RE = /^dir:v1:[a-f0-9]{64}$/;
const DATA_DIRECTORY_RESTART_KEY = "meridian:dataDirectoryRestartPending";
const MAX_VERSION = 2 ** 31 - 1;
const SAVE_DEBOUNCE_MS = 1000;
const SAVE_RETRY_MS = 3000;
const SAVED_STATUS_MS = 2500;
const PENDING_SYNC_SCHEMA_VERSION = 3;
const CORRUPT_OUTBOX_CONFLICT_KEY = "__corrupt_local_save_queue__";
const PREVIEW_REJECTED_CACHE_PREFIX = "meridian:budgetPreviewRejected:";
const RETIRED_BUDGET_RECOVERY_PREFIX = "meridian:retiredBudgetRecovery:";

const NAMESPACE_SCOPED_KEYS = [...PERSISTED_KEYS, VERSION_KEY, LAST_SYNC_KEY, PENDING_SYNC_KEY];

export function useConfigSync() {
  return useContext(ConfigSyncContext);
}

function readJsonMap(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonMap(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function validDataNamespaceId(value) {
  return typeof value === "string" && DATA_NAMESPACE_RE.test(value);
}

function readDataNamespaceId() {
  try {
    const value = localStorage.getItem(DATA_NAMESPACE_KEY);
    return validDataNamespaceId(value) ? value : null;
  } catch {
    return null;
  }
}

function namespaceArchiveKey(namespaceId, key) {
  return `${NAMESPACE_ARCHIVE_PREFIX}${namespaceId}:${key.slice("meridian:".length)}`;
}

function moveStorageValue(fromKey, toKey) {
  const value = localStorage.getItem(fromKey);
  if (value == null) return;
  localStorage.setItem(toKey, value);
  localStorage.removeItem(fromKey);
}

function switchLocalDataNamespaceUnderLock(fromNamespaceId, toNamespaceId) {
  const storedJournal = localStorage.getItem(NAMESPACE_SWITCH_KEY);
  let journal;
  if (storedJournal != null) {
    try {
      journal = JSON.parse(storedJournal);
    } catch {
      throw new TypeError("invalid data namespace switch journal");
    }
    if (
      !journal ||
      journal.schemaVersion !== 1 ||
      (journal.from !== null && !validDataNamespaceId(journal.from)) ||
      !validDataNamespaceId(journal.to) ||
      !["archive", "restore"].includes(journal.phase) ||
      journal.from !== fromNamespaceId ||
      journal.to !== toNamespaceId
    ) {
      throw new TypeError("data namespace switch journal does not match the active transition");
    }
  } else {
    const activeNamespaceId = localStorage.getItem(DATA_NAMESPACE_KEY);
    if (activeNamespaceId === toNamespaceId) return;
    if (activeNamespaceId !== fromNamespaceId) {
      throw new TypeError("active data namespace does not match the requested transition");
    }
    journal = { schemaVersion: 1, from: fromNamespaceId, to: toNamespaceId, phase: "archive" };
    localStorage.setItem(NAMESPACE_SWITCH_KEY, JSON.stringify(journal));
  }

  if (journal.phase === "archive") {
    for (const key of NAMESPACE_SCOPED_KEYS) {
      moveStorageValue(key, namespaceArchiveKey(fromNamespaceId, key));
    }
    journal = { ...journal, phase: "restore" };
    localStorage.setItem(NAMESPACE_SWITCH_KEY, JSON.stringify(journal));
  }

  for (const key of NAMESPACE_SCOPED_KEYS) {
    moveStorageValue(namespaceArchiveKey(toNamespaceId, key), key);
  }
  localStorage.setItem(DATA_NAMESPACE_KEY, toNamespaceId);
  localStorage.removeItem(NAMESPACE_SWITCH_KEY);
}

function withNamespaceStorageLock(operation) {
  const lockManager = globalThis.navigator?.locks;
  if (!lockManager || typeof lockManager.request !== "function") {
    return operation();
  }
  return lockManager.request(NAMESPACE_SWITCH_LOCK, { mode: "exclusive" }, operation);
}

function readPendingSync() {
  let raw;
  try {
    raw = localStorage.getItem(PENDING_SYNC_KEY);
  } catch {
    return {
      configs: {},
      versions: {},
      trustedKeys: new Set(),
      namespaceId: null,
      corrupt: false,
      serialized: undefined,
    };
  }
  if (raw == null) {
    return {
      configs: {},
      versions: {},
      trustedKeys: new Set(),
      namespaceId: null,
      corrupt: false,
      serialized: null,
    };
  }
  try {
    const parsed = JSON.parse(raw);
    const isMap = (value) => value && typeof value === "object" && !Array.isArray(value);
    const isCurrent = parsed?.schemaVersion === PENDING_SYNC_SCHEMA_VERSION;
    const isV2 = parsed?.schemaVersion === 2;
    const isLegacy = parsed?.schemaVersion === undefined;
    const allowedFields = isCurrent
      ? new Set(["schemaVersion", "namespaceId", "configs", "versions", "trustedKeys"])
      : isV2
        ? new Set(["schemaVersion", "configs", "versions", "trustedKeys"])
        : new Set(["configs", "versions"]);
    if (
      !isMap(parsed) ||
      (!isCurrent && !isV2 && !isLegacy) ||
      Object.keys(parsed).some((field) => !allowedFields.has(field)) ||
      (isCurrent && parsed.namespaceId !== null && !validDataNamespaceId(parsed.namespaceId)) ||
      !isMap(parsed.configs) ||
      !isMap(parsed.versions) ||
      Object.keys(parsed.configs).some((key) => !PERSISTED_KEYS.has(key)) ||
      Object.keys(parsed.configs).some(
        (key) => !Object.prototype.hasOwnProperty.call(parsed.versions, key)
      ) ||
      Object.entries(parsed.versions).some(
        ([key, version]) =>
          !Object.prototype.hasOwnProperty.call(parsed.configs, key) ||
          !Number.isInteger(version) ||
          version < 0 ||
          version > MAX_VERSION
      ) ||
      ((isCurrent || isV2) && !Array.isArray(parsed.trustedKeys)) ||
      ((isCurrent || isV2) &&
        parsed.trustedKeys.some(
          (key) =>
            typeof key !== "string" || !Object.prototype.hasOwnProperty.call(parsed.configs, key)
        )) ||
      ((isCurrent || isV2) && new Set(parsed.trustedKeys).size !== parsed.trustedKeys.length)
    ) {
      throw new TypeError("invalid local save queue");
    }
    return {
      configs: parsed.configs,
      versions: parsed.versions,
      trustedKeys: new Set(isCurrent || isV2 ? parsed.trustedKeys : []),
      namespaceId: isCurrent ? parsed.namespaceId : null,
      corrupt: false,
      serialized: raw,
    };
  } catch {
    return {
      configs: {},
      versions: {},
      trustedKeys: new Set(),
      namespaceId: null,
      corrupt: true,
      serialized: raw,
    };
  }
}

function writePendingSyncEnvelope(configs, versions, trustedKeys, namespaceId) {
  try {
    if (Object.keys(configs).length === 0) {
      localStorage.removeItem(PENDING_SYNC_KEY);
    } else {
      localStorage.setItem(
        PENDING_SYNC_KEY,
        JSON.stringify({
          schemaVersion: PENDING_SYNC_SCHEMA_VERSION,
          namespaceId: validDataNamespaceId(namespaceId) ? namespaceId : null,
          configs,
          versions,
          trustedKeys: [...trustedKeys].filter((key) =>
            Object.prototype.hasOwnProperty.call(configs, key)
          ),
        })
      );
    }
    return true;
  } catch {
    return false;
  }
}

function retireCurrentBudget(namespaceId, inMemoryCurrent = null) {
  const archiveKey = `${RETIRED_BUDGET_RECOVERY_PREFIX}${namespaceId}`;
  const archiveRaw = localStorage.getItem(archiveKey);
  const cacheRaw = localStorage.getItem(CURRENT_BUDGET_KEY);
  const versionsRaw = localStorage.getItem(VERSION_KEY);
  const pending = readPendingSync();
  if (pending.serialized === undefined) throw new Error("local save queue is unreadable");
  if (pending.namespaceId !== null && pending.namespaceId !== namespaceId)
    throw new Error("local save queue belongs to another data namespace");
  let versions = null;
  if (versionsRaw != null) {
    try {
      versions = JSON.parse(versionsRaw);
      if (!versions || typeof versions !== "object" || Array.isArray(versions)) versions = null;
    } catch {
      versions = null;
    }
  }
  const queuedCurrent = Object.hasOwn(pending.configs, CURRENT_BUDGET_KEY);
  const versionedCurrent = versions != null && Object.hasOwn(versions, CURRENT_BUDGET_KEY);
  const hasCurrent = cacheRaw !== null || queuedCurrent || versionedCurrent || inMemoryCurrent;
  if (!hasCurrent && !pending.corrupt)
    return { pending, recoveryAvailable: archiveRaw !== null, corrupt: false };
  if (typeof globalThis.navigator?.locks?.request !== "function")
    throw new Error("exclusive browser storage lock is unavailable for Budget recovery");

  const archive =
    archiveRaw === null ? { schemaVersion: 1, namespaceId, entries: [] } : JSON.parse(archiveRaw);
  if (
    archive?.schemaVersion !== 1 ||
    archive.namespaceId !== namespaceId ||
    !Array.isArray(archive.entries)
  )
    throw new Error("retired Budget recovery archive is invalid");
  const entry = {
    cacheRaw,
    pendingSyncRaw: pending.serialized,
    versionsRaw,
    sourceNamespaceId: pending.namespaceId,
    inMemoryCurrent,
  };
  if (!archive.entries.some((saved) => jsonSemanticEqual(saved, entry))) {
    archive.entries.push(entry);
    const serialized = JSON.stringify(archive);
    localStorage.setItem(archiveKey, serialized);
    if (localStorage.getItem(archiveKey) !== serialized)
      throw new Error("retired Budget recovery archive was not durably stored");
  } else if (localStorage.getItem(archiveKey) !== archiveRaw) {
    throw new Error("retired Budget recovery archive changed during recovery");
  }
  if (pending.corrupt) return { pending, recoveryAvailable: true, corrupt: true };
  if (queuedCurrent) {
    const configs = { ...pending.configs };
    const queuedVersions = { ...pending.versions };
    const trusted = new Set(pending.trustedKeys);
    delete configs[CURRENT_BUDGET_KEY];
    delete queuedVersions[CURRENT_BUDGET_KEY];
    trusted.delete(CURRENT_BUDGET_KEY);
    if (!writePendingSyncEnvelope(configs, queuedVersions, trusted, pending.namespaceId))
      throw new Error("retired Budget queue could not be detached");
    const readback = readPendingSync();
    if (
      readback.corrupt ||
      readback.serialized === undefined ||
      !jsonSemanticEqual(readback.configs, configs) ||
      !jsonSemanticEqual(readback.versions, queuedVersions) ||
      !jsonSemanticEqual([...readback.trustedKeys], [...trusted])
    )
      throw new Error("retired Budget queue removal could not be verified");
  }
  if (cacheRaw !== null) {
    if (localStorage.getItem(CURRENT_BUDGET_KEY) !== cacheRaw)
      throw new Error("retired Budget cache changed during recovery");
    localStorage.removeItem(CURRENT_BUDGET_KEY);
    if (localStorage.getItem(CURRENT_BUDGET_KEY) !== null)
      throw new Error("retired Budget cache removal could not be verified");
  }
  if (versionedCurrent) {
    delete versions[CURRENT_BUDGET_KEY];
    const serialized = JSON.stringify(versions);
    localStorage.setItem(VERSION_KEY, serialized);
    if (localStorage.getItem(VERSION_KEY) !== serialized)
      throw new Error("retired Budget version removal could not be verified");
  }
  return { pending: readPendingSync(), recoveryAvailable: true, corrupt: false };
}

function hasDataDirectoryRestartMarker() {
  try {
    return localStorage.getItem(DATA_DIRECTORY_RESTART_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDataDirectoryRestartMarker() {
  try {
    localStorage.setItem(DATA_DIRECTORY_RESTART_KEY, "1");
    return localStorage.getItem(DATA_DIRECTORY_RESTART_KEY) === "1";
  } catch {
    return false;
  }
}

function removeDataDirectoryRestartMarker() {
  try {
    localStorage.removeItem(DATA_DIRECTORY_RESTART_KEY);
  } catch {}
}

function rememberLastSync() {
  try {
    localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
  } catch {}
}

function timestampValue(value) {
  return isoTimestampMicroseconds(value);
}

function fallbackDeviceId() {
  return `${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;
}

function getOrCreateDeviceId() {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : fallbackDeviceId();
    localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return fallbackDeviceId();
  }
}

function configMeta(value) {
  return value && typeof value === "object" && !Array.isArray(value) && value._meta
    ? value._meta
    : null;
}

function stripConfigMeta(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("_meta" in value)) {
    return value;
  }
  if (Object.keys(value).every((key) => key === "_meta" || key === "value")) {
    return value.value;
  }
  const rest = { ...value };
  delete rest._meta;
  return rest;
}

function jsonSemanticEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => jsonSemanticEqual(value, right[index]));
  }
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object" ||
    Array.isArray(left) ||
    Array.isArray(right)
  ) {
    return false;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) && jsonSemanticEqual(left[key], right[key])
  );
}

function netWorthComparisonValue(value) {
  const stripped = stripConfigMeta(value);
  if (!stripped || typeof stripped !== "object" || Array.isArray(stripped)) return stripped;
  const comparable = JSON.parse(JSON.stringify(stripped));
  if (!Array.isArray(comparable.snapshots)) return comparable;
  comparable.snapshots = comparable.snapshots.map((snapshot) => {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return snapshot;
    for (const field of ["totals", "persons", "fxWarnings", "financialAvailability"]) {
      delete snapshot[field];
    }
    if (!Array.isArray(snapshot.accounts)) return snapshot;
    snapshot.accounts = snapshot.accounts.map((account) => {
      if (!account || typeof account !== "object" || Array.isArray(account)) return account;
      const assetClasses = Array.isArray(account.assetClasses) ? account.assetClasses : [];
      const hasSpecifiedHolding = assetClasses.some((assetClass) =>
        (Array.isArray(assetClass?.holdings) ? assetClass.holdings : []).some(
          (holding) =>
            String(holding?.ticker || "").trim() !== "" ||
            Number(holding?.qty || 0) !== 0 ||
            Number(holding?.costBasis || 0) !== 0 ||
            Number(holding?.currentValue || 0) !== 0
        )
      );
      const cash = account.cash === "" || account.cash == null ? null : Number(account.cash);
      const hasCashSource =
        account.cashKnown === true || (Number.isFinite(cash) && Number(cash) !== 0);
      const hasManualBalances =
        account.mode === "manual" &&
        account.manualBalances &&
        typeof account.manualBalances === "object" &&
        !Array.isArray(account.manualBalances);
      if (
        hasManualBalances ||
        (account.mode !== "manual" && (hasSpecifiedHolding || hasCashSource))
      ) {
        for (const field of Object.keys(account)) {
          if (/^[A-Z]{3}$/.test(field)) delete account[field];
        }
      }
      return account;
    });
    return snapshot;
  });
  return comparable;
}

export function configsSemanticallyEqual(key, left, right) {
  const normalize = key === "meridian:networth" ? netWorthComparisonValue : stripConfigMeta;
  return jsonSemanticEqual(normalize(left), normalize(right));
}

function dispatchLocalStorageUpdate(key, value) {
  const newValue = JSON.stringify(value);
  localStorage.setItem(key, newValue);
  try {
    window.dispatchEvent(new window.StorageEvent("storage", { key, newValue }));
  } catch {
    const event = new window.Event("storage");
    Object.defineProperty(event, "key", { value: key });
    Object.defineProperty(event, "newValue", { value: newValue });
    window.dispatchEvent(event);
  }
}

function dispatchLocalStorageReplacement(key, value, { force = false, resetDraft = true } = {}) {
  const newValue = value == null ? null : JSON.stringify(value);
  if (newValue == null) localStorage.removeItem(key);
  else localStorage.setItem(key, newValue);
  window.dispatchEvent(
    new window.CustomEvent("meridian:persisted-replace", {
      detail: { key, newValue, force, resetDraft },
    })
  );
}

function updateStoredVersionFromMeta(key, meta) {
  if (!meta || typeof meta.version !== "number") return;
  const versions = readJsonMap(VERSION_KEY);
  versions[key] = Math.max(Number(versions[key] || 0), meta.version);
  writeJsonMap(VERSION_KEY, versions);
}

function incrementVersion(key) {
  const versions = readJsonMap(VERSION_KEY);
  const current = Number(versions[key] || 0);
  const next = current >= MAX_VERSION ? 0 : current + 1;
  versions[key] = next;
  writeJsonMap(VERSION_KEY, versions);
  return next;
}

export function ConfigSyncProvider({ children }) {
  const dataNamespaceRef = useRef(readDataNamespaceId());
  const [namespaceId, setNamespaceId] = useState(null);
  const [budgetPreview, setBudgetPreview] = useState({
    status: "loading",
    key: PREVIEW_BUDGET_KEY,
  });
  const budgetPreviewRef = useRef(budgetPreview);
  const [budgetRetirement, setBudgetRetirement] = useState({
    status: "checking",
    recoveryAvailable: false,
    code: null,
  });
  const budgetRetirementRef = useRef(budgetRetirement);
  const retirementConfirmedRef = useRef(false);
  const previewIdentityRef = useRef(null);
  const previewIdentityNamespaceRef = useRef(null);
  const previewReloadGenerationRef = useRef(0);
  const initialPendingRef = useRef(null);
  if (initialPendingRef.current === null) initialPendingRef.current = readPendingSync();
  const pendingOutboxCorruptRef = useRef(initialPendingRef.current.corrupt);
  const [syncReady, setSyncReady] = useState(false);
  const [namespaceBlocked, setNamespaceBlocked] = useState(false);
  const [syncStatus, setSyncStatus] = useState(
    initialPendingRef.current.corrupt
      ? "error"
      : Object.keys(initialPendingRef.current.configs).length > 0
        ? "pending"
        : "idle"
  );
  const [syncError, setSyncError] = useState(
    initialPendingRef.current.corrupt
      ? "local save queue is corrupt; choose which copy to keep"
      : null
  );
  const [configIssues, setConfigIssues] = useState({});
  const [hydrationAttempt, setHydrationAttempt] = useState(0);
  const [hasRemoteChanges, setHasRemoteChanges] = useState(false);
  const [pendingConflictKeys, setPendingConflictKeys] = useState([]);
  const [corruptConfigKeys, setCorruptConfigKeys] = useState([]);
  const [dataDirectoryRestartRequired, setDataDirectoryRestartRequired] = useState(false);
  const pendingRef = useRef(initialPendingRef.current.configs);
  const pendingVersionsRef = useRef(initialPendingRef.current.versions);
  const pendingTrustedKeysRef = useRef(initialPendingRef.current.trustedKeys);
  const pendingConflictKeysRef = useRef([]);
  const pendingConflictRemoteRef = useRef({});
  const corruptConfigKeysRef = useRef(new Set());
  const timerRef = useRef(null);
  const savedTimerRef = useRef(null);
  const flushInFlightRef = useRef(false);
  const hydrationReadyKeysRef = useRef(new Set());
  const configIssueKeysRef = useRef(new Set());
  const flushRef = useRef(null);
  const deviceIdRef = useRef(getOrCreateDeviceId());
  const repairGenerationRef = useRef(new Map());
  const storageLeaseRef = useRef(false);
  const namespaceRevokedRef = useRef(false);
  const hydratedNamespaceRef = useRef(false);
  const pendingStorageRef = useRef(new Set());
  const observedOutboxRef = useRef(initialPendingRef.current.serialized);
  const undurableChangesRef = useRef(new Map());

  const writePendingSync = useCallback((configs, versions, trustedKeys, namespaceId) => {
    if (
      budgetRetirementRef.current.status === "recovery-blocked" &&
      budgetRetirementRef.current.code !== "budget_recovery_outbox_corrupt"
    )
      return false;
    if (!writePendingSyncEnvelope(configs, versions, trustedKeys, namespaceId)) return false;
    observedOutboxRef.current = readPendingSync().serialized;
    undurableChangesRef.current.clear();
    return true;
  }, []);

  const blockDataNamespace = useCallback((message) => {
    setNamespaceId(null);
    namespaceRevokedRef.current = true;
    hydrationReadyKeysRef.current.clear();
    setSyncReady(false);
    setNamespaceBlocked(true);
    setSyncError(message);
    setSyncStatus("error");
  }, []);

  const publishBudgetRetirement = useCallback((next) => {
    if (jsonSemanticEqual(budgetRetirementRef.current, next)) return;
    budgetRetirementRef.current = next;
    setBudgetRetirement(next);
  }, []);

  const acceptBudgetRetirementMetadata = useCallback(
    (payload) => {
      retirementConfirmedRef.current =
        Array.isArray(payload?.retiredKeys) &&
        payload.retiredKeys.includes(CURRENT_BUDGET_KEY) &&
        !Object.hasOwn(payload.configs || {}, CURRENT_BUDGET_KEY);
      if (!retirementConfirmedRef.current) {
        hydrationReadyKeysRef.current.delete(PREVIEW_BUDGET_KEY);
        publishBudgetRetirement({
          status: "backend-update-required",
          recoveryAvailable: budgetRetirementRef.current.recoveryAvailable,
          code: "budget_backend_update_required",
        });
      }
      return retirementConfirmedRef.current;
    },
    [publishBudgetRetirement]
  );

  const reconcileRetiredBudget = useCallback(() => {
    hydrationReadyKeysRef.current.delete(CURRENT_BUDGET_KEY);
    if (!validDataNamespaceId(dataNamespaceRef.current)) return false;
    try {
      const memory = undurableChangesRef.current.get(CURRENT_BUDGET_KEY) || null;
      const recovered = retireCurrentBudget(dataNamespaceRef.current, memory);
      if (!recovered.corrupt) {
        const hadQueuedCurrent = Object.hasOwn(pendingRef.current, CURRENT_BUDGET_KEY);
        delete pendingRef.current[CURRENT_BUDGET_KEY];
        delete pendingVersionsRef.current[CURRENT_BUDGET_KEY];
        pendingTrustedKeysRef.current.delete(CURRENT_BUDGET_KEY);
        undurableChangesRef.current.delete(CURRENT_BUDGET_KEY);
        observedOutboxRef.current = recovered.pending.serialized;
        if (hadQueuedCurrent && Object.keys(pendingRef.current).length === 0)
          setSyncStatus((current) => (current === "pending" ? "idle" : current));
      }
      publishBudgetRetirement({
        status: recovered.corrupt
          ? "recovery-blocked"
          : retirementConfirmedRef.current
            ? "ready"
            : "backend-update-required",
        recoveryAvailable: recovered.recoveryAvailable,
        code: recovered.corrupt
          ? "budget_recovery_outbox_corrupt"
          : !retirementConfirmedRef.current
            ? "budget_backend_update_required"
            : recovered.recoveryAvailable
              ? "budget_current_recovered"
              : null,
      });
      return !recovered.corrupt && retirementConfirmedRef.current;
    } catch {
      hydrationReadyKeysRef.current.delete(PREVIEW_BUDGET_KEY);
      publishBudgetRetirement({
        status: "recovery-blocked",
        recoveryAvailable: true,
        code: "budget_recovery_storage_failed",
      });
      return false;
    }
  }, [publishBudgetRetirement]);

  const acceptBudgetPreview = useCallback((payload, { recoverLocalCache = false } = {}) => {
    if (previewIdentityNamespaceRef.current !== dataNamespaceRef.current) {
      previewIdentityRef.current = null;
      previewIdentityNamespaceRef.current = dataNamespaceRef.current;
    }
    const descriptor = payload?.budgetPreview || { status: "missing", key: PREVIEW_BUDGET_KEY };
    const remote = payload?.configs?.[PREVIEW_BUDGET_KEY];
    let next = descriptor;
    if (
      !retirementConfirmedRef.current ||
      budgetRetirementRef.current.status !== "ready" ||
      descriptor.key !== PREVIEW_BUDGET_KEY ||
      !["ready", "missing", "corrupt"].includes(descriptor.status) ||
      (descriptor.status === "ready" &&
        (!budgetDatasetIdentity(remote) ||
          descriptor.datasetId !== remote._budgetDataset.id ||
          validateBudgetConfig(remote).length > 0)) ||
      (descriptor.status !== "ready" && remote != null)
    ) {
      next = { status: "unavailable", key: PREVIEW_BUDGET_KEY };
    }
    if (next.status === "ready") {
      if (
        previewIdentityRef.current != null &&
        !sameBudgetDataset(previewIdentityRef.current, remote)
      )
        next = { ...next, status: "identity-mismatch" };
      else previewIdentityRef.current = remote;
      const queued = pendingRef.current[PREVIEW_BUDGET_KEY];
      let cached = null;
      let rejectedBytes = null;
      try {
        const raw = localStorage.getItem(PREVIEW_BUDGET_KEY);
        if (raw != null) {
          try {
            cached = JSON.parse(raw);
          } catch {
            rejectedBytes = raw;
          }
          if (
            rejectedBytes == null &&
            (!budgetDatasetIdentity(cached) || validateBudgetConfig(cached).length > 0)
          )
            rejectedBytes = raw;
        }
      } catch {
        next = { ...next, status: "corrupt" };
      }
      if (
        next.status === "ready" &&
        ((queued != null && !sameBudgetDataset(queued, remote)) ||
          (budgetDatasetIdentity(cached) && !sameBudgetDataset(cached, remote)) ||
          (typeof cached?._budgetDataset?.id === "string" &&
            cached._budgetDataset.id !== remote._budgetDataset.id))
      ) {
        next = { ...next, status: "identity-mismatch" };
      }
      if (
        next.status === "ready" &&
        (pendingOutboxCorruptRef.current ||
          (queued != null && validateBudgetConfig(queued).length > 0))
      )
        next = { ...next, status: "corrupt" };
      if (next.status === "ready" && rejectedBytes != null) {
        if (!recoverLocalCache) next = { ...next, status: "corrupt" };
        else {
          const archiveKey = `${PREVIEW_REJECTED_CACHE_PREFIX}${dataNamespaceRef.current}:${remote._budgetDataset.id}:${globalThis.crypto?.randomUUID?.() || fallbackDeviceId()}`;
          try {
            localStorage.setItem(archiveKey, rejectedBytes);
            if (localStorage.getItem(archiveKey) !== rejectedBytes)
              next = { ...next, status: "corrupt" };
          } catch {
            next = { ...next, status: "corrupt" };
          }
        }
      }
    }
    if (next.status !== "ready") {
      hydrationReadyKeysRef.current.delete(PREVIEW_BUDGET_KEY);
    } else {
      previewIdentityRef.current = remote;
    }
    budgetPreviewRef.current = next;
    if (next.status !== "ready") setBudgetPreview(next);
    return next.status === "ready";
  }, []);

  const ownsStorage = useCallback(() => {
    let owns = !namespaceRevokedRef.current;
    try {
      owns &&=
        localStorage.getItem(DATA_NAMESPACE_KEY) === dataNamespaceRef.current &&
        localStorage.getItem(NAMESPACE_SWITCH_KEY) === null;
    } catch {}
    if (!owns) blockDataNamespace("the active data directory changed; reload before saving");
    return owns;
  }, [blockDataNamespace]);

  const withStorageOwnership = useCallback(
    (key, operation) => {
      if (key === CURRENT_BUDGET_KEY) return undefined;
      if (key != null && !PERSISTED_KEYS.has(key)) return operation();
      let operationStarted = false;
      const run = () => {
        if (!ownsStorage()) return undefined;
        if (key === PREVIEW_BUDGET_KEY && budgetPreviewRef.current.status !== "ready")
          return undefined;
        operationStarted = true;
        if (storageLeaseRef.current) return operation(pendingRef.current[key]);
        storageLeaseRef.current = true;
        try {
          if (hydratedNamespaceRef.current) {
            const shared = readPendingSync();
            if (
              shared.serialized !== undefined &&
              shared.serialized !== observedOutboxRef.current
            ) {
              if (shared.namespaceId !== null && shared.namespaceId !== dataNamespaceRef.current) {
                blockDataNamespace("local save queue belongs to a different data namespace");
                return undefined;
              }
              observedOutboxRef.current = shared.serialized;
              if (shared.corrupt) {
                pendingOutboxCorruptRef.current = true;
                pendingTrustedKeysRef.current.clear();
                pendingConflictKeysRef.current = [CORRUPT_OUTBOX_CONFLICT_KEY];
                setPendingConflictKeys(pendingConflictKeysRef.current);
                setSyncStatus("conflict");
                setSyncError("local save queue is corrupt; choose which copy to keep");
              } else {
                if (shared.namespaceId === null && Object.keys(shared.configs).length > 0) {
                  shared.trustedKeys.clear();
                  setHydrationAttempt((value) => value + 1);
                }
                for (const [pendingKey, entry] of undurableChangesRef.current) {
                  const sharedVersion = shared.versions[pendingKey];
                  if (
                    sharedVersion === undefined ||
                    sharedVersion === entry.priorVersion ||
                    sharedVersion === entry.version
                  ) {
                    shared.configs[pendingKey] = entry.value;
                    shared.versions[pendingKey] = entry.version;
                    if (entry.trusted) shared.trustedKeys.add(pendingKey);
                  }
                }
                pendingRef.current = shared.configs;
                pendingVersionsRef.current = shared.versions;
                pendingTrustedKeysRef.current = shared.trustedKeys;
                pendingOutboxCorruptRef.current = false;
              }
            }
          }
          if (hydratedNamespaceRef.current) reconcileRetiredBudget();
          if (key === PREVIEW_BUDGET_KEY && budgetRetirementRef.current.status !== "ready")
            return undefined;
          if (
            key === PREVIEW_BUDGET_KEY &&
            pendingRef.current[key] != null &&
            !sameBudgetDataset(pendingRef.current[key], previewIdentityRef.current)
          ) {
            hydrationReadyKeysRef.current.delete(key);
            pendingTrustedKeysRef.current.delete(key);
            const unavailable = { status: "identity-mismatch", key };
            budgetPreviewRef.current = unavailable;
            setBudgetPreview(unavailable);
            return undefined;
          }
          const result = operation(pendingRef.current[key]);
          if (hydratedNamespaceRef.current) reconcileRetiredBudget();
          return result;
        } finally {
          storageLeaseRef.current = false;
        }
      };
      if (storageLeaseRef.current) return run();
      const pending = withNamespaceStorageLock(run);
      const result = pending?.catch
        ? pending.catch((error) => {
            if (operationStarted) throw error;
            blockDataNamespace(
              "browser storage ownership could not be verified; reload before saving"
            );
          })
        : pending;
      if (result?.then) {
        pendingStorageRef.current.add(result);
        const settled = () => pendingStorageRef.current.delete(result);
        result.then(settled, settled);
      }
      return result;
    },
    [blockDataNamespace, ownsStorage, reconcileRetiredBudget]
  );

  useEffect(() => {
    const check = (event) => {
      if (!hydratedNamespaceRef.current) return;
      if (
        event.type !== "storage" ||
        event.key === DATA_NAMESPACE_KEY ||
        event.key === NAMESPACE_SWITCH_KEY ||
        event.key === null
      )
        ownsStorage();
    };
    window.addEventListener("storage", check);
    window.addEventListener("meridian:namespace-changed", check);
    return () => {
      window.removeEventListener("storage", check);
      window.removeEventListener("meridian:namespace-changed", check);
    };
  }, [ownsStorage]);

  const refreshBudgetPreview = useCallback(async () => {
    if (
      !hydratedNamespaceRef.current ||
      budgetPreviewRef.current.status !== "ready" ||
      !ownsStorage()
    )
      return false;
    const namespace = dataNamespaceRef.current;
    const generation = ++previewReloadGenerationRef.current;
    try {
      const response = await fetch(`${API}/api/config/user-configs`);
      const payload = await response.json();
      if (generation !== previewReloadGenerationRef.current) return false;
      if (!response.ok) {
        if (
          payload?.detail?.code === "data_namespace_changed" ||
          payload?.detail === "data_directory_restart_required"
        )
          blockDataNamespace("the active data directory changed; reload before loading saved data");
        return false;
      }
      if (
        !validDataNamespaceId(payload?.namespaceId) ||
        payload.namespaceId !== namespace ||
        namespace !== dataNamespaceRef.current
      ) {
        blockDataNamespace("the active data directory changed; reload before loading saved data");
        return false;
      }
      if (!payload.configs || typeof payload.configs !== "object" || Array.isArray(payload.configs))
        return false;
      return (
        (await withStorageOwnership(null, () => {
          if (generation !== previewReloadGenerationRef.current) return false;
          acceptBudgetRetirementMetadata(payload);
          reconcileRetiredBudget();
          const accepted = acceptBudgetPreview(payload);
          setBudgetPreview(budgetPreviewRef.current);
          return accepted;
        })) === true
      );
    } catch {
      return false;
    }
  }, [
    acceptBudgetPreview,
    acceptBudgetRetirementMetadata,
    blockDataNamespace,
    ownsStorage,
    reconcileRetiredBudget,
    withStorageOwnership,
  ]);

  useEffect(() => {
    const currentChanged = (event) => {
      const key = event.type === "storage" ? event.key : event.detail?.key;
      if (
        hydratedNamespaceRef.current &&
        [CURRENT_BUDGET_KEY, PENDING_SYNC_KEY, VERSION_KEY, null].includes(key)
      )
        void withStorageOwnership(null, () => {});
    };
    window.addEventListener("storage", currentChanged);
    window.addEventListener("meridian:persisted-replace", currentChanged);
    return () => {
      window.removeEventListener("storage", currentChanged);
      window.removeEventListener("meridian:persisted-replace", currentChanged);
    };
  }, [withStorageOwnership]);

  const scheduleFlush = useCallback((delay) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void flushRef.current?.();
    }, delay);
  }, []);

  const retryHydration = useCallback(() => {
    hydrationReadyKeysRef.current.clear();
    setSyncReady(false);
    setSyncError(null);
    setSyncStatus(Object.keys(pendingRef.current).length > 0 ? "pending" : "idle");
    setHydrationAttempt((current) => current + 1);
  }, []);

  const prepareDataDirectoryChange = useCallback(() => {
    if (!ownsStorage() || Object.keys(pendingRef.current).length || flushInFlightRef.current)
      return false;
    return writeDataDirectoryRestartMarker();
  }, [ownsStorage]);

  const cancelDataDirectoryChange = useCallback(() => {
    removeDataDirectoryRestartMarker();
  }, []);

  const requireDataDirectoryRestart = useCallback(() => {
    const recorded = writeDataDirectoryRestartMarker();
    hydrationReadyKeysRef.current.clear();
    if (timerRef.current) clearTimeout(timerRef.current);
    setDataDirectoryRestartRequired(true);
    setSyncReady(false);
    setSyncError("data directory restart required");
    setSyncStatus("error");
    return recorded;
  }, []);

  const flush = useCallback(async () => {
    await Promise.all([...pendingStorageRef.current]);
    if (!ownsStorage() || hasDataDirectoryRestartMarker()) return;
    await withStorageOwnership(null, () => {});
    if (!ownsStorage() || pendingOutboxCorruptRef.current) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (flushInFlightRef.current) return;
    const conflictKeys = new Set(pendingConflictKeysRef.current);
    const toSend = {};
    const versions = {};
    for (const key of pendingTrustedKeysRef.current) {
      if (key === CURRENT_BUDGET_KEY) continue;
      if (!Object.prototype.hasOwnProperty.call(pendingRef.current, key)) continue;
      if (!hydrationReadyKeysRef.current.has(key) || conflictKeys.has(key)) continue;
      if (
        key === PREVIEW_BUDGET_KEY &&
        (!retirementConfirmedRef.current ||
          budgetRetirementRef.current.status !== "ready" ||
          budgetPreviewRef.current.status !== "ready" ||
          !sameBudgetDataset(pendingRef.current[key], previewIdentityRef.current))
      )
        continue;
      toSend[key] = pendingRef.current[key];
      versions[key] = pendingVersionsRef.current[key];
    }
    if (Object.keys(toSend).length === 0) {
      if (pendingConflictKeysRef.current.length > 0) {
        setSyncStatus("conflict");
        setSyncError("queued local changes conflict with saved data");
      }
      return;
    }

    flushInFlightRef.current = true;
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    setSyncStatus("saving");
    try {
      const requestNamespace = dataNamespaceRef.current;
      const ordinary = { ...toSend };
      const preview = ordinary[PREVIEW_BUDGET_KEY];
      delete ordinary[PREVIEW_BUDGET_KEY];
      const deliveries = [];
      if (Object.keys(ordinary).length > 0)
        deliveries.push({
          path: "user-configs",
          body: {
            configs: ordinary,
            namespaceId: requestNamespace,
            deviceId: deviceIdRef.current,
            versions,
          },
        });
      if (preview != null)
        deliveries.push({
          path: "budget-preview",
          body: {
            namespaceId: requestNamespace,
            datasetId: preview._budgetDataset.id,
            config: preview,
            deviceId: deviceIdRef.current,
            version: versions[PREVIEW_BUDGET_KEY],
          },
        });
      const data = { namespaceId: requestNamespace, saved: [], configs: {}, errors: {} };
      for (const delivery of deliveries) {
        const res = await fetch(`${API}/api/config/${delivery.path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(delivery.body),
        });
        const response = await res.json().catch(() => ({}));
        if (res.status === 409 && response?.detail === "data_directory_restart_required") {
          requireDataDirectoryRestart();
          return;
        }
        if (!res.ok) {
          if (
            delivery.path === "budget-preview" &&
            response?.detail?.code !== "data_namespace_changed"
          ) {
            data.errors[PREVIEW_BUDGET_KEY] = response?.detail || { code: "config_write_failed" };
            continue;
          }
          const error = new Error(`HTTP ${res.status || "error"}`);
          error.configIssue = response?.detail;
          throw error;
        }
        if (response.namespaceId !== requestNamespace) {
          const error = new Error("backend acknowledged a different data namespace");
          error.configIssue = { code: "data_namespace_changed" };
          throw error;
        }
        const allowedKeys = new Set(
          delivery.path === "budget-preview" ? [PREVIEW_BUDGET_KEY] : Object.keys(ordinary)
        );
        if (
          !Array.isArray(response.saved) ||
          response.saved.some((key) => !allowedKeys.has(key)) ||
          Object.keys(response.configs || {}).some((key) => !allowedKeys.has(key)) ||
          Object.keys(response.errors || {}).some((key) => !allowedKeys.has(key))
        )
          throw new Error("backend acknowledged an unrelated config key");
        if (
          delivery.path === "budget-preview" &&
          (response.budgetPreview?.datasetId !== preview._budgetDataset.id ||
            !sameBudgetDataset(response.configs?.[PREVIEW_BUDGET_KEY], preview))
        ) {
          data.errors[PREVIEW_BUDGET_KEY] = { code: "budget_preview_identity_changed" };
          continue;
        }
        data.saved.push(...(Array.isArray(response.saved) ? response.saved : []));
        Object.assign(data.configs, response.configs || {});
        Object.assign(data.errors, response.errors || {});
      }
      if (data.namespaceId !== dataNamespaceRef.current) {
        const error = new Error("backend acknowledged a different data namespace");
        error.configIssue = { code: "data_namespace_changed" };
        throw error;
      }
      const saved = new Set(Array.isArray(data.saved) ? data.saved : []);
      const errors = data?.errors && typeof data.errors === "object" ? data.errors : {};
      const missing = Object.keys(toSend).filter((key) => !saved.has(key));
      if (missing.some((key) => !Object.prototype.hasOwnProperty.call(errors, key))) {
        throw new Error("backend did not classify all config keys");
      }
      const authoritative = data.configs && typeof data.configs === "object" ? data.configs : {};
      const missingCommitted = Object.keys(toSend).filter(
        (key) => saved.has(key) && !Object.prototype.hasOwnProperty.call(authoritative, key)
      );
      if (missingCommitted.length > 0) {
        throw new Error("backend did not return the committed config values");
      }
      await withStorageOwnership(null, () => {
        const remainingConfigs = { ...pendingRef.current };
        const remainingVersions = { ...pendingVersionsRef.current };
        for (const key of Object.keys(toSend)) {
          if (!saved.has(key)) continue;
          if (
            key === PREVIEW_BUDGET_KEY &&
            (budgetPreviewRef.current.status !== "ready" ||
              !sameBudgetDataset(authoritative[key], previewIdentityRef.current))
          )
            continue;
          if (
            remainingVersions[key] === versions[key] &&
            JSON.stringify(remainingConfigs[key]) === JSON.stringify(toSend[key])
          ) {
            updateStoredVersionFromMeta(key, configMeta(authoritative[key]));
            dispatchLocalStorageReplacement(key, authoritative[key], { resetDraft: false });
            delete remainingConfigs[key];
            delete remainingVersions[key];
            pendingTrustedKeysRef.current.delete(key);
          }
        }
        if (
          !writePendingSync(
            remainingConfigs,
            remainingVersions,
            pendingTrustedKeysRef.current,
            dataNamespaceRef.current
          )
        ) {
          throw new Error("could not update the local save queue");
        }
        pendingRef.current = remainingConfigs;
        pendingVersionsRef.current = remainingVersions;
        rememberLastSync();
        const corruptMissing = missing.filter((key) =>
          [
            "config_corrupt",
            "saved_config_invalid",
            "saved_config_unreadable",
            "budget_preview_missing",
            "budget_preview_corrupt",
            "budget_preview_target_invalid",
            "budget_preview_identity_changed",
          ].includes(errors[key]?.code)
        );
        for (const key of corruptMissing) {
          hydrationReadyKeysRef.current.delete(key);
          if (key !== PREVIEW_BUDGET_KEY) pendingTrustedKeysRef.current.delete(key);
          configIssueKeysRef.current.add(key);
          corruptConfigKeysRef.current.add(key);
          if (key === PREVIEW_BUDGET_KEY) {
            const unavailable = { status: "unavailable", key };
            budgetPreviewRef.current = unavailable;
            setBudgetPreview(unavailable);
          }
        }
        for (const key of saved) corruptConfigKeysRef.current.delete(key);
        setCorruptConfigKeys([...corruptConfigKeysRef.current]);
        setConfigIssues((current) => {
          const next = { ...current };
          for (const key of corruptMissing) next[key] = "corrupt";
          for (const key of saved) {
            delete next[key];
            configIssueKeysRef.current.delete(key);
          }
          return next;
        });
        if (missing.length > 0) {
          setSyncError(
            missing.map((key) => `${key}: ${errors[key]?.code || "config_save_failed"}`).join(", ")
          );
          setSyncStatus("error");
          scheduleFlush(SAVE_RETRY_MS);
        } else if (pendingConflictKeysRef.current.length > 0) {
          setSyncError("queued local changes conflict with saved data");
          setSyncStatus("conflict");
        } else if (configIssueKeysRef.current.size > 0) {
          const [issueKey] = configIssueKeysRef.current;
          setSyncError(`saved ${issueKey} data is corrupt; writes to that key are blocked`);
          setSyncStatus("error");
        } else if (Object.keys(remainingConfigs).length > 0) {
          setSyncError(null);
          setSyncStatus("pending");
          scheduleFlush(0);
        } else {
          setSyncError(null);
          setSyncStatus("saved");
          savedTimerRef.current = setTimeout(() => setSyncStatus("idle"), SAVED_STATUS_MS);
        }
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown save error";
      const issue = error?.configIssue;
      const corrupt = issue?.code === "config_corrupt" && PERSISTED_KEYS.has(issue.key);
      const staleNamespace = issue?.code === "data_namespace_changed";
      if (staleNamespace) {
        hydrationReadyKeysRef.current.clear();
        setSyncReady(false);
        setNamespaceBlocked(true);
        setSyncError("the active data directory changed; reload before saving");
      } else if (corrupt) {
        hydrationReadyKeysRef.current.delete(issue.key);
        pendingTrustedKeysRef.current.delete(issue.key);
        configIssueKeysRef.current.add(issue.key);
        setConfigIssues((current) => ({ ...current, [issue.key]: "corrupt" }));
        setSyncError(`saved ${issue.key} data is corrupt; writes to that key are blocked`);
      } else {
        setSyncError(detail);
      }
      setSyncStatus("error");
      const hasOtherEligiblePending = [...pendingTrustedKeysRef.current].some(
        (key) =>
          key !== issue?.key &&
          hydrationReadyKeysRef.current.has(key) &&
          Object.prototype.hasOwnProperty.call(pendingRef.current, key) &&
          !pendingConflictKeysRef.current.includes(key)
      );
      if (!corrupt && !staleNamespace) scheduleFlush(SAVE_RETRY_MS);
      else if (hasOtherEligiblePending) scheduleFlush(0);
    } finally {
      flushInFlightRef.current = false;
    }
  }, [
    ownsStorage,
    requireDataDirectoryRestart,
    scheduleFlush,
    withStorageOwnership,
    writePendingSync,
  ]);
  flushRef.current = flush;

  const notifyChange = useCallback(
    (key, value) => {
      if (!PERSISTED_KEYS.has(key) || key === CURRENT_BUDGET_KEY) return null;
      return withStorageOwnership(key, () => {
        if (key === PREVIEW_BUDGET_KEY)
          assertBudgetDatasetKey(key, value, previewIdentityRef.current);
        const priorVersion = pendingVersionsRef.current[key];
        const version = incrementVersion(key);
        const deliveryMeta = {
          deviceId: deviceIdRef.current,
          version,
          writtenAt: new Date().toISOString(),
        };
        pendingVersionsRef.current[key] = version;
        pendingRef.current[key] = value;
        if (pendingOutboxCorruptRef.current) {
          pendingTrustedKeysRef.current.delete(key);
          setSyncError("local save queue is corrupt; choose which copy to keep");
          setSyncStatus("conflict");
          return deliveryMeta;
        }
        if (hydrationReadyKeysRef.current.has(key) && !pendingConflictKeysRef.current.includes(key))
          pendingTrustedKeysRef.current.add(key);
        else pendingTrustedKeysRef.current.delete(key);
        if (
          !writePendingSync(
            pendingRef.current,
            pendingVersionsRef.current,
            pendingTrustedKeysRef.current,
            dataNamespaceRef.current
          )
        ) {
          undurableChangesRef.current.set(key, {
            value,
            version,
            priorVersion,
            trusted: pendingTrustedKeysRef.current.has(key),
          });
          setSyncError("could not persist the local save queue");
          setSyncStatus("error");
        } else {
          setSyncStatus((current) =>
            current === "error" || current === "conflict" ? current : "pending"
          );
        }
        scheduleFlush(SAVE_DEBOUNCE_MS);
        return deliveryMeta;
      });
    },
    [scheduleFlush, withStorageOwnership, writePendingSync]
  );

  const awaitLocalPersistence = useCallback(
    async (key) => {
      while (pendingStorageRef.current.size > 0) {
        await Promise.all([...pendingStorageRef.current]);
      }
      return (
        (await withStorageOwnership(key, () => {
          if (
            pendingOutboxCorruptRef.current ||
            undurableChangesRef.current.has(key) ||
            configIssueKeysRef.current.has(key) ||
            pendingConflictKeysRef.current.includes(key)
          )
            return false;
          const queued = pendingRef.current[key];
          try {
            const raw = localStorage.getItem(key);
            if (raw == null) return false;
            const local = JSON.parse(raw);
            if (key === PREVIEW_BUDGET_KEY && !sameBudgetDataset(local, previewIdentityRef.current))
              return false;
            return (
              queued == null ||
              (pendingTrustedKeysRef.current.has(key) &&
                configsSemanticallyEqual(key, local, queued))
            );
          } catch {
            return false;
          }
        })) === true
      );
    },
    [withStorageOwnership]
  );

  const reloadSavedConfigs = useCallback(
    async ({ signal, key } = {}) => {
      if (key === CURRENT_BUDGET_KEY) throw new Error("budget_current_retired");
      const previewGeneration =
        key === PREVIEW_BUDGET_KEY ? ++previewReloadGenerationRef.current : null;
      const res = await fetch(`${API}/api/config/user-configs`, { signal });
      const payload = await res.json().catch(() => ({}));
      if (
        signal?.aborted ||
        (previewGeneration != null && previewGeneration !== previewReloadGenerationRef.current)
      ) {
        throw new window.DOMException("Budget preview reload was superseded", "AbortError");
      }
      if (!res.ok) {
        const error = new Error(`HTTP ${res.status || "error"}`);
        error.configIssue = payload?.detail;
        if (payload?.detail?.code === "data_namespace_changed") {
          blockDataNamespace("the active data directory changed; reload before loading saved data");
        }
        throw error;
      }
      const configs = payload?.configs;
      const namespaceId = payload?.namespaceId;
      const activeNamespaceId = dataNamespaceRef.current;
      if (
        !ownsStorage() ||
        !validDataNamespaceId(activeNamespaceId) ||
        !validDataNamespaceId(namespaceId) ||
        namespaceId !== activeNamespaceId ||
        !configs ||
        typeof configs !== "object" ||
        Array.isArray(configs)
      ) {
        blockDataNamespace("the active data directory changed; reload before loading saved data");
        const error = new Error("backend returned configs for an unverified data namespace");
        error.configIssue = { code: "data_namespace_changed" };
        throw error;
      }
      if (key && (payload?.issues?.[key] || payload?.errors?.[key])) {
        if (key === PREVIEW_BUDGET_KEY)
          await withStorageOwnership(null, () => acceptBudgetPreview(payload));
        throw new Error("saved config requires explicit repair before it can be loaded");
      }
      if (key === PREVIEW_BUDGET_KEY) {
        const accepted = await withStorageOwnership(null, () => {
          if (signal?.aborted || previewGeneration !== previewReloadGenerationRef.current)
            return false;
          acceptBudgetRetirementMetadata(payload);
          reconcileRetiredBudget();
          if (!acceptBudgetPreview(payload, { recoverLocalCache: true })) return false;
          const remote = configs[key];
          const pending = pendingRef.current[key];
          try {
            dispatchLocalStorageReplacement(key, pending ?? remote, { resetDraft: false });
          } catch (error) {
            const unavailable = { status: "unavailable", key };
            budgetPreviewRef.current = unavailable;
            setBudgetPreview(unavailable);
            hydrationReadyKeysRef.current.delete(key);
            throw error;
          }
          updateStoredVersionFromMeta(key, configMeta(remote));
          hydrationReadyKeysRef.current.add(key);
          corruptConfigKeysRef.current.delete(key);
          configIssueKeysRef.current.delete(key);
          setCorruptConfigKeys([...corruptConfigKeysRef.current]);
          setConfigIssues((current) => {
            const next = { ...current };
            delete next[key];
            return next;
          });
          setBudgetPreview(budgetPreviewRef.current);
          return true;
        });
        if (!accepted)
          throw new Error("Budget preview is unavailable or belongs to another dataset");
        if (pendingTrustedKeysRef.current.has(key)) scheduleFlush(0);
      }
      const activeConfigs = { ...configs };
      delete activeConfigs[CURRENT_BUDGET_KEY];
      return activeConfigs;
    },
    [
      acceptBudgetPreview,
      acceptBudgetRetirementMetadata,
      blockDataNamespace,
      ownsStorage,
      reconcileRetiredBudget,
      scheduleFlush,
      withStorageOwnership,
    ]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let hydrationCompleted = false;
      let remoteResponseAccepted = false;
      const restartTransitionPending = hasDataDirectoryRestartMarker();
      let namespaceFailure = false;
      let corruptKeys = new Set();
      try {
        if (restartTransitionPending) {
          const dataDirResponse = await fetch(`${API}/api/config/data-dir`);
          if (!dataDirResponse.ok) throw new Error("data directory status unavailable");
          const dataDir = await dataDirResponse.json();
          if (cancelled) return;
          if (dataDir?.restartRequired) {
            setDataDirectoryRestartRequired(true);
            setSyncReady(false);
            setSyncError("data directory restart required");
            setSyncStatus("error");
            return;
          }
        }
        const res = await fetch(`${API}/api/config/user-configs`);
        const payload = await res.json().catch(() => ({}));
        if (res.status === 409 && payload?.detail === "data_directory_restart_required") {
          requireDataDirectoryRestart();
          return;
        }
        if (!res.ok) {
          const error = new Error(`HTTP ${res.status || "error"}`);
          error.configIssue = payload?.detail;
          throw error;
        }
        remoteResponseAccepted = true;
        const { configs, namespaceId } = payload;
        if (cancelled) return;
        if (
          !validDataNamespaceId(namespaceId) ||
          !configs ||
          typeof configs !== "object" ||
          Array.isArray(configs)
        ) {
          namespaceFailure = true;
          throw new Error("backend returned an invalid data namespace response");
        }
        await withNamespaceStorageLock(() => {
          if (cancelled || namespaceRevokedRef.current) return;
          storageLeaseRef.current = true;
          try {
            const previousNamespaceId = dataNamespaceRef.current;
            const bindingUnscopedLocalData =
              previousNamespaceId === null && !restartTransitionPending;
            const namespaceChanged =
              (previousNamespaceId !== null && previousNamespaceId !== namespaceId) ||
              (restartTransitionPending && previousNamespaceId === null);
            if (namespaceChanged) {
              try {
                if (typeof globalThis.navigator?.locks?.request !== "function") {
                  throw new TypeError("exclusive browser storage lock is unavailable");
                }
                if (validDataNamespaceId(previousNamespaceId)) {
                  try {
                    retireCurrentBudget(previousNamespaceId);
                  } catch (error) {
                    publishBudgetRetirement({
                      status: "recovery-blocked",
                      recoveryAvailable: true,
                      code: "budget_recovery_storage_failed",
                    });
                    throw error;
                  }
                }
                switchLocalDataNamespaceUnderLock(previousNamespaceId, namespaceId);
              } catch (error) {
                namespaceFailure = true;
                throw error;
              }
            } else {
              try {
                const storedNamespace = localStorage.getItem(DATA_NAMESPACE_KEY);
                if (storedNamespace !== previousNamespaceId && storedNamespace !== namespaceId) {
                  namespaceFailure = true;
                  throw new TypeError("browser data namespace changed during hydration");
                }
                localStorage.setItem(DATA_NAMESPACE_KEY, namespaceId);
              } catch (error) {
                if (namespaceFailure) throw error;
              }
            }
            dataNamespaceRef.current = namespaceId;
            if (restartTransitionPending) {
              removeDataDirectoryRestartMarker();
              setDataDirectoryRestartRequired(false);
            }

            const boundPending = readPendingSync();
            if (
              boundPending.namespaceId !== null &&
              boundPending.namespaceId !== dataNamespaceRef.current
            ) {
              namespaceFailure = true;
              throw new Error("local save queue belongs to a different data namespace");
            }
            pendingRef.current = boundPending.configs;
            observedOutboxRef.current = boundPending.serialized;
            pendingVersionsRef.current = boundPending.versions;
            pendingTrustedKeysRef.current = boundPending.trustedKeys;
            pendingOutboxCorruptRef.current = boundPending.corrupt;
            if (boundPending.namespaceId === null) pendingTrustedKeysRef.current.clear();
            acceptBudgetRetirementMetadata(payload);
            reconcileRetiredBudget();
            const previewReady = acceptBudgetPreview(payload);
            const availableKey = (key) =>
              key !== CURRENT_BUDGET_KEY && (key !== PREVIEW_BUDGET_KEY || previewReady);
            setNamespaceId(namespaceId);

            const issues =
              payload?.issues &&
              typeof payload.issues === "object" &&
              !Array.isArray(payload.issues)
                ? payload.issues
                : {};
            if (
              Object.entries(issues).some(
                ([key, issue]) =>
                  !PERSISTED_KEYS.has(key) || issue?.code !== "config_corrupt" || issue?.key !== key
              )
            ) {
              throw new Error("backend returned an invalid config issue response");
            }
            corruptKeys = new Set(
              Object.entries(issues)
                .filter(
                  ([key, issue]) =>
                    PERSISTED_KEYS.has(key) &&
                    key !== CURRENT_BUDGET_KEY &&
                    issue?.code === "config_corrupt" &&
                    issue?.key === key
                )
                .map(([key]) => key)
            );
            configIssueKeysRef.current = corruptKeys;
            corruptConfigKeysRef.current = new Set(corruptKeys);
            setCorruptConfigKeys([...corruptKeys]);
            setConfigIssues(Object.fromEntries([...corruptKeys].map((key) => [key, "corrupt"])));
            let pendingTrustChanged = false;
            for (const key of corruptKeys) {
              if (key === PREVIEW_BUDGET_KEY) continue;
              if (pendingTrustedKeysRef.current.delete(key)) pendingTrustChanged = true;
            }
            const keys = Object.keys(configs);

            if (pendingOutboxCorruptRef.current) {
              const localConfigs = {};
              for (const key of PERSISTED_KEYS) {
                if (!availableKey(key)) continue;
                if (corruptKeys.has(key)) continue;
                const raw = localStorage.getItem(key);
                if (raw == null) continue;
                try {
                  localConfigs[key] = stripConfigMeta(JSON.parse(raw));
                } catch {}
              }
              pendingRef.current = localConfigs;
              pendingVersionsRef.current = {};
              pendingTrustedKeysRef.current = new Set();
              const conflictKeys = new Set([
                ...Object.keys(configs).filter(
                  (key) => PERSISTED_KEYS.has(key) && !corruptKeys.has(key) && availableKey(key)
                ),
                ...Object.keys(localConfigs),
              ]);
              if (conflictKeys.size === 0) conflictKeys.add(CORRUPT_OUTBOX_CONFLICT_KEY);
              const conflicts = {};
              for (const key of conflictKeys) {
                if (key === CORRUPT_OUTBOX_CONFLICT_KEY) {
                  conflicts[key] = { exists: false, value: null };
                  continue;
                }
                const exists = Object.prototype.hasOwnProperty.call(configs, key);
                const value = exists ? configs[key] : null;
                conflicts[key] = { exists, value };
                if (exists) updateStoredVersionFromMeta(key, configMeta(value));
              }
              pendingConflictRemoteRef.current = conflicts;
              pendingConflictKeysRef.current = [...conflictKeys];
              setPendingConflictKeys(pendingConflictKeysRef.current);
              setSyncError("local save queue is corrupt; choose which copy to keep");
              setSyncStatus("conflict");
            } else {
              const lastSyncRaw = localStorage.getItem(LAST_SYNC_KEY);
              const isFirstMount = lastSyncRaw == null;
              let sawRemoteChanges = false;
              let pendingChanged = pendingTrustChanged;
              const conflicts = {};
              if (bindingUnscopedLocalData) {
                for (const key of PERSISTED_KEYS) {
                  if (!availableKey(key)) continue;
                  if (
                    corruptKeys.has(key) ||
                    Object.prototype.hasOwnProperty.call(pendingRef.current, key)
                  ) {
                    continue;
                  }
                  const raw = localStorage.getItem(key);
                  if (raw == null) continue;
                  try {
                    pendingRef.current[key] = stripConfigMeta(JSON.parse(raw));
                    pendingVersionsRef.current[key] = incrementVersion(key);
                    pendingChanged = true;
                  } catch {}
                }
              }
              for (const key of keys) {
                if (PERSISTED_KEYS.has(key) && availableKey(key)) {
                  const meta = configMeta(configs[key]);
                  updateStoredVersionFromMeta(key, meta);
                  if (Object.prototype.hasOwnProperty.call(pendingRef.current, key)) {
                    if (configsSemanticallyEqual(key, pendingRef.current[key], configs[key])) {
                      delete pendingRef.current[key];
                      delete pendingVersionsRef.current[key];
                      pendingTrustedKeysRef.current.delete(key);
                      pendingChanged = true;
                      dispatchLocalStorageUpdate(key, configs[key]);
                      continue;
                    }
                    if (!pendingTrustedKeysRef.current.has(key)) {
                      conflicts[key] = { exists: true, value: configs[key] };
                      if (key === PREVIEW_BUDGET_KEY)
                        dispatchLocalStorageUpdate(key, pendingRef.current[key]);
                      continue;
                    }
                    const pendingVersion = Number(pendingVersionsRef.current[key] || 0);
                    if (typeof meta?.version === "number" && meta.version >= pendingVersion) {
                      pendingVersionsRef.current[key] = incrementVersion(key);
                      pendingChanged = true;
                    }
                    if (key === PREVIEW_BUDGET_KEY)
                      dispatchLocalStorageUpdate(key, pendingRef.current[key]);
                    continue;
                  }
                  if (
                    !isFirstMount &&
                    meta?.deviceId &&
                    meta.deviceId !== deviceIdRef.current &&
                    timestampValue(meta.writtenAt) > timestampValue(lastSyncRaw)
                  ) {
                    sawRemoteChanges = true;
                  }
                  dispatchLocalStorageUpdate(key, configs[key]);
                }
              }
              for (const key of PERSISTED_KEYS) {
                if (key === PREVIEW_BUDGET_KEY || key === CURRENT_BUDGET_KEY) continue;
                if (
                  corruptKeys.has(key) ||
                  Object.prototype.hasOwnProperty.call(configs, key) ||
                  Object.prototype.hasOwnProperty.call(pendingRef.current, key)
                ) {
                  continue;
                }
                const raw = localStorage.getItem(key);
                if (raw == null) continue;
                try {
                  pendingRef.current[key] = stripConfigMeta(JSON.parse(raw));
                  pendingVersionsRef.current[key] = incrementVersion(key);
                  pendingChanged = true;
                } catch {}
              }
              for (const key of Object.keys(pendingRef.current)) {
                if (
                  PERSISTED_KEYS.has(key) &&
                  availableKey(key) &&
                  !corruptKeys.has(key) &&
                  !Object.prototype.hasOwnProperty.call(configs, key) &&
                  !pendingTrustedKeysRef.current.has(key)
                ) {
                  conflicts[key] = { exists: false, value: null };
                }
              }
              if (pendingChanged || Object.keys(pendingRef.current).length > 0) {
                if (
                  !writePendingSync(
                    pendingRef.current,
                    pendingVersionsRef.current,
                    pendingTrustedKeysRef.current,
                    dataNamespaceRef.current
                  )
                ) {
                  setSyncError("could not update the local save queue");
                  setSyncStatus("error");
                }
              }
              pendingConflictRemoteRef.current = conflicts;
              pendingConflictKeysRef.current = Object.keys(conflicts);
              setPendingConflictKeys(pendingConflictKeysRef.current);
              if (pendingConflictKeysRef.current.length > 0) {
                setSyncError("queued local changes conflict with saved data");
                setSyncStatus("conflict");
              }
              if (sawRemoteChanges && !cancelled) setHasRemoteChanges(true);
              rememberLastSync();
            }
            if (namespaceChanged) {
              for (const key of PERSISTED_KEYS) {
                if (!availableKey(key)) continue;
                if (Object.prototype.hasOwnProperty.call(pendingRef.current, key)) {
                  dispatchLocalStorageReplacement(key, pendingRef.current[key], { force: true });
                } else if (Object.prototype.hasOwnProperty.call(configs, key)) {
                  dispatchLocalStorageReplacement(key, configs[key], { force: true });
                } else {
                  dispatchLocalStorageReplacement(key, null, { force: true });
                }
              }
              if (
                !pendingOutboxCorruptRef.current &&
                pendingConflictKeysRef.current.length === 0 &&
                corruptKeys.size === 0
              ) {
                const hasPending = Object.keys(pendingRef.current).length > 0;
                setSyncError(null);
                setSyncStatus(hasPending ? "pending" : "idle");
              }
            }
            hydrationCompleted = true;
            hydratedNamespaceRef.current = true;
            setBudgetPreview(budgetPreviewRef.current);
            window.dispatchEvent(new window.Event("meridian:namespace-changed"));
            if (corruptKeys.size > 0 && pendingConflictKeysRef.current.length === 0) {
              const [issueKey] = corruptKeys;
              setSyncError(`saved ${issueKey} data is corrupt; writes to that key are blocked`);
              setSyncStatus("error");
            }
          } finally {
            storageLeaseRef.current = false;
          }
        });
      } catch (error) {
        if (remoteResponseAccepted || restartTransitionPending) namespaceFailure = true;
        if (restartTransitionPending) setDataDirectoryRestartRequired(true);
        if (namespaceFailure) {
          setNamespaceBlocked(true);
          setSyncError(
            error instanceof Error ? error.message : "data namespace could not be verified"
          );
          setSyncStatus("error");
        }
        const issue = error?.configIssue;
        if (issue?.code === "config_corrupt" && PERSISTED_KEYS.has(issue.key)) {
          corruptKeys = new Set([issue.key]);
          configIssueKeysRef.current = corruptKeys;
          hydrationReadyKeysRef.current.clear();
          pendingTrustedKeysRef.current.delete(issue.key);
          setConfigIssues((current) => ({ ...current, [issue.key]: "corrupt" }));
          setSyncError(`saved ${issue.key} data is corrupt; automatic writes are blocked`);
          setSyncStatus("error");
        }
        const hasUnverifiedPending = Object.keys(pendingRef.current).some(
          (key) => !pendingTrustedKeysRef.current.has(key)
        );
        if (!namespaceFailure) {
          setSyncError(
            hasUnverifiedPending
              ? "queued local changes could not be verified against saved data"
              : "saved configuration could not be loaded"
          );
          setSyncStatus("error");
        }
      }
      if (!cancelled) {
        if (hydrationCompleted) {
          hydrationReadyKeysRef.current = new Set(
            [...PERSISTED_KEYS].filter(
              (key) =>
                key !== CURRENT_BUDGET_KEY &&
                !corruptKeys.has(key) &&
                (key !== PREVIEW_BUDGET_KEY || budgetPreviewRef.current.status === "ready")
            )
          );
        }
        if (!namespaceFailure && !namespaceRevokedRef.current) setSyncReady(true);
        if (
          [...pendingTrustedKeysRef.current].some(
            (key) =>
              hydrationReadyKeysRef.current.has(key) &&
              Object.prototype.hasOwnProperty.call(pendingRef.current, key) &&
              !pendingConflictKeysRef.current.includes(key)
          ) &&
          hydrationCompleted
        ) {
          scheduleFlush(0);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    acceptBudgetPreview,
    acceptBudgetRetirementMetadata,
    hydrationAttempt,
    publishBudgetRetirement,
    requireDataDirectoryRestart,
    reconcileRetiredBudget,
    scheduleFlush,
    writePendingSync,
  ]);

  useEffect(() => {
    const handleBeforeUnload = () => void flush();
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      if (timerRef.current) clearTimeout(timerRef.current);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      void flush();
    };
  }, [flush]);

  const dismissRemoteChanges = useCallback(() => {
    return withStorageOwnership(null, () => {
      setHasRemoteChanges(false);
      rememberLastSync();
    });
  }, [withStorageOwnership]);

  const clearPendingConflicts = useCallback(() => {
    pendingConflictKeysRef.current = [];
    pendingConflictRemoteRef.current = {};
    setPendingConflictKeys([]);
    setSyncError(null);
  }, []);

  const withPendingConflictSelection = useCallback(
    (operation) => {
      const snapshot = () =>
        JSON.stringify([
          pendingOutboxCorruptRef.current,
          pendingOutboxCorruptRef.current ? observedOutboxRef.current : null,
          pendingConflictKeysRef.current.map((key) => [
            key,
            pendingVersionsRef.current[key],
            pendingRef.current[key],
          ]),
        ]);
      const expected = snapshot();
      return withStorageOwnership(null, () => {
        if (
          budgetRetirementRef.current.status === "recovery-blocked" &&
          budgetRetirementRef.current.code !== "budget_recovery_outbox_corrupt"
        ) {
          setSyncError("preserve retired Budget recovery before choosing saved or local data");
          setSyncStatus("error");
          return;
        }
        if (snapshot() !== expected) {
          setSyncError(
            "queued changes changed in another tab; review the refreshed copies before choosing"
          );
          setSyncStatus("conflict");
          setHydrationAttempt((value) => value + 1);
          return;
        }
        return operation();
      });
    },
    [withStorageOwnership]
  );

  const keepPendingChanges = useCallback(() => {
    return withPendingConflictSelection(() => {
      if (pendingOutboxCorruptRef.current) {
        pendingTrustedKeysRef.current.clear();
        for (const key of Object.keys(pendingRef.current)) {
          if (!PERSISTED_KEYS.has(key) || key === CURRENT_BUDGET_KEY) continue;
          pendingVersionsRef.current[key] = incrementVersion(key);
          pendingTrustedKeysRef.current.add(key);
        }
        if (
          !writePendingSync(
            pendingRef.current,
            pendingVersionsRef.current,
            pendingTrustedKeysRef.current,
            dataNamespaceRef.current
          )
        ) {
          setSyncError("could not replace the corrupt local save queue");
          setSyncStatus("error");
          return;
        }
        pendingOutboxCorruptRef.current = false;
        clearPendingConflicts();
        if (Object.keys(pendingRef.current).length > 0) {
          setSyncStatus("pending");
          scheduleFlush(0);
        } else {
          setSyncStatus("idle");
        }
        return;
      }
      for (const key of pendingConflictKeysRef.current) {
        if (key === CURRENT_BUDGET_KEY) continue;
        pendingTrustedKeysRef.current.add(key);
        const remoteMeta = configMeta(pendingConflictRemoteRef.current[key]?.value);
        const pendingVersion = Number(pendingVersionsRef.current[key] || 0);
        if (typeof remoteMeta?.version === "number" && remoteMeta.version >= pendingVersion) {
          pendingVersionsRef.current[key] = incrementVersion(key);
        }
      }
      if (
        !writePendingSync(
          pendingRef.current,
          pendingVersionsRef.current,
          pendingTrustedKeysRef.current,
          dataNamespaceRef.current
        )
      ) {
        setSyncError("could not update the local save queue");
        setSyncStatus("error");
        return;
      }
      clearPendingConflicts();
      setSyncStatus("pending");
      scheduleFlush(0);
    });
  }, [clearPendingConflicts, scheduleFlush, withPendingConflictSelection, writePendingSync]);

  const useSavedConfigs = useCallback(() => {
    return withPendingConflictSelection(() => {
      for (const key of pendingConflictKeysRef.current) {
        if (key === CORRUPT_OUTBOX_CONFLICT_KEY) continue;
        const remote = pendingConflictRemoteRef.current[key];
        delete pendingRef.current[key];
        delete pendingVersionsRef.current[key];
        pendingTrustedKeysRef.current.delete(key);
        dispatchLocalStorageReplacement(key, remote?.exists ? remote.value : null, { force: true });
        if (
          hydrationReadyKeysRef.current.has(key) &&
          Object.prototype.hasOwnProperty.call(pendingRef.current, key)
        )
          pendingTrustedKeysRef.current.add(key);
      }
      if (
        !writePendingSync(
          pendingRef.current,
          pendingVersionsRef.current,
          pendingTrustedKeysRef.current,
          dataNamespaceRef.current
        )
      ) {
        setSyncError("could not update the local save queue");
        setSyncStatus("error");
        return;
      }
      pendingOutboxCorruptRef.current = false;
      clearPendingConflicts();
      setSyncStatus(Object.keys(pendingRef.current).length > 0 ? "pending" : "idle");
      if (Object.keys(pendingRef.current).length > 0) scheduleFlush(0);
    });
  }, [clearPendingConflicts, scheduleFlush, withPendingConflictSelection, writePendingSync]);

  const repairConfig = useCallback(
    async (key, value) => {
      if (!PERSISTED_KEYS.has(key)) throw new Error("unsupported config key");
      if (key === CURRENT_BUDGET_KEY) throw new Error("budget_current_retired");
      if (key === PREVIEW_BUDGET_KEY)
        throw new Error("Budget preview requires retry, not destructive repair");
      const generation = (repairGenerationRef.current.get(key) || 0) + 1;
      repairGenerationRef.current.set(key, generation);
      const hadPendingAtStart = Object.prototype.hasOwnProperty.call(pendingRef.current, key);
      const pendingVersionAtStart = pendingVersionsRef.current[key];
      const pendingValueAtStart = hadPendingAtStart ? pendingRef.current[key] : undefined;
      const version = await withStorageOwnership(key, () => incrementVersion(key));
      if (version === undefined) throw new Error("data namespace ownership was revoked");
      const res = await fetch(`${API}/api/config/user-configs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          configs: { [key]: stripConfigMeta(value) },
          namespaceId: dataNamespaceRef.current,
          deviceId: deviceIdRef.current,
          versions: { [key]: version },
          repairKeys: [key],
        }),
      });
      const payload = await res.json().catch(() => ({}));
      const staleNamespace = payload?.detail?.code === "data_namespace_changed";
      if (staleNamespace || (res.ok && payload.namespaceId !== dataNamespaceRef.current)) {
        hydrationReadyKeysRef.current.clear();
        setSyncReady(false);
        setNamespaceBlocked(true);
        setSyncError("the active data directory changed; reload before saving");
        setSyncStatus("error");
        throw new Error("repair acknowledged a different data namespace");
      }
      if (!res.ok || !Object.prototype.hasOwnProperty.call(payload.configs || {}, key)) {
        throw new Error(`repair failed (HTTP ${res.status || "error"})`);
      }
      const authoritative = payload.configs[key];
      const accepted = await withStorageOwnership(key, () => {
        updateStoredVersionFromMeta(key, configMeta(authoritative));
        hydrationReadyKeysRef.current.add(key);
        configIssueKeysRef.current.delete(key);
        setConfigIssues((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
        setSyncError(null);
        const hasPendingNow = Object.prototype.hasOwnProperty.call(pendingRef.current, key);
        const pendingChangedSinceStart =
          hasPendingNow !== hadPendingAtStart ||
          (hasPendingNow &&
            (pendingVersionsRef.current[key] !== pendingVersionAtStart ||
              !configsSemanticallyEqual(key, pendingRef.current[key], pendingValueAtStart)));
        const superseded = repairGenerationRef.current.get(key) !== generation;

        if (!superseded && !pendingChangedSinceStart) {
          dispatchLocalStorageReplacement(key, authoritative);
          delete pendingRef.current[key];
          delete pendingVersionsRef.current[key];
          pendingTrustedKeysRef.current.delete(key);
          if (
            !writePendingSync(
              pendingRef.current,
              pendingVersionsRef.current,
              pendingTrustedKeysRef.current,
              dataNamespaceRef.current
            )
          ) {
            throw new Error("repair succeeded but the local save queue could not be updated");
          }
        } else if (!superseded && hasPendingNow) {
          pendingTrustedKeysRef.current.add(key);
          if (
            !writePendingSync(
              pendingRef.current,
              pendingVersionsRef.current,
              pendingTrustedKeysRef.current,
              dataNamespaceRef.current
            )
          ) {
            throw new Error("repair succeeded but the newer local edit could not be queued");
          }
        }

        const hasEligiblePending = [...pendingTrustedKeysRef.current].some(
          (pendingKey) =>
            hydrationReadyKeysRef.current.has(pendingKey) &&
            Object.prototype.hasOwnProperty.call(pendingRef.current, pendingKey) &&
            !pendingConflictKeysRef.current.includes(pendingKey)
        );
        if (hasEligiblePending) {
          setSyncStatus("pending");
          scheduleFlush(0);
        } else if (configIssueKeysRef.current.size > 0) {
          const [issueKey] = configIssueKeysRef.current;
          setSyncError(`saved ${issueKey} data is corrupt; writes to that key are blocked`);
          setSyncStatus("error");
        } else if (Object.keys(pendingRef.current).length > 0) {
          setSyncError("queued local changes could not be verified against saved data");
          setSyncStatus("error");
        } else if (!superseded) {
          setSyncStatus("saved");
        }
        return true;
      });
      if (!accepted) throw new Error("data namespace ownership was revoked");
      return authoritative;
    },
    [scheduleFlush, withStorageOwnership, writePendingSync]
  );

  const resetCorruptConfig = useCallback(async () => false, []);
  const restoreLocalConfig = useCallback(async () => false, []);

  return (
    <ConfigSyncContext.Provider
      value={{
        namespaceId: namespaceBlocked ? null : namespaceId,
        budgetPreview,
        budgetRetirement,
        syncReady,
        namespaceBlocked,
        syncStatus,
        syncError,
        notifyChange,
        awaitLocalPersistence,
        refreshBudgetPreview,
        withStorageOwnership,
        hasRemoteChanges,
        dismissRemoteChanges,
        pendingConflictKeys,
        pendingOutboxCorrupt: pendingOutboxCorruptRef.current,
        keepPendingChanges,
        useSavedConfigs,
        configIssues,
        repairConfig,
        reloadSavedConfigs,
        corruptConfigKeys,
        restoreLocalConfig,
        resetCorruptConfig,
        retryHydration,
        dataDirectoryRestartRequired,
        prepareDataDirectoryChange,
        cancelDataDirectoryChange,
        requireDataDirectoryRestart,
      }}
    >
      {children}
    </ConfigSyncContext.Provider>
  );
}
