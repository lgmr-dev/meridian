import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CFG } from "../constants";
import { applyLang, T } from "../i18n";
import MilestoneAnalysis, {
  maximumSustainableWholeUnitWithdrawal,
} from "../features/retirement/MilestoneAnalysis";
import MonthlyCashFlowTable from "../features/retirement/MonthlyCashFlowTable";
import RetirementContent from "../features/retirement/RetirementContent";
import SensitivityTable from "../features/retirement/SensitivityTable";

const cloneDefaultConfig = () => JSON.parse(JSON.stringify(DEFAULT_CFG));

afterEach(() => {
  cleanup();
  applyLang("en");
});

describe("Retirement Round 4 localized output", () => {
  it("floors the maximum sustainable whole-unit withdrawal", () => {
    expect(maximumSustainableWholeUnitWithdrawal(599, 360)).toBe(1);
    expect(maximumSustainableWholeUnitWithdrawal(720, 360)).toBe(2);
  });

  it("discloses hidden low-probability milestones and keeps synthetic needs formula-exact", () => {
    render(
      <MilestoneAnalysis
        milestones={{
          equity: {
            500000: {
              probability: 0.01,
              p90_months: null,
              p50_months: null,
              p10_months: null,
            },
          },
          withdrawal: {},
        }}
        fiNumber={500_000}
        initialWealth={599}
        fiMultiple={30}
        denomination="EUR"
      />
    );

    expect(screen.getByRole("note")).toHaveTextContent("1 target(s)");
    expect(
      screen.getByRole("table", { name: T.retirement.milestone.withdrawalTableLabel })
    ).toHaveTextContent("€360");
    expect(screen.queryByText("€599")).not.toBeInTheDocument();
  });

  it("formats persisted fractional FI multipliers without binary floating residue", () => {
    render(
      <MilestoneAnalysis
        milestones={{ equity: {}, withdrawal: {} }}
        initialWealth={1_000_000}
        fiMultiple={33.3}
        denomination="EUR"
      />
    );

    expect(screen.getByText(/399\.6/)).toBeInTheDocument();
    expect(screen.queryByText(/399\.599999/)).not.toBeInTheDocument();
  });

  it("renders milestone durations and monthly withdrawal units in Portuguese", () => {
    applyLang("pt-BR");
    const milestone = {
      probability: 0.9,
      p90_months: 6,
      p50_months: 12,
      p10_months: 24,
      portfolio_needed: 360_000,
    };

    render(
      <MilestoneAnalysis
        milestones={{ equity: { 500000: milestone }, withdrawal: { 1000: milestone } }}
        fiNumber={500_000}
        initialWealth={360_000}
        fiMultiple={30}
        denomination="EUR"
      />
    );

    expect(screen.getAllByText("6mês").length).toBeGreaterThan(0);
    expect(screen.getAllByText("1,0a").length).toBeGreaterThan(0);
    expect(screen.getAllByText((text) => text.includes("/mês")).length).toBeGreaterThan(0);
    expect(screen.queryByText((text) => text.includes("/mo"))).not.toBeInTheDocument();
  });

  it("localizes annual/monthly cash-flow controls, ticks, and units in Portuguese", () => {
    applyLang("pt-BR");
    const cashflows = Array.from({ length: 12 }, (_, index) => ({
      month: index + 1,
      mortgage_payment: 10,
      interest: 4,
      principal: 6,
      property_tax: 1,
      insurance: 1,
      maintenance: 1,
      hoa: 1,
      total_housing_cost: 14,
      rent_equivalent: 20,
      net_cashflow_diff: 6,
      cumulative_diff: (index + 1) * 6,
    }));

    render(<MonthlyCashFlowTable cashflows={cashflows} baseCurrency="EUR" />);

    expect(
      screen.getByRole("table", {
        name: T.retirement.realEstate.results.monthlyCashFlowTableLabel,
      })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "MENSAL" })).toBeInTheDocument();
    expect(screen.getByText("A1")).toBeInTheDocument();
    expect(screen.getAllByText((text) => text.includes("/ano")).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "MENSAL" }));
    expect(screen.getByRole("button", { name: "ANUAL" })).toBeInTheDocument();
    expect(screen.getByText("M1")).toBeInTheDocument();
    expect(screen.getAllByText((text) => text.includes("/mês")).length).toBeGreaterThan(0);
  });

  it("localizes sensitivity years and explanatory copy in Portuguese", () => {
    applyLang("pt-BR");
    const sensitivity = [];
    for (const mortgage of [-0.01, 0, 0.01]) {
      for (const appreciation of [-0.01, 0, 0.01]) {
        for (const investmentReturn of [-0.01, 0, 0.01]) {
          sensitivity.push({
            mortgage_rate_delta: mortgage,
            appreciation_delta: appreciation,
            investment_return_delta: investmentReturn,
            breakeven_month: 12,
          });
        }
      }
    }

    render(<SensitivityTable sensitivity={sensitivity} reCfg={{ usage: "primary" }} />);

    expect(screen.getAllByText("1,0a").length).toBeGreaterThan(0);
    expect(screen.getByText(T.retirement.realEstate.results.sensitivityLegend)).toBeInTheDocument();
    expect(screen.queryByText(/Break-even year|Green|yellow|red|never/)).not.toBeInTheDocument();
  });

  it("marks the sensitivity base cell only on the zero-mortgage-delta tab", () => {
    const sensitivity = [];
    for (const mortgage of [-0.01, 0, 0.01]) {
      for (const appreciation of [-0.01, 0, 0.01]) {
        for (const investmentReturn of [-0.01, 0, 0.01]) {
          sensitivity.push({
            mortgage_rate_delta: mortgage,
            mortgage_rate_delta_applied: mortgage,
            appreciation_delta: appreciation,
            investment_return_delta: investmentReturn,
            breakeven_month: 12,
          });
        }
      }
    }

    render(<SensitivityTable sensitivity={sensitivity} />);
    const table = screen.getByRole("table", {
      name: T.retirement.realEstate.results.sensitivityTableLabel,
    });
    expect(table.querySelectorAll('td[style*="font-weight: 700"]').length).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "-1pp" }));
    expect(table.querySelectorAll('td[style*="font-weight: 700"]').length).toBe(0);
  });

  it("keeps the action banner, tabs, retained body, and cancel action mounted while running", () => {
    const cancel = vi.fn();
    const cfg = cloneDefaultConfig();
    render(
      <RetirementContent
        cfg={cfg}
        result={null}
        loading
        run={vi.fn()}
        cancel={cancel}
        error="retained diagnostic"
        weightsValid
        formIsValid
        allocationValid
        startSum={100}
        endSum={100}
        mode="simulation"
        setMode={vi.fn()}
        resultsByCountry={{}}
        reCfg={{ countries: ["de"], baseCurrency: "EUR" }}
      />
    );

    expect(screen.getByRole("tablist", { name: T.common.viewSelector })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("retained diagnostic");
    expect(screen.getByText(T.retirement.title)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: T.common.cancel }));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("uses Strategy's compact loading label with stable simulation workload copy", () => {
    const cfg = cloneDefaultConfig();
    const commonProps = {
      cfg,
      result: null,
      loading: true,
      run: () => {},
      error: null,
      weightsValid: true,
      startSum: 100,
      endSum: 100,
      setMode: () => {},
      resultsByCountry: {},
      sweepResults: null,
      reCfg: { countries: ["de", "br"], baseCurrency: "EUR" },
      baseCurrency: "EUR",
    };
    const { unmount } = render(<RetirementContent {...commonProps} mode="realestate" />);

    expect(screen.getByRole("button", { name: `\u22EF ${T.common.running}` })).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    unmount();
    render(<RetirementContent {...commonProps} mode="simulation" />);
    expect(screen.getByRole("button", { name: `\u22EF ${T.common.running}` })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      T.common.yrTimesNPaths
        .replace("{yr}", cfg.simulationYears)
        .replace("{n}", cfg.nSims.toLocaleString("en-US"))
    );
  });
});
