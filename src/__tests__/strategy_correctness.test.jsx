import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import WeightEditor from "../components/WeightEditor";
import BacktestSidebar from "../features/strategy/BacktestSidebar";
import BLViewsEditor from "../features/strategy/BLViewsEditor";
import OptimalWeightsTable from "../features/strategy/OptimalWeightsTable";
import OptimizeSidebar from "../features/strategy/OptimizeSidebar";
import {
  buildBacktestPayload,
  makeDefaultBacktestWeights,
} from "../features/strategy/useBacktestConfig";
import { buildOptimizePayload } from "../features/strategy/useOptimizeConfig";
import { buildExplorePayload } from "../features/strategy/useExploreConfig";
import { T } from "../i18n";
import { clearTickerValidationCache } from "../utils/tickerValidation";

const baseOptimizeCfg = {
  tickers: [{ ticker: "SPY", minWeight: 0, maxWeight: 100, group: "" }],
  groups: [],
  objective: "sharpe",
  cvarAlpha: 0.05,
  hrpKappa: 0,
  blViewsEnabled: false,
  blViews: [],
  blTau: 5,
  blRiskAversion: 2.5,
  riskFreeRate: 4,
  nBootstrap: 10,
  blockMin: 6,
  blockMax: 24,
  initialAmount: 100000,
  rebalance: "annual",
  startYear: null,
  endYear: null,
  compareSpy: false,
  compareEqual: false,
  projectionYears: 0,
  nProjections: 10,
  leverageEnabled: false,
  maxLeverage: 150,
  borrowRate: 3.5,
  maintenanceMargin: 25,
  marginCallAction: "deleverage",
  rebalanceSpreadPct: 0.1,
  transactionCostFixed: 0,
  rebalanceThreshold: 10,
  intraMonthProxy: true,
  intraMonthMultiplier: 1.5,
  rateStress: false,
  rollingWindows: [],
};

const baseBacktestCfg = {
  weights: [{ ticker: "SPY", weight: 1 }],
  initialAmount: 100000,
  startYear: null,
  endYear: null,
  rebalance: "annual",
  cashflow: { mode: "none", monthlyAmount: 0, inflationAdjust: false },
  compareSpy: false,
  compareEqual: false,
  riskFreeRate: 4,
  monteCarlo: false,
  nMcSimulations: 100,
  mcSimulationYears: 10,
  mcBlockMin: 6,
  mcBlockMax: 24,
  mcSeed: 42,
  leverageEnabled: true,
  maxLeverage: 150,
  borrowRate: 3.5,
  maintenanceMargin: 25,
  marginCallAction: "deleverage",
  rebalanceSpreadPct: 0.1,
  transactionCostFixed: 0,
  rebalanceThreshold: 10,
  intraMonthProxy: true,
  intraMonthMultiplier: 1.5,
  rateStress: false,
  rollingWindows: [],
};

async function flushTickerValidationTimers() {
  await act(async () => {
    vi.advanceTimersByTime(501);
    await Promise.resolve();
  });
}

