import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import usePersistedState from "../hooks/usePersistedState";
import BacktestContent from "../features/strategy/BacktestContent";
import { StrategyTabErrorBoundary } from "../features/strategy/PortfolioTab";
import { readExploreCache } from "../features/strategy/exploreResultCache";
import {
  STRATEGY_RESULT_STORAGE_KEYS,
  STRATEGY_RESULT_PERSISTENCE_OPTIONS,
  compactExploreResultForPersistence,
} from "../features/strategy/strategyResultPersistence";

const KEY = "meridian:portfolio:result:test";

const validPersistedResults = {
  backtest: {
    dates: [],
    wealth_nominal: [],
    wealth_real: [],
    drawdown: [],
    annual_returns: [],
    annual_income: [],
    stats: {},
  },
  optimize: {
    converged: 0,
    error: "No optimizations converged",
    stats: {},
    portfolio_stats: {},
    optimal_weights: {},
    frontier: [],
    individual_assets: [],
    dates: [],
    wealth_nominal: [],
    wealth_real: [],
    drawdown: [],
    annual_returns: [],
    annual_income: [],
    rolling: [],
  },
  explore: {
    tickers: [],
    clusters: [],
    cluster_labels: {},
    linkage_matrix: [],
    correlation_matrix: [],
    n_clusters: 0,
    silhouette_score: 0,
  },
};

describe("bounded Strategy result persistence", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("keeps the full Explore result in memory while omitting the quadratic matrix from storage", async () => {
    const fullResult = {
      ...validPersistedResults.explore,
      stability: {
        n_bootstrap: 10,
        ari_mean: 0.8,
        co_association_matrix: [
          [1, 0.5],
          [0.5, 1],
        ],
      },
    };
    const { result } = renderHook(() =>
      usePersistedState(KEY, null, STRATEGY_RESULT_PERSISTENCE_OPTIONS.explore)
    );

    act(() => result.current[1](fullResult));

    await waitFor(() => expect(localStorage.getItem(KEY)).not.toBeNull());
    expect(result.current[0].stability.co_association_matrix).toEqual(
      fullResult.stability.co_association_matrix
    );
    expect(result.current[2].persistenceIssue).toBeNull();

    const stored = JSON.parse(localStorage.getItem(KEY));
    expect(stored.stability.co_association_matrix).toBeUndefined();
    expect(stored.stability.ari_mean).toBe(0.8);
    expect(stored._persistence).toEqual({
      schema_version: 1,
      omitted_fields: ["stability.co_association_matrix"],
    });
    expect(fullResult._persistence).toBeUndefined();
  });

  it("keeps an oversized current result in memory and removes the stale persisted result", async () => {
    localStorage.setItem(KEY, JSON.stringify({ marker: "stale" }));
    const options = {
      maxSerializedCharacters: 64,
      discardStoredOnFailure: true,
    };
    const { result } = renderHook(() => usePersistedState(KEY, null, options));
    const oversized = { marker: "current", payload: "x".repeat(128) };

    act(() => result.current[1](oversized));

    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("size"));
    expect(result.current[0]).toEqual(oversized);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("rejects and clears an oversized legacy cache during hydration", () => {
    localStorage.setItem(KEY, JSON.stringify({ payload: "x".repeat(128) }));

    const { result } = renderHook(() =>
      usePersistedState(KEY, null, {
        maxSerializedCharacters: 64,
        discardStoredOnFailure: true,
      })
    );

    expect(result.current[0]).toBeNull();
    expect(result.current[2].persistenceIssue).toBe("size");
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps the current result, clears stale storage, and reports quota failure", async () => {
    localStorage.setItem(KEY, JSON.stringify({ marker: "stale" }));
    const storagePrototype = Object.getPrototypeOf(localStorage);
    const originalSetItem = storagePrototype.setItem;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let quotaExceeded = true;
    vi.spyOn(storagePrototype, "setItem").mockImplementation(function setItem(key, value) {
      if (key === KEY && quotaExceeded) {
        const error = new Error("quota exceeded");
        error.name = "QuotaExceededError";
        throw error;
      }
      return originalSetItem.call(this, key, value);
    });
    const { result } = renderHook(() =>
      usePersistedState(KEY, null, STRATEGY_RESULT_PERSISTENCE_OPTIONS.backtest)
    );
    const current = { marker: "current" };

    act(() => result.current[1](current));

    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("storage"));
    expect(result.current[0]).toEqual(current);
    expect(localStorage.getItem(KEY)).toBeNull();

    quotaExceeded = false;
    act(() => result.current[2].retryPersistence());

    await waitFor(() => expect(result.current[2].persistenceIssue).toBeNull());
    expect(JSON.parse(localStorage.getItem(KEY))).toEqual(current);
  });

  it("surfaces a non-fatal cache warning while results remain usable", () => {
    render(
      <BacktestContent
        result={null}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
        cacheWarning="Current result is available for this session only."
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Current result is available for this session only."
    );
  });

  it("compacts an Explore result idempotently", () => {
    const compacted = compactExploreResultForPersistence({
      stability: { co_association_matrix: [[1]], n_bootstrap: 1 },
    });

    expect(compactExploreResultForPersistence(compacted)).toBe(compacted);
  });

  it.each([
    ["backtest", { ...validPersistedResults.backtest, stats: null }],
    ["optimize", { ...validPersistedResults.optimize, frontier: {} }],
    ["explore", { ...validPersistedResults.explore, tickers: null, clusters: {} }],
  ])("rejects a malformed persisted %s result before rendering", (mode, malformed) => {
    localStorage.setItem(KEY, JSON.stringify(malformed));

    const { result } = renderHook(() =>
      usePersistedState(KEY, null, STRATEGY_RESULT_PERSISTENCE_OPTIONS[mode])
    );

    expect(result.current[0]).toBeNull();
    expect(result.current[2].persistenceIssue).toBe("invalid");
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("ignores an invalid remote replacement and preserves the current valid result", async () => {
    const current = validPersistedResults.optimize;
    localStorage.setItem(KEY, JSON.stringify(current));
    const { result } = renderHook(() =>
      usePersistedState(KEY, null, STRATEGY_RESULT_PERSISTENCE_OPTIONS.optimize)
    );

    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: { key: KEY, newValue: JSON.stringify({ frontier: {} }) },
        })
      );
    });

    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("invalid"));
    expect(result.current[0]).toEqual(current);
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

