import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFxRates } from "../hooks/useFxRates";
import { fetchFxRate } from "../utils/fetchFxRate";
import { applyLang, T } from "../i18n";

vi.mock("../utils/fetchFxRate", () => ({
  fetchFxRate: vi.fn(),
}));

describe("Retirement FX ingestion", () => {
  beforeEach(() => {
    fetchFxRate.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    applyLang("en");
  });

  it("localizes FX ingestion failures in Portuguese", async () => {
    applyLang("pt-BR");
    fetchFxRate.mockResolvedValue({ rate: 0, date: "2026-08-05" });
    const currencies = ["BRL"];

    const { result } = renderHook(() => useFxRates("EUR", currencies));

    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error).toBe(T.common.fxRatesFailed.replace("{currencies}", "BRL"));
    expect(result.current.error).not.toContain("Failed to fetch");
  });

  it("reports and withholds a finite non-positive rate -0.25", async () => {
    const rate = -0.25;
    fetchFxRate.mockResolvedValue({ rate, date: "2026-08-05" });
    const currencies = ["BRL"];
    const { result } = renderHook(() => useFxRates("EUR", currencies));

    await waitFor(() => expect(result.current.error).toContain("BRL"));
    expect(result.current.error).toContain("BRL");
    expect(result.current.rates).toEqual({});
    expect(result.current.convert(100, "BRL", "EUR")).toBeNaN();
  });

  it("requests rates again only when the needed currencies change", async () => {
    fetchFxRate.mockResolvedValue({ rate: 0.2, date: "2026-08-05" });
    const { result, rerender } = renderHook(({ currencies }) => useFxRates("EUR", currencies), {
      initialProps: { currencies: ["BRL", "EUR"] },
    });
    await waitFor(() => expect(result.current.rates["BRL/EUR"]).toBe(0.2));

    rerender({ currencies: ["BRL", "EUR"] });
    rerender({ currencies: ["BRL", "EUR", "BRL"] });
    expect(fetchFxRate).toHaveBeenCalledTimes(1);

    rerender({ currencies: ["BRL", "USD"] });
    await waitFor(() => expect(result.current.rates["USD/EUR"]).toBe(0.2));
    expect(fetchFxRate).toHaveBeenCalledTimes(3);
  });

  it("defensively rejects a non-positive cached conversion rate", async () => {
    fetchFxRate.mockResolvedValue({ rate: 0.2, date: "2026-08-05" });
    const currencies = ["BRL"];
    const { result } = renderHook(() => useFxRates("EUR", currencies));

    await waitFor(() => expect(result.current.rates["BRL/EUR"]).toBe(0.2));
    result.current.rates["BRL/EUR"] = 0;
    result.current.rates["EUR/BRL"] = -5;

    expect(result.current.convert(100, "BRL", "EUR")).toBeNaN();
  });
});
