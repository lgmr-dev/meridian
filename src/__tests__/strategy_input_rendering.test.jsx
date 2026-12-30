import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import WeightEditor from "../components/WeightEditor";
import CancelRunButton from "../components/ui/CancelRunButton";
import NumInput from "../components/ui/NumInput";
import TabActionBanner from "../components/ui/TabActionBanner";
import BacktestContent from "../features/strategy/BacktestContent";
import OptimizeContent from "../features/strategy/OptimizeContent";
import TransactionCostCard, {
  ProjectedTransactionCostCard,
} from "../features/strategy/TransactionCostCard";
import { applyLang } from "../i18n";
import { EN } from "../i18n/en";
import { C } from "../theme";

globalThis.ResizeObserver = class ResizeObserver {
  constructor(callback) {
    this.callback = callback;
  }

  observe(target) {
    this.callback([
      {
        target,
        contentRect: { width: 800, height: 400 },
      },
    ]);
  }
  unobserve() {}
  disconnect() {}
};

describe("Strategy numerical inputs", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      json: async () => ({ valid: true, name: "Synthetic fixture" }),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps empty and out-of-range NumInput drafts out of persisted config", () => {
    const onChange = vi.fn();
    render(<NumInput label="Bounded" value={10} min={1} max={20} step={1} onChange={onChange} />);
    const input = screen.getByRole("spinbutton", { name: "Bounded" });

    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid number.");

    fireEvent.change(input, { target: { value: "21" } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(input, { target: { value: "15" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith(15);
  });

  it("commits optional empty drafts and rejects fractional integer inputs", () => {
    const optionalChange = vi.fn();
    const { unmount } = render(
      <NumInput
        label="Optional year"
        value={2025}
        min={1900}
        max={2200}
        step={1}
        allowEmpty
        onChange={optionalChange}
      />
    );
    const optional = screen.getByRole("spinbutton", { name: "Optional year" });
    fireEvent.change(optional, { target: { value: "" } });
    fireEvent.blur(optional);
    expect(optionalChange).toHaveBeenLastCalledWith(null);
    expect(optional).toHaveAttribute("aria-invalid", "false");
    unmount();

    const integerChange = vi.fn();
    render(
      <NumInput
        label="Simulation count"
        value={10}
        min={1}
        max={20000}
        step={1}
        onChange={integerChange}
      />
    );
    const integer = screen.getByRole("spinbutton", { name: "Simulation count" });
    fireEvent.change(integer, { target: { value: "10.5" } });
    fireEvent.blur(integer);
    expect(integerChange).not.toHaveBeenCalled();
    expect(integer).toHaveValue("10.5");
    expect(integer).toHaveAttribute("aria-invalid", "true");
  });

  it("retains raw non-finite drafts and maps a blank to its configured semantic value", () => {
    const onChange = vi.fn();
    render(
      <NumInput
        ariaLabel="Raw percentage"
        value={100}
        min={0}
        max={150}
        step={0.01}
        allowEmpty
        emptyValue={100}
        rawDraft
        onChange={onChange}
      />
    );
    const input = screen.getByRole("textbox", { name: "Raw percentage" });

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Infinity" } });
    expect(input).toHaveValue("Infinity");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(input).toHaveValue("Infinity");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid number.");

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("aria-invalid", "false");
    expect(onChange).toHaveBeenLastCalledWith(100);
  });

  it("round-trips fractional weights without integer display drift", () => {
    const onChange = vi.fn();
    render(
      <WeightEditor
        title="Weights"
        weights={[{ ticker: "SPY", weight: 0.0909 }]}
        onChange={onChange}
      />
    );
    const weightInput = screen.getByRole("spinbutton");

    expect(weightInput).toHaveValue("9.09");
    fireEvent.focus(weightInput);
    fireEvent.change(weightInput, { target: { value: "33.5" } });

    expect(onChange).toHaveBeenLastCalledWith([{ ticker: "SPY", weight: 0.335 }]);
  });

  it("allows an empty zero-weight draft but invalidates zero once its ticker is populated", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <WeightEditor
        title="Weights"
        weights={[
          { ticker: "", weight: 0 },
          { ticker: "SPY", weight: 1 },
        ]}
        onChange={onChange}
      />
    );

    expect(screen.getByRole("spinbutton", { name: /ticker weight/i })).toHaveAttribute(
      "aria-invalid",
      "false"
    );
    expect(
      screen.getByText((text) => text.includes("Σ|w| = 100%") && text.includes("✓"))
    ).toBeInTheDocument();

    rerender(
      <WeightEditor
        title="Weights"
        weights={[
          { ticker: "GLD", weight: 0 },
          { ticker: "SPY", weight: 1 },
        ]}
        onChange={onChange}
      />
    );

    const populatedZero = screen.getByRole("spinbutton", { name: "GLD weight" });
    expect(populatedZero).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getByText((text) => text.includes("Σ|w| = 100%") && text.includes("⚠"))
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Weights must be finite");
    expect(
      screen.queryByText((text) => text.includes("Σ|w| = 100%") && text.includes("✓"))
    ).toBeNull();

    rerender(
      <WeightEditor
        title="Weights"
        weights={[
          { ticker: "GLD", weight: 0.1 },
          { ticker: "SPY", weight: 0.9 },
        ]}
        onChange={onChange}
      />
    );
    const editedToZero = screen.getByRole("spinbutton", { name: "GLD weight" });
    fireEvent.change(editedToZero, { target: { value: "0" } });
    expect(editedToZero).toHaveAttribute("aria-invalid", "true");
    expect(onChange).toHaveBeenLastCalledWith([
      { ticker: "GLD", weight: 0 },
      { ticker: "SPY", weight: 0.9 },
    ]);
  });

  it("allows retained zero-weight rows when the workflow excludes them from computation", () => {
    render(
      <WeightEditor
        title="Weights"
        weights={[
          { ticker: "GLD", weight: 0 },
          { ticker: "SPY", weight: 1 },
        ]}
        onChange={vi.fn()}
        allowZeroWeights
      />
    );

    expect(screen.getByRole("spinbutton", { name: "GLD weight" })).toHaveAttribute(
      "aria-invalid",
      "false"
    );
    expect(
      screen.getByText((text) => text.includes("Σ|w|") && text.includes("100%"))
    ).toHaveTextContent("✓");
  });

  it("renders one compact exposure status and a separate wrapping validation message", () => {
    render(
      <WeightEditor
        weights={[
          { ticker: "SPY", weight: 0.6 },
          { ticker: "AGG", weight: 0.59 },
        ]}
        onChange={vi.fn()}
      />
    );

    const status = screen.getByRole("status", { name: "Gross exposure 119%" });
    expect(status).toHaveTextContent("Σ|w| = 119% ⚠");
    expect(status).not.toHaveTextContent("Weights must be finite");
    expect(screen.getByRole("alert")).toHaveTextContent("equal 100%");
  });

  it("uses a themed neutral Cancel control with keyboard focus treatment", () => {
    render(<CancelRunButton onClick={vi.fn()} />);
    const cancel = screen.getByRole("button", { name: /cancel/i });
    fireEvent.focus(cancel);
    expect(cancel.style.outline).not.toBe("none");
  });

  it("renders actionable development diagnostics inline", () => {
    const error = new Error("Backtest failed unexpectedly (diagnostic abc123).");
    error.diagnosticId = "abc123";
    error.technicalDetail = "RuntimeError: provider rows were inconsistent";
    render(<TabActionBanner runLabel="Run" onRun={vi.fn()} error={error} />);

    expect(screen.getByRole("alert")).toHaveTextContent(error.message);
    fireEvent.click(screen.getByText("Technical details (abc123)"));
    expect(screen.getByText(error.technicalDetail)).toBeVisible();
  });

  it("keeps an active run legible with the compact shared loading label", () => {
    render(<TabActionBanner runLabel="Run" onRun={vi.fn()} onCancel={vi.fn()} loading />);

    const running = screen.getByRole("button", { name: `⋯ ${EN.common.running}` });
    screen.getByRole("button", { name: EN.common.cancel });
    expect(running).toBeDisabled();
    expect(running).toHaveAttribute("aria-busy", "true");
    expect(running).toHaveAttribute("aria-live", "polite");
    expect(running).toHaveStyle({
      background: C.accent,
      color: C.bg,
    });
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("matches the API weight tolerance and leverage mode", () => {
    const { rerender } = render(
      <WeightEditor
        title="Weights"
        weights={[
          { ticker: "A", weight: 0.333 },
          { ticker: "B", weight: 0.333 },
          { ticker: "C", weight: 0.333 },
        ]}
        onChange={vi.fn()}
      />
    );
    expect(
      screen.getByText((text) => text.includes("99.9%") && text.includes("⚠"))
    ).toBeInTheDocument();

    rerender(
      <WeightEditor
        title="Weights"
        weights={[{ ticker: "A", weight: 1.5 }]}
        onChange={vi.fn()}
        allowLeverage
        maxLeverage={1.5}
      />
    );
    expect(
      screen.getByText((text) => text.includes("150%") && text.includes("LEVERAGED"))
    ).toBeInTheDocument();
    expect(screen.getByRole("status", { name: /Gross exposure 150%, LEVERAGED/i })).toBeVisible();

    rerender(
      <WeightEditor
        title="Weights"
        weights={[
          { ticker: "A", weight: 1.2 },
          { ticker: "B", weight: -0.2 },
        ]}
        onChange={vi.fn()}
        allowLeverage
        maxLeverage={1.5}
      />
    );
    expect(
      screen.getByText((text) => text.includes("Σ|w| = 140%") && text.includes("⚠"))
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Weights must be finite");
    expect(
      screen.queryByText((text) => text.includes("140%") && text.includes("LEVERAGED"))
    ).toBeNull();
  });
});

describe("Strategy result units and undefined ratios", () => {
  afterEach(() => {
    applyLang("en");
  });

  it("renders EUR units and an undefined Sortino without crashing", () => {
    render(
      <BacktestContent
        result={{
          denomination: "EUR",
          initial_amount: 100000,
          history_start: "2020-01",
          history_end: "2020-01",
          elapsed_seconds: 0,
          stats: {
            cagr: 0,
            real_cagr: 0,
            std_dev: 0,
            sharpe: 0,
            sortino: null,
            max_drawdown: 0,
            max_dd_start: "2020-01",
            max_dd_end: "2020-01",
            calmar: null,
            total_return: 0,
            best_year: null,
            worst_year: null,
            net_contributions: 0,
          },
          dates: ["2020-01"],
          wealth_nominal: [100000],
          wealth_real: [100000],
          drawdown: [0],
          annual_returns: [],
          annual_income: [],
          comparisons: {},
          rolling: [],
          rate_stress: {
            base: {
              rate: 0.035,
              final: 110000,
              stats: { cagr: 0.1, max_drawdown: -0.2 },
              margin_calls: 1,
            },
          },
        }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
        denomination="EUR"
      />
    );

    expect(
      screen.getByText((text) => text.includes("GROWTH OF") && text.includes("€100.0K"))
    ).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    expect(screen.getByText("Base (3.5%)")).toBeInTheDocument();
    expect(screen.getByText("1 margin call")).toBeInTheDocument();
    expect(
      screen.getByText((_, element) => element.textContent === "CAGR: 10.0% | DD: -20.0%")
    ).toBeInTheDocument();
  });

  it("labels Black-Litterman outputs and separates them from the historical backtest", () => {
    render(
      <OptimizeContent
        result={{
          error: "Synthetic terminal error",
          return_model: "black_litterman",
          bl_requested_view_count: 2,
          bl_applied_view_count: 2,
          objective: "sharpe",
          elapsed_seconds: 0,
        }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );

    expect(screen.getByText("BLACK-LITTERMAN POSTERIOR")).toBeInTheDocument();
    expect(screen.getByText("2/2 views applied")).toBeInTheDocument();
  });

  it("guards legacy weight uncertainty metadata without rendering NaN", () => {
    const baseResult = {
      objective: "sharpe",
      elapsed_seconds: 0,
      converged: 1,
      n_bootstrap: 1,
      optimal_weights: {},
    };
    const { rerender } = render(
      <OptimizeContent
        result={{
          ...baseResult,
          weight_uncertainty: { method: "observed_bootstrap_portfolios_by_pc1_score" },
        }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );

    expect(screen.getByText(/JOINT FEASIBLE WEIGHT SCENARIOS/)).toBeInTheDocument();
    expect(screen.queryByText(/PC1 explains/)).toBeNull();
    expect(document.body).not.toHaveTextContent("NaN");

    rerender(
      <OptimizeContent
        result={{ ...baseResult, weight_uncertainty: { method: "legacy_unknown" } }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );
    expect(screen.getByText(/WEIGHT CONFIDENCE INTERVALS/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("NaN");
  });

  it("preserves fractional CVaR alpha in both risk labels", () => {
    render(
      <OptimizeContent
        result={{
          objective: "cvar",
          elapsed_seconds: 0,
          converged: 1,
          n_bootstrap: 1,
          optimal_weights: {},
          portfolio_stats: {
            expected_return: 0.08,
            expected_risk: 0.12,
            sharpe: 0.5,
            sortino: 0.7,
            cvar_alpha: 0.075,
            cvar_monthly: -0.04,
            var_monthly: -0.03,
          },
        }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );

    expect(screen.getByText("CVaR 7.5%")).toBeInTheDocument();
    expect(screen.getByText("VaR 7.5%")).toBeInTheDocument();
  });

  it("renders undefined historical and optimized Sharpe ratios as unavailable", () => {
    render(
      <OptimizeContent
        result={{
          objective: "sharpe",
          elapsed_seconds: 0,
          converged: 1,
          n_bootstrap: 1,
          optimal_weights: {},
          stats: {
            cagr: 0,
            real_cagr: 0,
            std_dev: 0,
            sharpe: null,
            sortino: null,
            max_drawdown: 0,
          },
          portfolio_stats: {
            expected_return: 0,
            expected_risk: 0,
            sharpe: null,
            sortino: null,
          },
        }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );

    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
    expect(document.body).not.toHaveTextContent("0.00");
  });

  it("localizes singular and plural Optimize history months", () => {
    const result = {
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
        max_dd_start: "2020-01",
        max_dd_end: "2020-01",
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
    const { rerender } = render(
      <OptimizeContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />
    );
    expect(screen.getByText("1 mo history")).toBeInTheDocument();

    applyLang("pt-BR");
    rerender(
      <OptimizeContent
        result={{ ...result, history_months: 2 }}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
      />
    );
    expect(screen.getByText("2 meses histórico")).toBeInTheDocument();
  });

  it("omits bare maximum-drawdown arrows when canonical dates are absent", () => {
    const result = {
      initial_amount: 100000,
      history_start: "2020-01",
      history_end: "2020-01",
      history_months: 1,
      elapsed_seconds: 0,
      objective: "sharpe",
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
        calmar: null,
        total_return: 0,
        best_year: null,
        worst_year: null,
        net_contributions: 0,
      },
      dates: ["2020-01"],
      wealth_nominal: [100000],
      wealth_real: [100000],
      drawdown: [0],
      annual_returns: [],
      annual_income: [],
      comparisons: {},
      rolling: [],
      rebalance: "annual",
    };

    const backtest = render(
      <BacktestContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />
    );
    expect(screen.queryByText("→")).not.toBeInTheDocument();
    backtest.unmount();

    render(<OptimizeContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />);
    expect(screen.queryByText("→")).not.toBeInTheDocument();
  });

  it("renders modeled transaction costs as a compact dim chip in both workflows", () => {
    const result = {
      initial_amount: 100000,
      history_start: "2020-01",
      history_end: "2020-12",
      history_months: 12,
      elapsed_seconds: 0,
      objective: "sharpe",
      converged: 1,
      n_bootstrap: 1,
      optimal_weights: {},
      transaction_costs: 125,
      transaction_cost_breakdown: {
        initial_purchases: 20,
        scheduled_rebalances: 100,
        contributions: 5,
      },
      transaction_order_count: 7,
      transaction_cost_assumptions: {
        spread_pct: 0.001,
        fixed_per_order: 2.5,
      },
      stats: {
        cagr: 0.08,
        real_cagr: 0.06,
        std_dev: 0.1,
        sharpe: 0.8,
        sortino: 1,
        max_drawdown: -0.05,
        max_dd_start: "2020-02",
        max_dd_end: "2020-03",
        calmar: 1.6,
        total_return: 0.08,
        best_year: null,
        worst_year: null,
        net_contributions: 0,
      },
      dates: ["2020-12"],
      wealth_nominal: [108000],
      wealth_real: [106000],
      drawdown: [0],
      annual_returns: [],
      annual_income: [],
      comparisons: {},
      rolling: [],
      rebalance: "annual",
    };

    const assertCostChip = () => {
      const chip = screen.getByText("Costs $125 · 1.50%/yr · 7 orders");
      expect(chip.parentElement).toHaveAttribute("title", expect.stringContaining("$2.50/order"));
      expect(screen.queryByText("Transaction Costs", { selector: "div" })).toBeNull();
      expect(screen.getByText("Monthly contribution purchases")).toBeInTheDocument();
    };

    const backtest = render(
      <BacktestContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />
    );
    assertCostChip();
    backtest.unmount();

    const optimize = render(
      <OptimizeContent result={result} loading={false} run={vi.fn()} onPurge={vi.fn()} />
    );
    assertCostChip();
    optimize.unmount();

    render(
      <BacktestContent
        result={result}
        loading
        progress={{ phase: "montecarlo", current: 40, total: 100 }}
        run={vi.fn()}
        onPurge={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "Simulation (40/100)" })).toBeInTheDocument();
    expect(screen.getByText("Costs $125 · 1.50%/yr · 7 orders")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
  });

  it("distinguishes zero modeled costs from legacy results without cost accounting", () => {
    const { rerender } = render(
      <TransactionCostCard
        denomination="USD"
        result={{
          transaction_costs: 0,
          transaction_order_count: 0,
          transaction_cost_assumptions: { spread_pct: 0, fixed_per_order: 0 },
        }}
      />
    );

    expect(screen.getByText("Costs $0 · 0 orders", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/unavailable/i)).toBeNull();

    rerender(<TransactionCostCard denomination="USD" result={{}} />);
    const legacyChip = screen.getByText("Costs unavailable", { exact: true });
    expect(legacyChip.parentElement).toHaveAttribute(
      "title",
      expect.stringContaining("predates transaction-cost reporting")
    );
  });

  it("keeps transaction-cost help in a concise chip tooltip without event detail", () => {
    render(
      <TransactionCostCard
        denomination="USD"
        result={{
          transaction_costs: 125,
          transaction_order_count: 7,
          transaction_cost_breakdown: { initial_purchases: 25, scheduled_rebalances: 100 },
          transaction_cost_assumptions: { spread_pct: 0.001, fixed_per_order: 2.5 },
        }}
      />
    );

    const title = screen.getByText(/^Costs \$125/).parentElement.getAttribute("title");
    expect(title).toMatch(/Total modeled trading costs/);
    expect(title).toMatch(/0\.10% spread \+ \$2\.50\/order/);
    expect(title).not.toMatch(/Initial purchases/);

    fireEvent.click(screen.getByRole("button", { name: "Information" }));
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip).toHaveTextContent(/averaged per year as a share of the initial amount/);
    expect(tooltip).not.toHaveTextContent("Initial purchases");
  });

  it("shows projected costs as a compact chip with zero and legacy states", () => {
    const { rerender } = render(
      <ProjectedTransactionCostCard
        summary={{ p10: 900, p50: 1200, p90: 1800, mean_order_count: 24 }}
        denomination="USD"
        years={10}
        initialAmount={100000}
        hasCostModel
        assumptions={{ spread_pct: 0.001, fixed_per_order: 2.5 }}
      />
    );

    const chip = screen.getByText("Projected costs $1,200 · 0.12%/yr · 2.4 orders/yr", {
      exact: true,
    });
    expect(chip.parentElement).toHaveAttribute(
      "title",
      expect.stringContaining("10-year projection")
    );
    expect(chip.parentElement).toHaveAttribute("title", expect.stringContaining("$2.50/order"));
    expect(screen.queryByText("Projected Transaction Costs", { exact: true })).toBeNull();
    expect(screen.queryByText(/P10|P90/)).toBeNull();

    rerender(
      <ProjectedTransactionCostCard
        summary={{ p50: 0, mean_order_count: 0 }}
        denomination="EUR"
        years={10}
        initialAmount={100000}
        hasCostModel
        assumptions={{ spread_pct: 0, fixed_per_order: 0 }}
      />
    );
    expect(
      screen.getByText("Projected costs €0 · 0.00%/yr · 0.0 orders/yr", { exact: true })
    ).toBeInTheDocument();

    rerender(
      <ProjectedTransactionCostCard
        summary={undefined}
        denomination="USD"
        years={10}
        initialAmount={100000}
        hasCostModel={false}
      />
    );
    const legacyChip = screen.getByText("Projected costs unavailable", { exact: true });
    expect(legacyChip.parentElement).toHaveAttribute(
      "title",
      expect.stringContaining("predates transaction-cost reporting")
    );
  });
});