let shouldCrashStrategy = true;

function CrashingStrategyChild() {
  if (shouldCrashStrategy) throw new Error("private malformed payload detail");
  return <div>Strategy content restored</div>;
}

describe("StrategyTabErrorBoundary", () => {
  it.each([false, true])(
    "recovers scoped Strategy results even when IDB is denied: %s",
    async (idbDenied) => {
      if (idbDenied)
        vi.stubGlobal("indexedDB", {
          open: () => {
            throw new window.DOMException("Denied", "SecurityError");
          },
        });
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const suppressExpectedWindowError = (event) => event.preventDefault();
      window.addEventListener("error", suppressExpectedWindowError);
      shouldCrashStrategy = true;
      localStorage.setItem(STRATEGY_RESULT_STORAGE_KEYS.backtest, "{}");
      localStorage.setItem(STRATEGY_RESULT_STORAGE_KEYS.optimize, "{}");
      localStorage.setItem(STRATEGY_RESULT_STORAGE_KEYS.explore, "{}");
      localStorage.setItem("meridian:portfolioMode", JSON.stringify("explore"));
      try {
        render(
          <StrategyTabErrorBoundary>
            <CrashingStrategyChild />
          </StrategyTabErrorBoundary>
        );

        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent("Strategy tab stopped safely");
        expect(alert).not.toHaveTextContent("private malformed payload detail");

        shouldCrashStrategy = false;
        fireEvent.click(screen.getByRole("button", { name: "Clear saved results and retry" }));
        await waitFor(() =>
          expect(screen.getByText("Strategy content restored")).toBeInTheDocument()
        );
        expect(localStorage.getItem(STRATEGY_RESULT_STORAGE_KEYS.backtest)).toBeNull();
        expect(localStorage.getItem(STRATEGY_RESULT_STORAGE_KEYS.optimize)).toBeNull();
        expect(localStorage.getItem(STRATEGY_RESULT_STORAGE_KEYS.explore)).toBeNull();
        expect(await readExploreCache()).toBeNull();
        expect(localStorage.getItem("meridian:portfolioMode")).toBe(JSON.stringify("explore"));
      } finally {
        window.removeEventListener("error", suppressExpectedWindowError);
        consoleError.mockRestore();
        vi.unstubAllGlobals();
      }
    }
  );

  it("stays fail-closed when browser storage prevents recovery", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const suppressExpectedWindowError = (event) => event.preventDefault();
    const storagePrototype = Object.getPrototypeOf(localStorage);
    vi.spyOn(storagePrototype, "removeItem").mockImplementation(() => {
      throw new Error("storage denied");
    });
    window.addEventListener("error", suppressExpectedWindowError);
    shouldCrashStrategy = true;
    try {
      render(
        <StrategyTabErrorBoundary>
          <CrashingStrategyChild />
        </StrategyTabErrorBoundary>
      );

      fireEvent.click(screen.getByRole("button", { name: "Clear saved results and retry" }));

      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(
          "Saved Strategy results could not be cleared"
        )
      );
      expect(screen.queryByText("Strategy content restored")).not.toBeInTheDocument();
    } finally {
      window.removeEventListener("error", suppressExpectedWindowError);
      consoleError.mockRestore();
    }
  });
});
