import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import InfoTip from "../components/ui/InfoTip";
import { DEFAULT_CFG } from "../constants";
import { applyLang, T } from "../i18n";
import { normalizeRealEstateConfig } from "../features/retirement/useRealEstateConfig";
import {
  buildSweepChartModel,
  sweepTooltipRowsAtPrice,
} from "../features/retirement/FIREPriceSweepChart";
import RetirementSidebar from "../features/retirement/RetirementSidebar";
import { buildConfigRows, DiffToggle } from "../features/retirement/ScenarioCompare";
import SensitivityTable from "../features/retirement/SensitivityTable";

const cloneDefaultConfig = () => JSON.parse(JSON.stringify(DEFAULT_CFG));

afterEach(() => {
  cleanup();
  applyLang("en");
});

describe("Retirement round 17 regressions", () => {
  it("keeps each country's independent sweep grid drawable and distinguishes countries", () => {
    const model = buildSweepChartModel(
      {
        de: {
          prices: [0, 617_000, 1_234_000],
          rent_fi_month: 120,
          scenarios: {
            cash: [120, 100, 90],
            german_annuitat: [120, null, 110],
          },
          breakeven_prices: {},
        },
        br: {
          prices: [0, 500_000, 1_000_000],
          rent_fi_month: 144,
          scenarios: { cash: [144, 130, 120], sac: [144, 125, null], annuity: [144, 135, 128] },
          breakeven_prices: {},
        },
      },
      ["de", "br"]
    );

    const deCash = model.linesDef.find((line) => line.dataKey === "de_cash");
    const brCash = model.linesDef.find((line) => line.dataKey === "br_cash");
    expect(deCash.data.map((point) => point.price)).toEqual([0, 617_000, 1_234_000]);
    expect(brCash.data.map((point) => point.price)).toEqual([0, 500_000, 1_000_000]);
    expect(deCash.data.map((point) => point.value)).toEqual([120, 100, 90]);
    expect(
      model.linesDef.find((line) => line.dataKey === "de_german_annuitat").data[1].value
    ).toBeNull();
    expect(deCash.strokeDasharray).not.toBe(brCash.strokeDasharray);
  });

  it("retains the complete authenticated grid after break-even and binds tooltips by exact price", () => {
    const dePrices = [0, 250_000, 500_000, 750_000, 1_000_000];
    const brPrices = [0, 400_000, 800_000, 1_200_000];
    const model = buildSweepChartModel(
      {
        de: {
          prices: dePrices,
          rent_fi_month: 120,
          scenarios: {
            cash: [120, 110, 100, 90, 80],
            german_annuitat: [120, 115, 105, 95, 85],
          },
          breakeven_prices: { cash: 250_000, german_annuitat: 500_000 },
        },
        br: {
          prices: brPrices,
          rent_fi_month: 144,
          scenarios: {
            cash: [144, 135, 125, 115],
            sac: [144, 138, 128, 118],
            annuity: [144, 140, 130, 120],
          },
          breakeven_prices: { cash: 400_000 },
        },
      },
      ["de", "br"]
    );

    expect(model.linesDef.find((line) => line.dataKey === "de_cash").data).toHaveLength(
      dePrices.length
    );
    expect(model.linesDef.find((line) => line.dataKey === "br_cash").data).toHaveLength(
      brPrices.length
    );
    expect(model.accessibleRows.some((row) => row.price === 1_200_000)).toBe(true);

    const at400k = sweepTooltipRowsAtPrice(model.linesDef, 400_000);
    expect(at400k).not.toHaveLength(0);
    expect(at400k.every((row) => row.price === 400_000)).toBe(true);
    expect(at400k.every((row) => row.name.startsWith("Brazil"))).toBe(true);
    expect(sweepTooltipRowsAtPrice(model.linesDef, 500_000)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: `${T.retirement.realEstate.shared.countryNames.de}: ${T.retirement.realEstate.results.priceSweep.cash}`,
          price: 500_000,
          value: 100,
        }),
      ])
    );
  });

  it("shows requested and actually applied sensitivity deltas", () => {
    const sensitivity = [];
    for (const mortgage of [-0.01, 0, 0.01]) {
      for (const appreciation of [-0.01, 0, 0.01]) {
        for (const rental of [-0.05, 0, 0.05]) {
          sensitivity.push({
            mortgage_rate_delta: mortgage,
            mortgage_rate_delta_applied: mortgage === -0.01 ? -0.002 : mortgage,
            appreciation_delta: appreciation,
            investment_return_delta: 0,
            vacancy_delta: rental,
            mgmt_delta: rental,
            vacancy_delta_applied: rental === -0.05 ? -0.02 : rental,
            mgmt_delta_applied: rental === -0.05 ? 0 : rental,
            breakeven_month: 12,
          });
        }
      }
    }

    render(<SensitivityTable sensitivity={sensitivity} />);

    expect(screen.getByRole("button", { name: "-1pp → -0.2pp" })).toBeInTheDocument();
    expect(screen.getAllByText(/Vac -2pp · Mgmt 0pp/).length).toBeGreaterThan(0);
  });

  it("discloses the executed market-data provider in scenario comparison", () => {
    const row = buildConfigRows(0).find(
      (candidate) => candidate.label === T.retirement.scenarios.comparison.dataProvider
    );

    expect(row).toBeDefined();
    expect(row.value({}, { dataSource: "sharadar" })).toBe("sharadar");
    expect(row.value({}, { dataSource: "yfinance" })).toBe("yfinance");
  });

  it("exposes selected state for Retirement choice controls", () => {
    const cfg = cloneDefaultConfig();
    const common = {
      cfg,
      upd: vi.fn(),
      setMode: vi.fn(),
      totalCagr: 0.04,
      denomination: "EUR",
      onDenominationChange: vi.fn(),
    };
    const { rerender } = render(<RetirementSidebar {...common} mode="simulation" />);

    expect(screen.getByRole("button", { name: T.retirement.modes.simulation })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    fireEvent.click(screen.getByRole("button", { name: T.retirement.sidebarTabs.fire }));
    expect(screen.getByRole("button", { name: "30×" })).toHaveAttribute("aria-pressed", "true");

    rerender(
      <RetirementSidebar
        {...common}
        mode="realestate"
        reCfg={normalizeRealEstateConfig({ countries: ["de"], usage: "primary" })}
        reUpd={vi.fn()}
        reResetCountry={vi.fn()}
      />
    );
    expect(
      screen.getByRole("button", { name: T.retirement.realEstate.shared.usagePrimary })
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: T.retirement.realEstate.shared.countryNames.de })
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("clears false tax-preset state when an executed rate becomes custom", () => {
    const cfg = cloneDefaultConfig();
    cfg.tax = { ...cfg.tax, mode: "german", capitalGains: 20, dividend: 26.375 };
    const upd = vi.fn();
    render(
      <RetirementSidebar
        cfg={cfg}
        upd={upd}
        mode="simulation"
        setMode={vi.fn()}
        totalCagr={0.04}
        denomination="EUR"
        onDenominationChange={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: T.retirement.sidebarTabs.tax }));
    expect(screen.getByRole("button", { name: T.retirement.tax.de })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    fireEvent.change(screen.getByRole("spinbutton", { name: T.retirement.tax.capitalGainsRate }), {
      target: { value: "21" },
    });
    expect(upd).toHaveBeenCalledWith(
      "tax",
      expect.objectContaining({ mode: "custom", capitalGains: 21 })
    );
  });

  it("localizes the shared information control's accessible name", () => {
    applyLang("pt-BR");
    render(<InfoTip text="Ajuda" />);

    expect(screen.getByRole("button", { name: T.common.information })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Information" })).not.toBeInTheDocument();
  });

  it("marks the differences-only comparison toggle as pressed", async () => {
    render(<DiffToggle on setOn={vi.fn()} />);

    expect(
      screen.getByRole("button", {
        name: T.retirement.scenarios.comparison.differencesOnly,
      })
    ).toHaveAttribute("aria-pressed", "true");
  });
});
