import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchFxRate } from "../utils/fetchFxRate";

const okJson = (data) => ({ ok: true, json: async () => data });

describe("fetchFxRate financial boundary", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([0, -0.25, Number.NaN, Number.POSITIVE_INFINITY, "0.2"])(
    "rejects an invalid provider rate %s",
    async (rate) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okJson({ valid: true, rate })));

      await expect(fetchFxRate("BRL", "EUR")).resolves.toBeNull();
    }
  );

  it("returns a finite positive provider rate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(okJson({ valid: true, rate: 0.18, date: "2026-08-05" }))
    );

    await expect(fetchFxRate("BRL", "EUR")).resolves.toEqual({
      rate: 0.18,
      date: "2026-08-05",
    });
  });

  it("rejects an observation after the requested as-of date", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(okJson({ valid: true, rate: 0.18, date: "2026-08-06" }))
    );

    await expect(fetchFxRate("BRL", "EUR", { date: "2026-08-05" })).resolves.toBeNull();
  });
});
