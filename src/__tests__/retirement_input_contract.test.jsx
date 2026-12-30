import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CFG } from "../constants";
import { T } from "../i18n";
import { FormValidityProvider, useFormValidity } from "../components/ui/FormValidity";
import MoneyInput from "../components/ui/MoneyInput";
import Select from "../components/ui/Select";
import PhaseEditor from "../features/retirement/PhaseEditor";
import RetirementSidebar from "../features/retirement/RetirementSidebar";
import {
  useReportRetirementConfigValidity,
  validateRealEstateRequestRelationships,
  validateRetirementConfig,
} from "../features/retirement/inputValidation";

const cloneDefaultConfig = () => JSON.parse(JSON.stringify(DEFAULT_CFG));

const validRealEstateRequest = (overrides = {}) => {
  const request = {
    analysis_currency: "EUR",
    brl_to_analysis_rate: null,
    property_price: 100_000,
    mortgage: {
      type: "annuity",
      annual_rate: 0.035,
      term_years: 30,
      down_payment_pct: 0.2,
      initial_tilgung_pct: 0.02,
      sondertilgung_annual: 0,
    },
    closing_costs: { transfer_tax_pct: 0.03, notary_pct: 0.01, broker_pct: 0.06 },
    ongoing: {
      property_tax_annual_pct: 0.002,
      insurance_annual: 600,
      maintenance_pct: 0.01,
      hoa_monthly: 250,
    },
    tax_on_sale: {
      capital_gains_pct: 0,
      holding_period_exempt_years: 10,
      mortgage_interest_deductible: false,
      selling_cost_pct: 0.02,
      tax_year: 2025,
      depreciation_claimed_annual: null,
      br_exemption: "none",
      br_reinvestment_pct: 0,
    },
    monthly_rent: 1500,
    rent_growth_annual_pct: 0.02,
    investment_return_annual: 0.07,
    inflation_rate: 0.02,
    appreciation_mode: "inflation",
    fixed_appreciation_rate: 0,
    holding_years: 30,
    initial_wealth: 100_000,
    monthly_savings: 1500,
    country: "de",
    usage: "primary",
    vacancy_rate: 0.05,
    property_mgmt_pct: 0,
    rental_income_tax: { annual_rate: 0, deductible_expenses_pct: 0 },
  };
  return {
    ...request,
    ...overrides,
    mortgage: { ...request.mortgage, ...overrides.mortgage },
    closing_costs: { ...request.closing_costs, ...overrides.closing_costs },
    ongoing: { ...request.ongoing, ...overrides.ongoing },
    tax_on_sale: { ...request.tax_on_sale, ...overrides.tax_on_sale },
    rental_income_tax: { ...request.rental_income_tax, ...overrides.rental_income_tax },
  };
};

function RunGate() {
  const { isValid } = useFormValidity();
  return (
    <button type="button" disabled={!isValid}>
      Run test
    </button>
  );
}

function ConfigValidityHarness({ cfg, simulationMode = true }) {
  useReportRetirementConfigValidity(cfg, { simulationMode });
  return <RunGate />;
}

function MoneyHarness({ exclusiveMin = false, min = 0, max = 1e10 }) {
  const [value, setValue] = useState(500000);
  return (
    <FormValidityProvider>
      <MoneyInput
        label="Property price"
        value={value}
        onChange={setValue}
        currency="BRL"
        onCurrencyChange={vi.fn()}
        baseCurrency="EUR"
        convert={(value) => value * 0.2}
        min={min}
        max={max}
        exclusiveMin={exclusiveMin}
      />
      <output data-testid="value">{value}</output>
      <RunGate />
    </FormValidityProvider>
  );
}

