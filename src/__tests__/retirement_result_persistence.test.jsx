import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import usePersistedState from "../hooks/usePersistedState";
import {
  RETIREMENT_RESULT_PERSISTENCE_OPTIONS,
  compactRetirementResultsForPersistence,
} from "../features/retirement/resultPersistence";

const KEY = "meridian:retirement:result:test";

describe("bounded Retirement result persistence", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("keeps sample paths in memory while omitting them only from storage", async () => {
    const value = {
      result: { percentiles: { p50: [1, 2] }, sample_paths: [[1, 2]] },
      resultKey: "key",
      resultConfig: { denomination: "USD" },
    };
    const { result } = renderHook(() =>
      usePersistedState(KEY, null, RETIREMENT_RESULT_PERSISTENCE_OPTIONS)
    );

    act(() => result.current[1](value));

    await waitFor(() => expect(localStorage.getItem(KEY)).not.toBeNull());
    expect(result.current[0].result.sample_paths).toEqual([[1, 2]]);
    const stored = JSON.parse(localStorage.getItem(KEY));
    expect(stored.result.sample_paths).toBeUndefined();
    expect(stored.result.percentiles.p50).toEqual([1, 2]);
    expect(stored._persistence.omitted_fields).toEqual(["result.sample_paths"]);
  });

  it("drops an oversized hydrated copy and reports a non-fatal issue", () => {
    localStorage.setItem(KEY, JSON.stringify({ result: { data: "x".repeat(128) } }));
    const { result } = renderHook(() =>
      usePersistedState(KEY, null, {
        ...RETIREMENT_RESULT_PERSISTENCE_OPTIONS,
        maxSerializedCharacters: 64,
      })
    );

    expect(result.current[0]).toBeNull();
    expect(result.current[2].persistenceIssue).toBe("size");
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps an oversized live result and discards the stale stored copy", async () => {
    localStorage.setItem(KEY, JSON.stringify({ result: { marker: "stale" } }));
    const { result } = renderHook(() =>
      usePersistedState(KEY, null, {
        ...RETIREMENT_RESULT_PERSISTENCE_OPTIONS,
        maxSerializedCharacters: 64,
      })
    );
    const live = { result: { marker: "live", data: "x".repeat(128) } };

    act(() => result.current[1](live));

    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("size"));
    expect(result.current[0]).toEqual(live);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps the live result and removes stale storage after a quota failure", async () => {
    localStorage.setItem(KEY, JSON.stringify({ result: { marker: "stale" } }));
    const storagePrototype = Object.getPrototypeOf(localStorage);
    const originalSetItem = storagePrototype.setItem;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(storagePrototype, "setItem").mockImplementation(function setItem(key, value) {
      if (key === KEY) {
        const error = new Error("quota exceeded");
        error.name = "QuotaExceededError";
        throw error;
      }
      return originalSetItem.call(this, key, value);
    });
    const { result } = renderHook(() =>
      usePersistedState(KEY, null, RETIREMENT_RESULT_PERSISTENCE_OPTIONS)
    );
    const live = { result: { marker: "live" } };

    act(() => result.current[1](live));

    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("storage"));
    expect(result.current[0]).toEqual(live);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("stamps only the exact supported omission marker", () => {
    const compacted = compactRetirementResultsForPersistence({
      result: { sample_paths: [[1]], percentiles: {} },
      _persistence: { schema_version: 99, omitted_fields: ["other"], extra: true },
    });

    expect(compacted._persistence).toEqual({
      schema_version: 1,
      omitted_fields: ["result.sample_paths"],
    });
  });

  it.each([null, [], "not-paths"])("does not launder malformed sample paths: %j", (samplePaths) => {
    const malformed = { result: { sample_paths: samplePaths, percentiles: {} } };
    expect(compactRetirementResultsForPersistence(malformed)).toBe(malformed);
  });
});
