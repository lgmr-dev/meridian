import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyLang } from "../i18n";
import { EN } from "../i18n/en";
import { PT_BR } from "../i18n/pt-BR";
import BacktestContent from "../features/strategy/BacktestContent";
import DrawdownChart from "../features/strategy/DrawdownChart";
import ExploreContent from "../features/strategy/ExploreContent";
import GrowthChart from "../features/strategy/GrowthChart";
import OptimizeContent from "../features/strategy/OptimizeContent";
import StatsTable from "../features/strategy/StatsTable";

const rechartsState = vi.hoisted(() => ({ areas: [], lines: [] }));

vi.mock("recharts", () => {
  const Container = ({ children }) => <div>{children}</div>;
  const Chart = ({ children }) => <svg>{children}</svg>;
  const Child = () => null;
  return {
    Area: (props) => {
      rechartsState.areas.push(props);
      return null;
    },
    CartesianGrid: Child,
    ComposedChart: Chart,
    Line: (props) => {
      rechartsState.lines.push(props);
      return null;
    },
    ResponsiveContainer: Container,
    Tooltip: Child,
    XAxis: Child,
    YAxis: Child,
  };
});

vi.mock("../features/strategy/AnnualReturnsChart", () => ({ default: () => null }));
vi.mock("../features/strategy/CorrelationMatrix", () => ({ default: () => null }));
vi.mock("../features/strategy/DendrogramChart", () => ({ default: () => null }));
vi.mock("../features/strategy/EfficientFrontierChart", () => ({ default: () => null }));
vi.mock("../features/strategy/IncomeChart", () => ({ default: () => null }));
vi.mock("../features/strategy/MCBacktestChart", () => ({ default: () => null }));
vi.mock("../features/strategy/MCLeverageDriftChart", () => ({ default: () => null }));
vi.mock("../features/strategy/OptimalWeightsTable", () => ({ default: () => null }));
vi.mock("../features/strategy/ProjectionChart", () => ({ default: () => null }));
vi.mock("../features/strategy/RollingChart", () => ({ default: () => null }));

function optimizeResult() {
  return {
    objective: "sharpe",
    elapsed_seconds: 0,
    converged: 1,
    n_bootstrap: 1,
    optimal_weights: {},
    stats: {
      cagr: 0,
      real_cagr: 0,
      std_dev: 0,
      sharpe: 0,
      sortino: null,
      max_drawdown: 0,
      max_dd_start: "",
      max_dd_end: "",
      calmar: 1.23,
    },
    dates: ["2020-01"],
    wealth_nominal: [100000],
    wealth_real: [100000],
    drawdown: [0],
    comparisons: {},
    annual_returns: [],
    annual_income: [],
    rolling: [],
    history_start: "2020-01",
    history_end: "2020-01",
    history_months: 1,
    initial_amount: 100000,
    rebalance: "annual",
  };
}

