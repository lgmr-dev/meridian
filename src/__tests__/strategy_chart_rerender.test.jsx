import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import WealthChart from "../features/retirement/WealthChart";
import DendrogramChart from "../features/strategy/DendrogramChart";
import MCBacktestChart from "../features/strategy/MCBacktestChart";
import ProjectionChart from "../features/strategy/ProjectionChart";
import { applyLang } from "../i18n";
import { PT_BR } from "../i18n/pt-BR";
import { C, applyTheme } from "../theme";

const rechartsState = vi.hoisted(() => ({ charts: [], lines: [], xAxes: [] }));

vi.mock("recharts", () => {
  const Container = ({ children }) => <div>{children}</div>;
  const Chart = ({ children, ...props }) => {
    rechartsState.charts.push(props);
    return <svg>{children}</svg>;
  };
  const Child = () => null;
  return {
    Area: Child,
    CartesianGrid: Child,
    ComposedChart: Chart,
    Line: (props) => {
      rechartsState.lines.push(props);
      return null;
    },
    ReferenceLine: Child,
    ResponsiveContainer: Container,
    Tooltip: Child,
    XAxis: (props) => {
      rechartsState.xAxes.push(props);
      return null;
    },
    YAxis: Child,
  };
});

const wealthData = {
  percentiles: {
    p5: [90, 95],
    p10: [92, 98],
    p25: [96, 102],
    p50: [100, 108],
    p75: [104, 114],
    p90: [108, 120],
    p95: [110, 124],
  },
  survival: [1, 0.99],
  sample_paths: [],
};

describe("Strategy chart rerenders", () => {
  beforeEach(() => {
    rechartsState.charts = [];
    rechartsState.lines = [];
    rechartsState.xAxes = [];
    applyLang("en");
    applyTheme("rose-pine");
  });

  afterEach(() => {
    applyLang("en");
    applyTheme("rose-pine");
  });

  it("repaints and relocalizes WealthChart when props retain the same identity", () => {
    const { rerender } = render(
      <WealthChart data={wealthData} retireMonth={null} displayMonths={2} denomination="USD" />
    );
    const originalMedian = rechartsState.lines.find((line) => line.dataKey === "p50").stroke;
    expect(rechartsState.xAxes[0].tickFormatter(12)).toBe("Y1");

    applyTheme("dawn");
    applyLang("pt-BR");
    rerender(
      <WealthChart data={wealthData} retireMonth={null} displayMonths={2} denomination="USD" />
    );

    const currentMedian = rechartsState.lines
      .filter((line) => line.dataKey === "p50")
      .at(-1).stroke;
    expect(currentMedian).toBe(C.p50);
    expect(currentMedian).not.toBe(originalMedian);
    expect(
      screen.getByText(`${PT_BR.wealthChart.title} · ${PT_BR.retirement.inflation.usCpi}`)
    ).toBeInTheDocument();
    expect(rechartsState.xAxes.at(-2).tickFormatter(12)).toBe("A1");
  });

  it.each([
    ["Backtest Monte Carlo", MCBacktestChart, "mcResult", { simulation_months: 12 }],
    ["Optimize projection", ProjectionChart, "projection", { projection_months: 12 }],
  ])("plots the exact terminal month for %s sample paths", (_label, Chart, propName, horizon) => {
    const result = {
      ...horizon,
      percentiles: {
        p5: Array(13).fill(80),
        p10: Array(13).fill(85),
        p25: Array(13).fill(90),
        p50: Array(13).fill(100),
        p75: Array(13).fill(110),
        p90: Array(13).fill(115),
        p95: Array(13).fill(120),
      },
      sample_path_months: [0, 5, 10, 12],
      sample_paths: [[100, 102, 104, 106]],
    };

    render(<Chart {...{ [propName]: result }} />);

    if (propName === "mcResult") {
      const sampleLine = rechartsState.lines.filter((line) => line.dataKey === "sample_0").at(-1);
      const sharedData = rechartsState.charts.at(-1).data;
      expect(
        sharedData.filter((point) => point.sample_0 != null).map((point) => point.month)
      ).toEqual([0, 5, 10, 12]);
      expect(sampleLine.data).toBeUndefined();
      expect(sampleLine.tooltipType).toBe("none");
    } else {
      const sampleLine = rechartsState.lines.filter((line) => line.dataKey === "v").at(-1);
      expect(sampleLine.data.map((point) => point.month)).toEqual([0, 5, 10, 12]);
    }
  });

  it("keeps legacy sample paths on their historical five-month coordinates", () => {
    render(
      <MCBacktestChart
        mcResult={{
          simulation_months: 10,
          percentiles: {
            p5: Array(11).fill(80),
            p10: Array(11).fill(85),
            p25: Array(11).fill(90),
            p50: Array(11).fill(100),
            p75: Array(11).fill(110),
            p90: Array(11).fill(115),
            p95: Array(11).fill(120),
          },
          sample_paths: [[100, 102, 104]],
        }}
      />
    );

    const sharedData = rechartsState.charts.at(-1).data;
    expect(
      sharedData.filter((point) => point.sample_0 != null).map((point) => point.month)
    ).toEqual([0, 5, 10]);
  });

  it("keeps the year-29 percentile and sample coordinates on one shared month axis", () => {
    const simulationMonths = 29 * 12;
    const values = Array.from({ length: simulationMonths + 1 }, (_, month) => month);
    const sampleMonths = [
      ...Array.from({ length: Math.floor(simulationMonths / 5) + 1 }, (_, i) => i * 5),
    ];
    if (sampleMonths.at(-1) !== simulationMonths) sampleMonths.push(simulationMonths);

    render(
      <MCBacktestChart
        mcResult={{
          simulation_months: simulationMonths,
          percentiles: {
            p5: values.map((month) => 500_000 + month),
            p10: values.map((month) => 700_000 + month),
            p25: values.map((month) => 900_000 + month),
            p50: values.map((month) => 1_000_000 + month * 10_000),
            p75: values.map((month) => 5_000_000 + month * 20_000),
            p90: values.map((month) => 10_000_000 + month * 30_000),
            p95: values.map((month) => 12_000_000 + month * 35_000),
          },
          sample_path_months: sampleMonths,
          sample_paths: [sampleMonths.map((month) => 800_000 + month * 2_000)],
          median_cumulative_contributions_real: values.map((month) => 600_000 + month * 1_000),
        }}
      />
    );

    const sharedData = rechartsState.charts.at(-1).data;
    expect(sharedData[simulationMonths]).toMatchObject({
      month: simulationMonths,
      p90: 10_000_000 + simulationMonths * 30_000,
      sample_0: 800_000 + simulationMonths * 2_000,
      contributions: 600_000 + simulationMonths * 1_000,
    });
    expect(
      screen.getByRole("table", { name: "MONTE CARLO PROGRESSION (REAL)" })
    ).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /29/ })).toBeInTheDocument();
  });

  it("recomputes dendrogram branch colors after an in-place theme mutation", () => {
    const props = {
      linkageMatrix: [[0, 1, 0.4, 2]],
      tickers: ["AAA", "BBB"],
      clusterLabels: { AAA: 1, BBB: 1 },
      categories: { AAA: "Equity", BBB: "Equity" },
    };
    const { container, rerender } = render(<DendrogramChart {...props} />);
    const original = container.querySelector('line[stroke-width="1.5"]').getAttribute("stroke");

    applyTheme("dawn");
    rerender(<DendrogramChart {...props} />);

    const current = container.querySelector('line[stroke-width="1.5"]').getAttribute("stroke");
    expect(current).toBe(C.accent);
    expect(current).not.toBe(original);
  });
});
