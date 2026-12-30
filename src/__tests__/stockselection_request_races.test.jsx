import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createHash } from "node:crypto";
import StockSelectionTab from "../features/stockselection/StockSelectionTab";
import {
  stockSelectionRequestKey,
  stockSelectionSelectionKey,
} from "../features/stockselection/resultProvenance";
import {
  F_SCORE_CRITERION_KEYS,
  SCREENING_ALGORITHM_VERSION,
  stockSelectionScreeningCacheIdentity,
} from "../features/stockselection/stockSelectionContract";

const fetchNDJSONMock = vi.hoisted(() => vi.fn());
const stockSelectionMock = vi.hoisted(() => ({
  cfg: {
    watchlist: [{ ticker: "AAPL" }],
    starred: [],
  },
  addTicker: vi.fn(),
  removeTicker: vi.fn(),
  toggleStar: vi.fn(),
  setModel: vi.fn(),
  upd: vi.fn(),
  toValuationPayload: vi.fn((tickers) => ({
    tickers: tickers || ["AAPL"],
    model_overrides: {},
    scenarios_enabled: true,
    projection_years: 5,
    perpetual_growth_rate: 0.02,
    br_growth_rate: 0.05,
    undervalued_threshold: 0.85,
    overvalued_threshold: 1.15,
  })),
}));

vi.mock("../utils/fetchNDJSON", () => ({ default: fetchNDJSONMock }));
vi.mock("../features/stockselection/useStockSelectionConfig", async (importOriginal) => ({
  ...(await importOriginal()),
  default: () => stockSelectionMock,
}));

vi.mock("../components/ui/ResizableSidebar", async () => {
  const React = await import("react");
  return {
    default: ({ children }) => React.createElement("div", { "data-testid": "sidebar" }, children),
  };
});

vi.mock("../features/stockselection/QualitySidebar", async () => {
  const React = await import("react");
  return { default: () => React.createElement("div", { "data-testid": "quality-sidebar" }) };
});

vi.mock("../features/stockselection/ValuationSidebar", async () => {
  const React = await import("react");
  return { default: () => React.createElement("div", { "data-testid": "valuation-sidebar" }) };
});

vi.mock("../features/stockselection/QualityContent", async () => {
  const React = await import("react");
  return {
    default: ({ run, result, error, onCancel, runDisabled, runDisabledReason }) =>
      React.createElement("div", {}, [
        React.createElement(
          "button",
          {
            key: "run",
            type: "button",
            disabled: runDisabled,
            onClick: () => run(true),
          },
          "quality-run"
        ),
        React.createElement(
          "button",
          { key: "sources", type: "button", onClick: () => run(false) },
          "quality-run-sources"
        ),
        React.createElement(
          "button",
          { key: "cancel", type: "button", onClick: onCancel },
          "quality-cancel"
        ),
        React.createElement(
          "output",
          { key: "result", "data-testid": "quality-result" },
          JSON.stringify(result)
        ),
        error
          ? React.createElement("output", { key: "error", "data-testid": "quality-error" }, error)
          : null,
        runDisabledReason
          ? React.createElement(
              "output",
              { key: "reason", "data-testid": "quality-disabled-reason" },
              runDisabledReason
            )
          : null,
      ]),
  };
});

vi.mock("../features/stockselection/ValuationContent", async () => {
  const React = await import("react");
  return {
    default: ({ run, result, error, loading, stale, runDisabled, runDisabledReason }) =>
      React.createElement("div", {}, [
        React.createElement(
          "button",
          { key: "batch", type: "button", disabled: runDisabled, onClick: run },
          "batch-valuation"
        ),
        React.createElement(
          "output",
          { key: "result", "data-testid": "valuation-result" },
          JSON.stringify(result)
        ),
        React.createElement(
          "output",
          { key: "loading", "data-testid": "valuation-loading" },
          String(Boolean(loading))
        ),
        React.createElement(
          "output",
          { key: "stale", "data-testid": "valuation-stale" },
          String(Boolean(stale))
        ),
        error
          ? React.createElement("output", { key: "error", "data-testid": "valuation-error" }, error)
          : null,
        runDisabledReason
          ? React.createElement(
              "output",
              { key: "reason", "data-testid": "valuation-disabled-reason" },
              runDisabledReason
            )
          : null,
      ]),
  };
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function okJson(data) {
  return {
    ok: true,
    json: async () => data,
  };
}

const SHA = "a".repeat(64);
const NOW = new Date().toISOString();

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => key !== "request_id" && value[key] !== undefined)
        .sort()
        .map((key) => [key, canonicalize(value[key])])
    );
  }
  return value;
}

function requestSha(payload) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(payload)))
    .digest("hex");
}

function bindQualityResultProvenance(row) {
  const content = { ...row };
  delete content.result_provenance;
  const resultCanonical = requestCanonical(content);
  row.result_provenance = {
    schema_version: 1,
    result_canonical: resultCanonical,
    result_sha256: requestSha(content),
  };
  return row;
}

function requestCanonical(payload) {
  return JSON.stringify(canonicalize(payload));
}

function fiiManagerArtifact(managers) {
  const normalizedManagers = Object.fromEntries(
    Object.keys(managers)
      .sort()
      .map((manager) => [manager, [...managers[manager]].sort()])
  );
  const payload = {
    schema_version: 1,
    artifact_version: "fii-manager-universe-v1",
    source: "repository-curated manager subsets",
    status: "curated_subset",
    completeness: "not_claimed",
    managers: normalizedManagers,
  };
  return {
    managers: normalizedManagers,
    provenance: {
      schema_version: payload.schema_version,
      artifact_version: payload.artifact_version,
      source: payload.source,
      status: payload.status,
      completeness: payload.completeness,
      manager_count: Object.keys(normalizedManagers).length,
      membership_count: Object.values(normalizedManagers).reduce(
        (total, tickers) => total + tickers.length,
        0
      ),
      artifact_sha256: createHash("sha256")
        .update(JSON.stringify(canonicalize(payload)))
        .digest("hex"),
    },
  };
}

