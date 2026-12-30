import { afterEach, describe, expect, it, vi } from "vitest";

describe("Stock Selection additive legacy migration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("copies the legacy valuation config without deleting its source key", async () => {
    const store = new Map([
      [
        "meridian:valuation",
        JSON.stringify({
          watchlist: ["AAPL"],
          starred: ["AAPL"],
          settings: { perpetualGrowth: 2, projectionYears: 5 },
        }),
      ],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key) => store.get(key) ?? null),
      setItem: vi.fn((key, value) => store.set(key, String(value))),
      removeItem: vi.fn((key) => store.delete(key)),
    });

    await import("../features/stockselection/useStockSelectionConfig");

    expect(JSON.parse(store.get("meridian:stockselection"))).toMatchObject({
      watchlist: [{ ticker: "AAPL", model: "auto" }],
      valuationSettings: { perpetualGrowth: 2, projectionYears: 5 },
    });
    expect(store.has("meridian:valuation")).toBe(true);
    expect(localStorage.removeItem).not.toHaveBeenCalled();
  });
});
