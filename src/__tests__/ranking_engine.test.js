import { describe, it, expect } from "vitest";
import {
  computeRankings,
  computeFIIRankings,
  buildPfvLookup,
  attachPfv,
} from "../features/stockselection/RankingEngine";

const row = (overrides) => ({
  ticker: "T",
  type: "stock",
  f_score_sma: 0.7,
  eps_momentum: 0.5,
  price_momentum: 0.5,
  ...overrides,
});

describe("computeRankings — quality pillar", () => {
  it("ranks descending by f_score_sma (higher = better = rank 1)", () => {
    const out = computeRankings(
      [
        row({ ticker: "A", f_score_sma: 0.5 }),
        row({ ticker: "B", f_score_sma: 0.9 }),
        row({ ticker: "C", f_score_sma: 0.7 }),
      ],
      { quality: true, growth: false, momentum: false, value: false }
    );
    expect(out.find((r) => r.ticker === "B").rank).toBe(1);
    expect(out.find((r) => r.ticker === "C").rank).toBe(2);
    expect(out.find((r) => r.ticker === "A").rank).toBe(3);
  });

  it("assigns equal ranks to ties regardless of input order", () => {
    const first = computeRankings(
      [row({ ticker: "B", f_score_sma: 0.9 }), row({ ticker: "A", f_score_sma: 0.9 })],
      { quality: true, growth: false, momentum: false, value: false }
    );
    expect(first.map((item) => item.rank)).toEqual([1, 1]);
    const reversed = computeRankings([...first].reverse(), {
      quality: true,
      growth: false,
      momentum: false,
      value: false,
    });
    expect(reversed.map((item) => item.rank)).toEqual([1, 1]);
  });
});

describe("computeRankings — value pillar", () => {
  it("ranks ascending by p_fv (lower = more undervalued = rank 1)", () => {
    const out = computeRankings(
      [
        row({ ticker: "A", p_fv: 1.5 }),
        row({ ticker: "B", p_fv: 0.7 }),
        row({ ticker: "C", p_fv: 1.0 }),
      ],
      { quality: false, growth: false, momentum: false, value: true }
    );
    expect(out.find((r) => r.ticker === "B").rank).toBe(1);
    expect(out.find((r) => r.ticker === "C").rank).toBe(2);
    expect(out.find((r) => r.ticker === "A").rank).toBe(3);
  });

  it("skips rows with non-positive p_fv (invalid DCF)", () => {
    const out = computeRankings(
      [
        row({ ticker: "A", p_fv: 0.5 }),
        row({ ticker: "B", p_fv: 0.0 }),
        row({ ticker: "C", p_fv: -0.3 }),
      ],
      { quality: false, growth: false, momentum: false, value: true }
    );
    expect(out.find((r) => r.ticker === "A").rank).toBe(1);
    expect(out.find((r) => r.ticker === "B").rank).toBeNull();
    expect(out.find((r) => r.ticker === "C").rank).toBeNull();
  });

  it("rows missing p_fv get null composite when value pillar enabled", () => {
    const out = computeRankings(
      [row({ ticker: "A", p_fv: 0.8, f_score_sma: 0.5 }), row({ ticker: "B", f_score_sma: 0.9 })],
      { quality: true, growth: false, momentum: false, value: true }
    );
    expect(out.find((r) => r.ticker === "A").rank).toBe(1);
    expect(out.find((r) => r.ticker === "B").rank).toBeNull();
  });
});

describe("computeRankings — composite Q+V+M+G", () => {
  it("re-ranks the sum of enabled pillar positions", () => {
    const out = computeRankings(
      [
        row({
          ticker: "Q",
          f_score_sma: 0.9,
          p_fv: 1.5,
          price_momentum: 0.3,
          eps_momentum: 0.3,
        }),
        row({
          ticker: "V",
          f_score_sma: 0.5,
          p_fv: 0.6,
          price_momentum: 0.5,
          eps_momentum: 0.5,
        }),
        row({
          ticker: "M",
          f_score_sma: 0.7,
          p_fv: 1.0,
          price_momentum: 0.9,
          eps_momentum: 0.7,
        }),
      ],
      { quality: true, value: true, momentum: true, growth: true }
    );
    expect(out.every((r) => r.rank != null)).toBe(true);
    expect(new Set(out.map((r) => r.rank))).toEqual(new Set([1, 2, 3]));
  });

  it("returns null rank when no pillars are enabled", () => {
    const out = computeRankings([row({ ticker: "X" })], {
      quality: false,
      growth: false,
      momentum: false,
      value: false,
    });
    expect(out[0].rank).toBeNull();
  });
});

