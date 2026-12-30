import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { isPersistableQualityResult } from "../features/stockselection/StockSelectionTab";
import {
  stockSelectionRequestKey,
  stockSelectionSelectionKey,
} from "../features/stockselection/resultProvenance";
import {
  dedupeStockSelectionTickers,
  normalizeStockSelectionTicker,
  validateStockSelectionConfig,
} from "../features/stockselection/useStockSelectionConfig";
import {
  assertStockSelectionTickerLimit,
  fiiHModelPresentValue,
  F_SCORE_CRITERION_KEYS,
  MAX_STOCK_SELECTION_TICKERS,
  publishedFiniteValue,
  publishedPositiveAverage,
  publishedPositiveRatio,
  publishedPositiveValue,
  publishedValuationCostOfEquity,
  stockSelectionAssetTypeFromIdentity,
  stockSelectionScreeningCacheIdentity,
} from "../features/stockselection/stockSelectionContract";

const SHA = "a".repeat(64);
const NOW = new Date().toISOString();
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_PAYLOAD = { tickers: ["AAPL"], data_source: "yfinance", sma_periods: 3 };
const SELECTION_PAYLOAD = {
  watchlist: [{ ticker: "AAPL" }],
  sources: [],
  dataSource: "yfinance",
  smaPeriods: 3,
};

function qualityProvenance() {
  return {
    schema_version: 1,
    operation: "screen_stream",
    request_id: REQUEST_ID,
    request_canonical: JSON.stringify(REQUEST_PAYLOAD),
    request_sha256: SHA,
  };
}

function fBreakdown(score = 10) {
  return Object.fromEntries(
    F_SCORE_CRITERION_KEYS.stock.map((criterion, index) => [criterion, Number(index < score)])
  );
}

function bindQualityResultProvenance(row) {
  const content = { ...row };
  delete content.result_provenance;
  const resultCanonical = JSON.stringify(
    Object.fromEntries(Object.entries(content).sort(([left], [right]) => left.localeCompare(right)))
  );
  return {
    ...row,
    result_provenance: {
      schema_version: 1,
      result_canonical: resultCanonical,
      result_sha256: createHash("sha256").update(resultCanonical).digest("hex"),
    },
  };
}

