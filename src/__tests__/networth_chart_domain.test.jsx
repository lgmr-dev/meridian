import { cleanup, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NetWorthChart, { computePaddedDomain } from "../features/networth/NetWorthChart";

const rechartsState = vi.hoisted(() => ({
  lines: [],
  yAxes: [],
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }) => <div data-testid="responsive-container">{children}</div>,
  ComposedChart: ({ children }) => <div data-testid="composed-chart">{children}</div>,
  CartesianGrid: () => <div data-testid="cartesian-grid" />,
  XAxis: () => <div data-testid="x-axis" />,
  YAxis: (props) => {
    rechartsState.yAxes.push(props);
    return <div data-testid={`y-axis-${props.yAxisId || "default"}`} />;
  },
  Tooltip: () => <div data-testid="tooltip" />,
  Line: (props) => {
    rechartsState.lines.push(props);
    return <div data-testid={`line-${props.dataKey}`} />;
  },
}));

function snapshots() {
  return [
    { label: "Jan", date: "2026-01-31", totals: { EUR: 360000, BRL: 1800000 } },
    { label: "Feb", date: "2026-02-28", totals: { EUR: 365000, BRL: 1825000 } },
    { label: "Mar", date: "2026-03-31", totals: { EUR: 362000, BRL: 1810000 } },
  ];
}

beforeEach(() => {
  cleanup();
  rechartsState.lines = [];
  rechartsState.yAxes = [];
});

describe("computePaddedDomain", () => {
  it("pads a non-flat high-value series without forcing the axis to zero", () => {
    const domain = computePaddedDomain([360000, 365000, 362000]);

    expect(domain[0]).toBeGreaterThan(350000);
    expect(domain[0]).toBeLessThan(360000);
    expect(domain[1]).toBeGreaterThan(365000);
  });

  it("pads a flat series around the single value", () => {
    const domain = computePaddedDomain([100, 100]);

    expect(domain[0]).toBeLessThan(100);
    expect(domain[1]).toBeGreaterThan(100);
  });

  it("returns undefined for empty or all-nonfinite input", () => {
    expect(computePaddedDomain([])).toBeUndefined();
    expect(computePaddedDomain([NaN, Infinity, -Infinity])).toBeUndefined();
  });

  it("never returns non-finite bounds after finite arithmetic overflows", () => {
    expect(computePaddedDomain([Number.MAX_VALUE])).toBeUndefined();
    expect(computePaddedDomain([-1e308, 1e308])).toBeUndefined();
  });
});

describe("NetWorthChart compact markers and domains", () => {
  it("keeps compact line markers enabled", () => {
    render(
      <NetWorthChart
        snapshots={snapshots()}
        displayCurrencies={["EUR", "BRL"]}
        privacy={false}
        compact
      />
    );

    expect(rechartsState.lines).toHaveLength(1);
    expect(rechartsState.lines[0].dot).not.toBe(false);
  });

  it("keeps full left and right line markers enabled", () => {
    render(
      <NetWorthChart snapshots={snapshots()} displayCurrencies={["EUR", "BRL"]} privacy={false} />
    );

    expect(rechartsState.lines).toHaveLength(2);
    expect(rechartsState.lines.map((line) => line.dot)).not.toContain(false);
  });

  it("applies padded domains to both currency axes", () => {
    render(
      <NetWorthChart snapshots={snapshots()} displayCurrencies={["EUR", "BRL"]} privacy={false} />
    );

    expect(rechartsState.yAxes.find((axis) => axis.yAxisId === "EUR").domain).toEqual(
      computePaddedDomain([360000, 365000, 362000])
    );
    expect(rechartsState.yAxes.find((axis) => axis.yAxisId === "BRL").domain).toEqual(
      computePaddedDomain([1800000, 1825000, 1810000])
    );
  });
});
