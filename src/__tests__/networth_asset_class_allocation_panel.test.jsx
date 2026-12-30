import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AssetClassAllocationPanel from "../features/networth/AssetClassAllocationPanel";
import { C, applyTheme, hexToRgb } from "../theme";
import { installLocalStorage } from "./helpers/installLocalStorage";

const rechartsState = vi.hoisted(() => ({
  pies: [],
  pieCharts: [],
  cells: [],
  tooltips: [],
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }) => <div data-testid="responsive-container">{children}</div>,
  PieChart: (props) => {
    rechartsState.pieCharts.push(props);
    return <div data-testid="pie-chart">{props.children}</div>;
  },
  Pie: (props) => {
    rechartsState.pies.push(props);
    return <div data-testid="pie">{props.children}</div>;
  },
  Cell: (props) => {
    rechartsState.cells.push(props);
    return <div data-testid="cell" />;
  },
  Tooltip: (props) => {
    rechartsState.tooltips.push(props);
    return <div data-testid="tooltip" />;
  },
}));

function snapshot() {
  return {
    id: "snap-1",
    date: "2026-01-31",
    totals: { EUR: 245 },
    fxRates: { "USD/EUR": { rate: 0.9, date: "2026-01-30", requestedDate: "2026-01-31" } },
    groupTags: { Joint: ["Alex", "Partner"] },
    groupTagWeights: { Joint: { Alex: 0.6, Partner: 0.3 } },
    categoryAssetClasses: {},
    accounts: [
      {
        id: "acct-stocks",
        person: "Alex",
        category: "Broker",
        name: "Broker",
        baseCurrency: "EUR",
        assetClasses: [
          {
            id: "cls-stocks",
            name: "Stocks",
            holdings: [
              { id: "h-stock", ticker: "VWCE", currency: "EUR", currentValue: 100, costBasis: 80 },
            ],
          },
        ],
      },
      {
        id: "acct-joint",
        person: "Joint",
        category: "Broker",
        name: "Joint",
        baseCurrency: "EUR",
        cash: 10,
        cashCurrency: "EUR",
        assetClasses: [
          {
            id: "cls-crypto",
            name: "Crypto",
            holdings: [
              { id: "h-btc", ticker: "BTC", currency: "USD", currentValue: 100, costBasis: 50 },
            ],
          },
        ],
      },
      {
        id: "acct-debt",
        person: "Alex",
        category: "Debt",
        name: "Margin",
        baseCurrency: "EUR",
        EUR: -20,
        assetClass: "Debt",
        assetClasses: [],
      },
    ],
  };
}

function renderPanel({
  privacy = false,
  visible = true,
  snap = snapshot(),
  currencies = ["EUR"],
  baseCurrency = "EUR",
} = {}) {
  return render(
    <AssetClassAllocationPanel
      snap={snap}
      currencies={currencies}
      categoryAssetClasses={{}}
      baseCurrency={baseCurrency}
      groupTagWeights={{}}
      privacy={privacy}
      visible={visible}
    />
  );
}

beforeEach(() => {
  applyTheme("rose-pine");
  installLocalStorage();
  cleanup();
  rechartsState.pies = [];
  rechartsState.pieCharts = [];
  rechartsState.cells = [];
  rechartsState.tooltips = [];
});