describe("Stock Selection Phase 5 helpers", () => {
  it("uses the cross-runtime half-up rule for published positive ratios", () => {
    expect(publishedPositiveRatio(10_005, 10_000, 3)).toBe(1.001);
    expect(publishedPositiveRatio(100_005, 100_000, 4)).toBe(1.0001);
    expect(publishedPositiveRatio(16.99, 20.0, 3)).toBe(0.85);
    expect(publishedPositiveRatio(1.03, 1.6, 4)).toBe(0.6438);
  });

  it("uses the cross-runtime half-up rule for published positive values", () => {
    expect(publishedPositiveValue(2.625, 2)).toBe(2.63);
    expect(publishedPositiveValue(2.675, 2)).toBe(2.68);
    expect(publishedPositiveValue(1.005, 2)).toBe(1.01);
    expect(publishedPositiveValue(0.004, 2)).toBeNull();
    expect(publishedPositiveValue(0.005, 2)).toBe(0.01);
  });

  it("uses exact signed publication and scaled-integer averages", () => {
    expect(publishedFiniteValue(-1.23455, 4)).toBe(-1.2346);
    expect(publishedFiniteValue(0.00005, 4)).toBe(0.0001);
    expect(publishedPositiveAverage([0.8, 0.8039], 4)).toBe(0.802);
    expect(publishedPositiveAverage([0.8, 0.8001, 0.8001], 4)).toBe(0.8001);
    expect(publishedValuationCostOfEquity(1, "AAPL", 0.04, 0.05, 0.03)).toBe(0.09);
    expect(publishedValuationCostOfEquity(1, "AAPL", 0.04, 0.01005, 0.03)).toBe(0.0501);
    expect(publishedValuationCostOfEquity(1, "PETR4.SA", 0.04, 0.05, 0.03)).toBe(0.12);
  });

  it("reconstructs the Quality FII H-Model from published dividend evidence", () => {
    expect(fiiHModelPresentValue(8, 0.12, 0.05, 0.05, 5)).toBeCloseTo(120, 12);
    expect(fiiHModelPresentValue(8, 0.05, 0.05, 0.05, 5)).toBeNull();
  });

  it("requires affirmative fund evidence for a B3 suffix candidate", () => {
    expect(
      stockSelectionAssetTypeFromIdentity("HGLG11.SA", {
        schema_version: 1,
        quote_type: "EQUITY",
        sector: "real estate",
        industry: "reit—industrial",
      })
    ).toBe("fii");
    for (const identity of [
      {
        schema_version: 1,
        quote_type: "EQUITY",
        sector: "financial services",
        industry: "banks—diversified",
      },
      {
        schema_version: 1,
        quote_type: "EQUITY",
        sector: "basic materials",
        industry: "paper & paper products",
      },
    ]) {
      expect(stockSelectionAssetTypeFromIdentity("BPAC11.SA", identity)).toBe("unknown");
    }
    expect(
      stockSelectionAssetTypeFromIdentity("HGLG11.SA", {
        schema_version: 1,
        quote_type: "EQUITY",
        sector: "Real Estate",
        industry: "reit—industrial",
      })
    ).toBeNull();
  });

  it("persists only complete quality streams", () => {
    const row = bindQualityResultProvenance({
      ticker: "AAPL",
      type: "stock",
      currency: "USD",
      statement_currency: "USD",
      price: 100,
      f_score: 10,
      f_score_max: 18,
      f_breakdown: fBreakdown(),
      warnings: [],
      cached_at: NOW,
      cache_identity: stockSelectionScreeningCacheIdentity(
        { ticker: "AAPL", type: "stock" },
        REQUEST_PAYLOAD,
        null
      ),
      data_provenance: {
        provider: "yfinance",
        ticker: "AAPL",
        denominations: { price_currency: "USD", statement_currency: "USD" },
        observations: Object.fromEntries(
          ["history", "financials", "balance_sheet", "cashflow"].map((key) => [
            key,
            {
              source: "yfinance",
              sha256: SHA,
              retrieved_at: NOW,
              as_of: NOW,
            },
          ])
        ),
      },
    });
    expect(
      isPersistableQualityResult({
        status: "complete",
        results: [row],
        meta: { total: 1, cache_hits: 0, computed: 1 },
        request_id: REQUEST_ID,
        request_provenance: qualityProvenance(),
        universe_provenance: [],
        _request_key: stockSelectionRequestKey("screen", REQUEST_PAYLOAD),
        _selection_key: stockSelectionSelectionKey(SELECTION_PAYLOAD),
        _selection_payload: SELECTION_PAYLOAD,
        _request_payload: REQUEST_PAYLOAD,
      })
    ).toBe(true);
    expect(
      isPersistableQualityResult({
        status: "failed",
        results: [{ ticker: "AAPL" }],
        meta: { total: 1 },
      })
    ).toBe(false);
    expect(
      isPersistableQualityResult({
        status: "complete",
        results: [{ ticker: "AAPL" }],
        meta: { total: 2 },
      })
    ).toBe(false);
  });

  it("rejects malformed saved rows and timestamps", () => {
    const base = {
      status: "complete",
      results: [
        {
          ticker: "AAPL",
          type: "stock",
          currency: "USD",
          price: 100,
          f_score: 10,
          f_score_max: 18,
          f_breakdown: fBreakdown(),
          warnings: [],
          cached_at: "not-a-date",
          data_provenance: {
            provider: "yfinance",
            ticker: "AAPL",
            observations: {
              info: {
                source: "yfinance",
                sha256: SHA,
                retrieved_at: NOW,
              },
            },
          },
        },
      ],
      meta: { total: 1, cache_hits: 0, computed: 1 },
      request_id: REQUEST_ID,
      request_provenance: qualityProvenance(),
      universe_provenance: [],
      _request_key: stockSelectionRequestKey("screen", REQUEST_PAYLOAD),
      _selection_key: stockSelectionSelectionKey(SELECTION_PAYLOAD),
      _selection_payload: SELECTION_PAYLOAD,
      _request_payload: REQUEST_PAYLOAD,
    };
    expect(isPersistableQualityResult(base)).toBe(false);
    expect(
      isPersistableQualityResult({
        ...base,
        results: [{ ...base.results[0], cached_at: NOW, data_provenance: null }],
      })
    ).toBe(false);
    expect(
      isPersistableQualityResult({
        ...base,
        results: [{ ...base.results[0], cached_at: NOW, currency: "usd" }],
      })
    ).toBe(false);
  });

  it("rejects inconsistent quality completion counters", () => {
    const complete = {
      status: "complete",
      results: [
        {
          ticker: "AAPL",
          type: "stock",
          currency: "USD",
          price: 100,
          f_score: 10,
          f_score_max: 18,
          f_breakdown: fBreakdown(),
          warnings: [],
          cached_at: NOW,
          data_provenance: {
            provider: "yfinance",
            ticker: "AAPL",
            observations: {
              info: { source: "yfinance", sha256: SHA, retrieved_at: NOW },
            },
          },
        },
      ],
      meta: { total: 1, cache_hits: 1, computed: 1 },
      request_id: REQUEST_ID,
      request_provenance: qualityProvenance(),
      universe_provenance: [],
      _request_key: stockSelectionRequestKey("screen", REQUEST_PAYLOAD),
      _selection_key: stockSelectionSelectionKey(SELECTION_PAYLOAD),
      _selection_payload: SELECTION_PAYLOAD,
      _request_payload: REQUEST_PAYLOAD,
    };

    expect(isPersistableQualityResult(complete)).toBe(false);
  });

  it("rejects a saved result whose rows do not exactly match the requested cohort", () => {
    const result = {
      status: "complete",
      results: [
        {
          ticker: "MSFT",
          type: "stock",
          currency: "USD",
          price: 100,
          warnings: [],
          cached_at: NOW,
          data_provenance: {
            provider: "yfinance",
            ticker: "MSFT",
            observations: {
              info: { source: "yfinance", sha256: SHA, retrieved_at: NOW },
            },
          },
        },
      ],
      meta: { total: 1, cache_hits: 0, computed: 1 },
      request_id: REQUEST_ID,
      request_provenance: qualityProvenance(),
      universe_provenance: [],
      _request_key: stockSelectionRequestKey("screen", REQUEST_PAYLOAD),
      _selection_key: stockSelectionSelectionKey(SELECTION_PAYLOAD),
      _selection_payload: SELECTION_PAYLOAD,
      _request_payload: REQUEST_PAYLOAD,
    };

    expect(isPersistableQualityResult(result)).toBe(false);
    expect(
      isPersistableQualityResult({
        ...result,
        results: [
          {
            ...result.results[0],
            ticker: "AAPL",
            data_provenance: {
              ...result.results[0].data_provenance,
              ticker: "AAPL",
            },
          },
        ],
        _request_payload: { tickers: ["AAPL"], data_source: "sharadar" },
      })
    ).toBe(false);
  });
});

