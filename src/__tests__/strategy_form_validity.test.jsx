import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../features/strategy/resultProvenance", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    strategyResultMatchesRequest: (result) => Boolean(result),
  };
});

function mockContent(workflow, runLabel) {
  return function MockStrategyContent({
    result,
    run,
    runDisabled,
    runDisabledReason,
    staleResult,
  }) {
    return (
      <div>
        <button type="button" onClick={run} disabled={runDisabled}>
          {runLabel}
        </button>
        <span data-testid={`${workflow}-result`}>{result ? "current" : "hidden"}</span>
        <span data-testid={`${workflow}-stale`}>{staleResult ? "stale" : "fresh"}</span>
        {runDisabledReason && <span>{runDisabledReason}</span>}
      </div>
    );
  };
}

vi.mock("../features/strategy/BacktestContent", () => ({
  default: mockContent("backtest", "Run Backtest"),
}));
vi.mock("../features/strategy/OptimizeContent", () => ({
  default: mockContent("optimize", "Run Optimize"),
}));
vi.mock("../features/strategy/ExploreContent", () => ({
  default: mockContent("explore", "Run Explore"),
}));

import PortfolioTab from "../features/strategy/PortfolioTab";
import { makeDefaultBacktestWeights } from "../features/strategy/useBacktestConfig";
import { makeDefaultOptimizeTickers } from "../features/strategy/useOptimizeConfig";
import { T } from "../i18n";

