import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../features/strategy/BacktestContent", () => ({ default: () => null }));
vi.mock("../features/strategy/ExploreContent", () => ({ default: () => null }));
vi.mock("../features/strategy/OptimizeContent", async () => {
  const { default: OptimalWeightsTable } = await import("../features/strategy/OptimalWeightsTable");
  return {
    default: function OptimizeWeightsOnly({ result, dataSource }) {
      return (
        <OptimalWeightsTable optimalWeights={result?.optimal_weights} dataSource={dataSource} />
      );
    },
  };
});

import PortfolioTab from "../features/strategy/PortfolioTab";
import OptimalWeightsTable from "../features/strategy/OptimalWeightsTable";
import OptimizeSidebar from "../features/strategy/OptimizeSidebar";
import WeightEditor from "../components/WeightEditor";
import { T } from "../i18n";
import { clearTickerValidationCache } from "../utils/tickerValidation";

const definitive = (body) => ({ ok: true, status: 200, json: async () => body });

function installValidationFetch(respond) {
  const validations = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      const path = String(url);
      if (!path.includes("/api/validate-ticker")) return definitive({});
      const params = new URL(path, "http://localhost").searchParams;
      validations.push(`${params.get("data_source")}:${params.get("ticker")}`);
      return respond(params.get("ticker"));
    })
  );
  return validations;
}

async function settleValidation() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(501);
  });
}

function optimizeRow(ticker) {
  return { ticker, minWeight: 0, maxWeight: 100, group: "" };
}

describe("Strategy ticker validation across mode switches", () => {
  beforeEach(() => {
    localStorage.clear();
    clearTickerValidationCache();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("sends one request per ticker across Backtest and Optimize switches", async () => {
    const validations = installValidationFetch((ticker) =>
      definitive({ valid: true, name: `Fixture ${ticker}` })
    );
    localStorage.setItem("meridian:portfolioMode", JSON.stringify("backtest"));
    localStorage.setItem(
      "meridian:backtest",
      JSON.stringify({
        weights: [
          { ticker: "SPY", weight: 0.6 },
          { ticker: "BND", weight: 0.4 },
        ],
      })
    );
    localStorage.setItem(
      "meridian:optimize",
      JSON.stringify({ tickers: ["SPY", "BND", "GLD"].map(optimizeRow) })
    );
    localStorage.setItem(
      "meridian:portfolio:result:optimize",
      JSON.stringify({
        stats: {},
        portfolio_stats: {},
        optimal_weights: {
          SPY: { weight: 0.5 },
          BND: { weight: 0.3 },
          GLD: { weight: 0.2 },
        },
        frontier: [],
        individual_assets: [],
        dates: [],
        wealth_nominal: [],
        wealth_real: [],
        drawdown: [],
        annual_returns: [],
        annual_income: [],
      })
    );

    render(<PortfolioTab dataSource="yfinance" />);
    await settleValidation();
    expect(screen.getAllByText(/^Fixture /)).toHaveLength(2);

    for (let round = 0; round < 2; round += 1) {
      fireEvent.click(screen.getByRole("button", { name: T.portfolioTab.optimize }));
      await settleValidation();
      expect(screen.getAllByText(/^Fixture /)).toHaveLength(6);

      fireEvent.click(screen.getByRole("button", { name: T.portfolioTab.backtest }));
      await settleValidation();
      expect(screen.getAllByText(/^Fixture /)).toHaveLength(2);
    }

    expect(validations.sort()).toEqual(["yfinance:BND", "yfinance:GLD", "yfinance:SPY"]);
  });

  it("keeps a shared request alive for the next mode after the first mode unmounts", async () => {
    let reply;
    const validations = installValidationFetch(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        })
    );
    const backtest = render(
      <WeightEditor weights={[{ ticker: "SPY", weight: 1 }]} onChange={vi.fn()} />
    );
    await settleValidation();
    backtest.unmount();

    render(
      <OptimizeSidebar
        cfg={{ tickers: [optimizeRow("SPY")], groups: [] }}
        upd={vi.fn()}
        dataSource="yfinance"
      />
    );
    await settleValidation();
    await act(async () => {
      reply(definitive({ valid: true, name: "Fixture SPY" }));
    });

    expect(screen.getByText("Fixture SPY")).toBeInTheDocument();
    expect(validations).toEqual(["yfinance:SPY"]);
  });

  it("keeps valid answers and checks a failed or not-found ticker again", async () => {
    let spyFailures = 1;
    const validations = installValidationFetch((ticker) => {
      if (ticker === "SPY" && spyFailures-- > 0) {
        return { ok: false, status: 503, json: async () => ({ detail: "unavailable" }) };
      }
      return ticker === "SPY"
        ? definitive({ valid: true, name: "Fixture SPY" })
        : definitive({ valid: false, name: null });
    });
    const weights = { SPY: { weight: 0.5 }, ZZZZ: { weight: 0.5 } };

    const failed = render(<OptimalWeightsTable optimalWeights={weights} />);
    await settleValidation();
    expect(screen.queryByText("Fixture SPY")).toBeNull();
    failed.unmount();

    for (let mount = 0; mount < 2; mount += 1) {
      const view = render(<OptimalWeightsTable optimalWeights={weights} />);
      await settleValidation();
      expect(screen.getByText("Fixture SPY")).toBeInTheDocument();
      view.unmount();
    }

    expect(validations).toEqual([
      "yfinance:SPY",
      "yfinance:ZZZZ",
      "yfinance:SPY",
      "yfinance:ZZZZ",
      "yfinance:ZZZZ",
    ]);
  });

  it("shows a ticker as not valid on a provider integrity failure and does not keep that answer", async () => {
    let failures = 1;
    const validations = installValidationFetch(() =>
      failures-- > 0
        ? { ok: false, status: 502, json: async () => ({ detail: "provider_integrity" }) }
        : definitive({ valid: true, name: "Fixture SPY" })
    );

    const failed = render(
      <WeightEditor
        weights={[{ ticker: "SPY", weight: 1 }]}
        onChange={vi.fn()}
        dataSource="sharadar"
      />
    );
    await settleValidation();
    expect(screen.getByText(T.common.tickerNotFound.replace("{ticker}", "SPY"))).toBeVisible();
    failed.unmount();

    render(
      <WeightEditor
        weights={[{ ticker: "SPY", weight: 1 }]}
        onChange={vi.fn()}
        dataSource="sharadar"
      />
    );
    await settleValidation();
    expect(screen.getByText("Fixture SPY")).toBeInTheDocument();
    expect(validations).toEqual(["sharadar:SPY", "sharadar:SPY"]);
  });
});
