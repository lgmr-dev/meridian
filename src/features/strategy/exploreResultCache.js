import { containsNonFiniteNumber } from "../../utils/finiteMath";
import {
  STRATEGY_RESULT_STORAGE_KEYS,
  validatePersistedExploreResult,
} from "./strategyResultPersistence";

export const EXPLORE_CACHE_DATABASE = "meridian:explore-results";
export const EXPLORE_CACHE_EVENT = "meridian:explore-cache-change";
const KEY = STRATEGY_RESULT_STORAGE_KEYS.explore;
const STORE = "results";
const writeLock = (revision) => `${EXPLORE_CACHE_DATABASE}:write:${revision}`;

function cacheError(issue) {
  const error = new Error("Explore result cache unavailable");
  error.persistenceIssue = issue;
  return error;
}

function openCache() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(cacheError("storage"));
    const request = globalThis.indexedDB.open(EXPLORE_CACHE_DATABASE, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(cacheError("storage"));
    request.onblocked = () => {
      blocked = true;
      reject(cacheError("storage"));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

async function transact(mode, operation) {
  const db = await openCache();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      let value;
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = () => reject(cacheError("storage"));
      transaction.onabort = () => reject(cacheError("storage"));
      operation(transaction.objectStore(STORE), (next) => {
        value = next;
      });
    });
  } finally {
    db.close();
  }
}

function validate(value) {
  if (containsNonFiniteNumber(value) || !validatePersistedExploreResult(value)) {
    throw cacheError("invalid");
  }
  return value;
}

export async function readExploreCache() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return null;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw cacheError("invalid");
    }
    if (parsed?._explore_cache !== 1) return validate(parsed);
    if (parsed.status === "pending" && typeof parsed.revision === "string") {
      const settled = () => {
        if (localStorage.getItem(KEY) !== raw) return readExploreCache();
        throw cacheError("incomplete");
      };
      return await (globalThis.navigator?.locks
        ? navigator.locks.request(writeLock(parsed.revision), { mode: "shared" }, settled)
        : settled());
    }
    if (parsed.status !== "ready" || typeof parsed.revision !== "string") {
      throw cacheError("storage");
    }
    const record = await transact("readonly", (store, done) => {
      const request = store.get(KEY);
      request.onsuccess = () => done(request.result);
    });
    if (localStorage.getItem(KEY) !== raw) return await readExploreCache();
    if (record?.revision !== parsed.revision) throw cacheError("storage");
    return validate(record.value);
  } catch (error) {
    if (["invalid", "incomplete"].includes(error?.persistenceIssue)) throw error;
    throw cacheError("unreadable");
  }
}

export async function writeExploreCache(value) {
  validate(value);
  const revision = crypto.randomUUID();
  const pending = JSON.stringify({ _explore_cache: 1, revision, status: "pending" });
  const marker = value === null ? "null" : pending;
  let start;
  const ready = new Promise((resolve) => {
    start = resolve;
  });
  const commit = async () => {
    if (!(await ready)) return false;
    if (value === null && !globalThis.indexedDB) return true;
    const committed = await transact("readwrite", (store, done) => {
      const request = store.get(KEY);
      request.onsuccess = () => {
        let current;
        try {
          current = localStorage.getItem(KEY);
        } catch {
          store.transaction.abort();
          return;
        }
        if (current !== marker) return done(false);
        if (value === null) store.delete(KEY);
        else store.put({ revision, value }, KEY);
        done(true);
      };
    });
    if (committed && localStorage.getItem(KEY) === marker) {
      if (value !== null) {
        localStorage.setItem(KEY, JSON.stringify({ _explore_cache: 1, revision, status: "ready" }));
      }
      window.dispatchEvent(new window.Event(EXPLORE_CACHE_EVENT));
      return true;
    }
    return false;
  };
  const saving = globalThis.navigator?.locks
    ? navigator.locks.request(writeLock(revision), commit)
    : commit();
  let markerError = null;
  try {
    try {
      localStorage.setItem(KEY, marker);
    } catch {
      localStorage.removeItem(KEY);
      throw cacheError("storage");
    }
  } catch (error) {
    markerError = error;
  }
  start(!markerError);
  window.dispatchEvent(new window.Event(EXPLORE_CACHE_EVENT));
  const committed = await saving;
  if (markerError) throw markerError;
  return committed;
}
