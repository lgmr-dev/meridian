import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import AnnualReturnsChart from "../features/strategy/AnnualReturnsChart";
import EfficientFrontierChart from "../features/strategy/EfficientFrontierChart";
import IncomeChart from "../features/strategy/IncomeChart";
import LeverageDriftChart from "../features/strategy/LeverageDriftChart";
import StatsTable from "../features/strategy/StatsTable";
import { applyLang } from "../i18n";
import { EN } from "../i18n/en";
import { PT_BR } from "../i18n/pt-BR";

const rechartsState = vi.hoisted(() => ({
  areas: [],
  barCharts: [],
  labels: [],
  lineCharts: [],
  tooltips: [],
  yAxes: [],
}));

vi.mock("recharts", () => {
  const Container = ({ children }) => <div>{children}</div>;
  const Chart = ({ children }) => <svg>{children}</svg>;
  const ChartChild = ({ children }) => <>{children}</>;
  return {
    Area: (props) => {
      rechartsState.areas.push(props);
      return null;
    },
    Bar: ChartChild,
    BarChart: (props) => {
      rechartsState.barCharts.push(props);
      return <svg>{props.children}</svg>;
    },
    CartesianGrid: () => null,
    Cell: () => null,
    ComposedChart: Chart,
    Label: (props) => {
      rechartsState.labels.push(props);
      return null;
    },
    Line: ChartChild,
    LineChart: (props) => {
      rechartsState.lineCharts.push(props);
      return <svg>{props.children}</svg>;
    },
    ReferenceLine: () => null,
    ResponsiveContainer: Container,
    Scatter: () => null,
    ScatterChart: Chart,
    Tooltip: (props) => {
      rechartsState.tooltips.push(props);
      return null;
    },
    XAxis: ChartChild,
    YAxis: (props) => {
      rechartsState.yAxes.push(props);
      return <>{props.children}</>;
    },
  };
});

describe("Strategy chart metadata and localized labels", () => {
  beforeEach(() => {
    applyLang("en");
    rechartsState.areas = [];
    rechartsState.barCharts = [];
    rechartsState.labels = [];
    rechartsState.lineCharts = [];
    rechartsState.tooltips = [];
    rechartsState.yAxes = [];
  });

  it("marks partial annual income and explains its observed month count", () => {
    render(
      <IncomeChart annualIncome={[{ year: 2025, income: 1200, months: 6, is_partial: true }]} />
    );

    expect(rechartsState.barCharts[0].data[0]).toMatchObject({
      displayYear: "2025*",
      months: 6,
      isPartial: true,
    });
    const tooltip = rechartsState.tooltips[0];
    const item = { payload: rechartsState.barCharts[0].data[0] };
    expect(tooltip.formatter(1200, "income", item)[1]).toContain("partial year, 6 months");
  });

  it("marks partial annual returns on the static axis and bar", () => {
    render(
      <AnnualReturnsChart
        annualReturns={[{ year: 2025, return: 0.12, months: 6, is_partial: true }]}
      />
    );

    expect(rechartsState.barCharts[0].data[0]).toMatchObject({
      displayYear: "2025*",
      months: 6,
      isPartial: true,
    });
  });

  it("uses localized singular and plural month copy for both partial-year charts", () => {
    for (const [lang, locale] of [
      ["en", EN],
      ["pt-BR", PT_BR],
    ]) {
      applyLang(lang);
      for (const [months, monthLabel] of [
        [1, locale.common.month],
        [2, locale.common.months],
      ]) {
        const incomeStart = rechartsState.tooltips.length;
        const income = render(
          <IncomeChart annualIncome={[{ year: 2025, income: 1200, months, is_partial: true }]} />
        );
        const incomeTooltip = rechartsState.tooltips[incomeStart];
        const incomeItem = { payload: rechartsState.barCharts.at(-1).data[0] };
        expect(incomeTooltip.formatter(1200, "income", incomeItem)[1]).toContain(
          `${months} ${monthLabel}`
        );
        income.unmount();

        const returnsStart = rechartsState.tooltips.length;
        const returns = render(
          <AnnualReturnsChart
            annualReturns={[{ year: 2025, return: 0.1, months, is_partial: true }]}
          />
        );
        const returnsTooltip = rechartsState.tooltips[returnsStart];
        const returnsItem = { payload: rechartsState.barCharts.at(-1).data[0] };
        expect(returnsTooltip.formatter(0.1, "return", returnsItem)[1]).toContain(
          `${months} ${monthLabel}`
        );
        returns.unmount();
      }
    }
  });

  it("shows each comparison's actual history window in the statistics header", () => {
    render(
      <StatsTable
        stats={{ cagr: 0 }}
        comparisons={{
          SPY: {
            stats: { cagr: 0 },
            history_start: "2000-01-31",
            history_end: "2025-12-31",
          },
        }}
      />
    );

    expect(screen.getByText("2000-01-31 → 2025-12-31")).toBeInTheDocument();
  });

  it("does not label a single feasible CML point as a line", () => {
    render(
      <EfficientFrontierChart
        frontier={[{ risk: 0.1, return: 0.2 }]}
        cml={{
          tangency: { risk: 0.1, return: 0.2 },
          cml_points: [{ risk: 0.1, return: 0.2 }],
        }}
      />
    );

    expect(screen.queryByText("Capital Allocation Envelope")).not.toBeInTheDocument();
    expect(screen.getByText("Tangency Portfolio")).toBeInTheDocument();
  });

  it("uses neutral capital-allocation copy for a drawable CML payload", () => {
    render(
      <EfficientFrontierChart
        frontier={[{ risk: 0.1, return: 0.2 }]}
        cml={{
          tangency: { risk: 0.1, return: 0.2 },
          cml_points: [
            { risk: 0.05, return: 0.1 },
            { risk: 0.1, return: 0.2 },
          ],
        }}
      />
    );

    expect(screen.getByText("Capital Allocation Envelope")).toBeInTheDocument();
    expect(screen.queryByText("Capital Market Line")).not.toBeInTheDocument();
  });

  it("maps explicit final month-end leverage one-to-one with result dates", () => {
    render(
      <LeverageDriftChart leverageHistory={[1.5, 1.25, 1.1]} dates={["2025-01-31", "2025-02-28"]} />
    );

    expect(rechartsState.lineCharts[0].data).toEqual([
      { date: "2025-01-31", leverage: 1.25 },
      { date: "2025-02-28", leverage: 1.1 },
    ]);
    expect(rechartsState.yAxes.at(-1).tickFormatter(1.25)).toBe("1.3×");
    expect(rechartsState.tooltips.at(-1).formatter(1.25)[0]).toBe("1.25×");
  });
});
