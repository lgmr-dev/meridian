import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_STOCK_SELECTION_CFG } from "../constants";
import usePersistedState, { PRESERVE_PERSISTED_TYPE_MISMATCHES } from "../hooks/usePersistedState";
import QualityContent from "../features/stockselection/QualityContent";
import StockSelectionTab from "../features/stockselection/StockSelectionTab";
import ValuationContent from "../features/stockselection/ValuationContent";
import useStockSelectionConfig, {
  validateStockSelectionConfig,
} from "../features/stockselection/useStockSelectionConfig";
import { MAX_STOCK_SELECTION_TICKERS } from "../features/stockselection/stockSelectionContract";

describe("Stock Selection persistence boundaries", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it("surfaces malformed JSON and blocks implicit overwrite until explicit repair", async () => {
    const key = "meridian:stockselection:malformed-test";
    localStorage.setItem(key, "{broken");
    const defaults = { count: 0 };
    const { result } = renderHook(() =>
      usePersistedState(key, defaults, PRESERVE_PERSISTED_TYPE_MISMATCHES)
    );

    expect(result.current[0]).toEqual(defaults);
    expect(result.current[2].persistenceIssue).toBe("malformed");

    act(() => result.current[1]({ count: 1 }));
    expect(result.current[0]).toEqual(defaults);
    expect(localStorage.getItem(key)).toBe("{broken");

    act(() => result.current[2].retryPersistence());
    await waitFor(() => expect(result.current[2].persistenceIssue).toBeNull());
    expect(JSON.parse(localStorage.getItem(key))).toEqual(defaults);
  });

  it("preserves malformed JSON when type preservation and write-failure discard are both enabled", async () => {
    const key = "meridian:stockselection:combined-persistence-options";
    const defaults = { count: 0 };
    const malformed = "{broken";
    localStorage.setItem(key, malformed);
    const { result } = renderHook(() =>
      usePersistedState(key, defaults, {
        ...PRESERVE_PERSISTED_TYPE_MISMATCHES,
        discardStoredOnFailure: true,
      })
    );

    expect(result.current[2].persistenceIssue).toBe("malformed");
    expect(localStorage.getItem(key)).toBe(malformed);

    act(() => result.current[1]({ count: 1 }));
    expect(result.current[0]).toEqual(defaults);
    expect(localStorage.getItem(key)).toBe(malformed);

    act(() => result.current[2].retryPersistence());
    await waitFor(() => expect(result.current[2].persistenceIssue).toBeNull());
    expect(JSON.parse(localStorage.getItem(key))).toEqual(defaults);
  });

  it("preserves malformed synchronized JSON until explicit retry", async () => {
    const key = "meridian:stockselection:malformed-synchronized-options";
    const defaults = { count: 0 };
    const { result } = renderHook(() =>
      usePersistedState(key, defaults, {
        ...PRESERVE_PERSISTED_TYPE_MISMATCHES,
        discardStoredOnFailure: true,
      })
    );
    const malformed = "{remote-broken";

    act(() => {
      localStorage.setItem(key, malformed);
      window.dispatchEvent(new window.StorageEvent("storage", { key, newValue: malformed }));
    });

    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("malformed"));
    expect(localStorage.getItem(key)).toBe(malformed);
    expect(result.current[0]).toEqual(defaults);

    act(() => result.current[2].retryPersistence());
    await waitFor(() => expect(result.current[2].persistenceIssue).toBeNull());
    expect(JSON.parse(localStorage.getItem(key))).toEqual(defaults);
  });

  it("names malformed saved Valuation JSON and preserves it until reset", async () => {
    const resultKey = "meridian:stockselection:result:valuation";
    const malformed = "{valuation-broken";
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    localStorage.setItem(resultKey, malformed);

    render(<StockSelectionTab dataSource="yfinance" />);

    expect(screen.getByRole("alert")).toHaveTextContent("Saved Valuation result is malformed.");
    expect(localStorage.getItem(resultKey)).toBe(malformed);
    expect(screen.getByRole("button", { name: /RUN VALUATION/ })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "RESET SAVED STATE" }));

    await waitFor(() => expect(localStorage.getItem(resultKey)).toBe("null"));
  });

  it("clears a parse hydration issue when valid synchronized state matches the fallback", async () => {
    const key = "meridian:stockselection:malformed-remote-test";
    const defaults = { count: 0 };
    localStorage.setItem(key, "{broken");
    const { result } = renderHook(() =>
      usePersistedState(key, defaults, PRESERVE_PERSISTED_TYPE_MISMATCHES)
    );

    expect(result.current[2].persistenceIssue).toBe("malformed");

    const newValue = JSON.stringify(defaults);
    act(() => {
      localStorage.setItem(key, newValue);
      window.dispatchEvent(new window.StorageEvent("storage", { key, newValue }));
    });

    await waitFor(() => expect(result.current[2].persistenceIssue).toBeNull());
    expect(result.current[0]).toEqual(defaults);
    expect(localStorage.getItem(key)).toBe(newValue);
  });

  it.each([null, [], "invalid"])(
    "rejects a present wrong-type valuation settings value (%j) until explicit repair",
    async (valuationSettings) => {
      const persisted = { ...DEFAULT_STOCK_SELECTION_CFG, valuationSettings };
      const serialized = JSON.stringify(persisted);
      localStorage.setItem("meridian:stockselection", serialized);

      const { result } = renderHook(() => useStockSelectionConfig());

      expect(result.current.configError).toBe("Valuation settings are missing.");
      expect(result.current.cfg).toEqual(DEFAULT_STOCK_SELECTION_CFG);
      expect(localStorage.getItem("meridian:stockselection")).toBe(serialized);

      act(() => result.current.resetConfig());

      await waitFor(() =>
        expect(JSON.parse(localStorage.getItem("meridian:stockselection"))).toEqual(
          DEFAULT_STOCK_SELECTION_CFG
        )
      );
    }
  );

  it("adds missing legacy settings in memory without rewriting persisted bytes", () => {
    const persisted = {
      watchlist: [{ ticker: "AAPL" }],
      starred: ["AAPL"],
      valuationSettings: { projectionYears: 7 },
    };
    const serialized = JSON.stringify(persisted);
    localStorage.setItem("meridian:stockselection", serialized);

    const { result } = renderHook(() => useStockSelectionConfig());

    expect(result.current.configError).toBeNull();
    expect(result.current.cfg.watchlist).toEqual([{ ticker: "AAPL", model: "auto" }]);
    expect(result.current.cfg.valuationSettings).toEqual({
      ...DEFAULT_STOCK_SELECTION_CFG.valuationSettings,
      projectionYears: 7,
    });
    expect(result.current.cfg.qualitySettings).toEqual({});
    expect(localStorage.getItem("meridian:stockselection")).toBe(serialized);
  });

  it.each([
    [
      "perpetualGrowth",
      "2",
      "Saved “Perpetual growth rate” is invalid; expected a finite number from -5% to 10%.",
    ],
    [
      "projectionYears",
      0,
      "Saved “Projection years” is invalid; expected an integer from 1 to 50.",
    ],
    [
      "brGrowthRate",
      Number.POSITIVE_INFINITY,
      "Saved “Brazil growth rate” is invalid; expected a finite number from -5% to 20%.",
    ],
    [
      "undervaluedBelow",
      0,
      "Saved “Undervalued below” is invalid; expected a finite number greater than 0 and less than 2.",
    ],
    [
      "overvaluedAbove",
      2,
      "Saved “Overvalued above” is invalid; expected a finite number greater than 0 and less than 2.",
    ],
  ])("identifies the exact invalid saved Valuation setting: %s", (field, value, message) => {
    const persisted = {
      ...DEFAULT_STOCK_SELECTION_CFG,
      valuationSettings: { ...DEFAULT_STOCK_SELECTION_CFG.valuationSettings, [field]: value },
    };
    const { result } = renderHook(() => useStockSelectionConfig());

    act(() => localStorage.setItem("meridian:stockselection", JSON.stringify(persisted)));
    act(() => {
      window.dispatchEvent(
        new window.StorageEvent("storage", {
          key: "meridian:stockselection",
          newValue: JSON.stringify(persisted),
        })
      );
    });

    expect(result.current.configError).toBe(message);
  });

  it("identifies inverted saved Valuation thresholds", () => {
    const persisted = {
      ...DEFAULT_STOCK_SELECTION_CFG,
      valuationSettings: {
        ...DEFAULT_STOCK_SELECTION_CFG.valuationSettings,
        undervaluedBelow: 1.2,
        overvaluedAbove: 1.1,
      },
    };
    localStorage.setItem("meridian:stockselection", JSON.stringify(persisted));

    const { result } = renderHook(() => useStockSelectionConfig());

    expect(result.current.configError).toBe(
      "Saved valuation thresholds are invalid; “Undervalued below” must be less than “Overvalued above”."
    );
  });

  it.each(["storage", "replacement"])(
    "rejects and preserves wrong-type synchronized config from a %s event",
    async (eventType) => {
      localStorage.setItem("meridian:stockselection", JSON.stringify(DEFAULT_STOCK_SELECTION_CFG));
      const { result } = renderHook(() => useStockSelectionConfig());
      const remote = {
        ...DEFAULT_STOCK_SELECTION_CFG,
        valuationSettings: null,
        _meta: {
          version: 7,
          deviceId: "synthetic-review-device",
          writtenAt: "2026-08-07T00:00:00.000Z",
        },
      };
      const newValue = JSON.stringify(remote);

      act(() => {
        localStorage.setItem("meridian:stockselection", newValue);
        if (eventType === "storage") {
          window.dispatchEvent(
            new window.StorageEvent("storage", {
              key: "meridian:stockselection",
              newValue,
            })
          );
        } else {
          window.dispatchEvent(
            new window.CustomEvent("meridian:persisted-replace", {
              detail: { key: "meridian:stockselection", newValue },
            })
          );
        }
      });

      await waitFor(() =>
        expect(result.current.configError).toBe("Valuation settings are missing.")
      );
      expect(localStorage.getItem("meridian:stockselection")).toBe(newValue);

      act(() => result.current.resetConfig());
      await waitFor(() =>
        expect(JSON.parse(localStorage.getItem("meridian:stockselection"))).toEqual(
          DEFAULT_STOCK_SELECTION_CFG
        )
      );
    }
  );

  it("gates wrong-type Stock Selection mode and sources until the repair action", async () => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify(0));
    localStorage.setItem("meridian:selectedSources", JSON.stringify({ source: "sp500" }));

    render(<StockSelectionTab dataSource="yfinance" />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saved Stock Selection mode is invalid. Saved source selection is malformed."
    );
    expect(localStorage.getItem("meridian:stockSelectionMode")).toBe("0");
    expect(localStorage.getItem("meridian:selectedSources")).toBe('{"source":"sp500"}');

    fireEvent.click(screen.getByRole("button", { name: "RESET SAVED STATE" }));

    await waitFor(() => {
      expect(localStorage.getItem("meridian:stockSelectionMode")).toBe('"quality"');
      expect(localStorage.getItem("meridian:selectedSources")).toBe("[]");
    });
  });

  it.each([
    [
      "not_required",
      { status: "not_required", fetched_at: null, provenance: {} },
      "missing",
      undefined,
    ],
    [
      "unavailable",
      { status: "unavailable", diagnostic_id: "abcdef123456", fetched_at: null, provenance: {} },
      "null",
      null,
    ],
    ["observed", { status: "observed", provenance: {} }, "object", {}],
    ["observed", { status: "observed", provenance: {} }, "string", "not-a-list"],
  ])(
    "renders repair for %s market data with %s valuation results and preserves bytes",
    async (_marketStatus, marketData, _rowShape, rows) => {
      const saved = { market_data: marketData };
      if (rows !== undefined) saved.results = rows;
      const serialized = JSON.stringify(saved);
      const resultKey = "meridian:stockselection:result:valuation";
      localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
      localStorage.setItem(resultKey, serialized);

      render(<StockSelectionTab dataSource="yfinance" />);

      expect(screen.getByRole("alert")).toHaveTextContent("Results are not a list.");
      expect(localStorage.getItem(resultKey)).toBe(serialized);

      fireEvent.click(screen.getByRole("button", { name: "RESET SAVED STATE" }));

      await waitFor(() => expect(localStorage.getItem(resultKey)).toBe("null"));
    }
  );

  it("ignores results saved before request binding existed and keeps Run available", () => {
    const legacyQuality = JSON.stringify({
      results: [{ ticker: "AAPL", type: "stock" }],
      meta: { total: 1, cache_hits: 0, computed: 1 },
      status: "complete",
    });
    const legacyValuation = JSON.stringify({ results: [{ ticker: "AAPL" }] });
    localStorage.setItem("meridian:stockselection:result:quality", legacyQuality);
    localStorage.setItem("meridian:stockselection:result:valuation", legacyValuation);

    render(<StockSelectionTab dataSource="yfinance" />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "RESET SAVED STATE" })).toBeNull();
    expect(screen.getByRole("button", { name: /RUN QUALITY SCREEN/ })).toBeEnabled();
    expect(localStorage.getItem("meridian:stockselection:result:quality")).toBe(legacyQuality);
    expect(localStorage.getItem("meridian:stockselection:result:valuation")).toBe(legacyValuation);
  });

  it("shows one exact field-level diagnosis for a malformed saved Valuation request", () => {
    const saved = {
      results: [],
      _request_payload: {
        tickers: ["AAPL"],
        model_overrides: {},
        data_source: "yfinance",
        scenarios_enabled: true,
        projection_years: "5",
        perpetual_growth_rate: 0.02,
        br_growth_rate: 0.05,
        undervalued_threshold: 0.85,
        overvalued_threshold: 1.15,
      },
    };
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    localStorage.setItem("meridian:stockselection:result:valuation", JSON.stringify(saved));

    render(<StockSelectionTab dataSource="yfinance" />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "Valuation request field “Projection years” (projection_years) is invalid; expected an integer from 1 to 50."
    );
    expect(screen.queryByText("Valuation request parameters are malformed.")).toBeNull();
    expect(
      screen.queryByText("Repair the invalid saved Stock Selection state before running.")
    ).toBeNull();
  });

  it("gates wrong-type Quality tab, ranking, and view values until repair", async () => {
    localStorage.setItem("meridian:qualityTab", JSON.stringify(0));
    localStorage.setItem("meridian:rankPillars", JSON.stringify([]));
    localStorage.setItem("meridian:stockselection:view:quality", JSON.stringify({}));

    render(
      <QualityContent
        result={null}
        valuationResult={null}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saved Quality result category is invalid; expected Stocks, Financials, REITs, FIIs, ETFs, or Errors. " +
        "Saved ranking pillar settings are invalid; Quality, Growth, Momentum, and Value must each be true or false. " +
        "Saved Quality view is invalid; expected Results or Instructions."
    );
    expect(localStorage.getItem("meridian:qualityTab")).toBe("0");
    expect(localStorage.getItem("meridian:rankPillars")).toBe("[]");
    expect(localStorage.getItem("meridian:stockselection:view:quality")).toBe("{}");

    fireEvent.click(screen.getByRole("button", { name: "RESET SAVED STATE" }));

    await waitFor(() => {
      expect(localStorage.getItem("meridian:qualityTab")).toBe('"stocks"');
      expect(JSON.parse(localStorage.getItem("meridian:rankPillars"))).toEqual({
        quality: true,
        growth: true,
        momentum: true,
        value: false,
      });
      expect(localStorage.getItem("meridian:stockselection:view:quality")).toBe('"results"');
    });
  });

  it("gates wrong-type Valuation tab and view values until repair", async () => {
    localStorage.setItem("meridian:valuationTab", JSON.stringify([]));
    localStorage.setItem("meridian:stockselection:view:valuation", JSON.stringify({}));

    render(
      <ValuationContent
        result={null}
        loading={false}
        run={vi.fn()}
        error={null}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saved Valuation result category is invalid; expected Stocks, Financials, REITs, FIIs, ETFs, or Errors. " +
        "Saved Valuation view is invalid; expected Results or Instructions."
    );
    expect(localStorage.getItem("meridian:valuationTab")).toBe("[]");
    expect(localStorage.getItem("meridian:stockselection:view:valuation")).toBe("{}");

    fireEvent.click(screen.getByRole("button", { name: "RESET SAVED STATE" }));

    await waitFor(() => {
      expect(localStorage.getItem("meridian:valuationTab")).toBe('"stocks"');
      expect(localStorage.getItem("meridian:stockselection:view:valuation")).toBe('"results"');
    });
  });

  it("does not let starring an external result exceed the 1000-ticker API boundary", () => {
    const fullWatchlist = Array.from({ length: MAX_STOCK_SELECTION_TICKERS }, (_, index) => ({
      ticker: `X${String(index).padStart(4, "0")}`,
      model: "auto",
    }));
    localStorage.setItem(
      "meridian:stockselection",
      JSON.stringify({
        ...DEFAULT_STOCK_SELECTION_CFG,
        watchlist: fullWatchlist,
        starred: [],
      })
    );
    const { result } = renderHook(() => useStockSelectionConfig());

    act(() => result.current.toggleStar("NEW1"));

    expect(result.current.cfg.watchlist).toHaveLength(MAX_STOCK_SELECTION_TICKERS);
    expect(result.current.cfg.starred).not.toContain("NEW1");
    expect(result.current.actionError).toBe(
      `Ticker limit reached (${MAX_STOCK_SELECTION_TICKERS}).`
    );
    expect(JSON.parse(localStorage.getItem("meridian:stockselection")).watchlist).toHaveLength(
      MAX_STOCK_SELECTION_TICKERS
    );
  });

  it("rejects an oversized persisted starred set until explicit repair", () => {
    const oversized = Array.from(
      { length: MAX_STOCK_SELECTION_TICKERS + 1 },
      (_, index) => `T${index}`
    );
    localStorage.setItem(
      "meridian:stockselection",
      JSON.stringify({ ...DEFAULT_STOCK_SELECTION_CFG, starred: oversized })
    );

    const { result } = renderHook(() => useStockSelectionConfig());

    expect(result.current.configError).toBe("Starred tickers exceed the supported ticker limit.");
    expect(result.current.cfg).toEqual(DEFAULT_STOCK_SELECTION_CFG);
    expect(JSON.parse(localStorage.getItem("meridian:stockselection")).starred).toHaveLength(
      MAX_STOCK_SELECTION_TICKERS + 1
    );

    act(() => result.current.resetConfig());

    expect(result.current.configError).toBeNull();
    expect(JSON.parse(localStorage.getItem("meridian:stockselection"))).toEqual(
      DEFAULT_STOCK_SELECTION_CFG
    );
  });

  it.each(["", null])("fails closed for a present falsy valuation model (%s)", (model) => {
    const persisted = {
      ...DEFAULT_STOCK_SELECTION_CFG,
      watchlist: [{ ticker: "AAPL", model }],
      starred: ["AAPL"],
    };
    localStorage.setItem("meridian:stockselection", JSON.stringify(persisted));

    expect(validateStockSelectionConfig(persisted).valid).toBe(false);
    const { result } = renderHook(() => useStockSelectionConfig());

    expect(result.current.configError).toBe("Watchlist contains an invalid entry.");
    expect(result.current.cfg).toEqual(DEFAULT_STOCK_SELECTION_CFG);
    expect(JSON.parse(localStorage.getItem("meridian:stockselection"))).toEqual(persisted);
  });

  it("migrates an absent legacy valuation model to Auto without rewriting storage", () => {
    const persisted = {
      ...DEFAULT_STOCK_SELECTION_CFG,
      watchlist: [{ ticker: "AAPL" }],
      starred: ["AAPL"],
    };
    localStorage.setItem("meridian:stockselection", JSON.stringify(persisted));

    const { result } = renderHook(() => useStockSelectionConfig());

    expect(result.current.configError).toBeNull();
    expect(result.current.cfg.watchlist).toEqual([{ ticker: "AAPL", model: "auto" }]);
    expect(JSON.parse(localStorage.getItem("meridian:stockselection"))).toEqual(persisted);
  });

  it("gates and explicitly repairs invalid Quality tab enums", async () => {
    localStorage.setItem("meridian:qualityTab", JSON.stringify("not-a-tab"));
    render(
      <QualityContent
        result={null}
        valuationResult={null}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saved Quality result category is invalid; expected Stocks, Financials, REITs, FIIs, ETFs, or Errors."
    );
    fireEvent.click(screen.getByRole("button", { name: "RESET SAVED STATE" }));

    await waitFor(() => expect(localStorage.getItem("meridian:qualityTab")).toBe('"stocks"'));
  });

  it("gates and explicitly repairs invalid Valuation view enums", async () => {
    localStorage.setItem("meridian:stockselection:view:valuation", JSON.stringify("not-a-view"));
    render(
      <ValuationContent
        result={null}
        loading={false}
        run={vi.fn()}
        error={null}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Saved Valuation view is invalid; expected Results or Instructions."
    );
    fireEvent.click(screen.getByRole("button", { name: "RESET SAVED STATE" }));

    await waitFor(() =>
      expect(localStorage.getItem("meridian:stockselection:view:valuation")).toBe('"results"')
    );
  });

  it("does not render injected market rates from a non-observed envelope", () => {
    render(
      <ValuationContent
        result={{
          results: [{ ticker: "SPY", type: "etf", signal: "n/a", error: null }],
          market_data: {
            status: "not_required",
            fetched_at: null,
            provenance: { forged: true },
            us_risk_free_rate: 0.99,
            us_erp: 0.88,
          },
        }}
        loading={false}
        run={vi.fn()}
        error={null}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.queryByText("99.00%")).not.toBeInTheDocument();
    expect(screen.queryByText("88.00%")).not.toBeInTheDocument();
  });
});
