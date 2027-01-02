import { useState, useEffect, useRef, useCallback } from "react";
import { useConfigSync } from "./useConfigSync.jsx";
import { containsNonFiniteNumber } from "../utils/finiteMath";
import { persistedKeyRules } from "../utils/persistedKeyRegistry";
import {
  clone,
  deepMerge,
  isPlainObject,
  jsonEqual,
  safeConfigVersion,
  shouldTakeIncomingDeliveryMeta,
  stripConfigMeta,
} from "../utils/persistedMerge";

const VERSION_KEY = "meridian:versions";
const identity = (value) => value;
const acceptAll = () => true;

export const PRESERVE_PERSISTED_TYPE_MISMATCHES = Object.freeze({
  preserveTypeMismatches: true,
});

function removeStoredValue(key) {
  try {
    localStorage.removeItem(key);
  } catch {}
}

function persistLocalValue(
  key,
  value,
  { toPersistedValue, maxSerializedCharacters, discardStoredOnFailure, deliveryMeta = null }
) {
  let serialized;
  try {
    const persistedValue = toPersistedValue(value);
    const valueWithMeta = deliveryMeta
      ? isPlainObject(persistedValue)
        ? { ...persistedValue, _meta: clone(deliveryMeta) }
        : { value: persistedValue, _meta: clone(deliveryMeta) }
      : persistedValue;
    if (containsNonFiniteNumber(valueWithMeta)) {
      throw new TypeError("persisted value contains a non-finite number");
    }
    serialized = JSON.stringify(valueWithMeta);
    if (typeof serialized !== "string") throw new TypeError("persisted value is not serializable");
  } catch (error) {
    if (discardStoredOnFailure) removeStoredValue(key);
    console.warn(`usePersistedState: failed to serialize ${key}`, error);
    return "storage";
  }

  if (Number.isFinite(maxSerializedCharacters) && serialized.length > maxSerializedCharacters) {
    if (discardStoredOnFailure) removeStoredValue(key);
    return "size";
  }

  try {
    localStorage.setItem(key, serialized);
    return null;
  } catch (error) {
    if (discardStoredOnFailure) removeStoredValue(key);
    console.warn(`usePersistedState: failed to persist ${key}`, error);
    return "storage";
  }
}