function setPersisted(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function validPersistedResult(workflow) {
  if (workflow === "backtest") {
    return {
      stats: {},
      dates: [],
      wealth_nominal: [],
      wealth_real: [],
      drawdown: [],
      annual_returns: [],
      annual_income: [],
    };
  }
  if (workflow === "optimize") {
    return {
      stats: {},
      portfolio_stats: {},
      optimal_weights: {},
      frontier: [],
      individual_assets: [],
      dates: [],
      wealth_nominal: [],
      wealth_real: [],
      drawdown: [],
      annual_returns: [],
      annual_income: [],
    };
  }
  return {
    tickers: [],
    clusters: [],
    linkage_matrix: [],
    correlation_matrix: [],
    cluster_labels: {},
    n_clusters: 0,
    silhouette_score: 0,
  };
}

function installFetchHarness() {
  const strategyRequests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url, options = {}) => {
      const path = String(url);
      if (path.includes("/api/etf-universe")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ categories: { Commodities: ["GLD", "SLV", "DBC"] } }),
        });
      }
      if (path.includes("/api/validate-ticker")) {
        return Promise.resolve({ ok: true, json: async () => ({ valid: true, name: "Fixture" }) });
      }
      if (/\/api\/(backtest|optimize|cluster)$/.test(path)) {
        strategyRequests.push({ url: path, options });
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => {
            const error = new Error("Aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    })
  );
  return strategyRequests;
}

async function expectInvalidState(workflow, runLabel) {
  await waitFor(() => expect(screen.getByRole("button", { name: runLabel })).toBeDisabled());
  expect(screen.getByTestId(`${workflow}-result`)).toHaveTextContent("current");
  expect(screen.getByTestId(`${workflow}-stale`)).toHaveTextContent("stale");
  expect(screen.getByText(T.common.strategyInvalidInputs)).toBeInTheDocument();
}

describe("Strategy workflow-level numerical draft validity", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("retains stale Backtest output, blocks invalid values, and aborts active work", async () => {
    const requests = installFetchHarness();
    setPersisted("meridian:portfolioMode", "backtest");
    setPersisted("meridian:backtest", {
      initialAmount: 600000,
      weights: [
        { ticker: "SPY", weight: 0.6 },
        { ticker: "BND", weight: 0.4 },
      ],
    });
    setPersisted("meridian:portfolio:result:backtest", validPersistedResult("backtest"));

    render(<PortfolioTab dataSource="yfinance" />);
    expect(screen.getByTestId("backtest-result")).toHaveTextContent("current");

    const amount = screen.getByRole("spinbutton", { name: T.backtest.initialAmount });
    fireEvent.change(amount, { target: { value: "" } });
    await expectInvalidState("backtest", "Run Backtest");
    expect(requests).toHaveLength(0);

    fireEvent.change(amount, { target: { value: "600000" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Run Backtest" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Run Backtest" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(JSON.parse(requests[0].options.body).initial_amount).toBe(600000);

    fireEvent.change(amount, { target: { value: "" } });
    await waitFor(() => expect(requests[0].options.signal.aborted).toBe(true));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run Backtest" })).toBeDisabled()
    );
    expect(screen.getByTestId("backtest-result")).toHaveTextContent("current");
    expect(screen.getByText(T.common.strategyInvalidInputs)).toBeInTheDocument();
  });

  it("invalidates the Backtest aggregate and Run action when a 60/40 weight is cleared", async () => {
    installFetchHarness();
    setPersisted("meridian:portfolioMode", "backtest");
    setPersisted("meridian:backtest", {
      weights: [
        { ticker: "SPY", weight: 0.6 },
        { ticker: "BND", weight: 0.4 },
      ],
    });
    setPersisted("meridian:portfolio:result:backtest", validPersistedResult("backtest"));

    render(<PortfolioTab dataSource="yfinance" />);
    const spyWeight = screen.getByRole("spinbutton", { name: "SPY weight" });
    fireEvent.change(spyWeight, { target: { value: "" } });

    await expectInvalidState("backtest", "Run Backtest");
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent(T.common.weightsNonNegative);
    expect(
      screen.queryByText((text) => text.includes("Σ|w| = 100%") && text.includes("✓"))
    ).toBeNull();
  });

  it("gates Optimize on its visible draft and submits the restored exact value", async () => {
    const requests = installFetchHarness();
    setPersisted("meridian:portfolioMode", "optimize");
    setPersisted("meridian:optimize", { initialAmount: 600000 });
    setPersisted("meridian:portfolio:result:optimize", validPersistedResult("optimize"));

    render(<PortfolioTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: T.optimize.sidebarTabs.evaluation }));
    const amount = screen.getByRole("spinbutton", { name: T.backtest.initialAmount });
    fireEvent.change(amount, { target: { value: "" } });
    await expectInvalidState("optimize", "Run Optimize");
    expect(requests).toHaveLength(0);

    fireEvent.change(amount, { target: { value: "600000" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Run Optimize" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Run Optimize" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(JSON.parse(requests[0].options.body).initial_amount).toBe(600000);
  });

  const malformedCollectionValues = [
    ["non-array", "invalid"],
    ["null member", [null]],
  ];
  const malformedCollectionCases = [
    {
      workflow: "backtest",
      field: "weights",
      runLabel: "Run Backtest",
      message: () => T.backtest.weightsInvalidConfig,
      resetLabel: () => T.backtest.weightsReset,
      expectedPayload: () => ({ weights: makeDefaultBacktestWeights() }),
    },
    {
      workflow: "optimize",
      field: "tickers",
      runLabel: "Run Optimize",
      message: () => T.optimize.tickersInvalidConfig,
      resetLabel: () => T.optimize.tickersReset,
      expectedPayload: () => ({ tickers: makeDefaultOptimizeTickers().map((row) => row.ticker) }),
    },
    {
      workflow: "optimize",
      field: "groups",
      runLabel: "Run Optimize",
      message: () => T.optimize.groupsInvalidConfig,
      resetLabel: () => T.optimize.groupsReset,
      expectedPayload: () => ({ groups: [] }),
    },
    {
      workflow: "optimize",
      field: "blViews",
      runLabel: "Run Optimize",
      message: () => T.optimize.blInvalidConfig,
      resetLabel: () => T.optimize.blResetViews,
      settingsTab: true,
      expectedPayload: () => ({ bl_views: [] }),
    },
    {
      workflow: "explore",
      field: "categories",
      runLabel: "Run Explore",
      message: () => T.explore.categoriesInvalidConfig,
      resetLabel: () => T.explore.categoriesReset,
      expectedPayload: () => ({ categories: [] }),
    },
  ].flatMap((testCase) =>
    malformedCollectionValues.map(([shape, value]) => ({ ...testCase, shape, value }))
  );

  it.each(malformedCollectionCases)(
    "gates and explicitly repairs malformed persisted $workflow $field ($shape)",
    async ({
      workflow,
      field,
      runLabel,
      message,
      resetLabel,
      settingsTab,
      expectedPayload,
      value,
    }) => {
      const requests = installFetchHarness();
      setPersisted("meridian:portfolioMode", workflow);
      setPersisted(`meridian:${workflow}`, {
        [field]: value,
        ...(field === "blViews" ? { blViewsEnabled: true } : {}),
        ...(field === "categories" ? { categorySelection: "selected" } : {}),
      });
      setPersisted(`meridian:portfolio:result:${workflow}`, validPersistedResult(workflow));

      render(<PortfolioTab dataSource="yfinance" />);
      await expectInvalidState(workflow, runLabel);
      expect(requests).toHaveLength(0);
      expect(JSON.parse(localStorage.getItem(`meridian:${workflow}`))[field]).toEqual(value);

      if (settingsTab) {
        fireEvent.click(screen.getByRole("button", { name: T.optimize.sidebarTabs.settings }));
      }
      expect(screen.getByRole("alert")).toHaveTextContent(message());
      fireEvent.click(screen.getByRole("button", { name: resetLabel() }));

      await waitFor(() => expect(screen.getByRole("button", { name: runLabel })).toBeEnabled());
      expect(screen.queryByText(message())).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: runLabel }));
      await waitFor(() => expect(requests).toHaveLength(1));
      expect(JSON.parse(requests[0].options.body)).toMatchObject(expectedPayload());
    }
  );

  it("keeps sibling Strategy modes navigable when their persisted collections are malformed", async () => {
    installFetchHarness();
    setPersisted("meridian:portfolioMode", "explore");
    setPersisted("meridian:backtest", { weights: [null] });
    setPersisted("meridian:optimize", {
      tickers: [null],
      groups: [null],
      blViewsEnabled: true,
      blViews: [null],
    });

    render(<PortfolioTab dataSource="yfinance" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Run Explore" })).toBeEnabled());

    fireEvent.click(screen.getByRole("button", { name: T.portfolioTab.backtest }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run Backtest" })).toBeDisabled()
    );
    expect(screen.getByRole("alert")).toHaveTextContent(T.backtest.weightsInvalidConfig);

    fireEvent.click(screen.getByRole("button", { name: T.portfolioTab.optimize }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run Optimize" })).toBeDisabled()
    );
    expect(
      screen
        .getAllByRole("alert")
        .map((node) => node.textContent)
        .join(" ")
    ).toContain(T.optimize.tickersInvalidConfig);
    expect(
      screen
        .getAllByRole("alert")
        .map((node) => node.textContent)
        .join(" ")
    ).toContain(T.optimize.groupsInvalidConfig);
  });

  it("aborts an active Strategy request when synchronized collection state becomes malformed", async () => {
    const requests = installFetchHarness();
    setPersisted("meridian:portfolioMode", "backtest");

    render(<PortfolioTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "Run Backtest" }));
    await waitFor(() => expect(requests).toHaveLength(1));

    const synchronizedValue = JSON.stringify({ weights: [null] });
    localStorage.setItem("meridian:backtest", synchronizedValue);
    const persistSpy = vi.spyOn(localStorage, "setItem");
    act(() => {
      window.dispatchEvent(
        new window.CustomEvent("meridian:persisted-replace", {
          detail: {
            key: "meridian:backtest",
            newValue: synchronizedValue,
          },
        })
      );
    });

    await waitFor(() => expect(requests[0].options.signal.aborted).toBe(true));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run Backtest" })).toBeDisabled()
    );
    expect(screen.getByTestId("backtest-result")).toHaveTextContent("hidden");
    expect(screen.getByText(T.common.strategyInvalidInputs)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("meridian:backtest")).weights).toEqual([null]);
    expect(persistSpy).not.toHaveBeenCalledWith("meridian:backtest", expect.any(String));
  });

  it("gates Explore on its visible draft and submits the restored exact value", async () => {
    const requests = installFetchHarness();
    setPersisted("meridian:portfolioMode", "explore");
    setPersisted("meridian:explore", { minHistoryYears: 20, categorySelection: "all" });
    setPersisted("meridian:portfolio:result:explore", validPersistedResult("explore"));

    render(<PortfolioTab dataSource="yfinance" />);
    const history = screen.getByRole("spinbutton", { name: T.explore.minHistory });
    fireEvent.change(history, { target: { value: "" } });
    await expectInvalidState("explore", "Run Explore");
    expect(requests).toHaveLength(0);

    fireEvent.change(history, { target: { value: "20" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Run Explore" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Run Explore" }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(JSON.parse(requests[0].options.body).min_history_years).toBe(20);
  });
});