describe("Retirement mounted input contract", () => {
  it("renders, edits, and explicitly clears the persisted simulation seed", () => {
    const cfg = { ...cloneDefaultConfig(), seed: 17 };
    const upd = vi.fn();
    const { rerender } = render(
      <FormValidityProvider>
        <RetirementSidebar
          cfg={cfg}
          upd={upd}
          mode="simulation"
          setMode={vi.fn()}
          totalCagr={null}
          reCfg={null}
          denomination="EUR"
          onDenominationChange={vi.fn()}
        />
      </FormValidityProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: T.retirement.sidebarTabs.advanced }));
    const seed = screen.getByRole("spinbutton", { name: "Simulation seed" });
    expect(seed).toHaveValue("17");
    expect(seed).toHaveAttribute("max", String(2 ** 32 - 1));

    fireEvent.change(seed, { target: { value: "18" } });
    expect(upd).toHaveBeenLastCalledWith("seed", 18);
    fireEvent.change(seed, { target: { value: "" } });
    expect(upd).toHaveBeenLastCalledWith("seed", null);

    rerender(
      <FormValidityProvider>
        <RetirementSidebar
          cfg={{ ...cfg, seed: null }}
          upd={upd}
          mode="simulation"
          setMode={vi.fn()}
          totalCagr={null}
          reCfg={null}
          denomination="EUR"
          onDenominationChange={vi.fn()}
        />
      </FormValidityProvider>
    );
    expect(screen.getByRole("spinbutton", { name: "Simulation seed" })).toHaveValue("");
  });

  it("names ticker and removal controls in every Retirement portfolio context", () => {
    const cfg = cloneDefaultConfig();
    const { unmount } = render(
      <FormValidityProvider>
        <RetirementSidebar
          cfg={cfg}
          upd={vi.fn()}
          mode="simulation"
          setMode={vi.fn()}
          totalCagr={null}
          reCfg={null}
          denomination="EUR"
          onDenominationChange={vi.fn()}
        />
      </FormValidityProvider>
    );

    expect(
      screen.getByRole("textbox", {
        name: `${T.retirement.startPortfolio.title} — ticker 1`,
      })
    ).toHaveValue("SPY");
    expect(
      screen.getByRole("button", {
        name: `${T.retirement.startPortfolio.title} — remove SPY`,
      })
    ).toHaveAttribute("type", "button");
    expect(
      screen.getByRole("textbox", {
        name: `${T.retirement.endPortfolio.title} — ticker 1`,
      })
    ).toHaveValue("SPY");

    unmount();
    cfg.phases = [
      {
        name: "Drawdown",
        startYear: 0,
        endYear: null,
        monthlyContribution: 0,
        monthlyWithdrawal: 1000,
        withdrawalMethod: "fixed_real",
        withdrawalRate: 4,
        portfolioWeights: [{ ticker: "GLD", weight: 1 }],
      },
    ];
    render(
      <FormValidityProvider>
        <PhaseEditor cfg={cfg} upd={vi.fn()} denomination="EUR" />
      </FormValidityProvider>
    );
    const phaseWeightContext = `Drawdown — ${T.retirement.cashFlowPlan.phaseAllocationWeights}`;
    expect(screen.getByRole("textbox", { name: `${phaseWeightContext} — ticker 1` })).toHaveValue(
      "GLD"
    );
    expect(
      screen.getByRole("button", { name: `${phaseWeightContext} — remove GLD` })
    ).toHaveAttribute("type", "button");
  });

  it("gives amount, currency, and shared select controls distinct role-and-name identities", () => {
    render(
      <FormValidityProvider>
        <MoneyInput
          label="Property price"
          value={500000}
          onChange={vi.fn()}
          currency="BRL"
          onCurrencyChange={vi.fn()}
          baseCurrency="EUR"
          min={0}
          exclusiveMin
          max={1e10}
        />
        <Select
          label={T.retirement.retirementPhase.withdrawalMethod}
          value="fixed_real"
          onChange={vi.fn()}
          options={[{ value: "fixed_real", label: "Fixed" }]}
        />
      </FormValidityProvider>
    );

    const amount = screen.getByRole("textbox", { name: "Property price" });
    const currency = screen.getByRole("combobox", {
      name: "Property price — Currency",
    });
    const method = screen.getByRole("combobox", {
      name: T.retirement.retirementPhase.withdrawalMethod,
    });

    expect(amount.labels?.[0]).toHaveTextContent("Property price");
    expect(currency).toHaveAttribute("id", `${amount.id}-currency`);
    expect(method.labels?.[0]).toHaveTextContent(T.retirement.retirementPhase.withdrawalMethod);
  });

  it("keeps invalid money drafts authoritative and out of configuration updates", async () => {
    render(<MoneyHarness />);
    const amount = screen.getByRole("textbox", { name: "Property price" });
    const run = screen.getByRole("button", { name: "Run test" });

    fireEvent.focus(amount);
    fireEvent.change(amount, { target: { value: "" } });
    await waitFor(() => expect(run).toBeDisabled());
    expect(amount).toHaveValue("");
    expect(screen.getByRole("alert")).toHaveTextContent(T.common.numericInvalid);
    expect(screen.getByTestId("value")).toHaveTextContent("500000");

    fireEvent.change(amount, { target: { value: "Infinity" } });
    expect(amount).toHaveValue("Infinity");
    expect(run).toBeDisabled();
    expect(screen.getByTestId("value")).toHaveTextContent("500000");

    fireEvent.change(amount, { target: { value: "-1" } });
    expect(screen.getByRole("alert")).toHaveTextContent("0");
    expect(run).toBeDisabled();
    expect(screen.getByTestId("value")).toHaveTextContent("500000");

    fireEvent.change(amount, { target: { value: "600000" } });
    await waitFor(() => expect(run).toBeEnabled());
    expect(screen.getByTestId("value")).toHaveTextContent("600000");
  });

  it("enforces exclusive server bounds for positive monetary fields", async () => {
    render(<MoneyHarness exclusiveMin />);
    const amount = screen.getByRole("textbox", { name: "Property price" });
    const run = screen.getByRole("button", { name: "Run test" });

    fireEvent.change(amount, { target: { value: "0" } });
    await waitFor(() => expect(run).toBeDisabled());
    expect(screen.getByRole("alert")).toHaveTextContent(
      T.common.numericRangeExclusiveMin.replace("{min}", "0").replace("{max}", "10000000000")
    );

    fireEvent.change(amount, { target: { value: "1" } });
    await waitFor(() => expect(run).toBeEnabled());
  });

  it("gates legacy phase years that are not exact whole-month boundaries", async () => {
    const upd = vi.fn();
    render(
      <FormValidityProvider>
        <PhaseEditor cfg={cloneDefaultConfig()} upd={upd} denomination="EUR" />
        <RunGate />
      </FormValidityProvider>
    );
    const savingsStart = screen.getByRole("spinbutton", {
      name: T.retirement.savingsPhase.savingsStart,
    });
    const run = screen.getByRole("button", { name: "Run test" });

    fireEvent.change(savingsStart, { target: { value: "10.1" } });
    await waitFor(() => expect(run).toBeDisabled());
    expect(upd).not.toHaveBeenCalled();

    fireEvent.change(savingsStart, { target: { value: String(121 / 12) } });
    await waitFor(() => expect(run).toBeEnabled());
    expect(upd).toHaveBeenLastCalledWith("savings.startYear", 121 / 12);
  });

  it("gates multi-phase start and end drafts outside the month grid", async () => {
    const cfg = cloneDefaultConfig();
    cfg.phases = [
      {
        name: "Saving",
        startYear: 0,
        endYear: 10,
        monthlyContribution: 1000,
        monthlyWithdrawal: 0,
        withdrawalMethod: "fixed_real",
        withdrawalRate: 4,
      },
      {
        name: "Retiring",
        startYear: 10,
        endYear: null,
        monthlyContribution: 0,
        monthlyWithdrawal: 5000,
        withdrawalMethod: "fixed_real",
        withdrawalRate: 4,
      },
    ];

    render(
      <FormValidityProvider>
        <PhaseEditor cfg={cfg} upd={vi.fn()} denomination="EUR" />
        <RunGate />
      </FormValidityProvider>
    );
    const run = screen.getByRole("button", { name: "Run test" });
    const starts = screen.getAllByRole("spinbutton", {
      name: T.retirement.cashFlowPlan.labelStartYear,
    });
    const ends = screen.getAllByRole("spinbutton", {
      name: T.retirement.cashFlowPlan.labelEndYear,
    });

    fireEvent.change(starts[0], { target: { value: "0.1" } });
    await waitFor(() => expect(run).toBeDisabled());
    fireEvent.change(starts[0], { target: { value: "0" } });
    await waitFor(() => expect(run).toBeEnabled());

    fireEvent.change(ends[0], { target: { value: "10.1" } });
    await waitFor(() => expect(run).toBeDisabled());
  });

  it("authors phase names up to 100 Unicode code points instead of 100 UTF-16 units", () => {
    const cfg = cloneDefaultConfig();
    cfg.phases = [
      {
        name: "Saving",
        startYear: 0,
        endYear: null,
        monthlyContribution: 1000,
        monthlyWithdrawal: 0,
        withdrawalMethod: "fixed_real",
        withdrawalRate: 4,
      },
    ];
    const upd = vi.fn();
    render(<PhaseEditor cfg={cfg} upd={upd} denomination="EUR" />);
    const nameInput = screen.getByRole("textbox", {
      name: `${T.retirement.cashFlowPlan.phaseName} 1`,
    });
    const validAstralName = "😀".repeat(100);

    expect(validAstralName).toHaveLength(200);
    expect(Array.from(validAstralName)).toHaveLength(100);
    expect(nameInput).not.toHaveAttribute("maxlength");
    fireEvent.change(nameInput, { target: { value: validAstralName } });
    expect(upd).toHaveBeenCalledWith("phases", [
      expect.objectContaining({ name: validAstralName }),
    ]);

    fireEvent.change(nameInput, { target: { value: `${validAstralName}😀` } });
    expect(upd).toHaveBeenCalledTimes(1);
  });

  it("renders, edits, enables, and clears executable per-phase portfolio overrides", () => {
    const cfg = cloneDefaultConfig();
    cfg.phases = [
      {
        name: "Override phase",
        startYear: 0,
        endYear: null,
        monthlyContribution: 1000,
        monthlyWithdrawal: 0,
        withdrawalMethod: "fixed_real",
        withdrawalRate: 4,
        portfolioWeights: [{ ticker: "SPY", weight: 1 }],
      },
    ];
    const upd = vi.fn();
    const { rerender } = render(
      <FormValidityProvider>
        <PhaseEditor cfg={cfg} upd={upd} denomination="EUR" dataSource="stooq" />
      </FormValidityProvider>
    );

    const allocationMode = screen.getByRole("combobox", {
      name: T.retirement.cashFlowPlan.phaseAllocationMode,
    });
    expect(allocationMode).toHaveValue("override");
    expect(screen.getByDisplayValue("SPY")).toBeInTheDocument();
    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: T.common.assetWeight.replace("{ticker}", "SPY"),
      }),
      { target: { value: "60" } }
    );
    expect(upd).toHaveBeenLastCalledWith("phases", [
      expect.objectContaining({ portfolioWeights: [{ ticker: "SPY", weight: 0.6 }] }),
    ]);

    fireEvent.change(allocationMode, { target: { value: "inherit" } });
    expect(upd.mock.lastCall[1][0]).not.toHaveProperty("portfolioWeights");

    const inheritedCfg = {
      ...cfg,
      phases: [{ ...cfg.phases[0], portfolioWeights: undefined }],
    };
    rerender(
      <FormValidityProvider>
        <PhaseEditor cfg={inheritedCfg} upd={upd} denomination="EUR" dataSource="stooq" />
      </FormValidityProvider>
    );
    fireEvent.change(
      screen.getByRole("combobox", {
        name: T.retirement.cashFlowPlan.phaseAllocationMode,
      }),
      { target: { value: "override" } }
    );
    expect(upd).toHaveBeenLastCalledWith("phases", [
      expect.objectContaining({ portfolioWeights: [] }),
    ]);
  });

  it.each([[[null, null]]])(
    "renders malformed persisted phase members %p with repair controls while Run stays blocked",
    async (phases) => {
      const cfg = { ...cloneDefaultConfig(), schemaVersion: null, phases };
      const upd = vi.fn();

      render(
        <FormValidityProvider>
          <ConfigValidityHarness cfg={cfg} />
          <PhaseEditor cfg={cfg} upd={upd} denomination="EUR" />
        </FormValidityProvider>
      );

      await waitFor(() => expect(screen.getByRole("button", { name: "Run test" })).toBeDisabled());
      expect(screen.getAllByRole("alert")).toHaveLength(phases.length);
      expect(
        screen.getAllByRole("button", {
          name: new RegExp(T.retirement.cashFlowPlan.removePhase),
        })
      ).toHaveLength(phases.length);

      fireEvent.click(
        screen.getAllByRole("button", {
          name: new RegExp(T.retirement.cashFlowPlan.removePhase),
        })[0]
      );
      expect(upd).toHaveBeenCalledWith("phases", phases.slice(1));
    }
  );
});