function readStoredValue(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function readVersionMap() {
  try {
    const parsed = JSON.parse(localStorage.getItem(VERSION_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function rememberVersionFromMeta(key, value) {
  const meta = value && typeof value === "object" && !Array.isArray(value) ? value._meta : null;
  if (!meta || typeof meta.version !== "number") return;
  try {
    const versions = readVersionMap();
    versions[key] = Math.max(Number(versions[key] || 0), meta.version);
    localStorage.setItem(VERSION_KEY, JSON.stringify(versions));
  } catch {}
}

function deliveryMetaFromValue(value) {
  if (!isPlainObject(value) || !isPlainObject(value._meta)) return null;
  return {
    deviceId: String(value._meta.deviceId || "legacy"),
    writtenAt: value._meta.writtenAt || null,
    version: safeConfigVersion(value._meta.version),
  };
}

function prepareLocalValue(key, prev, next) {
  const rules = persistedKeyRules(key);
  return rules ? rules.prepareLocal(prev, next) : next;
}

function tracksDeliveryMeta(key) {
  return persistedKeyRules(key)?.tracksDeliveryMeta === true;
}

function mergeRemoteValue(key, current, incoming, currentDeliveryMeta, incomingDeliveryMeta) {
  const rules = persistedKeyRules(key);
  return rules
    ? rules.mergeRemote(current, incoming, currentDeliveryMeta, incomingDeliveryMeta)
    : incoming;
}

export default function usePersistedState(key, defaults, options = {}) {
  const { notifyChange, pendingConflictKeys, withStorageOwnership } = useConfigSync();
  const deliveryMetaRef = useRef(null);
  const initialPersistenceIssueRef = useRef(null);
  const {
    toPersistedValue = identity,
    validatePersistedValue = acceptAll,
    projectValue = identity,
    migrateParsedValue = identity,
    persistMigration = true,
    maxSerializedCharacters = null,
    discardStoredOnFailure = false,
    preserveTypeMismatches = false,
    mergeDefaultsOnHydrate = true,
    validateParsedValue = null,
    prepareRemoteValue = null,
    reconcileLocalValue = null,
  } = options;
  const initialCanonicalizationPendingRef = useRef(false);
  const initialStoredValueRef = useRef(null);
  const initialDiscardRef = useRef(false);
  const subscribedRef = useRef(false);
  const observedLocalValueRef = useRef(null);
  const lastAuthoredValueRef = useRef(null);

  const readInitialValue = () => {
    const keyRules = persistedKeyRules(key);
    let saved = null;
    try {
      saved = localStorage.getItem(key);
      observedLocalValueRef.current = saved;
      if (saved) {
        if (Number.isFinite(maxSerializedCharacters) && saved.length > maxSerializedCharacters) {
          initialDiscardRef.current = discardStoredOnFailure;
          initialPersistenceIssueRef.current = "size";
          return projectValue(clone(defaults));
        }
        const raw = JSON.parse(saved);
        initialStoredValueRef.current = raw;
        deliveryMetaRef.current = deliveryMetaFromValue(raw);
        const parsed = stripConfigMeta(raw);
        keyRules?.assertDataset?.(parsed);
        if (validatePersistedValue(parsed) !== true) {
          throw new TypeError("persisted value failed validation");
        }
        if (validateParsedValue && validateParsedValue(parsed) !== true) {
          throw new TypeError("persisted value failed schema validation");
        }
        const migrated = migrateParsedValue(parsed);
        if (validatePersistedValue(migrated) !== true) {
          throw new TypeError("migrated persisted value failed validation");
        }
        if (validateParsedValue && validateParsedValue(migrated) !== true) {
          throw new TypeError("migrated persisted value failed schema validation");
        }
        initialCanonicalizationPendingRef.current =
          persistMigration && !jsonEqual(parsed, migrated);
        const hydrated = mergeDefaultsOnHydrate
          ? keyRules?.hydrate
            ? keyRules.hydrate(defaults, raw)
            : deepMerge(defaults, migrated, preserveTypeMismatches)
          : clone(migrated);
        return projectValue(prepareRemoteValue ? prepareRemoteValue(parsed, hydrated) : hydrated);
      }
    } catch {
      initialDiscardRef.current = discardStoredOnFailure && !preserveTypeMismatches;
      initialPersistenceIssueRef.current = preserveTypeMismatches
        ? "malformed"
        : saved == null
          ? "storage"
          : validateParsedValue || prepareRemoteValue
            ? "corrupt"
            : discardStoredOnFailure
              ? "invalid"
              : "hydrate";
    }
    return projectValue(JSON.parse(JSON.stringify(defaults)));
  };
  const [entry, setEntry] = useState(() => ({ value: readInitialValue(), isLocalEdit: false }));
  const { value: state, isLocalEdit } = entry;
  const writeBlockedRef = useRef(
    preserveTypeMismatches && initialPersistenceIssueRef.current != null
  );
  const [persistenceIssue, setPersistenceIssue] = useState(initialPersistenceIssueRef.current);
  const [replacementVersion, setReplacementVersion] = useState(0);
  const persistenceIssueRef = useRef(initialPersistenceIssueRef.current);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    persistenceIssueRef.current = persistenceIssue;
  }, [persistenceIssue]);

  const setState = useCallback(
    (updater) => {
      setEntry((prevEntry) => {
        const prev = prevEntry.value;
        if (writeBlockedRef.current) return prevEntry;
        if (persistenceIssueRef.current === "corrupt") return prevEntry;
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (Object.is(next, prev)) return prevEntry;
        try {
          const prepared = prepareLocalValue(key, prev, projectValue(next));
          stateRef.current = prepared;
          return Object.is(prepared, prev) ? prevEntry : { value: prepared, isLocalEdit: true };
        } catch {
          setPersistenceIssue(validateParsedValue ? "corrupt" : "invalid");
          return prevEntry;
        }
      });
    },
    [key, projectValue, setPersistenceIssue, validateParsedValue]
  );

  const lastObservedStateRef = useRef(state);
  const commitLocalValue = useCallback(
    (value) =>
      withStorageOwnership(key, (queuedValue) => {
        let committed = value;
        if (reconcileLocalValue) {
          let stored;
          try {
            stored = localStorage.getItem(key);
          } catch {
            persistenceIssueRef.current = "storage";
            setPersistenceIssue("storage");
            return false;
          }
          try {
            const queued = queuedValue == null ? null : JSON.stringify(queuedValue);
            committed = projectValue(
              reconcileLocalValue(
                value,
                stored == null || stored === observedLocalValueRef.current
                  ? null
                  : stripConfigMeta(JSON.parse(stored)),
                queued == null || queued === lastAuthoredValueRef.current
                  ? null
                  : stripConfigMeta(queuedValue)
              )
            );
            if (validatePersistedValue(committed) !== true) {
              throw new TypeError("reconciled local value failed validation");
            }
          } catch (error) {
            const issue = error?.persistenceIssue === "conflict" ? "conflict" : "corrupt";
            persistenceIssueRef.current = issue;
            setPersistenceIssue(issue);
            return false;
          }
        }
        const deliveryMeta = notifyChange(key, committed);
        if (reconcileLocalValue) lastAuthoredValueRef.current = JSON.stringify(committed);
        deliveryMetaRef.current = tracksDeliveryMeta(key) ? deliveryMeta : null;
        const issue = persistLocalValue(key, committed, {
          toPersistedValue,
          maxSerializedCharacters,
          discardStoredOnFailure,
          deliveryMeta: tracksDeliveryMeta(key) ? deliveryMeta : null,
        });
        setPersistenceIssue((current) => (current === issue ? current : issue));
        if (issue == null) {
          writeBlockedRef.current = false;
          if (reconcileLocalValue) observedLocalValueRef.current = JSON.stringify(committed);
        }
        if (!jsonEqual(committed, value) && stateRef.current === value) {
          stateRef.current = committed;
          setEntry((current) =>
            current.value === value ? { value: committed, isLocalEdit: false } : current
          );
        }
        return issue == null;
      }),
    [
      key,
      reconcileLocalValue,
      projectValue,
      validatePersistedValue,
      notifyChange,
      withStorageOwnership,
      toPersistedValue,
      maxSerializedCharacters,
      discardStoredOnFailure,
    ]
  );
  useEffect(() => {
    if (Object.is(lastObservedStateRef.current, state)) return;
    lastObservedStateRef.current = state;
    if (isLocalEdit) void commitLocalValue(state);
  }, [commitLocalValue, state, isLocalEdit]);

  useEffect(() => {
    const applyRemoteValue = (newValue, replace, forceReplace = false, resetDraft = true) => {
      initialCanonicalizationPendingRef.current = false;
      if (
        newValue != null &&
        Number.isFinite(maxSerializedCharacters) &&
        newValue.length > maxSerializedCharacters
      ) {
        if (discardStoredOnFailure) removeStoredValue(key);
        setPersistenceIssue("size");
        return;
      }
      try {
        const mergeStatus = { typeMismatch: false };
        let canonicalized = false;
        let incomingDeliveryMeta = null;
        const parsed =
          newValue == null
            ? clone(defaults)
            : (() => {
                const raw = JSON.parse(newValue);
                rememberVersionFromMeta(key, raw);
                incomingDeliveryMeta = deliveryMetaFromValue(raw);
                const stripped = stripConfigMeta(raw);
                persistedKeyRules(key)?.assertDataset?.(stripped);
                if (validatePersistedValue(stripped) !== true) {
                  throw new TypeError("persisted value failed validation");
                }
                if (validateParsedValue && validateParsedValue(stripped) !== true) {
                  throw new TypeError("persisted value failed schema validation");
                }
                const migrated = migrateParsedValue(stripped);
                if (validatePersistedValue(migrated) !== true) {
                  throw new TypeError("migrated persisted value failed validation");
                }
                if (validateParsedValue && validateParsedValue(migrated) !== true) {
                  throw new TypeError("migrated persisted value failed schema validation");
                }
                canonicalized = persistMigration && !jsonEqual(stripped, migrated);
                const hydrated = mergeDefaultsOnHydrate
                  ? persistedKeyRules(key)?.hydrate
                    ? persistedKeyRules(key).hydrate(defaults, raw)
                    : deepMerge(defaults, migrated, preserveTypeMismatches, mergeStatus)
                  : clone(migrated);
                return prepareRemoteValue ? prepareRemoteValue(stripped, hydrated) : hydrated;
              })();
        const datasetRules = persistedKeyRules(key);
        if (datasetRules?.assertDataset) {
          datasetRules.assertDataset(
            parsed,
            datasetRules.datasetIdentity(stateRef.current) ? stateRef.current : null
          );
        }
        if (
          !replace &&
          datasetRules?.remoteConflict &&
          datasetRules.remoteConflict(stateRef.current, parsed)
        ) {
          persistenceIssueRef.current = "conflict";
          setPersistenceIssue("conflict");
          return;
        }
        const nextState = (() => {
          const current = stateRef.current;
          const currentDeliveryMeta = deliveryMetaRef.current;
          const incomingWinsDelivery =
            !tracksDeliveryMeta(key) ||
            shouldTakeIncomingDeliveryMeta(currentDeliveryMeta, incomingDeliveryMeta);
          const merged = replace
            ? forceReplace || incomingWinsDelivery
              ? parsed
              : current
            : mergeRemoteValue(key, current, parsed, currentDeliveryMeta, incomingDeliveryMeta);
          const projected = projectValue(merged);
          if (
            validatePersistedValue(projected) !== true ||
            (validateParsedValue && validateParsedValue(projected) !== true)
          ) {
            setPersistenceIssue(validateParsedValue ? "corrupt" : "invalid");
            return current;
          }
          const selectedDeliveryMeta = forceReplace
            ? incomingDeliveryMeta
            : incomingWinsDelivery
              ? incomingDeliveryMeta
              : currentDeliveryMeta;
          let effectiveDeliveryMeta = selectedDeliveryMeta;
          if (canonicalized) {
            effectiveDeliveryMeta = notifyChange(key, projected) || selectedDeliveryMeta;
          }
          const stateChanged = !jsonEqual(current, projected);
          const deliveryChanged = !jsonEqual(currentDeliveryMeta, effectiveDeliveryMeta);
          const rejectedIncomingDelivery =
            tracksDeliveryMeta(key) && !forceReplace && !incomingWinsDelivery;
          const specializedKey = persistedKeyRules(key) !== null;
          const shouldRepersist =
            newValue != null &&
            !mergeStatus.typeMismatch &&
            (canonicalized ||
              (specializedKey &&
                (!jsonEqual(projected, parsed) ||
                  rejectedIncomingDelivery ||
                  (tracksDeliveryMeta(key) && deliveryChanged))));

          deliveryMetaRef.current = tracksDeliveryMeta(key) ? effectiveDeliveryMeta : null;
          writeBlockedRef.current = false;
          persistenceIssueRef.current = null;
          if (replace && resetDraft && (forceReplace || incomingWinsDelivery))
            setReplacementVersion((value) => value + 1);

          if (newValue == null) {
            removeStoredValue(key);
            observedLocalValueRef.current = null;
            setPersistenceIssue(null);
          } else if (shouldRepersist) {
            const issue = persistLocalValue(key, projected, {
              toPersistedValue,
              maxSerializedCharacters,
              discardStoredOnFailure,
              deliveryMeta: tracksDeliveryMeta(key) ? effectiveDeliveryMeta : null,
            });
            setPersistenceIssue((currentIssue) => (currentIssue === issue ? currentIssue : issue));
            if (issue == null && reconcileLocalValue)
              observedLocalValueRef.current = JSON.stringify(toPersistedValue(projected));
          } else {
            observedLocalValueRef.current = newValue;
            setPersistenceIssue((currentIssue) => (currentIssue == null ? currentIssue : null));
          }
          return stateChanged ? projected : current;
        })();
        stateRef.current = nextState;
        setEntry((current) =>
          Object.is(current.value, nextState) ? current : { value: nextState, isLocalEdit: false }
        );
        window.dispatchEvent(
          new window.CustomEvent("meridian:persisted-remote-change", { detail: { key } })
        );
      } catch {
        if (preserveTypeMismatches) {
          writeBlockedRef.current = true;
          setPersistenceIssue("malformed");
          return;
        }
        if (discardStoredOnFailure) removeStoredValue(key);
        const issue =
          validateParsedValue || prepareRemoteValue
            ? "corrupt"
            : discardStoredOnFailure
              ? "invalid"
              : "hydrate";
        persistenceIssueRef.current = issue;
        setPersistenceIssue(issue);
      }
    };
    const handleStorage = (event) => {
      if (event.key !== key) return;
      void withStorageOwnership(key, () =>
        applyRemoteValue(event.newValue, event.newValue == null, event.newValue == null)
      );
    };
    const handleReplacement = (event) => {
      if (event.detail?.key !== key) return;
      void withStorageOwnership(key, () =>
        applyRemoteValue(
          event.detail.newValue,
          true,
          event.detail.force === true,
          event.detail.resetDraft !== false
        )
      );
    };
    window.addEventListener("storage", handleStorage);
    window.addEventListener("meridian:persisted-replace", handleReplacement);
    if (!subscribedRef.current) {
      subscribedRef.current = true;
      if (readStoredValue(key) !== observedLocalValueRef.current) {
        initialDiscardRef.current = false;
        initialCanonicalizationPendingRef.current = false;
        void withStorageOwnership(key, () => {
          const storedValue = readStoredValue(key);
          if (storedValue === undefined) setPersistenceIssue((current) => current ?? "storage");
          else applyRemoteValue(storedValue, true, true);
        });
      }
    }
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("meridian:persisted-replace", handleReplacement);
    };
  }, [
    key,
    defaults,
    discardStoredOnFailure,
    maxSerializedCharacters,
    preserveTypeMismatches,
    mergeDefaultsOnHydrate,
    migrateParsedValue,
    persistMigration,
    notifyChange,
    projectValue,
    toPersistedValue,
    validateParsedValue,
    validatePersistedValue,
    prepareRemoteValue,
    withStorageOwnership,
    reconcileLocalValue,
  ]);

  useEffect(() => {
    void withStorageOwnership(key, () => {
      if (initialDiscardRef.current) {
        initialDiscardRef.current = false;
        removeStoredValue(key);
      }
      if (initialStoredValueRef.current) {
        rememberVersionFromMeta(key, initialStoredValueRef.current);
        initialStoredValueRef.current = null;
      }
    });
  }, [key, withStorageOwnership]);

  useEffect(() => {
    if (!initialCanonicalizationPendingRef.current || pendingConflictKeys.includes(key)) return;
    initialCanonicalizationPendingRef.current = false;
    void commitLocalValue(state);
  }, [commitLocalValue, key, pendingConflictKeys, state]);

  const retryPersistence = useCallback(
    () =>
      withStorageOwnership(key, () => {
        if (reconcileLocalValue) return commitLocalValue(stateRef.current);
        const current = stateRef.current;
        const issue = persistLocalValue(key, current, {
          toPersistedValue,
          maxSerializedCharacters,
          discardStoredOnFailure,
          deliveryMeta: tracksDeliveryMeta(key) ? deliveryMetaRef.current : null,
        });
        if (issue == null) writeBlockedRef.current = false;
        setPersistenceIssue(issue);
        if (issue == null) notifyChange(key, current);
        return issue == null;
      }),
    [
      discardStoredOnFailure,
      key,
      maxSerializedCharacters,
      notifyChange,
      toPersistedValue,
      withStorageOwnership,
      reconcileLocalValue,
      commitLocalValue,
    ]
  );

  return [state, setState, { persistenceIssue, retryPersistence, replacementVersion }];
}