describe("Stock Selection Phase 6 helpers", () => {
  it("normalizes Brazilian tickers before deduplication", () => {
    expect(normalizeStockSelectionTicker("hglg11")).toBe("HGLG11.SA");
    expect(dedupeStockSelectionTickers(["hglg11", "HGLG11.SA", "PETR4", "PETR4.SA"])).toEqual([
      "HGLG11.SA",
      "PETR4.SA",
    ]);
  });

  it("accepts the supported source cohort bound and rejects a larger aggregate before fetch", () => {
    expect(() =>
      assertStockSelectionTickerLimit(Array(MAX_STOCK_SELECTION_TICKERS).fill("A"))
    ).not.toThrow();
    expect(() =>
      assertStockSelectionTickerLimit(Array(MAX_STOCK_SELECTION_TICKERS + 1).fill("A"))
    ).toThrow(/selected universe contains 1001 tickers.*supported limit is 1000/);
  });

  it("rejects malformed legacy config and invalid valuation boundaries", () => {
    const valid = {
      watchlist: ["AAPL"],
      starred: [],
      valuationSettings: {
        perpetualGrowth: 2,
        projectionYears: 5,
        brGrowthRate: 5,
        undervaluedBelow: 0.85,
        overvaluedAbove: 1.15,
      },
    };
    expect(validateStockSelectionConfig(valid).valid).toBe(true);
    expect(
      validateStockSelectionConfig({
        ...valid,
        valuationSettings: { perpetualGrowth: 2, projectionYears: 5 },
      }).valid
    ).toBe(true);
    expect(validateStockSelectionConfig({ ...valid, watchlist: null }).valid).toBe(false);
    expect(
      validateStockSelectionConfig({
        ...valid,
        watchlist: Array(MAX_STOCK_SELECTION_TICKERS + 1).fill("AAPL"),
      }).valid
    ).toBe(false);
    expect(
      validateStockSelectionConfig({
        ...valid,
        valuationSettings: {
          ...valid.valuationSettings,
          undervaluedBelow: 1.2,
          overvaluedAbove: 1.1,
        },
      }).valid
    ).toBe(false);
    expect(validateStockSelectionConfig({ ...valid, watchlist: ["AAPL;DROP"] }).valid).toBe(false);
    expect(validateStockSelectionConfig({ ...valid, watchlist: ["BRK.SA.B"] }).valid).toBe(false);
    expect(validateStockSelectionConfig({ ...valid, watchlist: ["FOO.SA.SA"] }).valid).toBe(false);
    expect(validateStockSelectionConfig({ ...valid, watchlist: ["ES=F"] }).valid).toBe(false);
    expect(validateStockSelectionConfig({ ...valid, starred: ["../../secret"] }).valid).toBe(false);
    expect(
      validateStockSelectionConfig({
        ...valid,
        starred: Array.from({ length: MAX_STOCK_SELECTION_TICKERS + 1 }, (_, index) => `T${index}`),
      }).valid
    ).toBe(false);
    expect(validateStockSelectionConfig({ ...valid, starred: ["MSFT"] }).valid).toBe(false);
  });
});
