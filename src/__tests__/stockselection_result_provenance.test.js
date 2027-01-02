import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  hasInvalidCurrentPriceAge,
  isObsoletePersistedQualityResult,
  stockSelectionRequestKey,
  stockSelectionSelectionKey,
  validateQualityResultRow,
  validatePersistedQualityResult,
  validatePersistedValuationResult,
  verifyIndexUniverseArtifact,
  verifyPersistedIndexUniverseEvidence,
  verifyQualityResultHash,
  verifyQualityResultHashes,
  verifyStockSelectionRequestHash,
} from "../features/stockselection/resultProvenance";
import {
  DEFAULT_STOCK_SELECTION_PROJECTION_YEARS,
  F_SCORE_CRITERION_KEYS,
  SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
  fiiHModelPresentValue,
  isSupportedIndexMembershipCount,
  publishedFiniteValue,
  publishedPositiveAverage,
  publishedPositiveRatio,
  publishedPositiveValue,
  stockSelectionScreeningCacheIdentity,
  stockSelectionSelectionCohort,
} from "../features/stockselection/stockSelectionContract";

const NOW = new Date().toISOString();
const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const DATA_SHA = "a".repeat(64);
const CURRENT_HISTORY_KEY = 'history:{"auto_adjust":false,"period":"5d","timeout":10}';
const MOMENTUM_HISTORY_KEY =
  'history:{"auto_adjust":false,"interval":"1mo","period":"10y","timeout":10}';

function completeIndexTickers(index = "sp500") {
  const count = index === "sp500" ? 500 : 100;
  const prefix = index === "sp500" ? "SP" : "NQ";
  return Array.from({ length: count }, (_value, position) => `${prefix}${position}`);
}

function shiftUtcDate(timestamp, { years = 0, months = 0, days = 0 } = {}) {
  const anchor = new Date(timestamp);
  const monthIndex = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + years * 12 + months;
  const year = Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const shifted = new Date(Date.UTC(year, month, Math.min(anchor.getUTCDate(), lastDay)));
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

const CURRENT_START = shiftUtcDate(NOW, { days: -15 });
const BETA_START = shiftUtcDate(NOW, { years: -5, months: -2 });
const MOMENTUM_START = shiftUtcDate(NOW, { years: -10, days: -7 });

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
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
  const resultCanonical = JSON.stringify(canonicalize(content));
  row.result_provenance = {
    schema_version: 1,
    result_canonical: resultCanonical,
    result_sha256: createHash("sha256").update(resultCanonical).digest("hex"),
  };
  return row;
}

function observedMarketEntry(source) {
  return {
    status: "observed",
    source,
    retrieved_at: NOW,
    source_fetched_at: NOW,
    sha256: DATA_SHA,
  };
}