describe("Strategy payload builders", () => {
  it("Backtest default weights sum exactly to 1.0 after rounding", () => {
    const weights = makeDefaultBacktestWeights(["A", "B", "C"]);
    expect(weights.reduce((sum, w) => sum + w.weight, 0)).toBe(1);
    expect(weights).toEqual([
      { ticker: "A", weight: 0.3333 },
      { ticker: "B", weight: 0.3333 },
      { ticker: "C", weight: 0.3334 },
    ]);
  });

  it("preserves hybrid transaction-cost units and defaults legacy fixed fees to zero", () => {
    expect(
      buildBacktestPayload({
        ...baseBacktestCfg,
        rebalanceSpreadPct: 0.25,
        transactionCostFixed: 12.34,
      })
    ).toMatchObject({
      rebalance_spread_pct: 0.0025,
      transaction_cost_fixed: 12.34,
    });
    expect(
      buildOptimizePayload({
        ...baseOptimizeCfg,
        rebalanceSpreadPct: 0.25,
        transactionCostFixed: 12.34,
      })
    ).toMatchObject({
      rebalance_spread_pct: 0.0025,
      transaction_cost_fixed: 12.34,
    });
    const legacyBacktest = { ...baseBacktestCfg };
    const legacyOptimize = { ...baseOptimizeCfg };
    delete legacyBacktest.transactionCostFixed;
    delete legacyOptimize.transactionCostFixed;
    expect(buildBacktestPayload(legacyBacktest).transaction_cost_fixed).toBe(0);
    expect(buildOptimizePayload(legacyOptimize).transaction_cost_fixed).toBe(0);
  });

  it("uses the single legacy risk-free rate for EUR payloads without an EUR rate", () => {
    const legacy = { riskFreeRate: 3.25 };
    expect(buildBacktestPayload({ ...baseBacktestCfg, ...legacy }, "EUR").risk_free_rate).toBe(
      0.0325
    );
    expect(buildOptimizePayload({ ...baseOptimizeCfg, ...legacy }, "EUR").risk_free_rate).toBe(
      0.0325
    );
  });

  it("Optimize payload preserves an explicit maxWeight=0 constraint", () => {
    const payload = buildOptimizePayload({
      ...baseOptimizeCfg,
      tickers: [{ ticker: "LOCKED", minWeight: 0, maxWeight: 0, group: "" }],
    });

    expect(payload.constraints).toEqual([
      {
        ticker: "LOCKED",
        min_weight: 0,
        max_weight: 0,
      },
    ]);
  });

  it("keeps positive-budget empty groups in the payload for strict API validation", () => {
    const payload = buildOptimizePayload({
      ...baseOptimizeCfg,
      groups: [
        { name: "Unused Default", budget: 0 },
        { name: "Required Allocation", budget: 25 },
      ],
    });

    expect(payload.groups).toEqual([
      {
        name: "Required Allocation",
        tickers: [],
        budget: 0.25,
        min_weight: 0,
        max_weight: 1,
      },
    ]);
  });

  it("keeps every enabled Black-Litterman row in the payload even when incomplete", () => {
    const payload = buildOptimizePayload({
      ...baseOptimizeCfg,
      blViewsEnabled: true,
      blViews: [
        {
          id: "absolute-incomplete",
          type: "absolute",
          tickerA: "",
          tickerB: "",
          q: 7.5,
          confidence: 65,
        },
        {
          id: "relative-incomplete",
          type: "relative",
          tickerA: "SPY",
          tickerB: "",
          q: 2,
          confidence: 80,
        },
      ],
    });

    expect(payload.bl_views).toEqual([
      {
        assets: [{ ticker: "", weight: 1 }],
        q: 0.075,
        confidence: 0.65,
      },
      {
        assets: [
          { ticker: "SPY", weight: 1 },
          { ticker: "", weight: -1 },
        ],
        q: 0.02,
        confidence: 0.8,
      },
    ]);
  });

  it("preserves an invalid enabled Black-Litterman collection for strict API rejection", () => {
    const payload = buildOptimizePayload({
      ...baseOptimizeCfg,
      blViewsEnabled: true,
      blViews: "invalid",
    });

    expect(payload.bl_views).toBe("invalid");
  });

  it.each([
    ["non-array", "invalid"],
    ["null member", [null]],
    ["primitive member", [42]],
  ])(
    "preserves a malformed Backtest weight collection (%s) without traversing it",
    (_name, value) => {
      const payload = buildBacktestPayload({ ...baseBacktestCfg, weights: value });

      expect(payload.weights).toBe(value);
    }
  );

  it.each([
    ["tickers", [null]],
    ["groups", "invalid"],
    ["blViews", [42]],
  ])("preserves malformed Optimize %s without traversing it", (field, value) => {
    const payload = buildOptimizePayload({
      ...baseOptimizeCfg,
      blViewsEnabled: field === "blViews",
      [field]: value,
    });
    const payloadField = { tickers: "tickers", groups: "groups", blViews: "bl_views" }[field];

    expect(payload[payloadField]).toBe(value);
    if (field === "tickers") expect(payload.constraints).toBe(value);
  });

  it.each([
    ["non-array", "invalid"],
    ["null member", [null]],
    ["primitive member", [42]],
  ])("preserves malformed Explore categories (%s) without traversing them", (_name, value) => {
    const payload = buildExplorePayload({
      categories: value,
      categorySelection: "selected",
      minHistoryYears: 20,
      linkageMethod: "ward",
      nClusters: 0,
      maxClusters: 20,
      stabilityBootstrap: 2000,
      randomSeed: 42,
    });

    expect(payload.categories).toBe(value);
  });

  it("Backtest payload preserves an explicit seed and defaults legacy shapes to 42", () => {
    const cfg = {
      weights: [{ ticker: "SPY", weight: 1 }],
      initialAmount: 100000,
      startYear: null,
      endYear: null,
      rebalance: "annual",
      cashflow: { mode: "none", monthlyAmount: 0, inflationAdjust: false },
      compareSpy: false,
      compareEqual: false,
      riskFreeRate: 4,
      monteCarlo: true,
      nMcSimulations: 100,
      mcSimulationYears: 10,
      mcBlockMin: 6,
      mcBlockMax: 24,
      leverageEnabled: false,
      maxLeverage: 150,
      borrowRate: 3.5,
      maintenanceMargin: 25,
      marginCallAction: "deleverage",
      rebalanceSpreadPct: 0.1,
      rebalanceThreshold: 10,
      intraMonthProxy: true,
      intraMonthMultiplier: 1.5,
      rateStress: false,
      rollingWindows: [],
    };

    expect(buildBacktestPayload(cfg).mc_seed).toBe(42);
    expect(buildBacktestPayload({ ...cfg, mcSeed: 1234 }).mc_seed).toBe(1234);
    expect(
      buildBacktestPayload({ ...cfg, weights: [{ ticker: "SPY", weight: "" }] }).weights[0].weight
    ).toBe("");
    expect(
      buildBacktestPayload({ ...cfg, weights: [{ ticker: "SPY", weight: Number.NaN }] }).weights[0]
        .weight
    ).toBeNaN();
  });

  it("preserves invalid Backtest dates and only defaults nullish optional values", () => {
    const invalid = buildBacktestPayload({
      ...baseBacktestCfg,
      startYear: 0,
      endYear: Number.NaN,
      rollingWindows: "invalid",
    });
    expect(invalid.start_year).toBe(0);
    expect(invalid.end_year).toBeNaN();
    expect(invalid.rolling_windows).toBe("invalid");

    const defaults = buildBacktestPayload({
      ...baseBacktestCfg,
      startYear: null,
      endYear: undefined,
      rollingWindows: undefined,
    });
    expect(defaults.start_year).toBeNull();
    expect(defaults.end_year).toBeNull();
    expect(defaults.rolling_windows).toEqual([]);
  });

  it("preserves invalid Optimize dates, budgets, projections, and rolling windows", () => {
    const invalid = buildOptimizePayload({
      ...baseOptimizeCfg,
      groups: [{ name: "Invalid", budget: Number.NaN }],
      startYear: 0,
      endYear: Number.NaN,
      projectionYears: Number.NaN,
      rollingWindows: "invalid",
    });
    expect(invalid.start_year).toBe(0);
    expect(invalid.end_year).toBeNaN();
    expect(invalid.groups[0].budget).toBeNaN();
    expect(invalid.projection_years).toBeNaN();
    expect(invalid.rolling_windows).toBe("invalid");

    const defaults = buildOptimizePayload({
      ...baseOptimizeCfg,
      groups: [{ name: "Assigned", budget: 0 }],
      tickers: [{ ...baseOptimizeCfg.tickers[0], group: "Assigned" }],
      startYear: null,
      endYear: undefined,
      projectionYears: 0,
      rollingWindows: undefined,
    });
    expect(defaults.start_year).toBeNull();
    expect(defaults.end_year).toBeNull();
    expect(defaults.groups[0].budget).toBe(0);
    expect(defaults.projection_years).toBe(0);
    expect(defaults.rolling_windows).toEqual([]);
  });

  it.each([
    ["null", null],
    ["numeric string", "5"],
  ])("does not numerically coerce a corrupted persisted percentage (%s)", (_name, value) => {
    const backtest = buildBacktestPayload({ ...baseBacktestCfg, riskFreeRate: value });
    const optimize = buildOptimizePayload({
      ...baseOptimizeCfg,
      riskFreeRate: value,
      blTau: value,
    });

    expect(backtest.risk_free_rate).toEqual(value);
    expect(optimize.risk_free_rate).toEqual(value);
    expect(optimize.bl_tau).toEqual(value);
  });
});

