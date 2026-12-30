import { describe, expect, it } from "vitest";
import { computeImportDiff } from "../features/networth/ibkr/diff";

const csv = (ticker, currency, overrides = {}) => ({
  ticker,
  currency,
  qty: 10,
  costBasis: 1000,
  currentValue: 1200,
  ...overrides,
});

const holding = (id, ticker, currency, overrides = {}) => ({
  id,
  ticker,
  currency,
  qty: 10,
  costBasis: 1000,
  currentValue: 1200,
  ...overrides,
});

describe("computeImportDiff", () => {
  it("matches existing holdings without deltas", () => {
    const diff = computeImportDiff([csv("AAPL", "USD")], [holding("h1", "AAPL", "USD")]);

    expect(diff.matched).toHaveLength(1);
    expect(diff.matched[0].hasDelta).toBe(false);
    expect(diff.new).toHaveLength(0);
    expect(diff.removed).toHaveLength(0);
  });

  it("marks matched row as delta when qty differs", () => {
    const diff = computeImportDiff(
      [csv("AAPL", "USD", { qty: 11 })],
      [holding("h1", "AAPL", "USD")]
    );

    expect(diff.matched[0].hasDelta).toBe(true);
  });

  it("puts a CSV-only ticker in the new bucket", () => {
    const diff = computeImportDiff(
      [csv("AAPL", "USD"), csv("MSFT", "USD")],
      [holding("h1", "AAPL", "USD")]
    );

    expect(diff.new.map((row) => row.csv.ticker)).toEqual(["MSFT"]);
  });

  it("puts existing holdings missing from CSV in the removed bucket", () => {
    const diff = computeImportDiff(
      [csv("AAPL", "USD")],
      [holding("h1", "AAPL", "USD"), holding("h2", "OLD", "USD")]
    );

    expect(diff.removed.map((row) => row.holding.id)).toEqual(["h2"]);
  });

  it("matches case-insensitively", () => {
    const diff = computeImportDiff([csv("AAPL", "USD")], [holding("h1", "aapl", "usd")]);

    expect(diff.matched).toHaveLength(1);
    expect(diff.new).toHaveLength(0);
  });

  it("treats same ticker in different currencies as separate", () => {
    const diff = computeImportDiff([csv("AAPL", "USD")], [holding("h1", "AAPL", "EUR")]);

    expect(diff.matched).toHaveLength(0);
    expect(diff.new).toHaveLength(1);
    expect(diff.removed).toHaveLength(1);
  });

  it("marks costBasis=0 vs CSV costBasis=1234 as a delta", () => {
    const diff = computeImportDiff(
      [csv("AAPL", "USD", { costBasis: 1234 })],
      [holding("h1", "AAPL", "USD", { costBasis: 0 })]
    );

    expect(diff.matched[0].hasDelta).toBe(true);
  });

  it("marks legacy unknown zero cost basis as a semantic delta when IBKR confirms zero", () => {
    const diff = computeImportDiff(
      [csv("AAPL", "USD", { costBasis: 0 })],
      [holding("h1", "AAPL", "USD", { costBasis: 0 })]
    );

    expect(diff.matched[0].hasDelta).toBe(true);
  });

  it("does not flag an already-known zero cost basis as a semantic delta", () => {
    const diff = computeImportDiff(
      [csv("AAPL", "USD", { costBasis: 0 })],
      [holding("h1", "AAPL", "USD", { costBasis: 0, costBasisKnown: true })]
    );

    expect(diff.matched[0].hasDelta).toBe(false);
  });

  it("flags a tiny fractional-share quantity change (2.5 → 2.51) as a delta", () => {
    const diff = computeImportDiff(
      [csv("SNPS", "USD", { qty: 2.51 })],
      [holding("h1", "SNPS", "USD", { qty: 2.5 })]
    );

    expect(diff.matched[0].hasDelta).toBe(true);
  });

  it("ignores sub-cent money differences below 0.01 epsilon", () => {
    const diff = computeImportDiff(
      [csv("AAPL", "USD", { costBasis: 1000.005 })],
      [holding("h1", "AAPL", "USD", { costBasis: 1000 })]
    );

    expect(diff.matched[0].hasDelta).toBe(false);
  });
});