describe("Retirement config-level validity", () => {
  it.each([
    ["display horizon", { simulationYears: 10, displayYears: 11 }, "display_after_simulation"],
    ["bootstrap ordering", { blockMin: 25, blockMax: 24 }, "block_order"],
    [
      "legacy phase ordering",
      {
        savings: { ...DEFAULT_CFG.savings, startYear: 11 },
        retirement: { ...DEFAULT_CFG.retirement, startYear: 10 },
      },
      "legacy_phase_order",
    ],
  ])("rejects invalid %s", (_label, override, errorCode) => {
    const cfg = { ...cloneDefaultConfig(), ...override };
    const validation = validateRetirementConfig(cfg);
    expect(validation.valid).toBe(false);
    expect(validation.errors).toContainEqual(expect.objectContaining({ code: errorCode }));
  });

  it("rejects multi-phase end ordering, overlap, and an open phase before another phase", () => {
    const base = cloneDefaultConfig();
    const phase = (startYear, endYear) => ({ startYear, endYear });

    expect(validateRetirementConfig({ ...base, phases: [phase(5, 5)] }).errors).toContainEqual(
      expect.objectContaining({ code: "phase_end_order" })
    );
    expect(
      validateRetirementConfig({ ...base, phases: [phase(0, 10), phase(9, 12)] }).errors
    ).toContainEqual(expect.objectContaining({ code: "phase_overlap" }));
    expect(
      validateRetirementConfig({ ...base, phases: [phase(0, null), phase(10, 12)] }).errors
    ).toContainEqual(expect.objectContaining({ code: "phase_overlap" }));
  });

  it("rejects a phase starting at or after the simulation horizon", () => {
    const cfg = cloneDefaultConfig();
    cfg.simulationYears = 10;
    cfg.phases = [{ startYear: 10, endYear: null }];

    expect(validateRetirementConfig(cfg).errors).toContainEqual(
      expect.objectContaining({ code: "phase_outside_horizon" })
    );
  });

  it("reports config-level violations into the mounted FormValidity run gate", async () => {
    const cfg = { ...cloneDefaultConfig(), simulationYears: 10, displayYears: 11 };
    render(
      <FormValidityProvider>
        <ConfigValidityHarness cfg={cfg} />
      </FormValidityProvider>
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Run test" })).toBeDisabled());
  });

  it("gates a malformed persisted phase collection before request construction", async () => {
    const cfg = { ...cloneDefaultConfig(), phases: { unexpected: "object" } };
    expect(validateRetirementConfig(cfg).errors).toContainEqual({
      code: "invalid_shape",
      path: "phases",
    });

    render(
      <FormValidityProvider>
        <ConfigValidityHarness cfg={cfg} />
      </FormValidityProvider>
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Run test" })).toBeDisabled());
  });

  it.each([
    ["initialWealth", null],
    ["simulationYears", "15"],
    ["nSims", Number.POSITIVE_INFINITY],
    ["blockMin", 0],
    ["orderCost", -1],
    ["orderCostPct", 10.001],
    ["schemaVersion", String(DEFAULT_CFG.schemaVersion)],
  ])("rejects strict top-level SimulationRequest input %s=%s", (path, value) => {
    const cfg = { ...cloneDefaultConfig(), [path]: value };
    expect(validateRetirementConfig(cfg).errors).toContainEqual(expect.objectContaining({ path }));
  });

  it("rejects malformed hidden nested fields, enums, collections, and effective tax", () => {
    const cases = [
      [
        { glide: { ...DEFAULT_CFG.glide, startWeights: { ticker: "SPY", weight: 1 } } },
        "glide.startWeights",
      ],
      [
        {
          glide: {
            ...DEFAULT_CFG.glide,
            startWeights: [{ ticker: "SPY", weight: "1" }],
          },
        },
        "glide.startWeights.0.weight",
      ],
      [{ retirement: { ...DEFAULT_CFG.retirement, method: "invented" } }, "retirement.method"],
      [{ tax: { ...DEFAULT_CFG.tax, dividend: null } }, "tax.dividend"],
      [{ customMilestones: [1_000_000, "2000000"] }, "customMilestones.1"],
      [
        {
          phases: [
            {
              name: "Bad",
              startYear: 0,
              endYear: null,
              monthlyContribution: 0,
              monthlyWithdrawal: 0,
              withdrawalMethod: "fixed_real",
              withdrawalRate: 4,
              portfolioWeights: [],
            },
          ],
        },
        "phases.0.portfolioWeights",
      ],
      [{ tax: { ...DEFAULT_CFG.tax, capitalGains: 100, gainFraction: 99 } }, "tax.gainFraction"],
    ];

    for (const [override, path] of cases) {
      const cfg = { ...cloneDefaultConfig(), ...override };
      expect(validateRetirementConfig(cfg).errors).toContainEqual(
        expect.objectContaining({ path })
      );
    }
  });

  it("ignores retained guardrails when the selected withdrawal method cannot execute them", () => {
    const legacyCfg = cloneDefaultConfig();
    legacyCfg.retirement.method = "fixed_real";
    legacyCfg.retirement.guardrails = { initialRate: 99, cutPct: -1 };
    expect(validateRetirementConfig(legacyCfg).valid).toBe(true);

    const phaseCfg = cloneDefaultConfig();
    phaseCfg.phases = [
      {
        name: "Fixed withdrawal",
        startYear: 0,
        endYear: null,
        monthlyContribution: 0,
        monthlyWithdrawal: 1_000,
        withdrawalMethod: "fixed_real",
        withdrawalRate: 4,
        guardrails: null,
      },
    ];
    expect(validateRetirementConfig(phaseCfg).valid).toBe(true);
  });

  it("deduplicates the emitted ticker universe after case normalization", () => {
    const cfg = cloneDefaultConfig();
    cfg.glide.endWeights[0].ticker = cfg.glide.startWeights[0].ticker.toLowerCase();

    expect(validateRetirementConfig(cfg)).toMatchObject({ valid: true, errors: [] });
  });

  it.each([
    ["fire.yieldMode", { fire: { ...DEFAULT_CFG.fire, yieldMode: "invented" } }],
    ["fire.customYield", { fire: { ...DEFAULT_CFG.fire, customYield: null } }],
    ["fire.incomeAllocation", { fire: { ...DEFAULT_CFG.fire, incomeAllocation: 100.1 } }],
    ["customMilestones.0", { customMilestones: [1_000_000.5] }],
    ["customMilestones.1", { customMilestones: [1_000_000, 1_000_000] }],
  ])("rejects malformed FIRE presentation input at %s", (path, override) => {
    const cfg = { ...cloneDefaultConfig(), ...override };
    expect(validateRetirementConfig(cfg).errors).toContainEqual(expect.objectContaining({ path }));
  });

  it("blocks real-estate execution when the persisted FIRE object is explicitly null", async () => {
    const cfg = { ...cloneDefaultConfig(), fire: null };
    expect(validateRetirementConfig(cfg).errors).toContainEqual({
      code: "invalid_shape",
      path: "fire",
    });

    render(
      <FormValidityProvider>
        <ConfigValidityHarness cfg={cfg} simulationMode={false} />
      </FormValidityProvider>
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Run test" })).toBeDisabled());
  });

  it("keeps Run disabled for an invalid Tax value while the Portfolio sub-tab is mounted", async () => {
    const cfg = cloneDefaultConfig();
    cfg.tax.capitalGains = null;
    const configValidation = validateRetirementConfig(cfg);
    render(
      <FormValidityProvider>
        <RetirementSidebar
          cfg={cfg}
          upd={vi.fn()}
          mode="simulation"
          setMode={vi.fn()}
          totalCagr={null}
          reCfg={null}
          denomination="EUR"
          onDenominationChange={vi.fn()}
          configValidation={configValidation}
        />
        <ConfigValidityHarness cfg={cfg} />
      </FormValidityProvider>
    );

    expect(screen.queryByText(T.retirement.tax.ratesTitle)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Run test" })).toBeDisabled());
  });

  it("does not apply simulation-only config violations to the real-estate run gate", async () => {
    const cfg = { ...cloneDefaultConfig(), simulationYears: 10, displayYears: 11 };
    render(
      <FormValidityProvider>
        <ConfigValidityHarness cfg={cfg} simulationMode={false} />
      </FormValidityProvider>
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "Run test" })).toBeEnabled());
  });

  it("surfaces a localized future-schema incompatibility and disables the run gate", async () => {
    const cfg = {
      ...cloneDefaultConfig(),
      schemaVersion: DEFAULT_CFG.schemaVersion + 1,
    };
    const configValidation = validateRetirementConfig(cfg);
    render(
      <FormValidityProvider>
        <RetirementSidebar
          cfg={cfg}
          upd={vi.fn()}
          mode="simulation"
          setMode={vi.fn()}
          totalCagr={null}
          reCfg={null}
          denomination="EUR"
          onDenominationChange={vi.fn()}
          configValidation={configValidation}
          onResetConfig={vi.fn()}
        />
        <ConfigValidityHarness cfg={cfg} />
      </FormValidityProvider>
    );

    expect(screen.getByRole("alert")).toHaveTextContent(T.retirement.futureSchemaIncompatible);
    await waitFor(() => expect(screen.getByRole("button", { name: "Run test" })).toBeDisabled());
  });

  it("offers an explicit reset for non-schema config corruption", () => {
    const cfg = cloneDefaultConfig();
    cfg.tax.capitalGains = null;
    const onResetConfig = vi.fn();

    render(
      <RetirementSidebar
        cfg={cfg}
        upd={vi.fn()}
        mode="simulation"
        setMode={vi.fn()}
        totalCagr={null}
        reCfg={null}
        denomination="EUR"
        onDenominationChange={vi.fn()}
        configValidation={validateRetirementConfig(cfg)}
        onResetConfig={onResetConfig}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent("tax.capitalGains");
    fireEvent.click(screen.getByRole("button", { name: T.retirement.resetInvalidConfig }));
    expect(onResetConfig).toHaveBeenCalledOnce();
  });
});

describe("Real-estate request model validity", () => {
  it("accepts exact main and automatic-sweep affordability boundaries", () => {
    const firstPositivePrice = 1_000_000 / 39;
    const request = validRealEstateRequest({
      property_price: firstPositivePrice,
      initial_wealth: firstPositivePrice * 0.3,
      monthly_rent: 0,
      mortgage: { down_payment_pct: 0.1 },
      closing_costs: { transfer_tax_pct: 0.2, notary_pct: 0, broker_pct: 0 },
    });

    expect(validateRealEstateRequestRelationships(request).valid).toBe(true);
  });

  it("matches the backend and Number.toFixed(2) for exact binary half-cent values", () => {
    const firstPositivePrice = 1_000_000 / 39;
    const accepted = validRealEstateRequest({
      property_price: firstPositivePrice,
      initial_wealth: 0.01,
      monthly_rent: 0,
      mortgage: { down_payment_pct: 0 },
      closing_costs: {
        transfer_tax_pct: 0.015 / firstPositivePrice,
        notary_pct: 0,
        broker_pct: 0,
      },
    });
    const rejected = validRealEstateRequest({
      ...accepted,
      closing_costs: {
        ...accepted.closing_costs,
        transfer_tax_pct: 0.024 / firstPositivePrice,
      },
    });

    expect(validateRealEstateRequestRelationships(accepted).valid).toBe(true);
    expect(validateRealEstateRequestRelationships(rejected).errors).toContainEqual(
      expect.objectContaining({ code: "upfront_cash_exceeds_wealth" })
    );
  });

  it("uses the canonical formula order for main and automatic-sweep affordability", () => {
    const propertyPrice = 630_806.25;
    const costs = {
      mortgage: { down_payment_pct: 0.24 },
      closing_costs: { transfer_tax_pct: 0.06, notary_pct: 0.03, broker_pct: 0.01 },
    };
    const mainAccepted = validRealEstateRequest({
      property_price: propertyPrice,
      initial_wealth: 214_474.12,
      monthly_rent: 0,
      ...costs,
    });
    const mainRejected = validRealEstateRequest({ ...mainAccepted, initial_wealth: 214_474.11 });

    expect(validateRealEstateRequestRelationships(mainAccepted).valid).toBe(true);
    expect(validateRealEstateRequestRelationships(mainRejected).errors).toContainEqual(
      expect.objectContaining({ code: "upfront_cash_exceeds_wealth" })
    );

    const sweepAccepted = validRealEstateRequest({
      property_price: 1,
      monthly_rent: (propertyPrice * 39) / 400,
      initial_wealth: 214_474.04,
      ...costs,
    });
    const sweepRejected = validRealEstateRequest({ ...sweepAccepted, initial_wealth: 214_474.03 });

    expect(validateRealEstateRequestRelationships(sweepAccepted).valid).toBe(true);
    expect(validateRealEstateRequestRelationships(sweepRejected).errors).toContainEqual(
      expect.objectContaining({ code: "upfront_cash_exceeds_wealth" })
    );
  });

  it("validates the rounded executable automatic-sweep price", () => {
    const maxPrice = 1_170_019.5;
    const accepted = validRealEstateRequest({
      property_price: 1,
      monthly_rent: maxPrice / 400,
      initial_wealth: 30_000.4,
      mortgage: { down_payment_pct: 1 },
      closing_costs: { transfer_tax_pct: 0, notary_pct: 0, broker_pct: 0 },
    });
    const rejected = validRealEstateRequest({ ...accepted, initial_wealth: 29_999.99 });

    expect(validateRealEstateRequestRelationships(accepted).valid).toBe(true);
    expect(validateRealEstateRequestRelationships(rejected).errors).toContainEqual(
      expect.objectContaining({ code: "upfront_cash_exceeds_wealth" })
    );
  });

  it("rejects one-cent excess for main and automatic-floor sweep affordability", () => {
    const main = validRealEstateRequest({ initial_wealth: 29_999.99 });
    expect(validateRealEstateRequestRelationships(main).errors).toContainEqual(
      expect.objectContaining({ code: "upfront_cash_exceeds_wealth" })
    );

    const firstPositiveUpfront = 25_641 * 0.3;
    const sweep = validRealEstateRequest({
      property_price: 1,
      monthly_rent: 0,
      initial_wealth: firstPositiveUpfront - 0.01,
    });
    expect(validateRealEstateRequestRelationships(sweep).errors).toContainEqual(
      expect.objectContaining({ code: "upfront_cash_exceeds_wealth" })
    );
  });

  it.each([
    [{ holding_years: "30" }, "holding_years"],
    [{ appreciation_mode: "automatic" }, "appreciation_mode"],
    [{ mortgage: { type: "unknown" } }, "mortgage.type"],
    [{ mortgage: { annual_rate: Number.NaN } }, "mortgage.annual_rate"],
    [{ closing_costs: { notary_pct: 0.1001 } }, "closing_costs.notary_pct"],
    [{ ongoing: { insurance_annual: null } }, "ongoing.insurance_annual"],
    [{ vacancy_rate: 1.01 }, "vacancy_rate"],
    [{ rental_income_tax: { annual_rate: "0" } }, "rental_income_tax.annual_rate"],
    [
      { tax_on_sale: { mortgage_interest_deductible: true } },
      "tax_on_sale.mortgage_interest_deductible",
    ],
  ])("rejects strict hidden main-request input at %s", (override, path) => {
    expect(
      validateRealEstateRequestRelationships(validRealEstateRequest(override)).errors
    ).toContainEqual(expect.objectContaining({ path }));
  });

  it("validates analysis currency, BRL rate, and the converted unique-property cap", () => {
    expect(
      validateRealEstateRequestRelationships(validRealEstateRequest({ analysis_currency: "eur" }))
        .errors
    ).toContainEqual(expect.objectContaining({ path: "analysis_currency" }));
    expect(
      validateRealEstateRequestRelationships(validRealEstateRequest({ brl_to_analysis_rate: 0.2 }))
        .errors
    ).toContainEqual(expect.objectContaining({ path: "brl_to_analysis_rate" }));

    const brazil = (propertyPrice) =>
      validRealEstateRequest({
        country: "br",
        brl_to_analysis_rate: 0.2,
        property_price: propertyPrice,
        tax_on_sale: {
          holding_period_exempt_years: 0,
          br_exemption: "unique_property",
        },
      });
    expect(validateRealEstateRequestRelationships(brazil(88_000)).valid).toBe(true);
    expect(validateRealEstateRequestRelationships(brazil(88_000.01)).errors).toContainEqual(
      expect.objectContaining({ path: "tax_on_sale.br_exemption" })
    );
  });
});