function valuationResult() {
  const payload = {
    tickers: ["AAPL"],
    model_overrides: {},
    data_source: "yfinance",
    scenarios_enabled: true,
    projection_years: 5,
    perpetual_growth_rate: 0.02,
    br_growth_rate: 0.05,
    undervalued_threshold: 0.85,
    overvalued_threshold: 1.15,
  };
  return {
    request_id: REQUEST_ID,
    request_provenance: {
      schema_version: 1,
      operation: "valuation",
      request_id: REQUEST_ID,
      request_canonical: JSON.stringify(canonicalize(payload)),
      request_sha256: requestSha(payload),
    },
    _request_payload: payload,
    _request_key: stockSelectionRequestKey("valuation", payload),
    source_fetched_at: NOW,
    results: [
      {
        ticker: "AAPL",
        name: "Apple",
        type: "stock",
        model: "fcfe",
        signal: "fair",
        price: 100,
        fair_value: 100,
        price_to_fair_value: 1,
        currency: "USD",
        statement_currency: "USD",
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
        warnings: [],
        error: null,
        data_provenance: {
          provider: "yfinance",
          ticker: "AAPL",
          denominations: { price_currency: "USD", statement_currency: "USD" },
          observations: Object.fromEntries(
            ["history", "financials", "balance_sheet", "cashflow"].map((key) => [
              key,
              {
                source: "yfinance",
                retrieved_at: NOW,
                as_of: NOW,
                sha256: DATA_SHA,
              },
            ])
          ),
        },
      },
    ],
    market_data: {
      status: "observed",
      us_risk_free_rate: 0.04,
      us_erp: 0.05,
      br_country_risk: 0,
      br_risk_free_rate: null,
      fetched_at: NOW,
      provenance: {
        us_risk_free_rate: observedMarketEntry("yfinance:^TNX"),
        us_erp: observedMarketEntry("https://example.invalid/erp.xlsx"),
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

function qualityFIIResult() {
  const payload = {
    tickers: ["HGLG11.SA"],
    force_refresh: false,
    fii_params: null,
    data_source: "yfinance",
    sma_periods: 3,
    index_universe_provenance: [],
    fii_manager_universe_provenance: null,
  };
  const selectionPayload = {
    watchlist: ["HGLG11.SA"],
    sources: [],
    dataSource: "yfinance",
    smaPeriods: 3,
  };
  const result = {
    results: [
      {
        ticker: "HGLG11.SA",
        name: "Synthetic FII",
        type: "fii",
        price: 100,
        currency: "BRL",
        statement_currency: "BRL",
        beta: 0.5,
        annual_dividend: 8,
        dividend_growth: null,
        perpetual_growth: 0.05,
        projection_years: DEFAULT_STOCK_SELECTION_PROJECTION_YEARS,
        coe_damo: 0.095,
        pv_damo: 186.67,
        p_pv_damo: 0.5357,
        avg_p_pv: 0.5357,
        warnings: [],
        error: null,
        cached_at: NOW,
        data_provenance: {
          provider: "yfinance",
          ticker: "HGLG11.SA",
          denominations: { price_currency: "BRL", statement_currency: "BRL" },
          asset_identity: {
            schema_version: 1,
            quote_type: "EQUITY",
            sector: "real estate",
            industry: "reit—diversified",
          },
          observations: {
            history: {
              source: "yfinance",
              retrieved_at: NOW,
              as_of: NOW,
              sha256: DATA_SHA,
            },
            dividends: {
              source: "yfinance",
              retrieved_at: NOW,
              as_of: NOW,
              sha256: "d".repeat(64),
            },
          },
          auxiliary: {
            fii_fundamentals: {
              source: "https://www.fundsexplorer.com.br/funds/hglg11",
              retrieved_at: NOW,
              attempted_at: NOW,
              source_fetched_at: NOW,
              sha256: "e".repeat(64),
              status: "observed",
            },
          },
        },
      },
    ],
    meta: { total: 1, cache_hits: 0, computed: 1 },
    status: "complete",
    request_id: REQUEST_ID,
    request_provenance: {
      schema_version: 1,
      operation: "screen_stream",
      request_id: REQUEST_ID,
      request_canonical: JSON.stringify(canonicalize(payload)),
      request_sha256: requestSha(payload),
    },
    universe_provenance: [],
    fii_market_data: {
      us_rf: 0.04,
      us_erp: 0.05,
      selic: null,
      erp: 0.03,
      beta_re: null,
      perpetual_growth: 0.05,
      coe_10y: null,
      coe_5y: null,
      coe_damo: null,
      fetched_at: NOW,
      provenance: {
        us_rf: observedMarketEntry("synthetic:treasury"),
        us_erp: observedMarketEntry("synthetic:erp"),
        erp: observedMarketEntry("synthetic:crp"),
      },
    },
    _request_payload: payload,
    _request_key: stockSelectionRequestKey("screen", payload),
    _selection_payload: selectionPayload,
    _selection_key: stockSelectionSelectionKey(selectionPayload),
  };
  return bindQualityFIIIdentity(result);
}

function bindQualityFIIIdentity(result) {
  result.results[0].cache_identity = stockSelectionScreeningCacheIdentity(
    result.results[0],
    result._request_payload,
    result.fii_market_data
  );
  bindQualityResultProvenance(result.results[0]);
  return result;
}

function bindFIIOverrides(result) {
  const overrides = {
    coe_10y: 0.13,
    coe_5y: 0.125,
    coe_damo: 0.12,
    beta_re: 0.6,
    perpetual_growth: 0.04,
  };
  result._request_payload.fii_params = overrides;
  result._request_key = stockSelectionRequestKey("screen", result._request_payload);
  result.request_provenance.request_canonical = JSON.stringify(
    canonicalize(result._request_payload)
  );
  result.request_provenance.request_sha256 = requestSha(result._request_payload);
  Object.assign(result.fii_market_data, {
    ...overrides,
    provenance: {
      ...result.fii_market_data.provenance,
      coe_10y: { status: "user_override" },
      coe_5y: { status: "user_override" },
      coe_damo: { status: "user_override" },
      beta_re: { status: "user_override" },
      perpetual_growth: { status: "user_override" },
    },
  });
  Object.assign(result.results[0], {
    beta: overrides.beta_re,
    perpetual_growth: overrides.perpetual_growth,
    coe_10y: overrides.coe_10y,
    coe_5y: overrides.coe_5y,
    coe_damo: overrides.coe_damo,
  });
  const ratios = [];
  for (const suffix of ["10y", "5y", "damo"]) {
    const pv = publishedPositiveValue(
      fiiHModelPresentValue(
        result.results[0].annual_dividend,
        result.results[0][`coe_${suffix}`],
        overrides.perpetual_growth,
        result.results[0].dividend_growth,
        result.results[0].projection_years
      ),
      2
    );
    const ratio = publishedPositiveRatio(result.results[0].price, pv, 4);
    result.results[0][`pv_${suffix}`] = pv;
    result.results[0][`p_pv_${suffix}`] = ratio;
    ratios.push(ratio);
  }
  result.results[0].avg_p_pv = publishedPositiveAverage(ratios, 4);
  return bindQualityFIIIdentity(result);
}

describe("Quality selection cohort binding", () => {
  it("reconstructs the exact ordered deduplicated watchlist/index/manager union", () => {
    const selection = {
      watchlist: [{ ticker: "AAPL" }, "GOOGL"],
      sources: ["sp500", "fii:Kinea"],
    };
    const evidence = [
      { index: "sp500", tickers: ["AAPL", "MSFT", "BRK.B"] },
      {
        selected_managers: ["Kinea"],
        managers: { Kinea: ["MSFT", "HGLG11"] },
      },
    ];

    expect(stockSelectionSelectionCohort(selection, evidence)).toEqual([
      "AAPL",
      "GOOGL",
      "MSFT",
      "BRK.B",
      "HGLG11.SA",
    ]);
  });

  it("rejects omitted and injected request tickers despite a self-consistent result cohort", () => {
    const omitted = qualityFIIResult();
    omitted._selection_payload = {
      ...omitted._selection_payload,
      watchlist: ["HGLG11.SA", "AAPL"],
    };
    omitted._selection_key = stockSelectionSelectionKey(omitted._selection_payload);

    const injected = qualityFIIResult();
    injected._selection_payload = { ...injected._selection_payload, watchlist: [] };
    injected._selection_key = stockSelectionSelectionKey(injected._selection_payload);

    expect(validatePersistedQualityResult(omitted).valid).toBe(false);
    expect(validatePersistedQualityResult(injected).valid).toBe(false);
  });
});

function valuationErrorRow(ticker, type) {
  const diagnosticId = "abc123def456";
  return {
    ticker,
    type,
    model: "unavailable",
    signal: "unknown",
    warnings: [],
    error: `Valuation data is unavailable. Diagnostic ID: ${diagnosticId}.`,
    diagnostic_id: diagnosticId,
  };
}

function requireBrazilMarket(result) {
  result.market_data.br_country_risk = 0.02;
  result.market_data.br_risk_free_rate = 0.06;
  result.market_data.provenance.br_country_risk = observedMarketEntry(
    "https://example.invalid/country-risk.xlsx"
  );
  result.market_data.provenance.br_risk_free_rate = observedMarketEntry(
    "https://example.invalid/selic"
  );
}

function observedDataEntry(source, sha = DATA_SHA) {
  return {
    source,
    status: "observed",
    retrieved_at: NOW,
    as_of: NOW,
    sha256: sha,
  };
}

function qualityRow(type = "stock") {
  const keys = F_SCORE_CRITERION_KEYS[type];
  const score = Math.ceil(keys.length / 2);
  const row = {
    ticker: type === "financial" ? "JPM" : "AAPL",
    name: "Synthetic",
    type,
    price: 100,
    currency: "USD",
    statement_currency: "USD",
    warnings: [],
    error: null,
    cached_at: NOW,
    f_score: score,
    f_score_max: keys.length,
    f_breakdown: Object.fromEntries(keys.map((key, index) => [key, Number(index < score)])),
    data_provenance: {
      provider: "yfinance",
      ticker: type === "financial" ? "JPM" : "AAPL",
      denominations: { price_currency: "USD", statement_currency: "USD" },
      observations: Object.fromEntries(
        ["history", "financials", "balance_sheet", ...(type === "stock" ? ["cashflow"] : [])].map(
          (key) => [key, observedDataEntry("yfinance")]
        )
      ),
    },
  };
  return bindQualityRowIdentity(row);
}

function bindQualityRowIdentity(row, dataSource = row.data_provenance?.provider || "yfinance") {
  row.cache_identity = stockSelectionScreeningCacheIdentity(
    row,
    { data_source: dataSource, sma_periods: 3 },
    null
  );
  return bindQualityResultProvenance(row);
}

function qualityStockResult() {
  const payload = {
    tickers: ["AAPL"],
    force_refresh: false,
    fii_params: null,
    data_source: "yfinance",
    sma_periods: 3,
    index_universe_provenance: [],
    fii_manager_universe_provenance: null,
  };
  const selectionPayload = {
    watchlist: ["AAPL"],
    sources: [],
    dataSource: "yfinance",
    smaPeriods: 3,
  };
  return {
    results: [qualityRow()],
    meta: { total: 1, cache_hits: 0, computed: 1 },
    status: "complete",
    request_id: REQUEST_ID,
    request_provenance: {
      schema_version: 1,
      operation: "screen_stream",
      request_id: REQUEST_ID,
      request_canonical: JSON.stringify(canonicalize(payload)),
      request_sha256: requestSha(payload),
    },
    universe_provenance: [],
    fii_market_data: null,
    _request_payload: payload,
    _request_key: stockSelectionRequestKey("screen", payload),
    _selection_payload: selectionPayload,
    _selection_key: stockSelectionSelectionKey(selectionPayload),
  };
}

function sharadarSourceObservations(ticker, { beta = false, etf = false } = {}) {
  const target = ticker.replace(/\.SA$/, "");
  const entries = [
    {
      source: "SHARADAR/TICKERS",
      identity: { provider: "sharadar", table: "TICKERS", ticker: target },
      source_fetched_at: NOW,
      sha256: "1".repeat(64),
    },
    ...(etf
      ? []
      : [
          {
            source: "SHARADAR/SF1",
            identity: {
              provider: "sharadar",
              table: "SF1",
              ticker: target,
              dimension: "MRY",
            },
            source_fetched_at: NOW,
            sha256: "2".repeat(64),
          },
        ]),
    {
      source: `SHARADAR/${etf ? "SFP" : "SEP"}`,
      identity: {
        provider: "sharadar",
        table: etf ? "SFP" : "SEP",
        ticker: target,
        start: CURRENT_START,
      },
      source_fetched_at: NOW,
      sha256: "3".repeat(64),
    },
  ];
  if (beta) {
    entries.push(
      {
        source: "SHARADAR/SEP",
        identity: {
          provider: "sharadar",
          table: "SEP",
          ticker: target,
          start: BETA_START,
        },
        source_fetched_at: NOW,
        sha256: "4".repeat(64),
      },
      {
        source: "SHARADAR/SFP",
        identity: {
          provider: "sharadar",
          table: "SFP",
          ticker: "SPY",
          start: BETA_START,
        },
        source_fetched_at: NOW,
        sha256: "5".repeat(64),
      }
    );
  }
  return entries;
}

function sharadarObservations(entries, keys, { beta = false } = {}) {
  const metadata = entries.find((entry) => entry.identity.table === "TICKERS").identity;
  const sf1 = entries.find((entry) => entry.identity.table === "SF1")?.identity;
  const currentPrice = entries.find(
    (entry) =>
      ["SEP", "SFP"].includes(entry.identity.table) &&
      entry.identity.ticker !== "SPY" &&
      entry.identity.start === CURRENT_START
  ).identity;
  const observations = Object.fromEntries(
    keys.map((key) => [
      key,
      {
        ...observedDataEntry("sharadar"),
        source_identities: key === CURRENT_HISTORY_KEY ? [metadata, currentPrice] : [sf1],
      },
    ])
  );
  if (beta) {
    const betaPrice = entries.find(
      (entry) => entry.identity.table === "SEP" && entry.identity.start === BETA_START
    ).identity;
    const benchmark = entries.find((entry) => entry.identity.ticker === "SPY").identity;
    observations.info = {
      ...observedDataEntry("sharadar"),
      source_identities: [metadata, sf1, betaPrice, benchmark],
    };
  }
  return observations;
}

function sharadarValuationResult() {
  const result = valuationResult();
  const sourceObservations = sharadarSourceObservations("AAPL", { beta: true });
  result._request_payload.data_source = "sharadar";
  result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
  result.request_provenance.request_canonical = JSON.stringify(
    canonicalize(result._request_payload)
  );
  result.request_provenance.request_sha256 = requestSha(result._request_payload);
  result.results[0].data_provenance = {
    provider: "sharadar",
    ticker: "AAPL",
    denominations: { price_currency: "USD", statement_currency: "USD" },
    source_observation_schema_version: SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
    observations: sharadarObservations(
      sourceObservations,
      [CURRENT_HISTORY_KEY, "financials", "balance_sheet", "cashflow"],
      { beta: true }
    ),
    source_observations: sourceObservations,
  };
  return result;
}

describe("Stock Selection persisted result integrity", () => {
  it.each([
    ["sp500", 499, false],
    ["sp500", 500, true],
    ["sp500", 550, true],
    ["sp500", 551, false],
    ["nasdaq100", 99, false],
    ["nasdaq100", 100, true],
    ["nasdaq100", 110, true],
    ["nasdaq100", 111, false],
  ])("applies exact %s membership bound at %i", (index, count, expected) => {
    expect(isSupportedIndexMembershipCount(index, count)).toBe(expected);
  });

  it("rejects future timestamps on unavailable auxiliary provider evidence", () => {
    const result = qualityStockResult();
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    result.results[0].data_provenance.auxiliary = {
      fii_fundamentals: {
        source: "https://example.invalid/fundamentals",
        retrieved_at: future,
        attempted_at: future,
        source_fetched_at: null,
        sha256: null,
        status: "unavailable",
      },
    };
    bindQualityResultProvenance(result.results[0]);

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("requires exact FundsExplorer attempt identity on every successful FII quality row", () => {
    const missing = qualityFIIResult();
    delete missing.results[0].data_provenance.auxiliary;
    bindQualityResultProvenance(missing.results[0]);

    expect(validatePersistedQualityResult(missing).valid).toBe(false);

    const mismatched = qualityFIIResult();
    mismatched.results[0].data_provenance.auxiliary.fii_fundamentals.source =
      "https://www.fundsexplorer.com.br/funds/knri11";
    bindQualityResultProvenance(mismatched.results[0]);

    expect(validatePersistedQualityResult(mismatched).valid).toBe(false);

    const unavailable = qualityFIIResult();
    unavailable.results[0].data_provenance.auxiliary.fii_fundamentals = {
      source: "https://www.fundsexplorer.com.br/funds/hglg11",
      retrieved_at: NOW,
      attempted_at: NOW,
      source_fetched_at: null,
      sha256: null,
      status: "unavailable",
    };
    bindQualityResultProvenance(unavailable.results[0]);

    expect(validatePersistedQualityResult(unavailable)).toEqual({ valid: true, reason: null });
  });

  it.each([
    ["quality", "f_score_sma", 9, 18],
    ["growth", "eps_momentum", 0.1, 999_999],
  ])(
    "rejects a content-valid persisted stock row after its %s field is changed",
    async (_label, field, original, replacement) => {
      const result = qualityStockResult();
      result.results[0][field] = original;
      bindQualityResultProvenance(result.results[0]);

      expect(validatePersistedQualityResult(result)).toEqual({ valid: true, reason: null });
      expect(await verifyQualityResultHashes(result)).toBe(true);

      result.results[0][field] = replacement;

      expect(validatePersistedQualityResult(result).valid).toBe(false);
      expect(await verifyQualityResultHash(result.results[0])).toBe(false);
    }
  );

  it("rejects changed FII P/VP evidence even when the new value remains schema-valid", async () => {
    const result = qualityFIIResult();
    result.results[0].valor_patrimonial = 125;
    bindQualityResultProvenance(result.results[0]);

    expect(validatePersistedQualityResult(result)).toEqual({ valid: true, reason: null });
    expect(await verifyQualityResultHashes(result)).toBe(true);

    result.results[0].valor_patrimonial = 250;

    expect(validatePersistedQualityResult(result).valid).toBe(false);
    expect(await verifyQualityResultHash(result.results[0])).toBe(false);
  });

  it("rejects legacy persisted Quality rows without server result provenance", () => {
    const result = qualityStockResult();
    delete result.results[0].result_provenance;

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("binds B3 candidate hydration to affirmative provider asset identity", () => {
    const result = qualityFIIResult();
    expect(validateQualityResultRow(result.results[0])).toBe(true);

    delete result.results[0].data_provenance.asset_identity;
    expect(validateQualityResultRow(result.results[0])).toBe(false);

    result.results[0].data_provenance.asset_identity = {
      schema_version: 1,
      quote_type: "EQUITY",
      sector: "financial services",
      industry: "banks—diversified",
    };
    expect(validateQualityResultRow(result.results[0])).toBe(false);
  });

  it("accepts Financial Quality provenance without unused cash flow", () => {
    expect(validateQualityResultRow(qualityRow("financial"))).toBe(true);
  });

  it("binds statement denomination and rejects cross-currency price metrics", () => {
    const safe = qualityRow();
    safe.statement_currency = "EUR";
    safe.data_provenance.denominations.statement_currency = "EUR";
    bindQualityResultProvenance(safe);
    expect(validateQualityResultRow(safe)).toBe(true);

    safe.pe_ratio = 12;
    bindQualityResultProvenance(safe);
    expect(validateQualityResultRow(safe)).toBe(false);

    const forged = qualityRow();
    forged.data_provenance.denominations.statement_currency = "EUR";
    bindQualityResultProvenance(forged);
    expect(validateQualityResultRow(forged)).toBe(false);
  });

  it("requires cash flow provenance for non-financial stocks", () => {
    const row = qualityRow();
    delete row.data_provenance.observations.cashflow;

    expect(validateQualityResultRow(row)).toBe(false);
  });

  it.each([
    ["unknown", "bogus", []],
    ["none", "none", []],
    ["valuation", "ddm", ["dividends"]],
  ])(
    "does not let a %s model field weaken Quality statement provenance",
    (_label, model, extras) => {
      const row = qualityRow();
      row.model = model;
      row.data_provenance.observations = Object.fromEntries(
        ["history", ...extras].map((key) => [key, observedDataEntry("yfinance")])
      );

      expect(validateQualityResultRow(row)).toBe(false);
    }
  );

  it.each(["financials", "balance_sheet"])(
    "requires consumed %s provenance for Financial Quality rows",
    (requiredObservation) => {
      const row = qualityRow("financial");
      delete row.data_provenance.observations[requiredObservation];

      expect(validateQualityResultRow(row)).toBe(false);
    }
  );

  it("rejects non-canonical F-score criterion keys", () => {
    const row = qualityRow("financial");
    row.f_breakdown = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`criterion_${index + 1}`, Number(index < 5)])
    );

    expect(validateQualityResultRow(row)).toBe(false);
  });

  it("rejects the same model-field bypass at the complete persisted-result boundary", () => {
    const result = qualityStockResult();
    result.results[0].model = "bogus";
    result.results[0].data_provenance.observations = {
      history: observedDataEntry("yfinance"),
    };

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("accepts complete versioned Sharadar raw lineage", () => {
    const row = qualityRow();
    const sourceObservations = sharadarSourceObservations(row.ticker);
    row.data_provenance = {
      provider: "sharadar",
      ticker: row.ticker,
      denominations: { price_currency: "USD", statement_currency: "USD" },
      source_observation_schema_version: SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
      observations: sharadarObservations(sourceObservations, [
        CURRENT_HISTORY_KEY,
        "financials",
        "balance_sheet",
        "cashflow",
      ]),
      source_observations: sourceObservations,
    };
    bindQualityRowIdentity(row, "sharadar");

    expect(validateQualityResultRow(row)).toBe(true);
  });

  it("accepts the plug-in identity in Sharadar and FII provenance", () => {
    const providerPlugin = {
      id: "meridian-provider-sharadar",
      version: "1.0.0",
      contract_version: "1",
      contract_revision: "a".repeat(64),
    };
    const row = qualityRow();
    const sourceObservations = sharadarSourceObservations(row.ticker);
    row.data_provenance = {
      provider: "sharadar",
      ticker: row.ticker,
      denominations: { price_currency: "USD", statement_currency: "USD" },
      source_observation_schema_version: SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
      observations: sharadarObservations(sourceObservations, [
        CURRENT_HISTORY_KEY,
        "financials",
        "balance_sheet",
        "cashflow",
      ]),
      source_observations: sourceObservations,
      provider_plugin: providerPlugin,
    };
    bindQualityRowIdentity(row, "sharadar");
    const fii = qualityFIIResult();
    fii.results[0].data_provenance.auxiliary.fii_fundamentals.provider_plugin = {
      ...providerPlugin,
      id: "meridian-provider-fii",
    };
    bindQualityResultProvenance(fii.results[0]);
    const valuation = sharadarValuationResult();
    valuation.results[0].data_provenance.provider_plugin = providerPlugin;

    expect(validateQualityResultRow(row)).toBe(true);
    expect(validatePersistedQualityResult(fii).valid).toBe(true);
    expect(validatePersistedValuationResult(valuation).valid).toBe(true);
  });

  it("binds Sharadar momentum lineage to the exact analysis-period request", () => {
    const row = qualityRow();
    const sourceObservations = sharadarSourceObservations(row.ticker);
    const metadata = sourceObservations.find(
      (entry) => entry.identity.table === "TICKERS"
    ).identity;
    const momentumKey = 'history:{"auto_adjust":false,"interval":"1mo","period":"3y","timeout":10}';
    const momentumIdentity = {
      provider: "sharadar",
      table: "SEP",
      ticker: row.ticker,
      start: shiftUtcDate(NOW, { years: -3, days: -7 }),
    };
    sourceObservations.push({
      source: "SHARADAR/SEP",
      identity: momentumIdentity,
      source_fetched_at: NOW,
      sha256: "6".repeat(64),
    });
    row.data_provenance = {
      provider: "sharadar",
      ticker: row.ticker,
      denominations: { price_currency: "USD", statement_currency: "USD" },
      source_observation_schema_version: SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
      observations: {
        ...sharadarObservations(sourceObservations, [
          CURRENT_HISTORY_KEY,
          "financials",
          "balance_sheet",
          "cashflow",
        ]),
        [momentumKey]: {
          ...observedDataEntry("sharadar"),
          source_identities: [metadata, momentumIdentity],
        },
      },
      source_observations: sourceObservations,
    };
    bindQualityRowIdentity(row, "sharadar");

    expect(validateQualityResultRow(row)).toBe(true);

    row.cache_identity.sma_periods = 10;
    bindQualityResultProvenance(row);
    expect(validateQualityResultRow(row)).toBe(false);
  });

  it.each([
    "missing_version",
    "missing_dimension",
    "missing_start",
    "missing_tickers",
    "missing_sf1",
    "missing_sep",
  ])("rejects incomplete Sharadar Quality raw lineage: %s", (mutation) => {
    const row = qualityRow();
    const sourceObservations = sharadarSourceObservations(row.ticker);
    row.data_provenance = {
      provider: "sharadar",
      ticker: row.ticker,
      denominations: { price_currency: "USD", statement_currency: "USD" },
      source_observation_schema_version: SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
      observations: sharadarObservations(sourceObservations, [
        CURRENT_HISTORY_KEY,
        "financials",
        "balance_sheet",
        "cashflow",
      ]),
      source_observations: sourceObservations,
    };
    if (mutation === "missing_version") {
      delete row.data_provenance.source_observation_schema_version;
    } else if (mutation === "missing_dimension") {
      delete row.data_provenance.source_observations.find((entry) => entry.identity.table === "SF1")
        .identity.dimension;
    } else if (mutation === "missing_start") {
      delete row.data_provenance.source_observations.find((entry) => entry.identity.table === "SEP")
        .identity.start;
    } else {
      const table = mutation.replace("missing_", "").toUpperCase();
      row.data_provenance.source_observations = row.data_provenance.source_observations.filter(
        (entry) => entry.identity.table !== table
      );
    }

    expect(validateQualityResultRow(row)).toBe(false);
  });

  it("rejects Valuation lineage without the raw SPY beta query", () => {
    const result = sharadarValuationResult();
    result.results[0].data_provenance.source_observations =
      result.results[0].data_provenance.source_observations.filter(
        (entry) => !(entry.identity.table === "SFP" && entry.identity.ticker === "SPY")
      );

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("accepts an end-of-month Sharadar beta start reconstructed backward from the request date", () => {
    const result = sharadarValuationResult();
    const fetchedAt = "2026-04-30T12:00:00.000Z";
    const betaEntries = result.results[0].data_provenance.source_observations.filter(
      (entry) =>
        (entry.identity.table === "SEP" && entry.identity.start === BETA_START) ||
        (entry.identity.table === "SFP" && entry.identity.ticker === "SPY")
    );
    for (const entry of betaEntries) {
      entry.identity.start = "2021-02-28";
      entry.source_fetched_at = fetchedAt;
    }
    result.source_fetched_at = fetchedAt;

    expect(validatePersistedValuationResult(result)).toEqual({ valid: true, reason: null });
  });

  it.each([CURRENT_START, BETA_START])(
    "rejects Valuation lineage without a distinct target SEP query",
    (start) => {
      const result = sharadarValuationResult();
      result.results[0].data_provenance.source_observations =
        result.results[0].data_provenance.source_observations.filter(
          (entry) => !(entry.identity.table === "SEP" && entry.identity.start === start)
        );

      expect(validatePersistedValuationResult(result).valid).toBe(false);
    }
  );

  it.each(["current_beta", "current_momentum", "momentum_beta"])(
    "rejects Sharadar price queries bound to the wrong semantic role: %s",
    (swap) => {
      const result = sharadarValuationResult();
      const provenance = result.results[0].data_provenance;
      const metadata = provenance.source_observations.find(
        (entry) => entry.identity.table === "TICKERS"
      ).identity;
      const momentumIdentity = {
        provider: "sharadar",
        table: "SEP",
        ticker: "AAPL",
        start: MOMENTUM_START,
      };
      provenance.observations[MOMENTUM_HISTORY_KEY] = {
        ...observedDataEntry("sharadar"),
        source_identities: [metadata, momentumIdentity],
      };
      provenance.source_observations.push({
        source: "SHARADAR/SEP",
        identity: momentumIdentity,
        source_fetched_at: NOW,
        sha256: "6".repeat(64),
      });

      const currentSources = provenance.observations[CURRENT_HISTORY_KEY].source_identities;
      const momentumSources = provenance.observations[MOMENTUM_HISTORY_KEY].source_identities;
      const betaSources = provenance.observations.info.source_identities;
      const currentIndex = currentSources.findIndex((identity) => identity.table === "SEP");
      const momentumIndex = momentumSources.findIndex((identity) => identity.table === "SEP");
      const betaIndex = betaSources.findIndex((identity) => identity.table === "SEP");
      if (swap === "current_beta") {
        [currentSources[currentIndex], betaSources[betaIndex]] = [
          betaSources[betaIndex],
          currentSources[currentIndex],
        ];
      } else if (swap === "current_momentum") {
        [currentSources[currentIndex], momentumSources[momentumIndex]] = [
          momentumSources[momentumIndex],
          currentSources[currentIndex],
        ];
      } else {
        [momentumSources[momentumIndex], betaSources[betaIndex]] = [
          betaSources[betaIndex],
          momentumSources[momentumIndex],
        ];
      }

      expect(validatePersistedValuationResult(result).valid).toBe(false);
    }
  );

  it("rejects unbound Sharadar evidence that no derived observation consumed", () => {
    const row = qualityRow();
    const sourceObservations = sharadarSourceObservations(row.ticker);
    row.data_provenance = {
      provider: "sharadar",
      ticker: row.ticker,
      source_observation_schema_version: SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
      observations: sharadarObservations(sourceObservations, [
        CURRENT_HISTORY_KEY,
        "financials",
        "balance_sheet",
        "cashflow",
      ]),
      source_observations: [
        ...sourceObservations,
        {
          source: "SHARADAR/SFP",
          identity: {
            provider: "sharadar",
            table: "SFP",
            ticker: "SPY",
            start: "2019-01-01",
          },
          source_fetched_at: NOW,
          sha256: "9".repeat(64),
        },
      ],
    };

    expect(validateQualityResultRow(row)).toBe(false);
  });

  it("rejects a bound Sharadar beta pair that Quality never consumed", () => {
    const row = qualityRow();
    const sourceObservations = sharadarSourceObservations(row.ticker, { beta: true });
    row.data_provenance = {
      provider: "sharadar",
      ticker: row.ticker,
      source_observation_schema_version: SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
      observations: sharadarObservations(
        sourceObservations,
        [CURRENT_HISTORY_KEY, "financials", "balance_sheet", "cashflow"],
        { beta: true }
      ),
      source_observations: sourceObservations,
    };

    expect(validateQualityResultRow(row)).toBe(false);
  });

  it("accepts only publication-safe row diagnostics", () => {
    const syntheticPath = "/Users/" + "example/private/provider.json";
    const safe = bindQualityResultProvenance({
      ticker: "AAPL",
      type: "stock",
      warnings: [],
      error: "Screening inputs are unavailable. Diagnostic ID: abc123def456.",
      diagnostic_id: "abc123def456",
    });

    expect(validateQualityResultRow(safe)).toBe(true);
    expect(
      validateQualityResultRow({
        ...safe,
        error: `${syntheticPath} failed. Diagnostic ID: abc123def456.`,
      })
    ).toBe(false);
  });

  it.each([
    ["sector", { malformed: true }],
    ["segmento", "x".repeat(201)],
    ["gestor", "Manager\nInjected"],
  ])("rejects unsafe quality display metadata in %s", (field, value) => {
    const result = valuationResult().results[0];
    result.f_score = 10;
    result.f_score_max = 18;
    result.f_breakdown = Object.fromEntries(
      Array.from({ length: 18 }, (_, index) => [`criterion_${index + 1}`, Number(index < 10)])
    );
    result[field] = value;

    expect(validateQualityResultRow(result)).toBe(false);
  });

  it("accepts a structurally valid exact-request valuation result", async () => {
    const result = valuationResult();
    expect(validatePersistedValuationResult(result).valid).toBe(true);
    expect(await verifyStockSelectionRequestHash(result)).toBe(true);
  });

  it("rejects forged or cross-currency statement evidence for an FCFE row", () => {
    const crossCurrency = valuationResult();
    crossCurrency.results[0].statement_currency = "EUR";
    crossCurrency.results[0].data_provenance.denominations.statement_currency = "EUR";
    expect(validatePersistedValuationResult(crossCurrency).valid).toBe(false);

    const forged = valuationResult();
    forged.results[0].data_provenance.denominations.statement_currency = "EUR";
    expect(validatePersistedValuationResult(forged).valid).toBe(false);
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
      {
        status: "unavailable",
        diagnostic_id: "abcdef123456",
        fetched_at: null,
        provenance: {},
      },
      "null",
      null,
    ],
    ["observed", { status: "observed", provenance: {} }, "string", "not-a-list"],
  ])(
    "rejects %s market data with %s valuation results without throwing",
    (_marketStatus, marketData, _rowShape, rows) => {
      const result = { market_data: marketData };
      if (rows !== undefined) result.results = rows;

      expect(validatePersistedValuationResult(result)).toEqual({
        valid: false,
        reason: "Results are not a list.",
      });
    }
  );

  it.each([
    [
      "undervalued_threshold",
      null,
      'Valuation request field "undervalued_threshold" must be a finite number greater than 0.',
    ],
    [
      "overvalued_threshold",
      2,
      'Valuation request field "overvalued_threshold" must be a finite number less than 2.',
    ],
    [
      "scenarios_enabled",
      "true",
      'Valuation request field "scenarios_enabled" must be true or false.',
    ],
    [
      "projection_years",
      5.5,
      'Valuation request field "projection_years" must be an integer from 1 to 50.',
    ],
    [
      "perpetual_growth_rate",
      0.11,
      'Valuation request field "perpetual_growth_rate" must be a finite decimal from -0.05 to 0.10.',
    ],
    [
      "br_growth_rate",
      0.21,
      'Valuation request field "br_growth_rate" must be a finite decimal from -0.05 to 0.20.',
    ],
  ])("identifies the exact malformed Valuation request field: %s", (field, value, reason) => {
    const result = valuationResult();
    result._request_payload[field] = value;

    expect(validatePersistedValuationResult(result)).toEqual({ valid: false, reason });
  });

  it("identifies inverted Valuation request thresholds", () => {
    const result = valuationResult();
    result._request_payload.undervalued_threshold = 1.2;
    result._request_payload.overvalued_threshold = 1.1;

    expect(validatePersistedValuationResult(result)).toEqual({
      valid: false,
      reason:
        'Valuation request field "undervalued_threshold" must be less than "overvalued_threshold".',
    });
  });

  it.each([
    [
      'Saved quality field "meta" must be an object.',
      (result) => {
        result.meta = null;
      },
    ],
    [
      'Saved quality field "meta.total" must be a non-negative integer.',
      (result) => {
        result.meta.total = -1;
      },
    ],
    [
      'Saved quality field "meta.cache_hits" must be a non-negative integer.',
      (result) => {
        result.meta.cache_hits = -1;
      },
    ],
    [
      'Saved quality field "meta.computed" must be a non-negative integer.',
      (result) => {
        result.meta.computed = -1;
      },
    ],
    [
      'Saved quality counters must satisfy "meta.cache_hits + meta.computed = meta.total".',
      (result) => {
        result.meta.computed = 0;
      },
    ],
    [
      'Saved quality field "meta.total" must equal the number of result rows.',
      (result) => {
        result.meta = { total: 2, cache_hits: 1, computed: 1 };
      },
    ],
    [
      'Saved quality field "_request_key" must match "_request_payload".',
      (result) => {
        result._request_key = "mismatch";
      },
    ],
    [
      'Saved quality field "_selection_payload" must be an object.',
      (result) => {
        result._selection_payload = null;
      },
    ],
    [
      'Saved quality field "_selection_key" must match "_selection_payload".',
      (result) => {
        result._selection_key = "mismatch";
      },
    ],
    [
      'Saved quality fields "_selection_payload" and "_request_payload" must agree on tickers, provider, and analysis periods.',
      (result) => {
        result._selection_payload.watchlist = ["MSFT"];
        result._selection_key = stockSelectionSelectionKey(result._selection_payload);
      },
    ],
    [
      'Saved quality field "_request_payload.tickers" must match the result row order and provider identity.',
      (result) => {
        result._selection_payload.watchlist = ["MSFT"];
        result._selection_key = stockSelectionSelectionKey(result._selection_payload);
        result._request_payload.tickers = ["MSFT"];
        result._request_key = stockSelectionRequestKey("screen", result._request_payload);
      },
    ],
    [
      'Saved quality field "request_id" must match "request_provenance.request_id".',
      (result) => {
        result.request_id = "22222222-2222-4222-8222-222222222222";
      },
    ],
    [
      'Saved quality field "request_provenance" must contain the complete screening request identity.',
      (result) => {
        result.request_provenance.operation = "valuation";
      },
    ],
    [
      'Saved quality field "universe_provenance" must match the selected universe evidence.',
      (result) => {
        result.universe_provenance = [{ source: "forged" }];
      },
    ],
    [
      'Every saved quality field "results[].cached_at" must be a valid non-future timestamp.',
      (result) => {
        result.results[0].cached_at = "not-a-timestamp";
      },
    ],
  ])("identifies the exact invalid saved Quality invariant: %s", (reason, mutate) => {
    const result = qualityStockResult();
    mutate(result);

    expect(validatePersistedQualityResult(result)).toEqual({ valid: false, reason });
  });

  it("identifies exact invalid saved FII market data", () => {
    const result = qualityFIIResult();
    result.fii_market_data = null;

    expect(validatePersistedQualityResult(result)).toEqual({
      valid: false,
      reason:
        'Saved quality field "fii_market_data" must match the requested FII cohort and inputs.',
    });
  });

  it.each([
    [
      'Saved valuation field "market_data" must satisfy its status-specific provenance contract.',
      (result) => {
        result.market_data = null;
      },
    ],
    [
      'Saved valuation field "source_fetched_at" must be a valid non-future timestamp.',
      (result) => {
        result.source_fetched_at = "not-a-timestamp";
      },
    ],
    [
      'Saved valuation field "source_fetched_at" must equal the oldest result-defining source timestamp.',
      (result) => {
        result.source_fetched_at = new Date(Date.now() - 60_000).toISOString();
      },
    ],
    [
      'Saved valuation field "_request_key" must match "_request_payload".',
      (result) => {
        result._request_key = "mismatch";
      },
    ],
    [
      'Saved valuation field "_request_payload.tickers" must match the result row order and provider identity.',
      (result) => {
        result._request_payload.tickers = ["MSFT"];
        result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
      },
    ],
    [
      'Saved valuation field "request_id" must match "request_provenance.request_id".',
      (result) => {
        result.request_id = "22222222-2222-4222-8222-222222222222";
      },
    ],
    [
      'Saved valuation field "request_provenance" must contain the complete valuation request identity.',
      (result) => {
        result.request_provenance.operation = "screen_stream";
      },
    ],
  ])("identifies the exact invalid saved Valuation invariant: %s", (reason, mutate) => {
    const result = valuationResult();
    mutate(result);

    expect(validatePersistedValuationResult(result)).toEqual({ valid: false, reason });
  });

  it("rejects a valuation row whose beta and market inputs do not reproduce its CoE", () => {
    const result = valuationResult();
    result.results[0].beta = 9;

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects status-discriminated valuation market envelopes with injected fields", () => {
    const result = valuationResult();
    result._request_payload.tickers = ["PETR4.SA"];
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results = [valuationErrorRow("PETR4.SA", "stock")];
    result.market_data = {
      status: "not_required",
      fetched_at: null,
      provenance: { forged: true },
      us_risk_free_rate: 0.99,
    };

    expect(validatePersistedValuationResult(result).valid).toBe(false);

    result.market_data = {
      status: "unavailable",
      diagnostic_id: "not-a-diagnostic",
      fetched_at: null,
      provenance: {},
    };
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects observed valuation market data without complete SELIC evidence", () => {
    const result = valuationResult();
    delete result.market_data.provenance.br_risk_free_rate;

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("accepts an exact-request Quality FII result with bound market assumptions", async () => {
    const result = qualityFIIResult();

    expect(validatePersistedQualityResult(result)).toEqual({ valid: true, reason: null });
    expect(await verifyStockSelectionRequestHash(result)).toBe(true);
  });

  it.each([
    ["missing", (row) => delete row.cache_identity],
    ["obsolete schema", (row) => (row.cache_identity.schema_version -= 1)],
    ["obsolete algorithm", (row) => (row.cache_identity.algorithm_version = "obsolete")],
    ["wrong ticker", (row) => (row.cache_identity.ticker = "AAPL")],
    ["wrong provider", (row) => (row.cache_identity.data_source = "sharadar")],
    ["wrong SMA", (row) => (row.cache_identity.sma_periods = 4)],
    ["wrong FII inputs", (row) => (row.cache_identity.fii_params.beta_re = 0.9)],
    ["extra field", (row) => (row.cache_identity.unbound = true)],
  ])("rejects a persisted Quality row with %s screening identity", (_label, mutate) => {
    const result = qualityFIIResult();
    mutate(result.results[0]);

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("distinguishes an intact obsolete Quality result from a malformed identity mutation", () => {
    const obsolete = qualityFIIResult();
    obsolete.results[0].cache_identity.algorithm_version = "stock-selection-obsolete";
    bindQualityResultProvenance(obsolete.results[0]);

    expect(isObsoletePersistedQualityResult(obsolete)).toBe(true);

    const tampered = qualityFIIResult();
    tampered.results[0].cache_identity.algorithm_version = "stock-selection-obsolete";

    expect(isObsoletePersistedQualityResult(tampered)).toBe(false);
  });

  it("accepts an automatic Quality FII model bound to the exact provider beta", () => {
    const result = qualityFIIResult();
    Object.assign(result.fii_market_data, {
      us_rf: 0.043,
      us_erp: 0.055,
      erp: 0.035,
    });
    Object.assign(result.results[0], {
      beta: 0.71234,
      coe_damo: 0.117179,
    });
    result.results[0].pv_damo = publishedPositiveValue(
      fiiHModelPresentValue(
        result.results[0].annual_dividend,
        result.results[0].coe_damo,
        result.results[0].perpetual_growth,
        result.results[0].dividend_growth,
        result.results[0].projection_years
      ),
      2
    );
    result.results[0].p_pv_damo = publishedPositiveRatio(
      result.results[0].price,
      result.results[0].pv_damo,
      4
    );
    result.results[0].avg_p_pv = result.results[0].p_pv_damo;
    bindQualityFIIIdentity(result);

    expect(validatePersistedQualityResult(result)).toEqual({ valid: true, reason: null });
  });

  it("accepts exact six-decimal CoE publication at a decimal half boundary", () => {
    const result = bindFIIOverrides(qualityFIIResult());
    const rawOverride = 0.1234565;
    const publishedOverride = publishedFiniteValue(rawOverride, 6);
    result._request_payload.fii_params.coe_damo = rawOverride;
    result._request_key = stockSelectionRequestKey("screen", result._request_payload);
    result.request_provenance.request_canonical = JSON.stringify(
      canonicalize(result._request_payload)
    );
    result.request_provenance.request_sha256 = requestSha(result._request_payload);
    result.fii_market_data.coe_damo = rawOverride;
    result.results[0].coe_damo = publishedOverride;
    result.results[0].pv_damo = publishedPositiveValue(
      fiiHModelPresentValue(
        result.results[0].annual_dividend,
        publishedOverride,
        result.results[0].perpetual_growth,
        result.results[0].dividend_growth,
        result.results[0].projection_years
      ),
      2
    );
    result.results[0].p_pv_damo = publishedPositiveRatio(
      result.results[0].price,
      result.results[0].pv_damo,
      4
    );
    result.results[0].avg_p_pv = publishedPositiveAverage(
      [result.results[0].p_pv_10y, result.results[0].p_pv_5y, result.results[0].p_pv_damo],
      4
    );
    bindQualityFIIIdentity(result);

    expect(publishedOverride).toBe(0.123457);
    expect(validatePersistedQualityResult(result)).toEqual({ valid: true, reason: null });
  });

  it("accepts unavailable dividends only when Quality publishes no dividend valuation", () => {
    const unavailable = {
      status: "unavailable",
      source: "yfinance",
      retrieved_at: NOW,
      as_of: null,
      sha256: DATA_SHA,
      rows: 0,
    };
    const quality = qualityFIIResult();
    quality.results[0].data_provenance.observations.dividends = unavailable;
    expect(validatePersistedQualityResult(quality).valid).toBe(false);
    Object.assign(quality.results[0], {
      annual_dividend: null,
      dividend_growth: null,
      perpetual_growth: null,
      projection_years: null,
      coe_damo: null,
      pv_damo: null,
      p_pv_damo: null,
      avg_p_pv: null,
    });
    bindQualityResultProvenance(quality.results[0]);
    expect(validatePersistedQualityResult(quality).valid).toBe(true);

    const valuation = valuationResult();
    valuation.results[0].data_provenance.observations.dividends = unavailable;
    expect(validatePersistedValuationResult(valuation).valid).toBe(true);

    valuation.results[0].data_provenance.observations.cashflow = unavailable;
    expect(validatePersistedValuationResult(valuation).valid).toBe(false);
  });

  it.each(["us_rf", "us_erp"])(
    "rejects a forged-fresh Quality FII timestamp over older %s evidence",
    (source) => {
      const result = qualityFIIResult();
      result.fii_market_data.provenance[source].source_fetched_at = new Date(
        Date.now() - 48 * 60 * 60 * 1000
      ).toISOString();

      expect(validatePersistedQualityResult(result).valid).toBe(false);
    }
  );

  it("accepts the exact oldest Quality FII source timestamp", () => {
    const result = qualityFIIResult();
    const old = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
    result.fii_market_data.provenance.erp.source_fetched_at = old;
    result.fii_market_data.fetched_at = old;
    bindQualityFIIIdentity(result);

    expect(validatePersistedQualityResult(result)).toEqual({ valid: true, reason: null });
  });

  it("binds explicit Quality FII model overrides to summary, rows, and provenance", async () => {
    const result = bindFIIOverrides(qualityFIIResult());

    expect(validatePersistedQualityResult(result)).toEqual({ valid: true, reason: null });
    expect(await verifyStockSelectionRequestHash(result)).toBe(true);
  });

  it.each([0.59996, 0.60004])("rejects a near-but-non-exact Quality FII row beta %s", (beta) => {
    const result = bindFIIOverrides(qualityFIIResult());
    result.results[0].beta = beta;

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it.each([
    ["summary beta", (result) => (result.fii_market_data.beta_re = 0.9)],
    ["row beta", (result) => (result.results[0].beta = 0.5)],
    ["summary CoE", (result) => (result.fii_market_data.coe_damo = 0.11)],
    ["row CoE", (result) => (result.results[0].coe_damo = 0.119)],
    ["perpetual growth", (result) => (result.fii_market_data.perpetual_growth = 0.05)],
    ["override provenance", (result) => delete result.fii_market_data.provenance.beta_re],
  ])("rejects a Quality FII result with mismatched %s", (_label, mutate) => {
    const result = bindFIIOverrides(qualityFIIResult());
    mutate(result);

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("accepts observed Brazil evidence for a typed Brazilian error row", () => {
    const result = valuationResult();
    result._request_payload.tickers = ["PETR4.SA"];
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results = [valuationErrorRow("PETR4.SA", "stock")];
    requireBrazilMarket(result);

    expect(validatePersistedValuationResult(result)).toEqual({ valid: true, reason: null });
  });

  it("rejects a persisted Sharadar cohort with an unsupported Brazilian alias", () => {
    const result = valuationResult();
    result._request_payload.tickers = ["AAPL.SA"];
    result._request_payload.data_source = "sharadar";
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results = [valuationErrorRow("AAPL.SA", "unknown")];
    result.market_data = { status: "not_required", fetched_at: null, provenance: {} };

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("keeps valid US rows when a typed Brazilian row fails after market acquisition", () => {
    const result = valuationResult();
    result._request_payload.tickers.push("PETR4.SA");
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results.push(valuationErrorRow("PETR4.SA", "stock"));
    requireBrazilMarket(result);

    expect(validatePersistedValuationResult(result)).toEqual({ valid: true, reason: null });
  });

  it("keeps Brazil market inputs unnecessary for an unresolved Brazilian ticker", () => {
    const result = valuationResult();
    result._request_payload.tickers = ["PETR4.SA"];
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results = [valuationErrorRow("PETR4.SA", "unknown")];
    result.market_data = { status: "not_required", fetched_at: null, provenance: {} };

    expect(validatePersistedValuationResult(result)).toEqual({ valid: true, reason: null });
  });

  it.each([
    [
      "negative zero",
      '{"br_growth_rate":0.05,"data_source":"yfinance","model_overrides":{},"overvalued_threshold":1.15,"perpetual_growth_rate":-0.0,"projection_years":5,"scenarios_enabled":true,"tickers":["AAPL"],"undervalued_threshold":0.85}',
      "4259bd97b1f123c57e5a903f66fb62b0db11af9870758a980eb9aaf1c59c5255",
    ],
    [
      "integer-valued float",
      '{"br_growth_rate":0.05,"data_source":"yfinance","model_overrides":{},"overvalued_threshold":1.0,"perpetual_growth_rate":0.02,"projection_years":5,"scenarios_enabled":true,"tickers":["AAPL"],"undervalued_threshold":0.85}',
      "13880bc11848888e19afb0ac7e0052ffa078c7c25793d0bfc8040a0a21602f8f",
    ],
    [
      "small exponent",
      '{"br_growth_rate":0.05,"data_source":"yfinance","model_overrides":{},"overvalued_threshold":1.15,"perpetual_growth_rate":1e-06,"projection_years":5,"scenarios_enabled":true,"tickers":["AAPL"],"undervalued_threshold":0.85}',
      "8f88ccdda8a4c2469e263d91ff4704890ff4bf63a53af327c6420fc65d56128a",
    ],
    [
      "alternate exponent spelling",
      '{"br_growth_rate":0.05,"data_source":"yfinance","model_overrides":{},"overvalued_threshold":1.15,"perpetual_growth_rate":1e-05,"projection_years":5,"scenarios_enabled":true,"tickers":["AAPL"],"undervalued_threshold":0.85}',
      "753e1a8555349eecdcaa7a0f9ac365e0fce8098ef0dbca1726023d7c2db22c15",
    ],
  ])("verifies the server's exact canonical bytes for %s", async (_label, canonical, digest) => {
    const result = valuationResult();
    result._request_payload = JSON.parse(canonical);
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.request_provenance.request_canonical = canonical;
    result.request_provenance.request_sha256 = digest;

    Object.assign(result.results[0], {
      type: "etf",
      model: "none",
      statement_currency: null,
      signal: "n/a",
      fair_value: null,
      price_to_fair_value: null,
      beta: null,
      cost_of_equity: null,
      fcfe: null,
      fcfe_growth: null,
      fcfe_shares: null,
      net_income: null,
      fair_value_bear: null,
      pfv_bear: null,
      fair_value_bull: null,
      pfv_bull: null,
    });
    result.results[0].data_provenance.denominations.statement_currency = null;

    expect(validatePersistedValuationResult(result).valid).toBe(true);
    expect(await verifyStockSelectionRequestHash(result)).toBe(true);
  });

  it.each(["beta", "fcfe", "net_income"])(
    "rejects a successful FCFE row missing required %s",
    (field) => {
      const result = valuationResult();
      result.results[0][field] = null;
      expect(validatePersistedValuationResult(result).valid).toBe(false);
    }
  );

  it.each([
    ["fcfe", 8],
    ["fcfe_growth", 0.03],
    ["fcfe_shares", 2],
  ])("rejects FCFE %s mutations bound to stale model values", (field, value) => {
    const result = valuationResult();
    result.results[0][field] = value;

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects rebound FCFE base and scenario values that disagree with model evidence", () => {
    const result = valuationResult();
    Object.assign(result.results[0], {
      fair_value: 200,
      price_to_fair_value: 0.5,
      signal: "undervalued",
      fair_value_bear: 180,
      pfv_bear: 0.556,
    });

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it.each([
    ["ddm", "annual_dividend", { annual_dividend: null }],
    [
      "excess_return",
      "normalized_roe",
      {
        book_value_per_share: 50,
        normalized_roe: null,
        roe: 0.12,
        excess_return_spread: 0.03,
      },
    ],
  ])("rejects a successful %s row missing required %s", (model, field, inputs) => {
    const result = valuationResult();
    result._request_payload.model_overrides = { AAPL: model };
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    Object.assign(result.results[0], { model, ...inputs });

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("requires additive retention evidence and positive projected book value", () => {
    const result = valuationResult();
    result._request_payload.model_overrides = { AAPL: "excess_return" };
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    Object.assign(result.results[0], {
      type: "financial",
      model: "excess_return",
      price: 50,
      fair_value: 50,
      price_to_fair_value: 1,
      signal: "fair",
      cost_of_equity: 0.09,
      book_value_per_share: 50,
      normalized_roe: 0.09,
      retention_ratio: 0.5,
      roe: 0.09,
      excess_return_spread: 0,
      fcfe: null,
      fcfe_growth: null,
      fcfe_shares: null,
      net_income: null,
      fair_value_bear: null,
      pfv_bear: null,
      fair_value_bull: null,
      pfv_bull: null,
    });

    expect(validatePersistedValuationResult(result).valid).toBe(true);

    result.results[0].retention_ratio = null;
    expect(validatePersistedValuationResult(result).valid).toBe(false);

    result.results[0].retention_ratio = 1;
    result.results[0].normalized_roe = -2;
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("reconstructs excess-return fair value from the published model inputs", () => {
    const result = valuationResult();
    result._request_payload.model_overrides = { AAPL: "excess_return" };
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    Object.assign(result.results[0], {
      type: "financial",
      model: "excess_return",
      price: 50,
      fair_value: 50,
      price_to_fair_value: 1,
      signal: "fair",
      cost_of_equity: 0.09,
      book_value_per_share: 50,
      normalized_roe: 0.09,
      retention_ratio: 0.5,
      roe: 0.09,
      excess_return_spread: 0,
      fcfe: null,
      fcfe_growth: null,
      fcfe_shares: null,
      net_income: null,
      fair_value_bear: null,
      pfv_bear: null,
      fair_value_bull: null,
      pfv_bull: null,
    });

    expect(validatePersistedValuationResult(result).valid).toBe(true);

    result.results[0].fair_value = 60;
    result.results[0].price_to_fair_value = 0.833;
    result.results[0].signal = "undervalued";
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects an excess-return spread inconsistent with published ROE and CoE", () => {
    const result = valuationResult();
    result._request_payload.model_overrides = { AAPL: "excess_return" };
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    Object.assign(result.results[0], {
      type: "financial",
      model: "excess_return",
      price: 50,
      fair_value: 50,
      price_to_fair_value: 1,
      signal: "fair",
      cost_of_equity: 0.09,
      book_value_per_share: 50,
      normalized_roe: 0.09,
      retention_ratio: 0.5,
      roe: 0.09,
      excess_return_spread: 0,
      fcfe: null,
      fcfe_growth: null,
      fcfe_shares: null,
      net_income: null,
      fair_value_bear: null,
      pfv_bear: null,
      fair_value_bull: null,
      pfv_bull: null,
    });

    expect(validatePersistedValuationResult(result).valid).toBe(true);

    result.results[0].excess_return_spread = 0.91;
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects current-price provenance after the seven-day boundary", () => {
    const result = valuationResult();
    result.results[0].data_provenance.observations.history.as_of = new Date(
      Date.now() - 7 * 24 * 60 * 60 * 1000 - 60 * 1000
    ).toISOString();

    expect(validatePersistedValuationResult(result).valid).toBe(false);
    expect(hasInvalidCurrentPriceAge(result.results[0])).toBe(true);
  });

  it("rejects malformed numeric values instead of rendering plausible coercions", () => {
    const result = valuationResult();
    result.results[0].price = { value: 100 };
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects a signal inconsistent with the exact request thresholds", () => {
    const result = valuationResult();
    result.results[0].signal = "overvalued";

    expect(validatePersistedValuationResult(result).valid).toBe(false);

    result._request_payload.undervalued_threshold = 0.5;
    result._request_payload.overvalued_threshold = 0.8;
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    expect(validatePersistedValuationResult(result).valid).toBe(true);
  });

  it("rejects a valuation ratio mutation that fabricates a threshold signal", () => {
    const result = valuationResult();
    Object.assign(result.results[0], {
      fair_value: 117.65,
      price_to_fair_value: 0.841,
      signal: "undervalued",
    });

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("accepts the exact decimal half-up ratio at the default signal boundary", () => {
    const result = valuationResult();
    Object.assign(result.results[0], {
      price: 16.99,
      fair_value: 20,
      price_to_fair_value: 0.85,
      signal: "fair",
      fcfe_shares: 5.1,
      fair_value_bear: 18.51,
      pfv_bear: 0.918,
      fair_value_bull: 21.71,
      pfv_bull: 0.783,
    });

    expect(validatePersistedValuationResult(result).valid).toBe(true);
  });

  it("rejects a one-unit Quality FII ratio mutation", () => {
    const result = qualityFIIResult();
    result.results[0].p_pv_damo = 0.0949;
    result.results[0].avg_p_pv = 0.0949;

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("rejects a Quality FII PV mutation even when its displayed ratios are rebound", () => {
    const result = qualityFIIResult();
    result.results[0].pv_damo = 200;
    result.results[0].p_pv_damo = 0.5;
    result.results[0].avg_p_pv = 0.5;

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("rejects omitted calculable Quality FII values and an unbound CoE", () => {
    const result = qualityFIIResult();
    result.results[0].coe_damo = 0.49;
    result.results[0].pv_damo = null;
    result.results[0].p_pv_damo = null;
    result.results[0].avg_p_pv = null;

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("rejects Quality FII valuation evidence without dividend provenance", () => {
    const result = qualityFIIResult();
    delete result.results[0].data_provenance.observations.dividends;

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("requires a legacy Quality FII valuation to rerun when model evidence is absent", () => {
    const result = qualityFIIResult();
    for (const field of [
      "annual_dividend",
      "dividend_growth",
      "perpetual_growth",
      "projection_years",
    ]) {
      delete result.results[0][field];
    }

    expect(validatePersistedQualityResult(result).valid).toBe(false);
  });

  it("rejects inconsistent unavailable fair-value shapes", () => {
    const result = valuationResult();
    result.results[0].fair_value = null;
    result.results[0].price_to_fair_value = 1;
    result.results[0].signal = "fair";

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects impossible scenario ranges and fabricated P/E history", () => {
    const result = valuationResult();
    Object.assign(result.results[0], {
      fair_value_bear: -999,
      pfv_bear: -10,
      fair_value_bull: 1,
      pfv_bull: 999,
      pe_ratio: 100,
      pe_history: {
        values: [],
        p25: -100,
        median: 999,
        p75: -500,
        current: 100,
        current_percentile: 42,
      },
    });

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("accepts only recomputed P/E history semantics", () => {
    const result = valuationResult();
    Object.assign(result.results[0], {
      pe_ratio: 20,
      pe_history: {
        values: [10, 20, 30],
        p25: 15,
        median: 20,
        p75: 25,
        current: 20,
        current_percentile: 0.5,
      },
    });

    expect(validatePersistedValuationResult(result).valid).toBe(true);
    result.results[0].pe_history.current_percentile = 0.9;
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("accepts P/E quartiles that NumPy rounds up at the half cent", () => {
    const result = valuationResult();
    Object.assign(result.results[0], {
      pe_ratio: 20,
      pe_history: {
        values: [38.82, 33.76, 13.92, 6.98],
        p25: 12.19,
        median: 23.84,
        p75: 35.03,
        current: 20,
        current_percentile: 0.5,
      },
    });

    expect(validatePersistedValuationResult(result)).toEqual({ valid: true, reason: null });
  });

  it.each([
    ["p25", 15.01],
    ["current_percentile", 0.51],
  ])("rejects an adjacent-hundredth P/E history mutation in %s", (field, value) => {
    const result = valuationResult();
    Object.assign(result.results[0], {
      pe_ratio: 20,
      pe_history: {
        values: [10, 20, 30],
        p25: 15,
        median: 20,
        p75: 25,
        current: 20,
        current_percentile: 0.5,
      },
    });
    result.results[0].pe_history[field] = value;

    expect(validatePersistedValuationResult(result)).toEqual({
      valid: false,
      reason: "A valuation row has malformed P/E history.",
    });
  });

  it("accepts only the bounded optional SELIC unavailability reason", () => {
    const result = valuationResult();
    result._request_payload.tickers = ["PETR4.SA"];
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results = [valuationErrorRow("PETR4.SA", "stock")];
    requireBrazilMarket(result);
    result.market_data.br_risk_free_rate = null;
    result.market_data.provenance.br_risk_free_rate = {
      status: "unavailable",
      source: "https://example.invalid/selic",
      retrieved_at: NOW,
      source_fetched_at: null,
      sha256: null,
      reason: "provider_unavailable",
    };

    expect(validatePersistedValuationResult(result)).toEqual({ valid: true, reason: null });

    result.market_data.provenance.br_risk_free_rate.reason =
      "token=secret-value credential_path=private-config-file";
    expect(validatePersistedValuationResult(result)).toEqual({
      valid: false,
      reason:
        'Saved valuation field "market_data" must satisfy its status-specific provenance contract.',
    });
  });

  it("rejects Valuation market evidence retrieved before source acquisition", () => {
    const result = valuationResult();
    result.market_data.provenance.us_erp.retrieved_at = new Date(
      Date.parse(NOW) - 60_000
    ).toISOString();

    expect(validatePersistedValuationResult(result)).toEqual({
      valid: false,
      reason:
        'Saved valuation field "market_data.provenance.*.retrieved_at" must be at or after "source_fetched_at".',
    });
  });

  it("rejects scenarios when the exact request disabled them", () => {
    const result = valuationResult();
    result._request_payload.scenarios_enabled = false;
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    Object.assign(result.results[0], {
      fair_value_bear: 80,
      pfv_bear: 1.25,
      fair_value_bull: 125,
      pfv_bull: 0.8,
    });

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects a non-string provider name before render or search", () => {
    const result = valuationResult();
    result.results[0].name = { provider: "object" };

    expect(validatePersistedValuationResult(result).valid).toBe(false);
    expect(
      validateQualityResultRow({
        ticker: "AAPL",
        name: { provider: "object" },
        type: "etf",
        currency: "USD",
        price: 100,
        warnings: [],
        data_provenance: {
          provider: "yfinance",
          ticker: "AAPL",
          observations: {
            info: { source: "yfinance", retrieved_at: NOW, sha256: DATA_SHA },
          },
        },
      })
    ).toBe(false);
  });

  it("rejects overlong or non-printable provider names", () => {
    for (const name of ["x".repeat(201), "Apple\nInc"]) {
      const result = valuationResult();
      result.results[0].name = name;
      expect(validatePersistedValuationResult(result).valid).toBe(false);
    }
  });

  it("recomputes semantic keys instead of trusting stored key strings", () => {
    const result = valuationResult();
    result._request_key = "valuation:forged";
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects a payload changed after the server request digest was issued", async () => {
    const result = valuationResult();
    result._request_payload.overvalued_threshold = 1.16;
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);

    expect(validatePersistedValuationResult(result).valid).toBe(true);
    expect(await verifyStockSelectionRequestHash(result)).toBe(false);
  });

  it("rejects a legacy valuation result without a cohort source timestamp", () => {
    const result = valuationResult();
    delete result.source_fetched_at;

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects a forged-fresh yfinance cohort timestamp over older row evidence", () => {
    const result = valuationResult();
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    result.results[0].data_provenance.observations.history.retrieved_at = old;

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects a forged-fresh Sharadar cohort timestamp over older raw evidence", () => {
    const result = sharadarValuationResult();
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    result.results[0].data_provenance.source_observations[0].source_fetched_at = old;

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("rejects a forged-fresh market timestamp over older required market evidence", () => {
    const result = valuationResult();
    result.market_data.provenance.us_erp.source_fetched_at = new Date(
      Date.now() - 48 * 60 * 60 * 1000
    ).toISOString();

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("binds Brazilian market freshness to the oldest required country-risk evidence", () => {
    const result = valuationResult();
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    result._request_payload.tickers = ["PETR4.SA"];
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results = [valuationErrorRow("PETR4.SA", "stock")];
    requireBrazilMarket(result);
    result.market_data.provenance.br_country_risk.source_fetched_at = old;

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("binds market-not-required ETF freshness to its oldest row evidence", () => {
    const result = valuationResult();
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    result._request_payload.tickers = ["SPY"];
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results[0] = {
      ...result.results[0],
      ticker: "SPY",
      type: "etf",
      model: "none",
      signal: "n/a",
      fair_value: null,
      price_to_fair_value: null,
      beta: null,
      cost_of_equity: null,
      fcfe: null,
      net_income: null,
      data_provenance: {
        provider: "yfinance",
        ticker: "SPY",
        observations: {
          history: { source: "yfinance", retrieved_at: old, as_of: NOW, sha256: DATA_SHA },
        },
      },
    };
    result.market_data = { status: "not_required", fetched_at: null, provenance: {} };

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("binds index provenance to the exact returned membership", async () => {
    const tickers = completeIndexTickers("sp500");
    const payload = {
      schema_version: 2,
      index: "sp500",
      source: "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
      parser_version: "wikipedia-constituent-table-v5",
      fetched_at: NOW,
      cache_ttl_hours: 24,
      tickers,
    };
    const artifactSha256 = createHash("sha256")
      .update(JSON.stringify(canonicalize(payload)))
      .digest("hex");
    const data = {
      index: "sp500",
      tickers,
      count: tickers.length,
      provenance: {
        schema_version: 2,
        index: "sp500",
        source: payload.source,
        parser_version: payload.parser_version,
        fetched_at: NOW,
        cache_ttl_hours: 24,
        status: "observed",
        membership_count: tickers.length,
        artifact_sha256: artifactSha256,
      },
    };

    expect(await verifyIndexUniverseArtifact(data)).toBe(true);
    expect(
      await verifyIndexUniverseArtifact({
        ...data,
        provenance: {
          ...data.provenance,
          schema_version: 1,
          parser_version: "wikipedia-constituent-table-v1",
        },
      })
    ).toBe(false);
    expect(
      await verifyIndexUniverseArtifact({ ...data, tickers: ["TAMPERED", ...tickers.slice(1)] })
    ).toBe(false);
    expect(
      await verifyIndexUniverseArtifact({
        ...data,
        tickers: ["AAPL"],
        count: 1,
        provenance: { ...data.provenance, membership_count: 1 },
      })
    ).toBe(false);

    const invalidTickers = [...tickers.slice(0, -1), "BAD="];
    const invalidPayload = { ...payload, tickers: invalidTickers };
    expect(
      await verifyIndexUniverseArtifact({
        ...data,
        tickers: invalidTickers,
        count: invalidTickers.length,
        provenance: {
          ...data.provenance,
          membership_count: invalidTickers.length,
          artifact_sha256: requestSha(invalidPayload),
        },
      })
    ).toBe(false);
  });

  it("cryptographically revalidates persisted index membership against the selected cohort", async () => {
    const tickers = completeIndexTickers("sp500");
    const payload = {
      schema_version: 2,
      index: "sp500",
      source: "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies",
      parser_version: "wikipedia-constituent-table-v5",
      fetched_at: NOW,
      cache_ttl_hours: 24,
      tickers,
    };
    const entry = {
      ...payload,
      tickers,
      status: "observed",
      membership_count: tickers.length,
      artifact_sha256: requestSha(payload),
    };
    const saved = {
      _selection_payload: { sources: ["sp500"] },
      _request_payload: {
        tickers,
        index_universe_provenance: [entry],
      },
    };

    expect(await verifyPersistedIndexUniverseEvidence(saved)).toBe(true);
    const undersizedPayload = { ...payload, tickers: ["AAPL"] };
    const undersizedEntry = {
      ...undersizedPayload,
      status: "observed",
      membership_count: 1,
      artifact_sha256: requestSha(undersizedPayload),
    };
    expect(
      await verifyPersistedIndexUniverseEvidence({
        _selection_payload: { sources: ["sp500"] },
        _request_payload: {
          tickers: ["AAPL"],
          index_universe_provenance: [undersizedEntry],
        },
      })
    ).toBe(false);
    expect(
      await verifyPersistedIndexUniverseEvidence({
        ...saved,
        _request_payload: { ...saved._request_payload, tickers: ["AAPL"] },
      })
    ).toBe(false);
    expect(
      await verifyPersistedIndexUniverseEvidence({
        ...saved,
        _request_payload: {
          ...saved._request_payload,
          index_universe_provenance: [{ ...entry, artifact_sha256: "f".repeat(64) }],
        },
      })
    ).toBe(false);
  });

  it("accepts any provider-confirmed Brazilian ETF row without a finite allowlist", () => {
    expect(
      validateQualityResultRow(
        bindQualityRowIdentity({
          ticker: "ABCD11.SA",
          name: "Synthetic ETF",
          type: "etf",
          currency: "BRL",
          statement_currency: null,
          price: 100,
          warnings: ["ETFs skipped — no fundamental screening"],
          data_provenance: {
            provider: "yfinance",
            ticker: "ABCD11.SA",
            denominations: { price_currency: "BRL", statement_currency: null },
            asset_identity: {
              schema_version: 1,
              quote_type: "ETF",
              sector: "",
              industry: "",
            },
            observations: {
              history: {
                source: "yfinance",
                retrieved_at: NOW,
                as_of: NOW,
                sha256: DATA_SHA,
              },
            },
          },
        })
      )
    ).toBe(true);
  });

  it("rejects Sharadar SF1 evidence fabricated as consumed by an ETF row", () => {
    const sourceObservations = sharadarSourceObservations("ABCD11.SA", { etf: true });
    const row = {
      ticker: "ABCD11.SA",
      name: "Synthetic ETF",
      type: "etf",
      currency: "BRL",
      statement_currency: null,
      price: 100,
      warnings: ["ETFs skipped — no fundamental screening"],
      data_provenance: {
        provider: "sharadar",
        ticker: "ABCD11.SA",
        denominations: { price_currency: "BRL", statement_currency: null },
        asset_identity: {
          schema_version: 1,
          quote_type: "ETF",
          sector: "",
          industry: "",
        },
        source_observation_schema_version: SHARADAR_SOURCE_PROVENANCE_SCHEMA_VERSION,
        observations: sharadarObservations(sourceObservations, [CURRENT_HISTORY_KEY]),
        source_observations: sourceObservations,
      },
    };
    bindQualityRowIdentity(row, "sharadar");
    expect(validateQualityResultRow(row)).toBe(true);

    const sf1Identity = {
      provider: "sharadar",
      table: "SF1",
      ticker: "ABCD11",
      dimension: "MRY",
    };
    row.data_provenance.observations.financials = {
      ...observedDataEntry("sharadar"),
      source_identities: [sf1Identity],
    };
    row.data_provenance.source_observations.push({
      source: "SHARADAR/SF1",
      identity: sf1Identity,
      source_fetched_at: NOW,
      sha256: "9".repeat(64),
    });
    expect(validateQualityResultRow(row)).toBe(false);
  });

  it("accepts an explicit DDM override without changing provider asset identity", () => {
    const result = valuationResult();
    result._request_payload.model_overrides = { AAPL: "ddm" };
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    Object.assign(result.results[0], {
      model: "ddm",
      signal: "overvalued",
      fair_value: 29.14,
      price_to_fair_value: 3.432,
      annual_dividend: 2,
      dividend_growth: null,
      fair_value_bear: 27.38,
      pfv_bear: 3.652,
      fair_value_bull: 31.15,
      pfv_bull: 3.21,
      fcfe: null,
      fcfe_growth: null,
      fcfe_shares: null,
      net_income: null,
    });
    result.results[0].data_provenance.observations.dividends = {
      source: "yfinance",
      retrieved_at: NOW,
      as_of: NOW,
      sha256: DATA_SHA,
    };

    expect(validatePersistedValuationResult(result).valid).toBe(true);

    result.results[0].annual_dividend = 3;
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("accepts an unavailable DDM base when the supported denominator guard is reached", () => {
    const result = valuationResult();
    result._request_payload.model_overrides = { AAPL: "ddm" };
    result._request_payload.perpetual_growth_rate = 0.1;
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    Object.assign(result.results[0], {
      model: "ddm",
      signal: "n/a",
      fair_value: null,
      price_to_fair_value: null,
      annual_dividend: 8,
      dividend_growth: 0.03,
      fair_value_bear: null,
      pfv_bear: null,
      fair_value_bull: null,
      pfv_bull: null,
      fcfe: null,
      fcfe_growth: null,
      fcfe_shares: null,
      net_income: null,
    });
    result.results[0].data_provenance.observations.dividends = {
      source: "yfinance",
      retrieved_at: NOW,
      as_of: NOW,
      sha256: DATA_SHA,
    };

    expect(validatePersistedValuationResult(result).valid).toBe(true);
  });

  it("accepts one unavailable DDM scenario but rejects a fabricated replacement", () => {
    const result = valuationResult();
    result._request_payload.model_overrides = { AAPL: "ddm" };
    result._request_payload.perpetual_growth_rate = 0.05;
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    const baseValue = publishedPositiveValue(fiiHModelPresentValue(8, 0.056, 0.05, 0.03, 5), 2);
    const bearValue = publishedPositiveValue(fiiHModelPresentValue(8, 0.0588, 0.05, 0.0225, 7), 2);
    expect(fiiHModelPresentValue(8, 0.0532, 0.05, 0.0375, 3)).toBeNull();
    Object.assign(result.results[0], {
      model: "ddm",
      signal: "undervalued",
      beta: 0.32,
      cost_of_equity: 0.056,
      fair_value: baseValue,
      price_to_fair_value: publishedPositiveRatio(100, baseValue, 3),
      annual_dividend: 8,
      dividend_growth: 0.03,
      fair_value_bear: bearValue,
      pfv_bear: publishedPositiveRatio(100, bearValue, 3),
      fair_value_bull: null,
      pfv_bull: null,
      fcfe: null,
      fcfe_growth: null,
      fcfe_shares: null,
      net_income: null,
    });
    result.results[0].data_provenance.observations.dividends = {
      source: "yfinance",
      retrieved_at: NOW,
      as_of: NOW,
      sha256: DATA_SHA,
    };

    expect(validatePersistedValuationResult(result)).toEqual({ valid: true, reason: null });

    result.results[0].fair_value_bull = 1500;
    result.results[0].pfv_bull = 0.067;
    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });

  it("neutralizes an intrinsic-model override for a provider-confirmed ETF", () => {
    const result = valuationResult();
    result._request_payload.tickers = ["SPY"];
    result._request_payload.model_overrides = { SPY: "ddm" };
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results = [
      {
        ticker: "SPY",
        name: "Synthetic ETF",
        type: "etf",
        model: "none",
        signal: "n/a",
        price: 100,
        fair_value: null,
        price_to_fair_value: null,
        currency: "USD",
        statement_currency: null,
        warnings: [],
        error: null,
        data_provenance: {
          provider: "yfinance",
          ticker: "SPY",
          denominations: { price_currency: "USD", statement_currency: null },
          observations: {
            history: {
              source: "yfinance",
              retrieved_at: NOW,
              as_of: NOW,
              sha256: DATA_SHA,
            },
          },
        },
      },
    ];
    result.market_data = { status: "not_required", fetched_at: null, provenance: {} };

    expect(validatePersistedValuationResult(result).valid).toBe(true);
  });

  it("rejects prohibited intrinsic valuation data on an ETF despite an override", () => {
    const result = valuationResult();
    result._request_payload.tickers = ["SPY"];
    result._request_payload.model_overrides = { SPY: "ddm" };
    result._request_key = stockSelectionRequestKey("valuation", result._request_payload);
    result.results[0] = {
      ...result.results[0],
      ticker: "SPY",
      name: "Synthetic ETF",
      type: "etf",
      model: "ddm",
      annual_dividend: 5,
      fcfe: null,
      net_income: null,
      data_provenance: {
        ...result.results[0].data_provenance,
        ticker: "SPY",
      },
    };

    expect(validatePersistedValuationResult(result).valid).toBe(false);
  });
});
