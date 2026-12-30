import { useCallback, useEffect, useRef, useState } from "react";
import { EXPLORE_CACHE_EVENT, readExploreCache, writeExploreCache } from "./exploreResultCache";
import { STRATEGY_RESULT_STORAGE_KEYS } from "./strategyResultPersistence";

export default function useExploreResult() {
  const [result, setResult] = useState(null);
  const [persistenceIssue, setIssue] = useState(null);
  const current = useRef(null);
  const generation = useRef(0);
  const writing = useRef(0);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    const hydrate = async () => {
      if (writing.current) return;
      const token = ++generation.current;
      try {
        const value = await readExploreCache();
        if (!active || token !== generation.current) return;
        current.current = value;
        setResult(value);
        setIssue(null);
      } catch (error) {
        if (active && token === generation.current) {
          setIssue(error.persistenceIssue || "storage");
        }
      }
    };
    const storageChanged = (event) => {
      if (event.key === null || event.key === STRATEGY_RESULT_STORAGE_KEYS.explore) void hydrate();
    };
    void hydrate();
    window.addEventListener("storage", storageChanged);
    window.addEventListener(EXPLORE_CACHE_EVENT, hydrate);
    return () => {
      active = false;
      mounted.current = false;
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener(EXPLORE_CACHE_EVENT, hydrate);
    };
  }, []);

  const persist = useCallback(async (value) => {
    const token = ++generation.current;
    writing.current++;
    let superseded = false;
    try {
      superseded = !(await writeExploreCache(value));
      if (mounted.current && token === generation.current) setIssue(null);
      return true;
    } catch (error) {
      if (mounted.current && token === generation.current)
        setIssue(error.persistenceIssue || "storage");
      return false;
    } finally {
      writing.current--;
      if (superseded && !writing.current) {
        window.dispatchEvent(new window.Event(EXPLORE_CACHE_EVENT));
      }
    }
  }, []);

  const update = useCallback(
    (updater) => {
      const next = typeof updater === "function" ? updater(current.current) : updater;
      if (typeof updater === "function" && Object.is(next, current.current)) return;
      current.current = next;
      setResult(next);
      void persist(next);
    },
    [persist]
  );
  const retryPersistence = useCallback(() => persist(current.current), [persist]);
  const captureUpdate = useCallback(() => {
    const token = generation.current;
    return (updater) => {
      if (!mounted.current || token !== generation.current) return false;
      update(updater);
      return true;
    };
  }, [update]);
  return [result, update, { persistenceIssue, retryPersistence, captureUpdate }];
}