describe("buildPfvLookup", () => {
  it("uppercases tickers and filters non-positive P/FV", () => {
    const lookup = buildPfvLookup({
      results: [
        {
          ticker: "aapl",
          price_to_fair_value: 1.2,
          data_provenance: { provider: "yfinance" },
        },
        {
          ticker: "MSFT",
          price_to_fair_value: 0.8,
          data_provenance: { provider: "sharadar" },
        },
        {
          ticker: "BAD1",
          price_to_fair_value: 0,
          data_provenance: { provider: "yfinance" },
        },
        {
          ticker: "BAD2",
          price_to_fair_value: -0.5,
          data_provenance: { provider: "yfinance" },
        },
        {
          ticker: "BAD3",
          price_to_fair_value: null,
          data_provenance: { provider: "yfinance" },
        },
      ],
    });
    expect(lookup).toEqual({
      AAPL: { p_fv: 1.2, provider: "yfinance" },
      MSFT: { p_fv: 0.8, provider: "sharadar" },
    });
  });

  it("returns empty object on missing/empty input", () => {
    expect(buildPfvLookup(null)).toEqual({});
    expect(buildPfvLookup({})).toEqual({});
    expect(buildPfvLookup({ results: [] })).toEqual({});
  });

  it("never attaches P/FV retained on an error row", () => {
    expect(
      buildPfvLookup({
        results: [
          {
            ticker: "O",
            error: "unavailable",
            price_to_fair_value: 0.8,
            data_provenance: { provider: "yfinance" },
          },
        ],
      })
    ).toEqual({});
  });
});

describe("attachPfv", () => {
  it("removes untrusted Quality P/FV before applying an empty or partial lookup", () => {
    const rows = [
      { ticker: "AAPL", p_fv: 0.01, data_provenance: { provider: "yfinance" } },
      { ticker: "MSFT", p_fv: 0.02, data_provenance: { provider: "yfinance" } },
    ];

    expect(attachPfv(rows, {})).toEqual([
      { ticker: "AAPL", data_provenance: { provider: "yfinance" } },
      { ticker: "MSFT", data_provenance: { provider: "yfinance" } },
    ]);
    expect(attachPfv(rows, { AAPL: { p_fv: 1.2, provider: "yfinance" } })).toEqual([
      {
        ticker: "AAPL",
        p_fv: 1.2,
        data_provenance: { provider: "yfinance" },
      },
      { ticker: "MSFT", data_provenance: { provider: "yfinance" } },
    ]);
  });

  it("does not join Valuation P/FV across effective providers", () => {
    const lookup = buildPfvLookup({
      results: [
        {
          ticker: "AAPL",
          price_to_fair_value: 0.8,
          data_provenance: { provider: "sharadar" },
        },
      ],
    });

    expect(
      attachPfv([{ ticker: "AAPL", data_provenance: { provider: "yfinance" } }], lookup)
    ).toEqual([{ ticker: "AAPL", data_provenance: { provider: "yfinance" } }]);
  });
});

describe("computeFIIRankings", () => {
  it("publishes displayed P/VP with exact decimal half-up rounding", () => {
    const [result] = computeFIIRankings([
      { ticker: "HALF", price: 1.005, valor_patrimonial: 1, p_pv_damo: 1 },
    ]);

    expect(result.p_vp_computed).toBe(1.01);
  });

  it("gives proportional exact-decimal P/VP ratios the same competition rank", () => {
    const out = computeFIIRankings([
      { ticker: "A", price: 50, valor_patrimonial: 50.37, p_pv_damo: 1 },
      { ticker: "B", price: 150, valor_patrimonial: 151.11, p_pv_damo: 1 },
    ]);

    expect(
      out.map(({ p_vp_score, total_score, total_rank }) => ({
        p_vp_score,
        total_score,
        total_rank,
      }))
    ).toEqual([
      { p_vp_score: 1, total_score: 2, total_rank: 1 },
      { p_vp_score: 1, total_score: 2, total_rank: 1 },
    ]);
  });

  it("uses the displayed Damodaran P/PV and exposes component positions", () => {
    const out = computeFIIRankings([
      { ticker: "A", price: 80, valor_patrimonial: 100, p_pv_damo: 1.2, avg_p_pv: 0.1 },
      { ticker: "B", price: 100, valor_patrimonial: 100, p_pv_damo: 0.8, avg_p_pv: 9.0 },
    ]);

    expect(out.find((item) => item.ticker === "A")).toMatchObject({
      p_vp_score: 1,
      p_pv_score: 2,
      total_score: 3,
      total_rank: 1,
    });
    expect(out.find((item) => item.ticker === "B")).toMatchObject({
      p_vp_score: 2,
      p_pv_score: 1,
      total_score: 3,
      total_rank: 1,
    });
  });

  it("never ranks non-positive Damodaran P/PV values as bargains", () => {
    const out = computeFIIRankings([
      { ticker: "NEG", price: 100, valor_patrimonial: 100, p_pv_damo: -0.5 },
      { ticker: "OK", price: 100, valor_patrimonial: 100, p_pv_damo: 0.8 },
    ]);

    expect(out.find((item) => item.ticker === "NEG").p_pv_score).toBeNull();
    expect(out.find((item) => item.ticker === "NEG").total_rank).toBeNull();
    expect(out.find((item) => item.ticker === "OK").total_rank).toBe(1);
  });
});
