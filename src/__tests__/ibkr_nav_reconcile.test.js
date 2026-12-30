import { describe, expect, it } from "vitest";
import { reconcileNav } from "../features/networth/ibkr/reconcile";

const nav = (expected) => ({
  currentTotal: expected,
  accrualsTotal: 0,
  expected,
  rows: [],
});

const position = (currentValue, currency = "EUR") => ({
  ticker: "AAPL",
  currency,
  currentValue,
});

describe("reconcileNav", () => {
  it("returns ok when the imported subtotal matches NAV expected exactly", () => {
    const result = reconcileNav({
      nav: nav(1000),
      positions: [position(900)],
      cashBase: 100,
      baseCurrency: "EUR",
      fxRates: {},
    });

    expect(result.status).toBe("ok");
    expect(result.ourSubtotal).toBeCloseTo(1000);
    expect(result.expected).toBeCloseTo(1000);
    expect(result.delta).toBeCloseTo(0);
  });

  it("returns ok only when the delta is within the fixed one-unit rounding ceiling", () => {
    const result = reconcileNav({
      nav: nav(1000),
      positions: [position(899.5)],
      cashBase: 100,
      baseCurrency: "EUR",
      fxRates: {},
    });

    expect(result.status).toBe("ok");
    expect(result.delta).toBeCloseTo(-0.5);
    expect(result.tolerance).toBeCloseTo(1);
  });

  it("returns warn when a large NAV is materially incomplete by less than two percent", () => {
    const result = reconcileNav({
      nav: nav(1_000_000),
      positions: [position(980_001)],
      cashBase: 0,
      baseCurrency: "EUR",
      fxRates: {},
    });

    expect(result.status).toBe("warn");
    expect(result.delta).toBeCloseTo(-19_999);
    expect(result.tolerance).toBeCloseTo(1);
  });

  it("uses NAV expected so dividend accruals are excluded from the comparison", () => {
    const result = reconcileNav({
      nav: {
        currentTotal: 1000,
        accrualsTotal: 50,
        expected: 950,
        rows: [
          { assetClass: "Cash", currentTotal: 100 },
          { assetClass: "Stock", currentTotal: 850 },
          { assetClass: "Dividend Accruals", currentTotal: 50 },
        ],
      },
      positions: [position(850)],
      cashBase: 100,
      baseCurrency: "EUR",
      fxRates: {},
    });

    expect(result.status).toBe("ok");
    expect(result.ourSubtotal).toBeCloseTo(950);
    expect(result.expected).toBeCloseTo(950);
  });

  it("converts position values to the base currency before summing", () => {
    const result = reconcileNav({
      nav: nav(950),
      positions: [position(1000, "USD")],
      cashBase: 50,
      baseCurrency: "EUR",
      fxRates: { "USD/EUR": 0.9 },
    });

    expect(result.status).toBe("ok");
    expect(result.ourSubtotal).toBeCloseTo(950);
  });

  it("returns indeterminate instead of warning when a position FX rate is missing", () => {
    const result = reconcileNav({
      nav: nav(1000),
      positions: [position(1000, "USD")],
      cashBase: 0,
      baseCurrency: "EUR",
      fxRates: {},
    });

    expect(result.status).toBe("indeterminate");
    expect(result.ourSubtotal).toBeNull();
    expect(result.delta).toBeNull();
    expect(result.missingFxCurrencies).toEqual(["USD"]);
  });

  it("returns indeterminate when NAV expected is absent", () => {
    const result = reconcileNav({
      nav: { currentTotal: null, accrualsTotal: 0, expected: null, rows: [] },
      positions: [position(900)],
      cashBase: 100,
      baseCurrency: "EUR",
      fxRates: {},
    });

    expect(result.status).toBe("indeterminate");
    expect(result.ourSubtotal).toBeNull();
    expect(result.expected).toBeNull();
    expect(result.delta).toBeNull();
  });

  it.each([null, "", "not-a-number"])(
    "returns indeterminate when required statement cash is %s",
    (cashBase) => {
      const result = reconcileNav({
        nav: nav(900),
        positions: [position(900)],
        cashBase,
        baseCurrency: "EUR",
        fxRates: {},
      });

      expect(result.status).toBe("indeterminate");
      expect(result.ourSubtotal).toBeNull();
      expect(result.delta).toBeNull();
      expect(result.missingCash).toBe(true);
    }
  );

  it("treats explicit zero statement cash as an observed finite value", () => {
    const result = reconcileNav({
      nav: nav(900),
      positions: [position(900)],
      cashBase: 0,
      baseCurrency: "EUR",
      fxRates: {},
    });

    expect(result.status).toBe("ok");
    expect(result.missingCash).toBe(false);
  });

  it.each([null, "EURO"])(
    "returns indeterminate when the statement base currency is %s",
    (baseCurrency) => {
      const result = reconcileNav({
        nav: nav(900),
        positions: [position(800)],
        cashBase: 100,
        baseCurrency,
        fxRates: {},
      });

      expect(result.status).toBe("indeterminate");
      expect(result.ourSubtotal).toBeNull();
      expect(result.delta).toBeNull();
      expect(result.missingBaseCurrency).toBe(true);
    }
  );
});