describe("AssetClassAllocationPanel", () => {
  it("renders NOTHING when not visible (no title, no card, no orphan)", () => {
    const { container } = renderPanel({ visible: false });
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("asset-allocation-panel")).toBeNull();
    expect(screen.queryByTestId("asset-allocation-section-global")).toBeNull();
  });

  it("disables Recharts animation and keeps asset colors stable by class identity", () => {
    renderPanel({ visible: true });

    expect(rechartsState.pies.length).toBeGreaterThan(1);
    expect(rechartsState.pies.every((pie) => pie.isAnimationActive === false)).toBe(true);
    expect(screen.getAllByTestId("responsive-container").length).toBeGreaterThan(0);
    expect(rechartsState.pieCharts.every((chart) => chart.width === undefined)).toBe(true);
    expect(rechartsState.pieCharts.every((chart) => chart.height === undefined)).toBe(true);

    const stocksIndices = rechartsState.pies
      .flatMap((pie) => pie.data || [])
      .filter((slice) => slice.name === "Stocks")
      .map((slice) => slice.colorIndex);
    expect(stocksIndices.length).toBeGreaterThan(0);
    expect(stocksIndices.every((idx) => Number.isInteger(idx))).toBe(true);
    expect(new Set(stocksIndices).size).toBe(1);
  });

  it("masks visible amounts, tooltip payload, and aria labels in privacy mode", () => {
    renderPanel({ privacy: true, visible: true });

    expect(screen.getAllByText("•••").length).toBeGreaterThan(0);
    expect(screen.queryByText(/€100/)).toBeNull();
    expect(rechartsState.tooltips[0].content.props.privacy).toBe(true);
    expect(
      screen.getByRole("img", { name: /GLOBAL ASSET CLASS ALLOCATION gross assets/ })
    ).toBeInTheDocument();
  });

  it("shows liabilities as gross-assets context", () => {
    renderPanel({ visible: true });

    expect(screen.getByTestId("asset-allocation-notes-global")).toHaveTextContent(
      "gross-positive assets"
    );
  });

  it("formats GBP allocation values with a pound symbol", () => {
    renderPanel({
      visible: true,
      currencies: ["GBP"],
      baseCurrency: "GBP",
      snap: {
        id: "snap-gbp",
        totals: { GBP: 100 },
        fxRates: {},
        groupTags: {},
        categoryAssetClasses: {},
        accounts: [
          {
            id: "acct-gbp",
            person: "Alex",
            category: "Broker",
            name: "UK Broker",
            baseCurrency: "GBP",
            assetClasses: [
              {
                id: "cls-stocks",
                name: "Stocks",
                holdings: [
                  {
                    id: "h-gbp",
                    ticker: "VUKG",
                    currency: "GBP",
                    currentValue: 100,
                    costBasis: 80,
                  },
                ],
              },
            ],
          },
        ],
      },
    });

    expect(screen.getByTestId("asset-allocation-section-global")).toHaveTextContent("\u00A3100");
    expect(screen.getByTestId("asset-allocation-section-global")).not.toHaveTextContent("$100");
  });

  it("repaints card shell styles from live theme tokens after a theme switch", () => {
    const { rerender } = renderPanel({ visible: true });
    const section = screen.getByTestId("asset-allocation-section-global");
    const title = screen.getByText("GLOBAL ASSET CLASS ALLOCATION");
    const rgb = (hex) => {
      const [r, g, b] = hexToRgb(hex);
      return `rgb(${r}, ${g}, ${b})`;
    };

    expect(section.getAttribute("style")).toContain(rgb(C.panel));
    expect(title.getAttribute("style")).toContain(rgb(C.textDim));

    applyTheme("dawn");
    rerender(
      <AssetClassAllocationPanel
        snap={snapshot()}
        currencies={["EUR"]}
        categoryAssetClasses={{}}
        baseCurrency="EUR"
        groupTagWeights={{}}
        privacy={false}
        visible
      />
    );

    expect(section.getAttribute("style")).toContain(rgb(C.panel));
    expect(title.getAttribute("style")).toContain(rgb(C.textDim));
  });

  it("surfaces an Unassigned residual note even when all owner charts are zero-valued", () => {
    const snap = {
      id: "snap-zero-owner",
      totals: { EUR: 100 },
      fxRates: {},
      groupTags: { Joint: ["Alex", "Partner"] },
      groupTagWeights: { Joint: { Alex: 0, Partner: 0 } },
      categoryAssetClasses: {},
      accounts: [
        {
          id: "acct-joint",
          person: "Joint",
          category: "Broker",
          name: "Joint",
          baseCurrency: "EUR",
          EUR: 100,
          assetClass: "Stocks",
          assetClasses: [],
        },
      ],
    };

    renderPanel({ visible: true, snap });

    expect(screen.queryByTestId("asset-allocation-section-owner-alex")).toBeNull();
    expect(screen.getByTestId("asset-allocation-notes-global")).toHaveTextContent(
      "Unassigned ownership"
    );
  });
});
