import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import WealthChart from "../features/retirement/WealthChart";
import { DEFAULT_CFG } from "../constants";
import { applyLang, getTranslationRevision, T } from "../i18n";
import { EN } from "../i18n/en";
import { PT_BR } from "../i18n/pt-BR";
import { normalizeRealEstateConfig } from "../features/retirement/useRealEstateConfig";
import CashFlowWaterfallChart from "../features/retirement/CashFlowWaterfallChart";
import FIREPriceSweepChart from "../features/retirement/FIREPriceSweepChart";
import PassiveIncomeChart from "../features/retirement/PassiveIncomeChart";
import PhaseEditor from "../features/retirement/PhaseEditor";
import WealthComparisonChart from "../features/retirement/WealthComparisonChart";
import CountryParamCard from "../features/retirement/CountryParamCard";
import MilestoneAnalysis from "../features/retirement/MilestoneAnalysis";
import { buildParamSummary } from "../features/retirement/RealEstateSummaryCards";
import RetirementContent, { buildScenarioSummary } from "../features/retirement/RetirementContent";
import RetirementSidebar from "../features/retirement/RetirementSidebar";

vi.mock("recharts", () => {
  const Container = ({ children }) => <div>{children}</div>;
  const Chart = ({
    children,
    accessibilityLayer,
    role,
    "aria-label": ariaLabel,
    "aria-describedby": ariaDescribedBy,
    title,
    desc,
  }) => (
    <svg
      role={role}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      data-accessibility-layer={String(accessibilityLayer)}
      data-title={title}
      data-desc={desc}
    >
      {children}
    </svg>
  );
  const Child = () => null;
  return {
    Area: Child,
    CartesianGrid: Child,
    ComposedChart: Chart,
    Line: Child,
    ReferenceDot: Child,
    ReferenceLine: Child,
    ResponsiveContainer: Container,
    Tooltip: Child,
    XAxis: Child,
    YAxis: Child,
  };
});

const cloneDefaultConfig = () => JSON.parse(JSON.stringify(DEFAULT_CFG));

const percentiles = {
  p5: Array(13).fill(80_000),
  p10: Array(13).fill(85_000),
  p25: Array(13).fill(90_000),
  p50: Array(13).fill(100_000),
  p75: Array(13).fill(110_000),
  p90: Array(13).fill(115_000),
  p95: Array(13).fill(120_000),
};

const result = {
  schema_version: 2,
  display_months: 12,
  percentiles,
  survival: Array(13).fill(1),
  sample_paths: [Array(13).fill(100_000)],
  ruin_rate: 0,
  retire_month: 6,
  history_months: 120,
  history_start: "2000-01-31",
  n_simulations: 100,
  survival_retire_plus_30_month: 12,
  survival_retire_plus_30_clipped: true,
  cumulative_survival_retire_plus_30: 1,
};

const realEstatePaths = Array.from({ length: 13 }, (_, month) => ({
  month,
  total_net_worth: 100_000 + month * 1_000,
  total_net_worth_after_sale: 95_000 + month * 1_000,
  property_equity: 40_000 + month * 500,
  investment_portfolio: 60_000 + month * 500,
  mortgage_balance: 200_000 - month * 500,
  property_value: 300_000 + month * 1_000,
}));

const countryParams = (country) => ({
  propertyPrice: 300_000,
  monthlyRent: 1_500,
  appreciationMode: "inflation",
  fixedAppreciationRate: 2,
  inflationRate: 2,
  rentGrowthAnnualPct: 2,
  mortgage: {
    type: "annuity",
    annualRate: 3.5,
    termYears: 30,
    downPaymentPct: 20,
    initialTilgungPct: 2,
    sondertilgungAnnual: 0,
  },
  closingCosts: { transferTaxPct: 5, notaryPct: 2, brokerPct: 3 },
  ongoing: {
    propertyTaxAnnualPct: 1,
    insuranceAnnual: 500,
    maintenancePct: 1,
    hoaMonthly: 200,
  },
  taxOnSale: {
    taxYear: 2025,
    capitalGainsPct: country === "de" ? 35 : 0,
    depreciationClaimedAnnual: country === "de" ? null : null,
    brExemption: country === "br" ? "residential_reinvestment" : "none",
    brReinvestmentPct: 75,
    sellingCostPct: 3,
  },
  currencies: {
    propertyPrice: country === "br" ? "BRL" : "EUR",
    monthlyRent: country === "br" ? "BRL" : "EUR",
    insuranceAnnual: country === "br" ? "BRL" : "EUR",
    hoaMonthly: country === "br" ? "BRL" : "EUR",
    sondertilgungAnnual: country === "br" ? "BRL" : "EUR",
  },
});