describe("Strategy ticker validation UI", () => {
  beforeEach(() => {
    localStorage.clear();
    clearTickerValidationCache();
    vi.useFakeTimers();
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ valid: true, name: "Synthetic Index ETF Trust" }),
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("WeightEditor revalidates names and badges when the data source changes", async () => {
    globalThis.fetch = vi.fn(async (url) => ({
      ok: true,
      json: async () => ({
        valid: true,
        name: String(url).includes("data_source=sharadar") ? "Sharadar SPY" : "Yahoo SPY",
      }),
    }));
    const props = {
      title: "Weights",
      weights: [{ ticker: "SPY", weight: 1 }],
      onChange: vi.fn(),
    };
    const { rerender } = render(<WeightEditor {...props} dataSource="yfinance" />);

    await flushTickerValidationTimers();
    expect(screen.getByText("Yahoo SPY")).toBeInTheDocument();

    rerender(<WeightEditor {...props} dataSource="sharadar" />);
    await flushTickerValidationTimers();

    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(globalThis.fetch.mock.calls[1][0]).toContain("data_source=sharadar");
    expect(screen.getByText("Sharadar SPY")).toBeInTheDocument();
  });

  it("OptimizeSidebar sends the selected data_source from asset rows", async () => {
    render(<OptimizeSidebar cfg={baseOptimizeCfg} upd={vi.fn()} dataSource="sharadar" />);

    await flushTickerValidationTimers();

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch.mock.calls[0][0]).toContain("data_source=sharadar");
  });

  it("OptimizeSidebar ignores out-of-order ticker validation responses", async () => {
    let resolveOld;
    let resolveCurrent;
    globalThis.fetch = vi.fn(
      (url) =>
        new Promise((resolve) => {
          const reply = (body) => resolve({ ok: true, json: async () => body });
          if (String(url).includes("ticker=OLD")) resolveOld = reply;
          if (String(url).includes("ticker=NEW")) resolveCurrent = reply;
        })
    );
    const { rerender } = render(
      <OptimizeSidebar
        cfg={{
          ...baseOptimizeCfg,
          tickers: [{ ticker: "OLD", minWeight: 0, maxWeight: 100, group: "" }],
        }}
        upd={vi.fn()}
        dataSource="yfinance"
      />
    );
    await flushTickerValidationTimers();

    rerender(
      <OptimizeSidebar
        cfg={{
          ...baseOptimizeCfg,
          tickers: [{ ticker: "NEW", minWeight: 0, maxWeight: 100, group: "" }],
        }}
        upd={vi.fn()}
        dataSource="yfinance"
      />
    );
    await flushTickerValidationTimers();

    await act(async () => {
      resolveCurrent({ valid: true, name: "Current ticker" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("Current ticker")).toBeInTheDocument();

    await act(async () => {
      resolveOld({ valid: false, name: null });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("Current ticker")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders CVaR alpha without binary float artifacts and exposes the API bounds", () => {
    render(
      <OptimizeSidebar
        cfg={{ ...baseOptimizeCfg, objective: "cvar", cvarAlpha: 0.07 }}
        upd={vi.fn()}
        dataSource="yfinance"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    const alpha = screen.getByRole("spinbutton", { name: "Tail Probability (α)" });
    expect(alpha).toHaveValue("7");
    expect(alpha).toHaveAttribute("min", "1");
    expect(alpha).toHaveAttribute("max", "20");
    expect(alpha).toHaveAttribute("step", "0.1");
  });

  it("OptimalWeightsTable sends the selected data_source for resolved names", async () => {
    render(
      <OptimalWeightsTable
        dataSource="sharadar"
        optimalWeights={{ SPY: { weight: 1.0, median: 1.0 } }}
      />
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch.mock.calls[0][0]).toContain("data_source=sharadar");
  });

  it("renders optimizer uncertainty as joint portfolio scenarios, not marginal bounds", async () => {
    render(
      <OptimalWeightsTable
        optimalWeights={{
          SPY: { weight: 0.5, p10: 0.7, median: 0.55, p90: 0.2 },
        }}
        weightUncertainty={{ method: "observed_bootstrap_portfolios_by_pc1_score" }}
      />
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("Synthetic Index ETF Trust")).toBeInTheDocument();
    expect(screen.getByLabelText("Joint low scenario 70.0%")).toBeInTheDocument();
    expect(screen.getByLabelText("Joint median scenario 55.0%")).toBeInTheDocument();
    expect(screen.getByLabelText("Joint high scenario 20.0%")).toBeInTheDocument();
    expect(screen.getByText(/Joint low 70\.0%.*median 55\.0%.*high 20\.0%/)).toBeInTheDocument();
    expect(screen.queryByText("20.0\u201370.0%")).not.toBeInTheDocument();
  });

  it("drops a group name draft when another device removes the group", () => {
    const upd = vi.fn();
    const sidebar = (names) => (
      <OptimizeSidebar
        cfg={{ ...baseOptimizeCfg, groups: names.map((name) => ({ name, budget: 0 })) }}
        upd={upd}
        dataSource="yfinance"
      />
    );
    const view = render(sidebar(["Equity", "Bonds"]));
    fireEvent.change(screen.getAllByPlaceholderText(T.common.group)[0], {
      target: { value: "Stocks" },
    });

    view.rerender(sidebar(["Bonds"]));
    const name = screen.getByPlaceholderText(T.common.group);
    expect(name).toHaveValue("Bonds");
    fireEvent.blur(name);

    expect(upd).not.toHaveBeenCalled();
  });

  it("keeps the tickers of an asset group whose name is cleared and typed again", () => {
    let cfg;
    function Harness() {
      const [state, setState] = useState({
        ...baseOptimizeCfg,
        tickers: ["SPY", "EFA", "TLT"].map((ticker) => ({
          ticker,
          minWeight: 0,
          maxWeight: 100,
          group: ticker === "TLT" ? "" : "Equity",
        })),
        groups: [{ name: "Equity", budget: 0 }],
      });
      cfg = state;
      return (
        <OptimizeSidebar
          cfg={state}
          upd={(path, value) => setState((previous) => ({ ...previous, [path]: value }))}
          dataSource="yfinance"
        />
      );
    }
    render(<Harness />);
    const name = screen.getByPlaceholderText(T.common.group);

    fireEvent.change(name, { target: { value: "" } });
    fireEvent.blur(name);
    expect(name).toHaveValue("Equity");
    fireEvent.change(name, { target: { value: "" } });
    fireEvent.change(name, { target: { value: "Stocks" } });
    fireEvent.blur(name);

    expect(cfg.groups).toEqual([{ name: "Stocks", budget: 0 }]);
    expect(cfg.tickers.map(({ ticker, group }) => [ticker, group])).toEqual([
      ["SPY", "Stocks"],
      ["EFA", "Stocks"],
      ["TLT", ""],
    ]);
  });

  it("retains and rejects invalid custom constraint drafts without persisting them", () => {
    const upd = vi.fn();
    render(
      <OptimizeSidebar
        cfg={{
          ...baseOptimizeCfg,
          leverageEnabled: true,
          maxLeverage: 150,
          tickers: [{ ticker: "SPY", minWeight: 0, maxWeight: 100, group: "Equity" }],
          groups: [{ name: "Equity", budget: 0 }],
        }}
        upd={upd}
        dataSource="yfinance"
      />
    );

    const minimum = screen.getByRole("textbox", { name: "SPY minimum weight" });
    const maximum = screen.getByRole("textbox", { name: "SPY maximum weight" });
    const budget = screen.getByRole("textbox", { name: "Equity group budget" });

    expect(minimum).toHaveAttribute("min", "0");
    expect(minimum).toHaveAttribute("max", "150");
    expect(maximum).toHaveAttribute("max", "150");
    expect(budget).toHaveAttribute("max", "150");
    expect(budget).toHaveValue("");

    fireEvent.focus(minimum);
    fireEvent.change(minimum, { target: { value: "-" } });
    expect(minimum).toHaveValue("-");
    expect(upd).not.toHaveBeenCalledWith("tickers", expect.anything());
    fireEvent.blur(minimum);
    expect(minimum).toHaveValue("-");
    expect(minimum).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(minimum.getAttribute("aria-describedby"))).toHaveTextContent(
      "Enter a valid number."
    );

    fireEvent.focus(minimum);
    fireEvent.change(minimum, { target: { value: "Infinity" } });
    fireEvent.blur(minimum);
    expect(minimum).toHaveValue("Infinity");
    expect(upd).not.toHaveBeenCalledWith("tickers", expect.anything());

    fireEvent.focus(minimum);
    fireEvent.change(minimum, { target: { value: "-1" } });
    expect(minimum).toHaveValue("-1");
    expect(minimum).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(minimum.getAttribute("aria-describedby"))).toHaveTextContent(
      "Value must be between 0 and 150."
    );

    fireEvent.focus(maximum);
    fireEvent.change(maximum, { target: { value: "151" } });
    expect(maximum).toHaveValue("151");
    expect(maximum).toHaveAttribute("aria-invalid", "true");
    expect(upd).not.toHaveBeenCalledWith("tickers", expect.anything());

    fireEvent.focus(budget);
    fireEvent.change(budget, { target: { value: "151" } });
    expect(budget).toHaveValue("151");
    expect(budget).toHaveAttribute("aria-invalid", "true");
    expect(upd).not.toHaveBeenCalledWith("groups", expect.anything());
  });

  it("preserves blank default and auto semantics across the leveraged constraint range", () => {
    const upd = vi.fn();
    render(
      <OptimizeSidebar
        cfg={{
          ...baseOptimizeCfg,
          leverageEnabled: true,
          maxLeverage: 175,
          tickers: [{ ticker: "SPY", minWeight: 25, maxWeight: 140, group: "Equity" }],
          groups: [{ name: "Equity", budget: 25 }],
        }}
        upd={upd}
        dataSource="yfinance"
      />
    );

    const minimum = screen.getByRole("textbox", { name: "SPY minimum weight" });
    const maximum = screen.getByRole("textbox", { name: "SPY maximum weight" });
    const budget = screen.getByRole("textbox", { name: "Equity group budget" });

    fireEvent.focus(maximum);
    fireEvent.change(maximum, { target: { value: "175" } });
    expect(upd).toHaveBeenCalledWith("tickers", [
      { ticker: "SPY", minWeight: 25, maxWeight: 175, group: "Equity" },
    ]);

    upd.mockClear();
    fireEvent.change(maximum, { target: { value: "" } });
    expect(maximum).toHaveValue("");
    expect(upd).toHaveBeenCalledWith("tickers", [
      { ticker: "SPY", minWeight: 25, maxWeight: 100, group: "Equity" },
    ]);
    upd.mockClear();
    fireEvent.blur(maximum);
    expect(maximum).toHaveValue("");
    expect(upd).not.toHaveBeenCalled();

    upd.mockClear();
    fireEvent.focus(minimum);
    fireEvent.change(minimum, { target: { value: "" } });
    fireEvent.blur(minimum);
    expect(minimum).toHaveValue("");
    expect(upd).toHaveBeenCalledWith("tickers", [
      { ticker: "SPY", minWeight: 0, maxWeight: 140, group: "Equity" },
    ]);

    upd.mockClear();
    fireEvent.focus(budget);
    fireEvent.change(budget, { target: { value: "" } });
    fireEvent.blur(budget);
    expect(budget).toHaveValue("");
    expect(upd).toHaveBeenCalledWith("groups", [{ name: "Equity", budget: 0 }]);

    upd.mockClear();
    fireEvent.focus(budget);
    fireEvent.change(budget, { target: { value: "0" } });
    expect(budget).toHaveValue("0");
    expect(upd).toHaveBeenCalledWith("groups", [{ name: "Equity", budget: 0 }]);
  });

  it("caps custom constraints at 100% when leverage is disabled", () => {
    const { rerender } = render(
      <OptimizeSidebar
        cfg={{
          ...baseOptimizeCfg,
          tickers: [{ ticker: "SPY", minWeight: 0, maxWeight: 100, group: "Equity" }],
          groups: [{ name: "Equity", budget: 0 }],
        }}
        upd={vi.fn()}
        dataSource="yfinance"
      />
    );

    const maximum = screen.getByRole("textbox", { name: "SPY maximum weight" });
    const budget = screen.getByRole("textbox", { name: "Equity group budget" });
    expect(maximum).toHaveAttribute("max", "100");
    expect(budget).toHaveAttribute("max", "100");

    fireEvent.focus(maximum);
    fireEvent.change(maximum, { target: { value: "100.01" } });
    expect(maximum).toHaveValue("100.01");
    expect(maximum).toHaveAttribute("aria-invalid", "true");
    fireEvent.blur(maximum);

    rerender(
      <OptimizeSidebar
        cfg={{
          ...baseOptimizeCfg,
          leverageEnabled: true,
          maxLeverage: 150,
          tickers: [{ ticker: "SPY", minWeight: 0, maxWeight: 150, group: "Equity" }],
          groups: [{ name: "Equity", budget: 0 }],
        }}
        upd={vi.fn()}
        dataSource="yfinance"
      />
    );
    expect(maximum).toHaveValue("150");
    expect(maximum).toHaveAttribute("max", "150");
    expect(maximum).toHaveAttribute("aria-invalid", "false");

    rerender(
      <OptimizeSidebar
        cfg={{
          ...baseOptimizeCfg,
          leverageEnabled: false,
          maxLeverage: 150,
          tickers: [{ ticker: "SPY", minWeight: 0, maxWeight: 150, group: "Equity" }],
          groups: [{ name: "Equity", budget: 0 }],
        }}
        upd={vi.fn()}
        dataSource="yfinance"
      />
    );
    expect(maximum).toHaveValue("150");
    expect(maximum).toHaveAttribute("max", "100");
    expect(maximum).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(maximum.getAttribute("aria-describedby"))).toHaveTextContent(
      "Value must be between 0 and 100."
    );
  });
});

describe("Strategy leverage-rate and input accessibility UI", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps transaction cost configurable without enabling leverage", () => {
    const backtest = render(
      <BacktestSidebar
        cfg={{ ...baseBacktestCfg, leverageEnabled: false }}
        upd={vi.fn()}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    expect(screen.getByText("Transaction Costs", { exact: true })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Spread / slippage" })).toHaveValue("0.1");
    expect(screen.getByRole("spinbutton", { name: "Fixed fee per order" })).toHaveValue("0");
    backtest.unmount();

    render(
      <OptimizeSidebar
        cfg={{ ...baseOptimizeCfg, leverageEnabled: false }}
        upd={vi.fn()}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "EVALUATION" }));
    expect(screen.queryByRole("spinbutton", { name: "Spread / slippage" })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: "Fixed fee per order" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    expect(screen.getByText("Transaction Costs", { exact: true })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Spread / slippage" })).toHaveValue("0.1");
    expect(screen.getByRole("spinbutton", { name: "Fixed fee per order" })).toHaveValue("0");
  });

  it("uses the shared inline leverage acknowledgement in both workflows", () => {
    const backtest = render(
      <BacktestSidebar
        cfg={{ ...baseBacktestCfg, leverageEnabled: false }}
        upd={vi.fn()}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable Leverage" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "LEVERAGE MODE" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    backtest.unmount();

    render(
      <OptimizeSidebar
        cfg={{ ...baseOptimizeCfg, leverageEnabled: false }}
        upd={vi.fn()}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Enable Leverage" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "LEVERAGE MODE" })).toBeVisible();
  });

  it("gives weight and Black-Litterman numeric inputs localized accessible names", () => {
    const { unmount } = render(
      <WeightEditor title="Weights" weights={[{ ticker: "SPY", weight: 1 }]} onChange={vi.fn()} />
    );
    expect(screen.getByRole("spinbutton", { name: "SPY weight" })).toBeInTheDocument();
    unmount();

    render(
      <BLViewsEditor
        tickers={[{ ticker: "SPY" }]}
        views={[
          {
            id: "view-1",
            type: "absolute",
            tickerA: "SPY",
            tickerB: "",
            q: 7.5,
            confidence: 65,
          },
        ]}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByRole("spinbutton", { name: "Expected Return" })).toHaveValue("7.5");
    expect(screen.getByRole("spinbutton", { name: "Confidence" })).toHaveValue("65");
  });

  it("Backtest fetches the active USD rate with visible spread and FRED provenance", async () => {
    const upd = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("/api/margin-rate")) {
          return {
            ok: true,
            json: async () => ({
              benchmark: 0.045,
              spread: 0.015,
              total: 0.06,
              source: "FRED FEDFUNDS",
              as_of: "2026-10-01",
              currency: "USD",
            }),
          };
        }
        return { ok: true, json: async () => ({ valid: true, name: "SPY" }) };
      })
    );

    render(
      <BacktestSidebar
        cfg={{ ...baseBacktestCfg, borrowRate: 6 }}
        upd={upd}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    expect(screen.queryByText("\\u00D7")).not.toBeInTheDocument();
    expect(screen.getByText("×")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use current rate" }));

    await waitFor(() => expect(upd).toHaveBeenCalledWith("borrowRate", 6));
    const requestUrl = globalThis.fetch.mock.calls.find(([url]) =>
      String(url).includes("/api/margin-rate")
    )[0];
    expect(requestUrl).toContain("currency=USD");
    expect(requestUrl).toContain("broker_spread=0.015");
    expect(screen.getByText(/FRED FEDFUNDS 2026-10-01/)).toBeInTheDocument();
    expect(screen.getAllByText(/broker spread 1\.5%/i)).toHaveLength(1);
  });

  it("Optimize fetches the active EUR rate with the same visible provenance", async () => {
    const upd = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("/api/margin-rate")) {
          return {
            ok: true,
            json: async () => ({
              benchmark: 0.025,
              spread: 0.01,
              total: 0.035,
              source: "FRED ECBDFR",
              as_of: "2026-07-01",
              currency: "EUR",
            }),
          };
        }
        return { ok: true, json: async () => ({ valid: true, name: "SPY" }) };
      })
    );

    render(
      <OptimizeSidebar
        cfg={{ ...baseOptimizeCfg, leverageEnabled: true, borrowRate: 3.5 }}
        upd={upd}
        denomination="EUR"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    fireEvent.click(screen.getByRole("button", { name: "Use current rate" }));

    await waitFor(() => expect(upd).toHaveBeenCalledWith("borrowRate", 3.5));
    const requestUrl = globalThis.fetch.mock.calls.find(([url]) =>
      String(url).includes("/api/margin-rate")
    )[0];
    expect(requestUrl).toContain("currency=EUR");
    expect(requestUrl).toContain("broker_spread=0.01");
    expect(screen.getByText(/FRED ECBDFR.*2026-07-01/)).toBeInTheDocument();
    expect(screen.getAllByText(/broker spread 1%/i)).toHaveLength(1);
  });

  it("restores the complete fetched-rate provenance after switching Strategy workflows", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("/api/margin-rate")) {
          return {
            ok: true,
            json: async () => ({
              benchmark: 0.0225,
              spread: 0.01,
              total: 0.0325,
              source: "FRED ECBDFR",
              as_of: "2026-08-17",
              currency: "EUR",
            }),
          };
        }
        return { ok: true, json: async () => ({ valid: true, name: "SPY" }) };
      })
    );

    const optimize = render(
      <OptimizeSidebar
        cfg={{ ...baseOptimizeCfg, leverageEnabled: true, borrowRate: 3.25 }}
        upd={vi.fn()}
        denomination="EUR"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    fireEvent.click(screen.getByRole("button", { name: "Use current rate" }));
    await screen.findByText(/FRED ECBDFR 2026-08-17.*Benchmark 2\.25%.*broker spread 1%.*3\.25%/i);
    optimize.unmount();

    render(
      <BacktestSidebar
        cfg={{ ...baseBacktestCfg, leverageEnabled: true, borrowRate: 3.25 }}
        upd={vi.fn()}
        denomination="EUR"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    expect(
      screen.getByText(/FRED ECBDFR 2026-08-17.*Benchmark 2\.25%.*broker spread 1%.*3\.25%/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Broker spread 1%$/i)).toBeNull();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps the borrow rate and the stored quote when the live margin rate is unavailable", async () => {
    const legacyQuote = JSON.stringify({
      schema_version: 1,
      benchmark: 0.045,
      spread: 0.015,
      total: 0.06,
      source: "fallback",
      as_of: "",
      currency: "USD",
    });
    localStorage.setItem("meridian:strategy:margin-rate:USD", legacyQuote);
    const upd = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("/api/margin-rate")) {
          return {
            ok: false,
            status: 503,
            statusText: "Service Unavailable",
            json: async () => ({ detail: { code: "margin_rate_unavailable" } }),
          };
        }
        return { ok: true, json: async () => ({ valid: true, name: "SPY" }) };
      })
    );

    render(
      <BacktestSidebar
        cfg={{ ...baseBacktestCfg, leverageEnabled: true, borrowRate: 6 }}
        upd={upd}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    expect(screen.getByText(/fallback.*Benchmark 4\.5%/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use current rate" }));

    expect((await screen.findByRole("alert")).textContent).toBe(T.optimize.rateFetchFailed);
    expect(upd).not.toHaveBeenCalledWith("borrowRate", expect.anything());
    expect(localStorage.getItem("meridian:strategy:margin-rate:USD")).toBe(legacyQuote);
  });

  it("rejects malformed cached rate provenance instead of displaying it", () => {
    localStorage.setItem(
      "meridian:strategy:margin-rate:EUR",
      JSON.stringify({ schema_version: 1, currency: "EUR", source: "forged" })
    );

    render(
      <BacktestSidebar
        cfg={{ ...baseBacktestCfg, leverageEnabled: true }}
        upd={vi.fn()}
        denomination="EUR"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    expect(screen.getByText("Broker spread 1%", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/forged/i)).toBeNull();
    expect(localStorage.getItem("meridian:strategy:margin-rate:EUR")).toBeNull();
  });
});

