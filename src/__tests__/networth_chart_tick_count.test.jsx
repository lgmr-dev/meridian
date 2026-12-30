import { cloneElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AssetClassAllocationPanel from "../features/networth/AssetClassAllocationPanel";
import NetWorthChart from "../features/networth/NetWorthChart";
import ReturnsChart from "../features/networth/ReturnsChart";
import VariationChart from "../features/networth/VariationChart";

vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal()),
  ResponsiveContainer: ({ children }) => cloneElement(children, { width: 1030, height: 260 }),
}));

afterEach(() => {
  cleanup();
});

const months = Array.from({ length: 24 }, (_, i) => {
  const date = new Date(Date.UTC(2024, i + 1, 0)).toISOString().slice(0, 10);
  return { i, date, label: date.slice(0, 7) };
});

const charts = {
  NetWorthChart: (
    <NetWorthChart
      snapshots={months.map(({ i, date, label }) => ({
        label,
        date,
        totals: { EUR: 300000 + i * 7919 - (i % 5) * 4211 },
      }))}
      displayCurrencies={["EUR"]}
      privacy={false}
    />
  ),
  ReturnsChart: (
    <ReturnsChart
      perPeriod={months.map(({ i, date }) => ({
        closeDate: date,
        r: ((i % 7) - 2) / 100,
        simpleReturn: ((i % 5) - 1) / 100,
      }))}
      privacy={false}
    />
  ),
  VariationChart: (
    <VariationChart
      variations={months.map(({ i, label }) => ({
        label,
        deltas: { EUR: ((i % 9) - 4) * 3137 },
        pctChanges: { EUR: ((i % 9) - 4) / 100 },
      }))}
      currency="EUR"
      privacy={false}
    />
  ),
};

it.each(Object.keys(charts))("%s keeps the default five-tick Y axis at full size", (name) => {
  const { container } = render(charts[name]);
  const ticks = container.querySelectorAll(
    ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value"
  );

  expect(ticks.length).toBeGreaterThan(0);
  expect(ticks.length).toBeLessThanOrEqual(5);
});

it("NetWorthChart draws a horizontal grid line at each Y tick of its currency axis", () => {
  const { container } = render(charts.NetWorthChart);
  const ticks = container.querySelectorAll(
    ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value"
  );
  const gridLines = container.querySelectorAll(".recharts-cartesian-grid-horizontal line");

  expect(gridLines.length).toBeGreaterThan(0);
  expect(gridLines.length).toBe(ticks.length);
});

it.each(Object.keys(charts))("%s keeps its chart out of the tab order inside the image", (name) => {
  const { container } = render(charts[name]);

  expect(container.querySelector('[role="img"] [tabindex]:not([tabindex="-1"])')).toBeNull();
});

function renderAllocationPanel() {
  return render(
    <AssetClassAllocationPanel
      snap={{
        id: "snap-1",
        date: "2026-01-31",
        totals: { EUR: 300 },
        accounts: [
          {
            id: "acct-1",
            person: "Alex",
            category: "Broker",
            name: "Broker",
            baseCurrency: "EUR",
            assetClasses: [
              {
                id: "cls-stocks",
                name: "Stocks",
                holdings: [{ id: "h-1", ticker: "VWCE", currency: "EUR", currentValue: 200 }],
              },
              {
                id: "cls-bonds",
                name: "Bonds",
                holdings: [{ id: "h-2", ticker: "AGGH", currency: "EUR", currentValue: 100 }],
              },
            ],
          },
        ],
      }}
      currencies={["EUR"]}
      categoryAssetClasses={{}}
      baseCurrency="EUR"
      groupTagWeights={{}}
      privacy={false}
      visible
    />
  );
}

it("AssetClassAllocationPanel keeps its pie out of the tab order inside the image", () => {
  const { container } = renderAllocationPanel();

  expect(container.querySelector('[role="img"] .recharts-pie')).not.toBeNull();
  expect(container.querySelector('[role="img"] [tabindex]:not([tabindex="-1"])')).toBeNull();
});
