import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CFG } from "../constants";
import { T } from "../i18n";
import PassiveIncomeChart from "../features/retirement/PassiveIncomeChart";
import RetirementSidebar from "../features/retirement/RetirementSidebar";
import { sortChartTooltipEntries } from "../features/retirement/chartLayout";
import {
  resolveIncomeYieldRate,
  selectedIncomeYieldModes,
} from "../features/retirement/incomeYield";

vi.mock("recharts", () => {
  const Responsive = ({ children }) => <div>{children}</div>;
  const Chart = ({ children, role, "aria-label": ariaLabel }) => (
    <svg role={role} aria-label={ariaLabel}>
      {children}
    </svg>
  );
  const Child = () => null;
  return {
    Area: Child,
    CartesianGrid: Child,
    ComposedChart: Chart,
    Line: Child,
    ReferenceLine: Child,
    ResponsiveContainer: Responsive,
    Tooltip: Child,
    XAxis: Child,
    YAxis: Child,
  };
});

const percentiles = {
  p5: [8_000, 16_000, 24_000],
  p10: [9_000, 18_000, 27_000],
  p25: [10_000, 20_000, 30_000],
  p50: [12_000, 24_000, 36_000],
  p75: [14_000, 28_000, 42_000],
  p90: [15_000, 30_000, 45_000],
  p95: [16_000, 32_000, 48_000],
};

describe("Retirement planning surfaces", () => {
  it("sorts every financial hover legend from largest value to smallest", () => {
    const entries = [
      { dataKey: "p10", value: 10 },
      { dataKey: "p90", value: 90 },
      { dataKey: "p50", value: 50 },
    ];

    expect(sortChartTooltipEntries(entries).map(({ dataKey }) => dataKey)).toEqual([
      "p90",
      "p50",
      "p10",
    ]);
    expect(entries.map(({ dataKey }) => dataKey)).toEqual(["p10", "p90", "p50"]);
  });

  it("keeps one primary yield and deduplicates comparison overlays", () => {
    const cfg = {
      ...DEFAULT_CFG,
      fire: {
        ...DEFAULT_CFG.fire,
        yieldMode: "portfolio",
        comparisonYieldModes: ["fii", "portfolio", "reit"],
      },
    };

    expect(selectedIncomeYieldModes(cfg)).toEqual(["portfolio", "fii", "reit"]);
    expect(resolveIncomeYieldRate(cfg, "portfolio")).toBe(0.02);
    expect(resolveIncomeYieldRate(cfg, "fii")).toBe(0.09);
    expect(resolveIncomeYieldRate(cfg, "reit")).toBe(0.04);
  });

  it("shows yield rates before hover and adds chart comparisons explicitly", () => {
    const upd = vi.fn();
    render(
      <RetirementSidebar
        cfg={DEFAULT_CFG}
        upd={upd}
        mode="simulation"
        setMode={vi.fn()}
        denomination="USD"
        onDenominationChange={vi.fn()}
        configValidation={{ valid: true, errors: [] }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: T.retirement.sidebarTabs.fire }));

    expect(screen.getByText(T.retirement.fire.primaryYieldMode)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Portfolio 2\.0%/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /REIT · 4\.0%/ }));
    expect(upd).toHaveBeenCalledWith("fire.comparisonYieldModes", ["reit"]);
    expect(screen.getByLabelText(T.retirement.fire.targetExpenseCoverage)).toHaveValue("1.5");
  });

  it("answers when the configured coverage target is reached and compares selected yields", () => {
    render(
      <PassiveIncomeChart
        percentiles={percentiles}
        displayMonths={3}
        retireMonth={null}
        yieldSeries={[
          { mode: "portfolio", label: "Portfolio", rate: 0.05, color: "#fff" },
          { mode: "fii", label: "FII", rate: 0.09, color: "#aaa" },
        ]}
        allocation={1}
        monthlyExpenses={100}
        targetCoverage={1.5}
        denomination="USD"
        summaryId="summary"
      />
    );

    expect(screen.getByText("Portfolio 5.0%")).toBeInTheDocument();
    expect(screen.getByText("FII 9.0%")).toBeInTheDocument();
    expect(
      screen.getByLabelText(T.retirement.fire.coverageCrossoverSummary.replace("{target}", 1.5))
    ).toHaveTextContent(T.retirement.milestone.expected);
    expect(
      screen.getByText(T.retirement.fire.targetCoverageLine.replace("{target}", 1.5))
    ).toBeInTheDocument();
    expect(screen.getByText(/Optimistic \(P90\):/)).toBeInTheDocument();
    expect(screen.getByText(/Expected \(P50\):/)).toBeInTheDocument();
    expect(screen.getByText(/Pessimistic \(P10\):/)).toHaveTextContent("Not reached by Y0");
  });
});