function completeIndexTickers(index = "sp500") {
  const count = index === "sp500" ? 500 : 100;
  const prefix = index === "sp500" ? "SP" : "NQ";
  return [
    "AAPL",
    ...(index === "sp500" ? ["BRK.B"] : []),
    ...Array.from(
      { length: count - (index === "sp500" ? 2 : 1) },
      (_value, position) => `${prefix}${position}`
    ),
  ];
}

function indexUniverseArtifact(index = "sp500", tickers = completeIndexTickers(index)) {
  const source = {
    sp500: "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
    nasdaq100: "https://en.wikipedia.org/wiki/Nasdaq-100",
  }[index];
  const payload = {
    schema_version: 2,
    index,
    source,
    parser_version: "wikipedia-constituent-table-v5",
    fetched_at: new Date().toISOString(),
    cache_ttl_hours: 24,
    tickers,
  };
  return {
    payload,
    data: {
      index,
      tickers,
      count: tickers.length,
      provenance: {
        ...payload,
        tickers: undefined,
        status: "observed",
        membership_count: tickers.length,
        artifact_sha256: requestSha(payload),
      },
    },
  };
}

function digestBuffer(payload) {
  return Uint8Array.from(requestSha(payload).match(/.{2}/g), (byte) => Number.parseInt(byte, 16))
    .buffer;
}

const authenticatedStreamRequests = new Set();
const streamRequestIdentities = new WeakMap();

function streamFrame(requestId, fields, payload) {
  const firstFrame = !authenticatedStreamRequests.has(requestId);
  authenticatedStreamRequests.add(requestId);
  let requestIdentity = streamRequestIdentities.get(payload);
  if (!requestIdentity) {
    const requestCanonicalValue = requestCanonical(payload);
    requestIdentity = {
      request_canonical: requestCanonicalValue,
      request_sha256: createHash("sha256").update(requestCanonicalValue).digest("hex"),
    };
    streamRequestIdentities.set(payload, requestIdentity);
  }
  return {
    schema_version: 1,
    operation: "screen_stream",
    request_id: requestId,
    request_sha256: requestIdentity.request_sha256,
    ...(firstFrame ? { request_canonical: requestIdentity.request_canonical } : {}),
    ...fields,
  };
}

async function startStream(options, body) {
  await options.onLine(
    streamFrame(body.request_id, { type: "started", fii_market_data: null }, body)
  );
}

