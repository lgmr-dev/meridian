import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import QualityTable from "../features/stockselection/QualityTable";
import ValuationTable, { STOCK_VAL_COLUMNS } from "../features/stockselection/ValuationTable";

const column = (key) => ({ key, label: key, sortable: false, align: "right" });

describe("Stock Selection native-currency display", () => {
  it("renders a single visible cohort denomination without repeating it in every amount", () => {
    const { rerender } = render(
      <QualityTable
        columns={[column("ticker"), column("price")]}
        results={[{ ticker: "CHEAP", currency: "USD", price: 0.004 }]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.getByText("Currency: USD")).toBeInTheDocument();
    expect(screen.getByText("0.004")).toBeInTheDocument();

    rerender(
      <ValuationTable
        columns={[column("ticker"), column("price")]}
        results={[{ ticker: "CHEAP", currency: "USD", price: 0.006 }]}
        starred={[]}
        onToggleStar={vi.fn()}
        onRunSingle={vi.fn()}
      />
    );
    expect(screen.getByText("Currency: USD")).toBeInTheDocument();
    expect(screen.getByText("0.006")).toBeInTheDocument();
  });

  it.each([
    ["Quality", QualityTable, 1e-21, "1e-21"],
    ["Quality minimum", QualityTable, Number.MIN_VALUE, "5e-324"],
    ["Valuation", ValuationTable, 1e-21, "1e-21"],
    ["Valuation minimum", ValuationTable, Number.MIN_VALUE, "5e-324"],
  ])("keeps a tiny positive %s price visibly non-zero", (_label, Table, price, expected) => {
    render(
      <Table
        columns={[column("ticker"), column("price")]}
        results={[{ ticker: "TINY", currency: "USD", price }]}
        starred={[]}
        onToggleStar={vi.fn()}
        onRunSingle={vi.fn()}
      />
    );

    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("renders decision-driving ratios at their published precision", () => {
    const { rerender } = render(
      <ValuationTable
        columns={[column("ticker"), column("price_to_fair_value")]}
        results={[{ ticker: "LOW", price_to_fair_value: 0.849 }]}
        starred={[]}
        onToggleStar={vi.fn()}
        onRunSingle={vi.fn()}
      />
    );

    expect(screen.getByText("0.849")).toBeInTheDocument();
    rerender(
      <QualityTable
        columns={[column("ticker"), column("p_pv_damo")]}
        results={[{ ticker: "FII", p_pv_damo: 0.9001 }]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );
    expect(screen.getByText("0.9001")).toBeInTheDocument();

    rerender(
      <ValuationTable
        columns={[column("ticker"), column("price_to_fair_value")]}
        results={[{ ticker: "WHOLE", price_to_fair_value: 1 }]}
        starred={[]}
        onToggleStar={vi.fn()}
        onRunSingle={vi.fn()}
      />
    );
    expect(screen.getByText("1.000")).toBeInTheDocument();
  });

  it("labels a single-currency quality cohort once and keeps every monetary amount in that context", () => {
    render(
      <QualityTable
        columns={[
          column("ticker"),
          column("price"),
          column("valor_patrimonial"),
          column("earnings_plus_da_per_share"),
        ]}
        results={[
          {
            ticker: "HGLG11.SA",
            currency: "BRL",
            price: 123.45,
            valor_patrimonial: 101.25,
            earnings_plus_da_per_share: 8.75,
          },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.getByText("Currency: BRL")).toBeInTheDocument();
    expect(screen.getByText("123.45")).toBeInTheDocument();
    expect(screen.getByText("101.25")).toBeInTheDocument();
    expect(screen.getByText("8.75")).toBeInTheDocument();
  });

  it("labels a single-currency valuation cohort once, including its sensitivity bounds", () => {
    render(
      <ValuationTable
        columns={[
          column("ticker"),
          column("price"),
          column("fair_value"),
          column("fv_range"),
          column("book_value_per_share"),
          column("earnings_plus_da_per_share"),
        ]}
        results={[
          {
            ticker: "TEST",
            currency: "USD",
            price: 123.45,
            fair_value: 150.25,
            fair_value_bear: 140.0,
            fair_value_bull: 165.0,
            book_value_per_share: 75.5,
            earnings_plus_da_per_share: 9.25,
          },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
        onRunSingle={vi.fn()}
      />
    );

    expect(screen.getByText("Currency: USD")).toBeInTheDocument();
    expect(screen.getByText("123.45")).toBeInTheDocument();
    expect(screen.getByText("150.25")).toBeInTheDocument();
    expect(screen.getByText("140.00")).toBeInTheDocument();
    expect(screen.getByText("165.00")).toBeInTheDocument();
    expect(screen.getByText("75.50")).toBeInTheDocument();
    expect(screen.getByText("9.25")).toBeInTheDocument();
  });

  it("keeps per-cell denominations when a cohort mixes currencies", () => {
    render(
      <QualityTable
        columns={[column("ticker"), column("price")]}
        results={[
          { ticker: "US", currency: "USD", price: 10 },
          { ticker: "BR", currency: "BRL", price: 20 },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.queryByText(/^Currency:/)).not.toBeInTheDocument();
    expect(screen.getByText("USD 10.00")).toBeInTheDocument();
    expect(screen.getByText("BRL 20.00")).toBeInTheDocument();
  });

  it("keeps the requested row identity columns sticky in each result table", () => {
    const { rerender } = render(
      <QualityTable
        columns={[column("star"), column("ticker"), column("price")]}
        results={[{ ticker: "AAPL", currency: "USD", price: 100 }]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.getByRole("columnheader", { name: /ticker/i })).toHaveClass(
      "stock-selection-sticky-ticker"
    );

    rerender(
      <ValuationTable
        columns={[column("ticker"), column("name"), column("star"), column("price")]}
        results={[{ ticker: "AAPL", name: "Apple Inc", currency: "USD", price: 100 }]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    const headers = screen.getAllByRole("columnheader");
    expect(headers.map((header) => header.dataset.column)).toEqual([
      "ticker",
      "name",
      "star",
      "price",
    ]);
    expect(headers[0]).toHaveClass("stock-selection-sticky-ticker");
    expect(headers[1]).not.toHaveClass("stock-selection-sticky-column");
    expect(headers[2]).not.toHaveClass("stock-selection-sticky-column");
  });

  it("defines Valuation identity columns as ticker, company, then favorite with no row rerun", () => {
    expect(STOCK_VAL_COLUMNS.slice(0, 3).map(({ key }) => key)).toEqual(["ticker", "name", "star"]);
    expect(STOCK_VAL_COLUMNS.some(({ key }) => key === "refresh")).toBe(false);
  });
});
