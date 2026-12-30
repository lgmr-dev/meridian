import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import useBacktestConfig from "../features/strategy/useBacktestConfig";
import useOptimizeConfig from "../features/strategy/useOptimizeConfig";

describe("Strategy hybrid transaction-cost persistence", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it.each([
    ["meridian:backtest", useBacktestConfig],
    ["meridian:optimize", useOptimizeConfig],
  ])("hydrates legacy %s shapes additively and persists the fixed fee", (key, useConfig) => {
    localStorage.setItem(key, JSON.stringify({ rebalanceSpreadPct: 0.25 }));

    const { result } = renderHook(() => useConfig());
    expect(result.current.cfg.rebalanceSpreadPct).toBe(0.25);
    expect(result.current.cfg.transactionCostFixed).toBe(0);
    expect(result.current.toApiPayload("USD").rebalance_threshold).toBe(0.1);

    act(() => result.current.upd("transactionCostFixed", 12.34));

    expect(result.current.cfg.transactionCostFixed).toBe(12.34);
    expect(JSON.parse(localStorage.getItem(key))).toMatchObject({
      rebalanceSpreadPct: 0.25,
      transactionCostFixed: 12.34,
    });
  });

  it.each([
    ["meridian:backtest", useBacktestConfig],
    ["meridian:optimize", useOptimizeConfig],
  ])("uses the single legacy %s rate for EUR runs and writes nothing", (key, useConfig) => {
    const saved = JSON.stringify({ riskFreeRate: 3.25, cashflow: [{ monthlyAmount: 375 }] });
    localStorage.setItem(key, saved);

    const { result } = renderHook(() => useConfig());

    expect(result.current.toApiPayload("USD").risk_free_rate).toBe(0.0325);
    expect(result.current.toApiPayload("EUR").risk_free_rate).toBe(0.0325);
    expect(localStorage.getItem(key)).toBe(saved);

    const synced = JSON.stringify({ riskFreeRate: 2.75, cashflow: [{ monthlyAmount: 375 }] });
    localStorage.setItem(key, synced);
    act(() => {
      window.dispatchEvent(new window.StorageEvent("storage", { key, newValue: synced }));
    });

    expect(result.current.toApiPayload("EUR").risk_free_rate).toBe(0.0275);
    expect(localStorage.getItem(key)).toBe(synced);
  });

  it.each([
    ["meridian:backtest", useBacktestConfig],
    ["meridian:optimize", useOptimizeConfig],
  ])("sends the %s risk-free rate of the result denomination", (key, useConfig) => {
    const { result } = renderHook(() => useConfig());

    act(() => result.current.upd("riskFreeRateEur", 1.5));

    expect(result.current.toApiPayload("USD").risk_free_rate).toBe(0.04);
    expect(result.current.toApiPayload("EUR").risk_free_rate).toBe(0.015);
    expect(JSON.parse(localStorage.getItem(key))).toMatchObject({
      riskFreeRate: 4,
      riskFreeRateEur: 1.5,
    });
  });
});