describe("Strategy sidebar navigation and settings harmony", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("restores the last-visited sidebar tab across workflow switches", () => {
    const first = render(
      <BacktestSidebar
        cfg={baseBacktestCfg}
        upd={vi.fn()}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "SETTINGS" }));
    expect(screen.getByText("Date Range", { exact: true })).toBeInTheDocument();
    first.unmount();

    const second = render(
      <BacktestSidebar
        cfg={baseBacktestCfg}
        upd={vi.fn()}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    expect(
      screen.getByText("Date Range", { exact: true }),
      "a remount restores the persisted Settings tab, not Portfolio"
    ).toBeInTheDocument();
    second.unmount();

    render(
      <OptimizeSidebar
        cfg={baseOptimizeCfg}
        upd={vi.fn()}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    expect(
      screen.getByText(T.optimize.assetsConstraints, { exact: true }),
      "Optimize keeps its own default Tickers tab"
    ).toBeInTheDocument();
  });

  it("falls back to the default tab when the persisted selection is malformed", () => {
    localStorage.setItem(
      "meridian:portfolio:sidebarTab:backtest",
      JSON.stringify("not-a-real-tab")
    );
    render(
      <BacktestSidebar
        cfg={baseBacktestCfg}
        upd={vi.fn()}
        denomination="USD"
        dataSource="yfinance"
      />
    );
    expect(screen.getByText(T.backtest.portfolioWeights, { exact: true })).toBeInTheDocument();
  });
});