describe("Strategy Round 15 frontend correctness", () => {
  beforeEach(() => {
    applyLang("en");
    rechartsState.areas = [];
    rechartsState.lines = [];
  });

  afterEach(() => applyLang("en"));

  it("recomputes memo-sensitive Strategy labels after an in-place language change", () => {
    const statsProps = { stats: { cagr: 0 } };
    const stats = render(<StatsTable {...statsProps} />);
    expect(screen.getByText("Real CAGR")).toBeInTheDocument();
    expect(screen.getByText("Portfolio")).toBeInTheDocument();

    applyLang("pt-BR");
    stats.rerender(<StatsTable {...statsProps} />);
    expect(screen.getByText("CAGR Real")).toBeInTheDocument();
    expect(screen.getByText("Portfólio")).toBeInTheDocument();
    stats.unmount();

    applyLang("en");
    const result = optimizeResult();
    const optimize = render(
      <OptimizeContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />
    );
    expect(screen.getByText("Max Sharpe")).toBeInTheDocument();
    expect(screen.getByText("Annual")).toBeInTheDocument();

    applyLang("pt-BR");
    optimize.rerender(
      <OptimizeContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />
    );
    expect(screen.getByText("Máx Sharpe")).toBeInTheDocument();
    expect(screen.getByText("Anual")).toBeInTheDocument();
    optimize.unmount();

    applyLang("en");
    const exploreProps = { result: null, loading: false, run: vi.fn(), onPurge: vi.fn() };
    const explore = render(<ExploreContent {...exploreProps} />);
    expect(screen.getByText("Hierarchical Clustering")).toBeInTheDocument();

    applyLang("pt-BR");
    explore.rerender(<ExploreContent {...exploreProps} />);
    expect(screen.getByText("Clusterização Hierárquica")).toBeInTheDocument();
  });

  it("promotes Calmar to the headline metrics in Backtest and Optimize", () => {
    const result = optimizeResult();
    const backtest = render(
      <BacktestContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />
    );
    expect(screen.getAllByText("Calmar").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("1.23")).toHaveLength(2);
    backtest.unmount();

    render(<OptimizeContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />);
    expect(screen.getAllByText("Calmar").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("1.23")).toHaveLength(2);
  });

  it("harmonizes Backtest and Optimize hero provenance without repeating results", () => {
    const backtestResult = {
      ...optimizeResult(),
      elapsed_seconds: 1.2,
      mc_result: {
        n_simulations: 2000,
        simulation_months: 120,
      },
    };
    const backtest = render(
      <BacktestContent
        result={backtestResult}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
        denomination="EUR"
      />
    );
    const backtestLabels = ["EUR", "2,000 sims", "1.2s", "HICP"];
    for (const label of backtestLabels) {
      expect(screen.getByText(label, { exact: true })).toBeInTheDocument();
    }
    expect(screen.queryByText("2020-01 → 2020-01", { exact: true })).toBeNull();
    backtest.unmount();

    render(
      <OptimizeContent
        result={{
          ...optimizeResult(),
          objective: "kelly",
          elapsed_seconds: 2.3,
          converged: 2400,
          n_bootstrap: 5000,
          projection: {
            n_simulations: 3000,
            projection_months: 360,
            ruin_rate: 0.04,
          },
        }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
        denomination="EUR"
      />
    );
    const optimizeLabels = ["EUR", "3,000 sims", "2.3s", "HICP", "Bootstrap", "Max Kelly"];
    for (const label of optimizeLabels) {
      expect(screen.getByText(label, { exact: true })).toBeInTheDocument();
    }
    expect(screen.queryByText("2,400/5,000 converged", { exact: true })).toBeNull();
    expect(screen.queryByText("Bootstrap (2,400/5,000)", { exact: true })).toBeNull();
    const ruinTile = screen.getByText("Ruin Rate", { exact: true }).parentElement?.parentElement;
    expect(ruinTile).toHaveTextContent("4.0%");
    expect(ruinTile).toHaveTextContent("Forward projection");
  });

  it("shows method-neutral bootstrap progress without mislabeling deterministic HRP", () => {
    const { rerender } = render(
      <OptimizeContent
        result={null}
        loading
        progress={{ phase: "optimize", current: 20, total: 5000, detail: "Bootstrap Kelly" }}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );

    expect(screen.getByText("Bootstrap (20/5,000)", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/Kelly/)).toBeNull();

    rerender(
      <OptimizeContent
        result={null}
        loading
        progress={{ phase: "optimize", current: 0, total: 1, detail: "HRP allocation" }}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );
    expect(screen.getByText("HRP allocation", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/Bootstrap/)).toBeNull();

    rerender(
      <OptimizeContent
        result={null}
        loading
        progress={{ phase: "projection", current: 0, total: 1, detail: "Forward projection" }}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );
    expect(screen.getByText("Projecting", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/Running forward projection/i)).toBeNull();
  });

  it("keeps comparison wire keys stable and localizes every display surface", () => {
    applyLang("pt-BR");
    const comparisons = {
      "Equal Weight": {
        wealth_nominal: [100000],
        wealth_real: [100000],
        drawdown: [-0.1],
        stats: { cagr: 0 },
      },
    };

    render(
      <GrowthChart
        dates={["2020-01"]}
        nominal={[100000]}
        real={[100000]}
        comparisons={comparisons}
      />
    );
    const equalWeightLine = rechartsState.lines.find((line) => line.dataKey === "Equal Weight");
    expect(equalWeightLine).toMatchObject({
      dataKey: "Equal Weight",
      name: PT_BR.backtest.equalWeightBenchmark,
    });

    render(<DrawdownChart dates={["2020-01"]} drawdown={[0]} comparisons={comparisons} />);
    const equalWeightArea = rechartsState.areas.find((area) => area.dataKey === "Equal Weight");
    expect(equalWeightArea).toMatchObject({
      dataKey: "Equal Weight",
      name: PT_BR.backtest.equalWeightBenchmark,
    });

    render(<StatsTable stats={{ cagr: 0 }} comparisons={comparisons} />);
    expect(
      screen.getByRole("columnheader", { name: PT_BR.backtest.equalWeightBenchmark })
    ).toBeInTheDocument();
    expect(comparisons).toHaveProperty("Equal Weight");
  });

  it("explains a backend-declared unavailable capital-allocation envelope", () => {
    const baseResult = {
      objective: "sortino",
      elapsed_seconds: 0,
      converged: 1,
      n_bootstrap: 1,
      optimal_weights: {},
    };
    const { rerender } = render(
      <OptimizeContent
        result={{
          ...baseResult,
          cml_status: {
            available: false,
            reason: "no_positive_net_excess_return",
          },
        }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      EN.optimize.cmlUnavailableNoPositiveExcess
    );

    for (const [reason, message] of [
      ["invalid_point_count", EN.optimize.cmlUnavailableInvalidPointCount],
      ["infeasible_constraints", EN.optimize.cmlUnavailableInfeasibleConstraints],
      ["unsupported_gross_domain", EN.optimize.cmlUnavailableUnsupportedGrossDomain],
      ["unsupported_financing_regime", EN.optimize.cmlUnavailableUnsupportedFinancingRegime],
      ["zero_risky_exposure", EN.optimize.cmlUnavailableZeroRiskyExposure],
      ["zero_volatility", EN.optimize.cmlUnavailableZeroVolatility],
      ["minimum_variance_unavailable", EN.optimize.cmlUnavailableMinimumVariance],
      ["maximum_return_unavailable", EN.optimize.cmlUnavailableMaximumReturn],
      ["future_reason", EN.optimize.cmlUnavailable],
    ]) {
      rerender(
        <OptimizeContent
          result={{ ...baseResult, cml_status: { available: false, reason } }}
          loading={false}
          run={vi.fn()}
          onPurge={vi.fn()}
        />
      );
      expect(screen.getByRole("status")).toHaveTextContent(message);
      expect(screen.getByRole("status")).not.toHaveTextContent(reason);
    }
  });

  it("does not label single-bootstrap return-tilted HRP as deterministic", () => {
    render(
      <OptimizeContent
        result={{
          objective: "hrp",
          hrp_kappa: 1.5,
          elapsed_seconds: 0,
          converged: 1,
          n_bootstrap: 1,
          optimal_weights: {},
        }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );

    expect(screen.queryByText("Bootstrap (1/1)")).not.toBeInTheDocument();
    expect(screen.queryByText(EN.optimize.deterministic)).not.toBeInTheDocument();
    expect(screen.getByText(EN.optimize.bootstrapMethod, { exact: true })).toBeInTheDocument();
  });
});