function keyPaths(value, prefix = "") {
  if (Array.isArray(value) || value == null || typeof value !== "object") return [prefix];
  return Object.keys(value).flatMap((key) =>
    keyPaths(value[key], prefix ? `${prefix}.${key}` : key)
  );
}

describe("Retirement round-three UI contracts", () => {
  beforeEach(() => {
    applyLang("en");
    localStorage.clear();
  });

  afterEach(() => {
    applyLang("en");
    cleanup();
  });

  it("keeps the English and Portuguese catalogs structurally identical", () => {
    expect(keyPaths(PT_BR).sort()).toEqual(keyPaths(EN).sort());
  });

  it("relocalizes Guyton-Klinger controls without remounting", () => {
    const cfg = cloneDefaultConfig();
    cfg.retirement.method = "guyton_klinger";
    const props = { cfg, upd: vi.fn(), denomination: "EUR" };
    const { rerender } = render(<PhaseEditor {...props} />);

    expect(
      screen.getByRole("spinbutton", { name: EN.retirement.cashFlowPlan.guardrails.initialRate })
    ).toBeInTheDocument();

    applyLang("pt-BR");
    rerender(<PhaseEditor {...props} />);

    expect(
      screen.getByRole("spinbutton", {
        name: PT_BR.retirement.cashFlowPlan.guardrails.initialRate,
      })
    ).toBeInTheDocument();
    expect(screen.queryByText(EN.retirement.cashFlowPlan.guardrails.initialRate)).toBeNull();
  });

  it("gives custom milestone controls localized, amount-specific accessible names", () => {
    const cfg = cloneDefaultConfig();
    const props = {
      cfg,
      upd: vi.fn(),
      mode: "simulation",
      setMode: vi.fn(),
      totalCagr: 0.04,
      denomination: "USD",
      onDenominationChange: vi.fn(),
    };
    const { rerender } = render(<RetirementSidebar {...props} />);
    fireEvent.click(screen.getByRole("button", { name: EN.retirement.sidebarTabs.advanced }));

    expect(
      screen.getByRole("textbox", { name: EN.retirement.advanced.milestoneInputLabel })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: EN.retirement.advanced.milestoneAddLabel })
    ).toBeInTheDocument();
    const removeNames = screen
      .getAllByRole("button", { name: /Remove custom milestone/ })
      .map((button) => button.getAttribute("aria-label"));
    expect(new Set(removeNames).size).toBe(cfg.customMilestones.length);

    applyLang("pt-BR");
    rerender(<RetirementSidebar {...props} />);
    expect(
      screen.getByRole("textbox", { name: PT_BR.retirement.advanced.milestoneInputLabel })
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Remover marco personalizado/ })).toHaveLength(
      cfg.customMilestones.length
    );
  });

  it("rejects trailing milestone garbage instead of persisting a parsed prefix", () => {
    const cfg = cloneDefaultConfig();
    const upd = vi.fn();
    render(
      <RetirementSidebar
        cfg={cfg}
        upd={upd}
        mode="simulation"
        setMode={vi.fn()}
        totalCagr={0.04}
        denomination="USD"
        onDenominationChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: EN.retirement.sidebarTabs.advanced }));
    const input = screen.getByRole("textbox", {
      name: EN.retirement.advanced.milestoneInputLabel,
    });

    fireEvent.change(input, { target: { value: "750000garbage" } });
    fireEvent.click(screen.getByRole("button", { name: EN.retirement.advanced.milestoneAddLabel }));
    expect(upd).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "750000" } });
    fireEvent.click(screen.getByRole("button", { name: EN.retirement.advanced.milestoneAddLabel }));
    expect(upd).toHaveBeenCalledWith(
      "customMilestones",
      [...cfg.customMilestones, 750000].sort((a, b) => a - b)
    );
  });

  it("removes the obsolete income-tax assumption when applying a tax preset", () => {
    const cfg = cloneDefaultConfig();
    cfg.tax.income = 22;
    const upd = vi.fn();
    render(
      <RetirementSidebar
        cfg={cfg}
        upd={upd}
        mode="simulation"
        setMode={vi.fn()}
        totalCagr={0.04}
        denomination="USD"
        onDenominationChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: EN.retirement.sidebarTabs.tax }));
    fireEvent.click(screen.getByRole("button", { name: EN.retirement.tax.us }));

    const savedTax = upd.mock.lastCall[1];
    expect(upd.mock.lastCall[0]).toBe("tax");
    expect(savedTax).toMatchObject({ mode: "us", capitalGains: 15, dividend: 15 });
    expect(savedTax).not.toHaveProperty("income");
  });

  it("renders a safe country selection and keeps an explicit repair path for malformed storage", () => {
    const reCfg = normalizeRealEstateConfig({ countries: [null, "xx", "br", "br"] });
    const reUpd = vi.fn();
    render(
      <RetirementSidebar
        cfg={cloneDefaultConfig()}
        upd={vi.fn()}
        mode="realestate"
        setMode={vi.fn()}
        totalCagr={null}
        reCfg={reCfg}
        reUpd={reUpd}
        reResetCountry={vi.fn()}
        denomination="EUR"
        onDenominationChange={vi.fn()}
      />
    );

    expect(reCfg.countries).toEqual([]);
    fireEvent.click(
      screen.getByRole("button", { name: EN.retirement.realEstate.shared.countryNames.de })
    );
    expect(reUpd).toHaveBeenCalledWith("countries", ["de"]);
  });

  it("exposes the country-specific 2025 sale-tax facts without a Brazilian flat-rate input", () => {
    const commonProps = {
      onUpdate: vi.fn(),
      onReset: vi.fn(),
      expanded: true,
      onToggleExpand: vi.fn(),
      baseCurrency: "EUR",
      convert: (value) => value,
    };
    const { rerender } = render(
      <CountryParamCard
        {...commonProps}
        country="de"
        usage="investment"
        params={countryParams("de")}
      />
    );

    expect(
      screen.getByRole("spinbutton", {
        name: EN.retirement.realEstate.analysis.marginalSaleTaxRate,
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", {
        name: EN.retirement.realEstate.analysis.depreciationClaimedAnnual,
      })
    ).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/BMF EStH 2025/)).toBeInTheDocument();

    rerender(
      <CountryParamCard
        {...commonProps}
        country="br"
        usage="investment"
        params={countryParams("br")}
      />
    );
    expect(
      screen.queryByRole("spinbutton", {
        name: EN.retirement.realEstate.analysis.marginalSaleTaxRate,
      })
    ).toBeNull();
    expect(
      screen.getByRole("combobox", { name: EN.retirement.realEstate.analysis.brazilExemption })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("spinbutton", {
        name: EN.retirement.realEstate.analysis.brazilReinvestmentPct,
      })
    ).toBeInTheDocument();
    expect(screen.getByText(/Lei 11\.196\/2005/)).toBeInTheDocument();

    applyLang("pt-BR");
    rerender(
      <CountryParamCard
        {...commonProps}
        country="br"
        usage="investment"
        params={countryParams("br")}
      />
    );
    expect(
      screen.getByRole("combobox", {
        name: PT_BR.retirement.realEstate.analysis.brazilExemption,
      })
    ).toBeInTheDocument();
    expect(screen.getByText(/Orientação IRPF 2026/)).toBeInTheDocument();
  });

  it("atomically clears Brazil reinvestment percentage when its exemption is left", () => {
    const onUpdate = vi.fn();
    const params = countryParams("br");
    render(
      <CountryParamCard
        country="br"
        usage="investment"
        params={params}
        onUpdate={onUpdate}
        onReset={vi.fn()}
        expanded
        onToggleExpand={vi.fn()}
        baseCurrency="EUR"
        convert={(value) => value}
      />
    );

    fireEvent.change(
      screen.getByRole("combobox", {
        name: EN.retirement.realEstate.analysis.brazilExemption,
      }),
      { target: { value: "none" } }
    );

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith(
      "br.taxOnSale",
      expect.objectContaining({ brExemption: "none", brReinvestmentPct: 0 })
    );
  });

  it("refreshes memoized milestone labels when the mounted locale changes", () => {
    const milestone = {
      probability: 0.9,
      p90_months: 6,
      p50_months: 12,
      p10_months: 24,
      portfolio_needed: 360_000,
    };
    const props = {
      milestones: { equity: { 500000: milestone }, withdrawal: { 1000: milestone } },
      fiNumber: 500_000,
      initialWealth: 360_000,
      fiMultiple: 30,
      denomination: "EUR",
    };
    const { rerender } = render(<MilestoneAnalysis {...props} />);

    expect(screen.getAllByText(EN.retirement.milestone.fiNumberLabel).length).toBeGreaterThan(0);
    expect(screen.getByText(EN.retirement.milestone.currentPortfolio)).toBeInTheDocument();

    applyLang("pt-BR");
    rerender(<MilestoneAnalysis {...props} />);

    expect(screen.getAllByText(PT_BR.retirement.milestone.fiNumberLabel).length).toBeGreaterThan(0);
    expect(screen.getByText(PT_BR.retirement.milestone.currentPortfolio)).toBeInTheDocument();
    expect(screen.queryByText(EN.retirement.milestone.currentPortfolio)).toBeNull();
    expect(screen.getAllByText((text) => text.includes("/mês")).length).toBeGreaterThan(0);
  });

  it("keeps retained-result parameter summaries localized and aligned with the statutory tax model", () => {
    const brazil = countryParams("br");
    applyLang("en");
    const english = buildParamSummary("br", "investment", brazil, "EUR", (value) => value);
    expect(english).toContain("Progressive 15%–22.5% statutory brackets");
    expect(english).toContain("Residential reinvestment within 180 days");
    expect(english).not.toContain("Capital Gains on Sale: 0%");

    applyLang("pt-BR");
    const portuguese = buildParamSummary("br", "investment", brazil, "EUR", (value) => value);
    expect(portuguese).toContain("Alíquotas progressivas legais de 15% a 22,5%");
    expect(portuguese).toContain("Reinvestimento residencial em até 180 dias");
    expect(portuguese).not.toContain("Property:");
  });

  it("gives every retirement chart a localized description and structured alternative", () => {
    render(
      <>
        <table id="retirement-portfolio-summary" aria-label={T.retirement.snapshot.title}>
          <tbody>
            <tr>
              <td>100000</td>
            </tr>
          </tbody>
        </table>
        <WealthChart
          data={{
            percentiles,
            survival: Array(13).fill(1),
            sample_paths: [Array(13).fill(100_000)],
          }}
          displayMonths={13}
          summaryId="retirement-portfolio-summary"
        />
        <table
          id="retirement-passive-income-summary"
          aria-label={T.retirement.incomeSnapshot.title}
        >
          <tbody>
            <tr>
              <td>500</td>
            </tr>
          </tbody>
        </table>
        <PassiveIncomeChart
          percentiles={percentiles}
          displayMonths={13}
          yieldSeries={[
            {
              mode: "portfolio_cagr",
              rate: 0.05,
              label: T.retirement.fire.yieldPresets.portfolio_cagr,
              color: "#2563eb",
            },
          ]}
          allocation={1}
          monthlyExpenses={500}
          targetCoverage={1.5}
          summaryId="retirement-passive-income-summary"
          translationRevision={getTranslationRevision()}
        />
        <WealthComparisonChart
          buyPath={realEstatePaths}
          rentPath={realEstatePaths}
          baseCurrency="EUR"
        />
        <CashFlowWaterfallChart
          buyPath={realEstatePaths}
          rentPath={realEstatePaths}
          baseCurrency="EUR"
        />
        <FIREPriceSweepChart
          sweepResults={{
            de: {
              prices: [100_000, 200_000],
              rent_fi_month: 120,
              scenarios: { cash: [100, 110], german_annuitat: [115, 125] },
              breakeven_prices: { cash: 150_000 },
            },
          }}
          countries={["de"]}
          baseCurrency="EUR"
        />
      </>
    );

    const charts = screen.getAllByRole("application");
    expect(charts).toHaveLength(6);
    for (const chart of charts) {
      expect(chart).toHaveAttribute("data-accessibility-layer", "true");
      expect(chart.getAttribute("data-title")).toBeTruthy();
      expect(chart.getAttribute("data-desc")).toBeTruthy();
      expect(chart.getAttribute("data-desc")).not.toContain("{keyboardHint}");
    }
    expect(charts[0]).toHaveAttribute("aria-describedby", "retirement-portfolio-summary");
    expect(charts[1]).toHaveAttribute("aria-describedby", "retirement-portfolio-summary");
    expect(charts[2]).toHaveAttribute("aria-describedby", "retirement-passive-income-summary");
    expect(
      screen.getByRole("table", { name: T.retirement.realEstate.results.wealthComparisonSummary })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: T.retirement.realEstate.results.cashFlowWaterfallSummary })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("table", {
        name: T.retirement.realEstate.results.priceSweep.summaryTitle,
      })
    ).toBeInTheDocument();
  });

  it("omits alternate-history claims when a persisted result has no sample paths", () => {
    render(
      <WealthChart
        data={{ percentiles, survival: Array(13).fill(1) }}
        displayMonths={13}
        denomination="EUR"
      />
    );

    expect(screen.queryByText(T.wealthChart.legend.alternateHistories)).not.toBeInTheDocument();
    expect(screen.getAllByRole("application")[0]).toHaveAttribute(
      "data-desc",
      T.wealthChart.descriptionWithoutSamplePaths.replace(
        "{inflationIndex}",
        T.retirement.inflation.euroAreaHicp
      )
    );
  });

  it("refreshes the memoized passive-income chart when the locale changes", () => {
    const props = {
      percentiles,
      displayMonths: 13,
      yieldSeries: [
        {
          mode: "portfolio_cagr",
          rate: 0.05,
          label: EN.retirement.fire.yieldPresets.portfolio_cagr,
          color: "#2563eb",
        },
      ],
      allocation: 1,
      monthlyExpenses: 500,
      targetCoverage: 1.5,
    };
    const { rerender } = render(
      <PassiveIncomeChart {...props} translationRevision={getTranslationRevision()} />
    );
    expect(
      screen.getByRole("application", {
        name: `${EN.retirement.fire.passiveIncomeChart} · ${EN.retirement.inflation.usCpi}`,
      })
    ).toBeInTheDocument();

    applyLang("pt-BR");
    rerender(<PassiveIncomeChart {...props} translationRevision={getTranslationRevision()} />);
    expect(
      screen.getByRole("application", {
        name: `${PT_BR.retirement.fire.passiveIncomeChart} · ${PT_BR.retirement.inflation.usCpi}`,
      })
    ).toBeInTheDocument();
  });

  it("preserves signed buy-path components in the cash-flow summary", () => {
    const signedBuyPath = realEstatePaths.map((row) =>
      row.month === 12
        ? {
            ...row,
            property_value: 100_000,
            mortgage_balance: 110_000,
            property_equity: -10_000,
            investment_portfolio: -70_000,
            total_net_worth: -80_000,
          }
        : row
    );

    render(
      <CashFlowWaterfallChart
        buyPath={signedBuyPath}
        rentPath={realEstatePaths}
        baseCurrency="EUR"
      />
    );

    const table = screen.getByRole("table", {
      name: T.retirement.realEstate.results.cashFlowWaterfallSummary,
    });
    const yearOne = within(table).getAllByRole("row")[2];
    expect(yearOne).toHaveTextContent("-€10.0K");
    expect(yearOne).toHaveTextContent("-€70.0K");
  });

  it("renders zero-expense FI and coverage ratios as unavailable and stores null ratios", () => {
    const cfg = cloneDefaultConfig();
    cfg.fire.monthlyExpenses = 0;
    const summary = buildScenarioSummary(cfg, result, result.percentiles, 12);
    expect(summary).toMatchObject({
      monthlyExpenses: 0,
      fiNumber: 0,
      retireExpCoverage: null,
      retireFiRatio: null,
    });

    render(
      <RetirementContent
        cfg={cfg}
        result={result}
        loading={false}
        run={vi.fn()}
        error={null}
        weightsValid
        formIsValid
        allocationValid
        startSum={100}
        endSum={100}
        mode="simulation"
        setMode={vi.fn()}
        resultsByCountry={{}}
        reCfg={{ baseCurrency: "USD" }}
        baseCurrency="USD"
        denomination="USD"
      />
    );

    for (const label of [T.retirement.fire.fiRatio, T.retirement.fire.expenseCoverage]) {
      const cards = screen.getAllByText(label).map((node) => node.parentElement);
      expect(cards).toHaveLength(2);
      for (const card of cards) {
        expect(within(card).getByText("—")).toBeInTheDocument();
        expect(card).toHaveTextContent(T.retirement.fire.zeroExpensesUnavailable);
        expect(card).not.toHaveTextContent("0.0%");
      }
    }
  });

  it("uses compact denomination and inflation-basis result pills in both currencies", () => {
    const commonProps = {
      cfg: cloneDefaultConfig(),
      result,
      loading: false,
      run: vi.fn(),
      error: null,
      weightsValid: true,
      formIsValid: true,
      allocationValid: true,
      startSum: 100,
      endSum: 100,
      mode: "simulation",
      setMode: vi.fn(),
      resultsByCountry: {},
      reCfg: { baseCurrency: "USD" },
      baseCurrency: "USD",
    };

    const { unmount } = render(
      <RetirementContent {...commonProps} denomination="USD" resultDenomination="USD" />
    );
    expect(screen.getByTitle(T.common.denomination)).toHaveTextContent("USD");
    expect(screen.getByText("CPI", { exact: true })).toBeInTheDocument();

    unmount();
    render(<RetirementContent {...commonProps} denomination="EUR" resultDenomination="EUR" />);
    expect(screen.getByTitle(T.common.denomination)).toHaveTextContent("EUR");
    expect(screen.getByText("HICP", { exact: true })).toBeInTheDocument();
  });
});