function qualityRow(ticker) {
  const fBreakdown = Object.fromEntries(
    F_SCORE_CRITERION_KEYS.stock.map((criterion, index) => [criterion, Number(index < 10)])
  );
  const row = {
    ticker,
    type: "stock",
    currency: "USD",
    statement_currency: "USD",
    price: 100,
    f_score: 10,
    f_score_max: 18,
    f_breakdown: fBreakdown,
    warnings: [],
    cached_at: NOW,
    data_provenance: {
      provider: "yfinance",
      ticker,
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
  };
  row.cache_identity = stockSelectionScreeningCacheIdentity(
    row,
    { data_source: "yfinance", sma_periods: 3 },
    null
  );
  return bindQualityResultProvenance(row);
}

function namedQualityRow(ticker, name) {
  const row = qualityRow(ticker);
  row.name = name;
  return bindQualityResultProvenance(row);
}

function valuationResponse(requestId, ticker, payload) {
  return {
    request_id: requestId,
    request_provenance: {
      schema_version: 1,
      operation: "valuation",
      request_id: requestId,
      request_canonical: requestCanonical(payload),
      request_sha256: requestSha(payload),
    },
    results: [
      {
        ...qualityRow(ticker),
        model: "fcfe",
        signal: "fair",
        fair_value: 100,
        price_to_fair_value: 1,
        beta: 1,
        cost_of_equity: 0.09,
        fcfe: 7,
        fcfe_growth: 0.02,
        fcfe_shares: 1.02,
        net_income: 8.4,
        fair_value_bear: 92.53,
        pfv_bear: 1.081,
        fair_value_bull: 108.54,
        pfv_bull: 0.921,
      },
    ],
    source_fetched_at: NOW,
    algorithm_version: SCREENING_ALGORITHM_VERSION,
    market_data: {
      status: "observed",
      us_risk_free_rate: 0.04,
      us_erp: 0.05,
      br_country_risk: 0,
      br_risk_free_rate: null,
      fetched_at: NOW,
      provenance: {
        us_risk_free_rate: {
          status: "observed",
          source: "yfinance:^TNX",
          retrieved_at: NOW,
          source_fetched_at: NOW,
          sha256: SHA,
        },
        us_erp: {
          status: "observed",
          source: "https://example.invalid/erp.xlsx",
          retrieved_at: NOW,
          source_fetched_at: NOW,
          sha256: SHA,
        },
        br_country_risk: {
          status: "not_required",
          source: null,
          retrieved_at: null,
          source_fetched_at: null,
          sha256: null,
        },
        br_risk_free_rate: {
          status: "not_required",
          source: null,
          retrieved_at: null,
          source_fetched_at: null,
          sha256: null,
        },
      },
    },
  };
}

function completeQualityResult(name) {
  const requestId = "22222222-2222-4222-8222-222222222222";
  const requestPayload = {
    tickers: ["AAPL"],
    force_refresh: true,
    fii_params: null,
    data_source: "yfinance",
    sma_periods: 3,
  };
  const selectionPayload = {
    watchlist: [{ ticker: "AAPL" }],
    sources: [],
    dataSource: "yfinance",
    smaPeriods: 3,
  };
  const row = qualityRow("AAPL");
  row.name = name;
  bindQualityResultProvenance(row);
  return {
    results: [row],
    meta: { total: 1, cache_hits: 0, computed: 1 },
    elapsed_seconds: 0.1,
    fii_market_data: null,
    status: "complete",
    request_id: requestId,
    request_provenance: {
      schema_version: 1,
      operation: "screen_stream",
      request_id: requestId,
      request_canonical: requestCanonical(requestPayload),
      request_sha256: requestSha(requestPayload),
    },
    universe_provenance: [],
    _request_key: stockSelectionRequestKey("screen", requestPayload),
    _selection_key: stockSelectionSelectionKey(selectionPayload),
    _selection_payload: selectionPayload,
    _request_payload: requestPayload,
  };
}

describe("StockSelectionTab request binding", () => {
  beforeEach(() => {
    authenticatedStreamRequests.clear();
    const store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key) => (store.has(key) ? store.get(key) : null)),
      setItem: vi.fn((key, value) => store.set(key, String(value))),
      removeItem: vi.fn((key) => store.delete(key)),
    });
    fetchNDJSONMock.mockReset();
    stockSelectionMock.cfg.watchlist = [{ ticker: "AAPL" }];
    stockSelectionMock.toValuationPayload.mockImplementation((tickers) => ({
      tickers: tickers || ["AAPL"],
      model_overrides: {},
      scenarios_enabled: true,
      projection_years: 5,
      perpetual_growth_rate: 0.02,
      br_growth_rate: 0.05,
      undervalued_threshold: 0.85,
      overvalued_threshold: 1.15,
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("publishes one live progress status and marks the result surface busy", async () => {
    fetchNDJSONMock.mockImplementation(() => deferred().promise);
    const { container } = render(<StockSelectionTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));

    await waitFor(() =>
      expect(container.querySelector(".stock-selection-content")).toHaveAttribute(
        "aria-busy",
        "true"
      )
    );
    const progressStatus = container.querySelector(".stock-selection-live-status");
    expect(progressStatus).not.toHaveTextContent(/^$/);
    expect(progressStatus).toHaveAttribute("role", "status");
    expect(progressStatus).toHaveAttribute("aria-live", "polite");
    expect(progressStatus).toHaveAttribute("aria-atomic", "true");
  });

  it("blocks a retained watchlist ticker when the selected provider cannot represent it", () => {
    stockSelectionMock.cfg.watchlist = [{ ticker: "PETR4.SA" }];
    const { rerender } = render(<StockSelectionTab dataSource="yfinance" />);

    expect(screen.getByRole("button", { name: "quality-run" })).toBeEnabled();

    rerender(<StockSelectionTab dataSource="sharadar" />);

    expect(screen.getByRole("button", { name: "quality-run" })).toBeDisabled();
    expect(screen.getByTestId("quality-disabled-reason")).toHaveTextContent("PETR4.SA");
    expect(screen.getByTestId("quality-disabled-reason")).toHaveTextContent("sharadar");
    fireEvent.click(screen.getByRole("button", { name: "quality-run-sources" }));
    expect(fetchNDJSONMock).not.toHaveBeenCalled();
  });

  it("blocks valuation before POST when a retained ticker is incompatible with the provider", () => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    stockSelectionMock.cfg.watchlist = [{ ticker: "PETR4.SA" }];
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(<StockSelectionTab dataSource="sharadar" />);

    expect(screen.getByRole("button", { name: "batch-valuation" })).toBeDisabled();
    expect(screen.getByTestId("valuation-disabled-reason")).toHaveTextContent("PETR4.SA");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("discards stale quality stream events from an older request_id", async () => {
    const calls = [];
    fetchNDJSONMock.mockImplementation((url, body, options) => {
      const pending = deferred();
      calls.push({ url, body, options, ...pending });
      return pending.promise;
    });

    render(<StockSelectionTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body.fii_params).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    const firstId = calls[0].body.request_id;
    const secondId = calls[1].body.request_id;

    await act(async () => {
      await calls[0].options.onLine(
        streamFrame(
          firstId,
          {
            type: "result",
            data: { ticker: "STALE" },
          },
          calls[0].body
        )
      );
      await startStream(calls[1].options, calls[1].body);
      await calls[1].options.onLine(
        streamFrame(
          secondId,
          {
            type: "progress",
            ticker: "AAPL",
            current: 1,
            total: 1,
            cached: false,
          },
          calls[1].body
        )
      );
      await calls[1].options.onLine(
        streamFrame(
          secondId,
          {
            type: "result",
            data: qualityRow("AAPL"),
          },
          calls[1].body
        )
      );
      await calls[1].options.onLine(
        streamFrame(
          secondId,
          {
            type: "done",
            meta: { total: 1, cache_hits: 0, computed: 1 },
            elapsed_seconds: 0.1,
            fii_market_data: null,
          },
          calls[1].body
        )
      );
      calls[0].resolve();
      calls[1].resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId("quality-result").textContent).toContain("AAPL"));
    expect(screen.getByTestId("quality-result").textContent).not.toContain("STALE");
  });

  it("rechecks quality ownership after an awaited result digest", async () => {
    const calls = [];
    const firstDigest = deferred();
    let delayedDigestArgs;
    const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    vi.spyOn(globalThis.crypto.subtle, "digest")
      .mockImplementationOnce((...args) => originalDigest(...args))
      .mockImplementationOnce((...args) => {
        delayedDigestArgs = args;
        return firstDigest.promise;
      })
      .mockImplementation((...args) => originalDigest(...args));
    fetchNDJSONMock.mockImplementation((url, body, options) => {
      const pending = deferred();
      calls.push({ url, body, options, ...pending });
      return pending.promise;
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {
      await startStream(calls[0].options, calls[0].body);
      await calls[0].options.onLine(
        streamFrame(
          calls[0].body.request_id,
          { type: "progress", ticker: "AAPL", current: 1, total: 1, cached: false },
          calls[0].body
        )
      );
    });
    let staleResultPromise;
    await act(async () => {
      staleResultPromise = calls[0].options.onLine(
        streamFrame(
          calls[0].body.request_id,
          { type: "result", data: namedQualityRow("AAPL", "STALE") },
          calls[0].body
        )
      );
      await Promise.resolve();
    });
    await waitFor(() => expect(globalThis.crypto.subtle.digest).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => {
      await startStream(calls[1].options, calls[1].body);
      await calls[1].options.onLine(
        streamFrame(
          calls[1].body.request_id,
          { type: "progress", ticker: "AAPL", current: 1, total: 1, cached: false },
          calls[1].body
        )
      );
      await calls[1].options.onLine(
        streamFrame(
          calls[1].body.request_id,
          { type: "result", data: namedQualityRow("AAPL", "FRESH") },
          calls[1].body
        )
      );
      await calls[1].options.onLine(
        streamFrame(
          calls[1].body.request_id,
          {
            type: "done",
            meta: { total: 1, cache_hits: 0, computed: 1 },
            elapsed_seconds: 0.1,
            fii_market_data: null,
          },
          calls[1].body
        )
      );
      calls[1].resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId("quality-result").textContent).toContain("FRESH")
    );

    await act(async () => {
      firstDigest.resolve(await originalDigest(...delayedDigestArgs));
      await staleResultPromise;
      calls[0].resolve();
    });
    expect(screen.getByTestId("quality-result").textContent).not.toContain("STALE");
  });

  it("does not let delayed initial hydration overwrite a completed fresh run", async () => {
    const saved = completeQualityResult("SAVED");
    localStorage.setItem("meridian:stockselection:result:quality", JSON.stringify(saved));
    const hydrationDigest = deferred();
    const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    vi.spyOn(globalThis.crypto.subtle, "digest")
      .mockImplementationOnce(() => hydrationDigest.promise)
      .mockImplementation((...args) => originalDigest(...args));
    fetchNDJSONMock.mockImplementation(async (url, body, options) => {
      await startStream(options, body);
      await options.onLine(
        streamFrame(
          body.request_id,
          { type: "progress", ticker: "AAPL", current: 1, total: 1, cached: false },
          body
        )
      );
      await options.onLine(
        streamFrame(
          body.request_id,
          { type: "result", data: namedQualityRow("AAPL", "FRESH") },
          body
        )
      );
      await options.onLine(
        streamFrame(
          body.request_id,
          {
            type: "done",
            meta: { total: 1, cache_hits: 0, computed: 1 },
            elapsed_seconds: 0.1,
            fii_market_data: null,
          },
          body
        )
      );
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    await waitFor(() => expect(globalThis.crypto.subtle.digest).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));
    await waitFor(() =>
      expect(screen.getByTestId("quality-result").textContent).toContain("FRESH")
    );

    await act(async () => {
      hydrationDigest.resolve(digestBuffer(saved._request_payload));
      await Promise.resolve();
    });

    expect(screen.getByTestId("quality-result").textContent).not.toContain("SAVED");
    expect(screen.getByTestId("quality-result").textContent).toContain("FRESH");
  });

  it("does not hydrate a persisted Quality row with changed f_score_sma", () => {
    const saved = completeQualityResult("ALTERED");
    saved.results[0].f_score_sma = 18;
    localStorage.setItem("meridian:stockselection:result:quality", JSON.stringify(saved));

    render(<StockSelectionTab dataSource="yfinance" />);

    expect(screen.getByTestId("quality-error")).toHaveTextContent(
      "A quality result row is malformed."
    );
    expect(screen.getByTestId("quality-result").textContent).toBe("null");
  });

  it("automatically purges an intact Quality result from an obsolete algorithm", () => {
    const saved = completeQualityResult("OBSOLETE");
    saved.results[0].cache_identity.algorithm_version = "stock-selection-obsolete";
    bindQualityResultProvenance(saved.results[0]);
    localStorage.setItem("meridian:stockselection:result:quality", JSON.stringify(saved));

    render(<StockSelectionTab dataSource="yfinance" />);

    expect(screen.queryByTestId("quality-error")).toBeNull();
    expect(screen.getByTestId("quality-result").textContent).toBe("null");
    expect(localStorage.getItem("meridian:stockselection:result:quality")).toBeNull();
    expect(screen.getByRole("button", { name: "quality-run" })).toBeEnabled();
  });

  it("does not hydrate a Quality row whose server result digest is invalid", async () => {
    const saved = completeQualityResult("ALTERED");
    saved.results[0].result_provenance.result_sha256 = "b".repeat(64);
    localStorage.setItem("meridian:stockselection:result:quality", JSON.stringify(saved));

    render(<StockSelectionTab dataSource="yfinance" />);

    await waitFor(() =>
      expect(screen.getByTestId("quality-error")).toHaveTextContent(
        "Saved quality result digest does not match its rows."
      )
    );
    expect(screen.getByTestId("quality-result").textContent).toBe("null");
  });

  it("rejects an invalid streamed result digest before inserting the row", async () => {
    fetchNDJSONMock.mockImplementation(async (_url, body, options) => {
      await startStream(options, body);
      await options.onLine(
        streamFrame(
          body.request_id,
          { type: "progress", ticker: "AAPL", current: 1, total: 1, cached: false },
          body
        )
      );
      const row = qualityRow("AAPL");
      row.result_provenance.result_sha256 = "b".repeat(64);
      await options.onLine(streamFrame(body.request_id, { type: "result", data: row }, body));
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));

    await waitFor(() =>
      expect(screen.getByTestId("quality-error")).toHaveTextContent(
        "Screening stream result digest does not match its row."
      )
    );
    expect(JSON.parse(screen.getByTestId("quality-result").textContent).results).toEqual([]);
  });

  it("rejects a canonical-bearing success stream that omits started", async () => {
    fetchNDJSONMock.mockImplementation(async (_url, body, options) => {
      await options.onLine(
        streamFrame(
          body.request_id,
          { type: "progress", ticker: "AAPL", current: 1, total: 1, cached: false },
          body
        )
      );
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));

    await waitFor(() =>
      expect(screen.getByTestId("quality-error")).toHaveTextContent(
        "Screening stream did not begin with an authenticated start."
      )
    );
    expect(JSON.parse(screen.getByTestId("quality-result").textContent).results).toEqual([]);
  });

  it("does not hydrate a hash-valid result whose request omits a selected ticker", async () => {
    const saved = completeQualityResult("PARTIAL");
    saved._selection_payload = {
      ...saved._selection_payload,
      watchlist: [{ ticker: "AAPL" }, { ticker: "MSFT" }],
    };
    saved._selection_key = stockSelectionSelectionKey(saved._selection_payload);
    const savedBytes = JSON.stringify(saved);
    localStorage.setItem("meridian:stockselection:result:quality", savedBytes);
    stockSelectionMock.cfg.watchlist = [{ ticker: "AAPL" }, { ticker: "MSFT" }];

    render(<StockSelectionTab dataSource="yfinance" />);

    await waitFor(() =>
      expect(screen.getByTestId("quality-error").textContent).toContain(
        "Saved quality fields “_selection_payload” and “_request_payload” must agree on tickers, provider, and analysis periods."
      )
    );
    expect(screen.getByTestId("quality-result").textContent).toBe("null");
    expect(localStorage.getItem("meridian:stockselection:result:quality")).toBe(savedBytes);
  });

  it("fails closed before hydrating a self-consistent result with a forged index digest", async () => {
    const saved = completeQualityResult("FORGED");
    const { data } = indexUniverseArtifact("sp500");
    const evidence = {
      ...data.provenance,
      tickers: data.tickers,
      artifact_sha256: "f".repeat(64),
    };
    saved._selection_payload = {
      ...saved._selection_payload,
      watchlist: [],
      sources: ["sp500"],
    };
    saved._selection_key = stockSelectionSelectionKey(saved._selection_payload);
    saved._request_payload = {
      ...saved._request_payload,
      tickers: data.tickers,
      index_universe_provenance: [evidence],
      fii_manager_universe_provenance: null,
    };
    saved.request_provenance.request_canonical = requestCanonical(saved._request_payload);
    saved.request_provenance.request_sha256 = requestSha(saved._request_payload);
    saved._request_key = stockSelectionRequestKey("screen", saved._request_payload);
    saved.results = data.tickers.map((ticker) => qualityRow(ticker));
    saved.meta = { total: data.tickers.length, cache_hits: data.tickers.length, computed: 0 };
    saved.universe_provenance = [evidence];
    localStorage.setItem("meridian:stockselection:result:quality", JSON.stringify(saved));
    localStorage.setItem("meridian:selectedSources", JSON.stringify(["sp500"]));
    stockSelectionMock.cfg.watchlist = [];

    render(<StockSelectionTab dataSource="yfinance" />);

    await waitFor(() =>
      expect(screen.getByTestId("quality-error").textContent).toContain(
        "Saved index membership no longer matches its content-hashed artifact."
      )
    );
    expect(screen.getByTestId("quality-result").textContent).toBe("null");
  });

  it("clears streamed partial rows when the user cancels", async () => {
    const pending = deferred();
    let call;
    fetchNDJSONMock.mockImplementation((url, body, options) => {
      call = { url, body, options };
      return pending.promise;
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));
    await waitFor(() => expect(call).toBeDefined());

    await act(async () => {
      await startStream(call.options, call.body);
      await call.options.onLine(
        streamFrame(
          call.body.request_id,
          { type: "progress", ticker: "AAPL", current: 1, total: 1, cached: false },
          call.body
        )
      );
      await call.options.onLine(
        streamFrame(call.body.request_id, { type: "result", data: qualityRow("AAPL") }, call.body)
      );
    });
    await waitFor(() => expect(screen.getByTestId("quality-result")).toHaveTextContent("AAPL"));

    fireEvent.click(screen.getByRole("button", { name: "quality-cancel" }));

    expect(JSON.parse(screen.getByTestId("quality-result").textContent)).toEqual({
      results: [],
      status: "cancelled",
    });
  });

  it("surfaces quality persistence failure and removes the superseded cache", async () => {
    const originalSetItem = localStorage.setItem.getMockImplementation();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem.mockImplementation((key, value) => {
      if (key === "meridian:stockselection:result:quality") {
        const error = new Error("quota exceeded");
        error.name = "QuotaExceededError";
        throw error;
      }
      return originalSetItem(key, value);
    });
    fetchNDJSONMock.mockImplementation(async (url, body, options) => {
      await startStream(options, body);
      await options.onLine(
        streamFrame(
          body.request_id,
          { type: "progress", ticker: "AAPL", current: 1, total: 1, cached: false },
          body
        )
      );
      await options.onLine(
        streamFrame(body.request_id, { type: "result", data: qualityRow("AAPL") }, body)
      );
      await options.onLine(
        streamFrame(
          body.request_id,
          {
            type: "done",
            meta: { total: 1, cache_hits: 0, computed: 1 },
            elapsed_seconds: 0.1,
            fii_market_data: null,
          },
          body
        )
      );
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));

    await waitFor(() =>
      expect(screen.getByTestId("quality-error")).toHaveTextContent(
        "Quality result could not be saved"
      )
    );
    expect(localStorage.removeItem).toHaveBeenCalledWith("meridian:stockselection:result:quality");
    expect(screen.getByTestId("quality-result")).toHaveTextContent("AAPL");
  });

  it("ignores stale batch valuation responses by request_id", async () => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    const fetchCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) => {
        const pending = deferred();
        fetchCalls.push({ url, options, ...pending });
        return pending.promise;
      })
    );

    render(<StockSelectionTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "batch-valuation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(1));
    const firstPayload = JSON.parse(fetchCalls[0].options.body);
    const firstId = firstPayload.request_id;
    expect(firstPayload.scenarios_enabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "batch-valuation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(2));
    const secondId = JSON.parse(fetchCalls[1].options.body).request_id;
    expect(firstId).not.toBe(secondId);

    await act(async () => {
      fetchCalls[0].resolve(
        okJson(valuationResponse(firstId, "STALE", JSON.parse(fetchCalls[0].options.body)))
      );
      fetchCalls[1].resolve(
        okJson(valuationResponse(secondId, "AAPL", JSON.parse(fetchCalls[1].options.body)))
      );
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId("valuation-result").textContent).toContain("AAPL")
    );
    expect(screen.getByTestId("valuation-result").textContent).not.toContain("STALE");
  });

  it("surfaces valuation persistence failure and removes the superseded cache", async () => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    const originalSetItem = localStorage.setItem.getMockImplementation();
    const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    const redundantDigest = deferred();
    vi.spyOn(globalThis.crypto.subtle, "digest")
      .mockImplementationOnce((...args) => originalDigest(...args))
      .mockImplementation(() => redundantDigest.promise);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem.mockImplementation((key, value) => {
      if (key === "meridian:stockselection:result:valuation") {
        const error = new Error("quota exceeded");
        error.name = "QuotaExceededError";
        throw error;
      }
      return originalSetItem(key, value);
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, options) => {
        const payload = JSON.parse(options.body);
        return okJson(valuationResponse(payload.request_id, "AAPL", payload));
      })
    );

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "batch-valuation" }));

    await waitFor(() =>
      expect(screen.getByTestId("valuation-error")).toHaveTextContent(
        "Valuation result could not be saved"
      )
    );
    expect(localStorage.removeItem).toHaveBeenCalledWith(
      "meridian:stockselection:result:valuation"
    );
    expect(screen.getByTestId("valuation-result")).toHaveTextContent("AAPL");
    expect(globalThis.crypto.subtle.digest).toHaveBeenCalledTimes(1);
  });

  it("rechecks valuation ownership after an awaited request digest", async () => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    const fetchCalls = [];
    const firstDigest = deferred();
    const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    vi.spyOn(globalThis.crypto.subtle, "digest")
      .mockImplementationOnce(() => firstDigest.promise)
      .mockImplementation((...args) => originalDigest(...args));
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) => {
        const pending = deferred();
        fetchCalls.push({ url, options, ...pending });
        return pending.promise;
      })
    );

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "batch-valuation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(1));
    const firstPayload = JSON.parse(fetchCalls[0].options.body);
    const stale = valuationResponse(firstPayload.request_id, "AAPL", firstPayload);
    stale.results[0].name = "STALE";
    await act(async () => {
      fetchCalls[0].resolve(okJson(stale));
      await Promise.resolve();
    });
    await waitFor(() => expect(globalThis.crypto.subtle.digest).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "batch-valuation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(2));
    const secondPayload = JSON.parse(fetchCalls[1].options.body);
    const fresh = valuationResponse(secondPayload.request_id, "AAPL", secondPayload);
    fresh.results[0].name = "FRESH";
    await act(async () => {
      fetchCalls[1].resolve(okJson(fresh));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId("valuation-result").textContent).toContain("FRESH")
    );

    await act(async () => {
      firstDigest.resolve(digestBuffer(firstPayload));
      await Promise.resolve();
    });
    expect(screen.getByTestId("valuation-result").textContent).not.toContain("STALE");
  });

  it("rejects an ETF-only persisted result after its current price crosses seven days", async () => {
    const payload = {
      tickers: ["SPY"],
      model_overrides: {},
      scenarios_enabled: true,
      data_source: "yfinance",
      projection_years: 5,
      perpetual_growth_rate: 0.02,
      br_growth_rate: 0.05,
      undervalued_threshold: 0.85,
      overvalued_threshold: 1.15,
    };
    const old = "2020-01-01T00:00:00.000Z";
    const saved = {
      ...valuationResponse("11111111-1111-4111-8111-111111111111", "SPY", payload),
      _request_payload: payload,
      _request_key: stockSelectionRequestKey("valuation", payload),
      source_fetched_at: old,
      market_data: { status: "not_required", fetched_at: null, provenance: {} },
    };
    saved.results[0] = {
      ...saved.results[0],
      type: "etf",
      model: "none",
      signal: "n/a",
      data_provenance: {
        provider: "yfinance",
        ticker: "SPY",
        observations: {
          history: { source: "yfinance", sha256: SHA, retrieved_at: old, as_of: old },
        },
      },
    };
    stockSelectionMock.cfg.watchlist = [{ ticker: "SPY" }];
    stockSelectionMock.toValuationPayload.mockReturnValue({
      tickers: ["SPY"],
      model_overrides: {},
      scenarios_enabled: true,
      projection_years: 5,
      perpetual_growth_rate: 0.02,
      br_growth_rate: 0.05,
      undervalued_threshold: 0.85,
      overvalued_threshold: 1.15,
    });
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    localStorage.setItem("meridian:stockselection:result:valuation", JSON.stringify(saved));

    render(<StockSelectionTab dataSource="yfinance" />);

    await waitFor(() =>
      expect(screen.getByTestId("valuation-error")).toHaveTextContent(
        "A valuation result row is malformed"
      )
    );
    expect(screen.getByTestId("valuation-result")).toHaveTextContent("null");
  });

  it.each([
    ["without an algorithm version", (saved) => delete saved.algorithm_version, true],
    [
      "from an older algorithm version",
      (saved) => (saved.algorithm_version = "stock-selection-2026-09-04-r21"),
      true,
    ],
    ["from the current algorithm version", () => undefined, false],
  ])("hydrates a saved valuation %s and keeps Run available", async (_label, edit, stale) => {
    const payload = { ...stockSelectionMock.toValuationPayload(), data_source: "yfinance" };
    const saved = {
      ...valuationResponse("11111111-1111-4111-8111-111111111111", "AAPL", payload),
      _request_payload: payload,
      _request_key: stockSelectionRequestKey("valuation", payload),
    };
    saved.results[0].name = "SAVED";
    edit(saved);
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    localStorage.setItem("meridian:stockselection:result:valuation", JSON.stringify(saved));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, options) => {
        const request = JSON.parse(options.body);
        const response = valuationResponse(request.request_id, "AAPL", request);
        response.results[0].name = "RERUN";
        return okJson(response);
      })
    );

    render(<StockSelectionTab dataSource="yfinance" />);

    await waitFor(() => expect(screen.getByTestId("valuation-result")).toHaveTextContent("SAVED"));
    expect(screen.getByTestId("valuation-stale")).toHaveTextContent(String(stale));
    expect(screen.queryByTestId("valuation-error")).toBeNull();
    expect(screen.queryByTestId("valuation-disabled-reason")).toBeNull();
    expect(screen.getByRole("button", { name: "batch-valuation" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "batch-valuation" }));

    await waitFor(() => expect(screen.getByTestId("valuation-result")).toHaveTextContent("RERUN"));
    expect(screen.getByTestId("valuation-stale")).toHaveTextContent("false");
  });

  it("aborts an older valuation cohort when the user reruns valuation", async () => {
    localStorage.setItem("meridian:stockSelectionMode", JSON.stringify("valuation"));
    const fetchCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) => {
        const pending = deferred();
        fetchCalls.push({ url, options, ...pending });
        return pending.promise;
      })
    );

    render(<StockSelectionTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "batch-valuation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(1));
    const firstId = JSON.parse(fetchCalls[0].options.body).request_id;

    fireEvent.click(screen.getByRole("button", { name: "batch-valuation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(2));
    const secondId = JSON.parse(fetchCalls[1].options.body).request_id;
    expect(fetchCalls[0].options.signal.aborted).toBe(true);

    await act(async () => {
      fetchCalls[0].resolve(
        okJson(valuationResponse(firstId, "STALE", JSON.parse(fetchCalls[0].options.body)))
      );
      fetchCalls[1].resolve(
        okJson(valuationResponse(secondId, "AAPL", JSON.parse(fetchCalls[1].options.body)))
      );
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId("valuation-result").textContent).toContain("AAPL")
    );
    expect(screen.getByTestId("valuation-result").textContent).not.toContain("STALE");
  });

  it("rejects a truncated quality stream without a terminal frame", async () => {
    fetchNDJSONMock.mockImplementation(async (url, body, options) => {
      await startStream(options, body);
      await options.onLine(
        streamFrame(
          body.request_id,
          {
            type: "progress",
            ticker: "AAPL",
            current: 1,
            total: 1,
            cached: false,
          },
          body
        )
      );
      await options.onLine(
        streamFrame(
          body.request_id,
          {
            type: "result",
            data: qualityRow("AAPL"),
          },
          body
        )
      );
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));

    await waitFor(() =>
      expect(screen.getByTestId("quality-error").textContent).toContain(
        "ended without a terminal frame"
      )
    );
    expect(screen.getByTestId("quality-result").textContent).toContain('"status":"failed"');
    expect(JSON.parse(screen.getByTestId("quality-result").textContent).results).toEqual([]);
  });

  it("rejects a streamed score that disagrees with its breakdown", async () => {
    fetchNDJSONMock.mockImplementation(async (url, body, options) => {
      await startStream(options, body);
      await options.onLine(
        streamFrame(
          body.request_id,
          {
            type: "progress",
            ticker: "AAPL",
            current: 1,
            total: 1,
            cached: false,
          },
          body
        )
      );
      await options.onLine(
        streamFrame(
          body.request_id,
          {
            type: "result",
            data: { ...qualityRow("AAPL"), f_score: 11 },
          },
          body
        )
      );
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run" }));

    await waitFor(() =>
      expect(screen.getByTestId("quality-error").textContent).toContain(
        "result sequence is inconsistent"
      )
    );
    expect(JSON.parse(screen.getByTestId("quality-result").textContent).results).toEqual([]);
  });

  it("rejects an index universe whose observed provenance is stale", async () => {
    localStorage.setItem("meridian:selectedSources", JSON.stringify(["sp500"]));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        okJson({
          index: "sp500",
          tickers: ["AAPL"],
          count: 1,
          provenance: {
            status: "observed",
            source: "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
            fetched_at: "2000-01-01T00:00:00Z",
            cache_ttl_hours: 24,
          },
        })
      )
    );

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run-sources" }));

    await waitFor(() =>
      expect(screen.getByTestId("quality-error").textContent).toContain(
        "provenance is invalid or stale"
      )
    );
    expect(fetchNDJSONMock).not.toHaveBeenCalled();
  });

  it("rejects a digest-correct but undersized index universe", async () => {
    localStorage.setItem("meridian:selectedSources", JSON.stringify(["sp500"]));
    const { data } = indexUniverseArtifact("sp500", ["AAPL"]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okJson(data)));

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run-sources" }));

    await waitFor(() =>
      expect(screen.getByTestId("quality-error").textContent).toContain(
        "provenance is invalid or stale"
      )
    );
    expect(fetchNDJSONMock).not.toHaveBeenCalled();
  });

  it("binds a verified index artifact into the exact screening request", async () => {
    localStorage.setItem("meridian:selectedSources", JSON.stringify(["sp500"]));
    const fetchedAt = new Date().toISOString();
    const tickers = completeIndexTickers("sp500");
    const artifactPayload = {
      schema_version: 2,
      index: "sp500",
      source: "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
      parser_version: "wikipedia-constituent-table-v5",
      fetched_at: fetchedAt,
      cache_ttl_hours: 24,
      tickers,
    };
    const artifactSha256 = createHash("sha256")
      .update(JSON.stringify(canonicalize(artifactPayload)))
      .digest("hex");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        okJson({
          index: "sp500",
          tickers,
          count: tickers.length,
          provenance: {
            schema_version: 2,
            index: "sp500",
            source: artifactPayload.source,
            parser_version: artifactPayload.parser_version,
            fetched_at: fetchedAt,
            cache_ttl_hours: 24,
            status: "observed",
            membership_count: tickers.length,
            artifact_sha256: artifactSha256,
          },
        })
      )
    );
    let submittedPayload;
    fetchNDJSONMock.mockImplementation(async (_url, body, options) => {
      submittedPayload = body;
      await startStream(options, body);
      await options.onLine(
        streamFrame(
          body.request_id,
          { type: "cancelled", detail: "Synthetic request-binding fixture completed." },
          body
        )
      );
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run-sources" }));

    await waitFor(() => expect(fetchNDJSONMock).toHaveBeenCalledTimes(1));
    expect(submittedPayload.tickers).toEqual(tickers);
    expect(submittedPayload.index_universe_provenance).toEqual([
      {
        ...artifactPayload,
        status: "observed",
        membership_count: tickers.length,
        artifact_sha256: artifactSha256,
      },
    ]);
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("quality-result").textContent).status).toBe("cancelled")
    );
  });

  it.each([
    [
      "index",
      "sp500",
      () => indexUniverseArtifact(),
      (artifact) => artifact.data,
      (artifact) => artifact.payload,
    ],
    [
      "FII manager",
      "fii:Kinea",
      () => fiiManagerArtifact({ Kinea: ["AAPL"] }),
      (artifact) => artifact,
      (artifact) => ({
        schema_version: artifact.provenance.schema_version,
        artifact_version: artifact.provenance.artifact_version,
        source: artifact.provenance.source,
        status: artifact.provenance.status,
        completeness: artifact.provenance.completeness,
        managers: artifact.managers,
      }),
    ],
  ])(
    "does not let an obsolete %s digest seize ownership from a newer run",
    async (_label, source, makeArtifact, responseOf, digestPayloadOf) => {
      localStorage.setItem("meridian:selectedSources", JSON.stringify([source]));
      const artifact = makeArtifact();
      const firstDigest = deferred();
      const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
      vi.spyOn(globalThis.crypto.subtle, "digest")
        .mockImplementationOnce(() => firstDigest.promise)
        .mockImplementation((...args) => originalDigest(...args));
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okJson(responseOf(artifact))));
      let streamCount = 0;
      fetchNDJSONMock.mockImplementation(async (_url, body, options) => {
        streamCount += 1;
        const name = streamCount === 1 ? "FRESH" : "STALE";
        await startStream(options, body);
        for (const [position, ticker] of body.tickers.entries()) {
          await options.onLine(
            streamFrame(
              body.request_id,
              {
                type: "progress",
                ticker,
                current: position + 1,
                total: body.tickers.length,
                cached: false,
              },
              body
            )
          );
          await options.onLine(
            streamFrame(
              body.request_id,
              { type: "result", data: namedQualityRow(ticker, name) },
              body
            )
          );
        }
        await options.onLine(
          streamFrame(
            body.request_id,
            {
              type: "done",
              meta: {
                total: body.tickers.length,
                cache_hits: 0,
                computed: body.tickers.length,
              },
              elapsed_seconds: 0.1,
              fii_market_data: null,
            },
            body
          )
        );
      });

      render(<StockSelectionTab dataSource="yfinance" />);
      fireEvent.click(screen.getByRole("button", { name: "quality-run-sources" }));
      await waitFor(() => expect(globalThis.crypto.subtle.digest).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole("button", { name: "quality-run-sources" }));
      await waitFor(() =>
        expect(screen.getByTestId("quality-result").textContent).toContain("FRESH")
      );
      expect(streamCount).toBe(1);

      await act(async () => {
        firstDigest.resolve(digestBuffer(digestPayloadOf(artifact)));
        await Promise.resolve();
      });

      expect(streamCount).toBe(1);
      expect(screen.getByTestId("quality-result").textContent).not.toContain("STALE");
    }
  );

  it("does not start screening when cancellation wins an awaited universe digest", async () => {
    localStorage.setItem("meridian:selectedSources", JSON.stringify(["sp500"]));
    const artifact = indexUniverseArtifact();
    const pendingDigest = deferred();
    vi.spyOn(globalThis.crypto.subtle, "digest").mockImplementationOnce(
      () => pendingDigest.promise
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okJson(artifact.data)));
    fetchNDJSONMock.mockImplementation(() => deferred().promise);

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run-sources" }));
    await waitFor(() => expect(globalThis.crypto.subtle.digest).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "quality-cancel" }));
    await act(async () => {
      pendingDigest.resolve(digestBuffer(artifact.payload));
      await Promise.resolve();
    });

    expect(fetchNDJSONMock).not.toHaveBeenCalled();
    expect(JSON.parse(screen.getByTestId("quality-result").textContent)).toEqual({
      results: [],
      status: "cancelled",
    });
  });

  it("binds verified exact FII manager membership into the screening request", async () => {
    localStorage.setItem("meridian:selectedSources", JSON.stringify(["fii:Kinea"]));
    const artifact = fiiManagerArtifact({ Kinea: ["AAPL"] });
    const evidence = {
      ...artifact.provenance,
      managers: artifact.managers,
      selected_managers: ["Kinea"],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okJson(artifact)));
    fetchNDJSONMock.mockImplementation(async (_url, body, options) => {
      expect(body.index_universe_provenance).toEqual([]);
      expect(body.fii_manager_universe_provenance).toEqual(evidence);
      await startStream(options, body);
      await options.onLine(
        streamFrame(
          body.request_id,
          { type: "progress", ticker: "AAPL", current: 1, total: 1, cached: false },
          body
        )
      );
      await options.onLine(
        streamFrame(body.request_id, { type: "result", data: qualityRow("AAPL") }, body)
      );
      await options.onLine(
        streamFrame(
          body.request_id,
          {
            type: "done",
            meta: { total: 1, cache_hits: 0, computed: 1 },
            elapsed_seconds: 0.1,
            fii_market_data: null,
          },
          body
        )
      );
    });

    render(<StockSelectionTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "quality-run-sources" }));

    await waitFor(() => expect(fetchNDJSONMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("quality-result").textContent).status).toBe("complete")
    );
  });

  it("fails closed when persisted FII membership differs from the current artifact", async () => {
    const oldArtifact = fiiManagerArtifact({ Kinea: ["AAPL"] });
    const oldEvidence = {
      ...oldArtifact.provenance,
      managers: oldArtifact.managers,
      selected_managers: ["Kinea"],
    };
    const saved = completeQualityResult("Old membership");
    saved._selection_payload = { ...saved._selection_payload, sources: ["fii:Kinea"] };
    saved._selection_key = stockSelectionSelectionKey(saved._selection_payload);
    saved._request_payload = {
      ...saved._request_payload,
      index_universe_provenance: [],
      fii_manager_universe_provenance: oldEvidence,
    };
    saved._request_key = stockSelectionRequestKey("screen", saved._request_payload);
    saved.request_provenance.request_canonical = requestCanonical(saved._request_payload);
    saved.request_provenance.request_sha256 = requestSha(saved._request_payload);
    saved.universe_provenance = [oldEvidence];
    localStorage.setItem("meridian:stockselection:result:quality", JSON.stringify(saved));
    localStorage.setItem("meridian:selectedSources", JSON.stringify(["fii:Kinea"]));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(okJson(fiiManagerArtifact({ Kinea: ["MSFT"] })))
    );

    render(<StockSelectionTab dataSource="yfinance" />);

    await waitFor(() =>
      expect(screen.getByTestId("quality-error").textContent).toContain(
        "no longer matches the repository artifact"
      )
    );
    expect(screen.getByTestId("quality-result").textContent).toBe("null");
  });
});
