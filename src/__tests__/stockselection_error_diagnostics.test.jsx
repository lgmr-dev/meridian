import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import QualityTable, { STOCK_COLUMNS } from "../features/stockselection/QualityTable";
import ValuationTable, { ERROR_VAL_COLUMNS } from "../features/stockselection/ValuationTable";

const ERROR = "Valuation data is unavailable. Diagnostic ID: abc123def456.";

describe("Stock Selection row diagnostics", () => {
  it("exposes the F-score breakdown from keyboard focus and dismisses it with Escape", () => {
    render(
      <QualityTable
        columns={STOCK_COLUMNS.filter((column) => ["ticker", "f_score"].includes(column.key))}
        results={[
          {
            ticker: "AAPL",
            type: "stock",
            f_score: 1,
            f_score_max: 18,
            f_breakdown: { positive_roa: 1 },
            warnings: [],
          },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    const trigger = screen.getByRole("button", { name: "1/18" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    act(() => trigger.focus());
    const tooltip = screen.getByRole("tooltip");
    expect(trigger).toHaveAttribute("aria-describedby", tooltip.id);
    expect(trigger).not.toContainElement(tooltip);

    fireEvent.mouseLeave(trigger);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("keeps a quality row error accessible under a semantic F-score filter", () => {
    render(
      <QualityTable
        columns={STOCK_COLUMNS}
        results={[
          {
            ticker: "AAPL",
            type: "stock",
            warnings: [],
            error: ERROR,
          },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
        fScoreFilter="high"
        search=""
        starredOnly={false}
      />
    );

    expect(screen.getByRole("button", { name: `Information: ${ERROR}` })).toBeInTheDocument();
    expect(screen.getByText(/Unavailable/)).toBeInTheDocument();
  });

  it("keeps a successful-row warning on the same line as its ticker", () => {
    render(
      <QualityTable
        columns={STOCK_COLUMNS.filter(({ key }) => key === "ticker")}
        results={[
          {
            ticker: "ARM",
            type: "stock",
            warnings: ["F-SMA: only 5 of 10 requested periods available"],
          },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    const tickerLine = screen.getByText("ARM").closest(".stock-selection-ticker-line");
    expect(tickerLine).toHaveClass("stock-selection-ticker-line");
    expect(within(tickerLine).getByRole("button", { name: "Information" })).toBeInTheDocument();
  });

  it("renders unknown-type valuation failures despite a retained signal filter", () => {
    render(
      <ValuationTable
        columns={ERROR_VAL_COLUMNS}
        results={[
          {
            ticker: "BROKEN",
            name: "",
            type: "unknown",
            signal: "unknown",
            warnings: [],
            error: ERROR,
          },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
        onRunSingle={vi.fn()}
        signalFilter="undervalued"
        search=""
        starredOnly={false}
      />
    );

    expect(screen.getAllByText("BROKEN")).toHaveLength(2);
    expect(screen.getByRole("button", { name: `Information: ${ERROR}` })).toBeInTheDocument();
    expect(screen.getAllByText(/Unavailable/).length).toBeGreaterThan(0);
  });

  it("renders an explicit status for an empty active category", () => {
    const { rerender } = render(
      <QualityTable columns={STOCK_COLUMNS} results={[]} starred={[]} onToggleStar={vi.fn()} />
    );

    expect(screen.getByRole("status")).toHaveTextContent(/No results/i);

    rerender(
      <ValuationTable
        columns={ERROR_VAL_COLUMNS}
        results={[]}
        starred={[]}
        onToggleStar={vi.fn()}
        onRunSingle={vi.fn()}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(/No results/i);
  });

  it("makes sortable column headers expose native controls", () => {
    render(
      <QualityTable
        columns={STOCK_COLUMNS.filter(({ key }) => key === "ticker")}
        results={[{ ticker: "AAPL", type: "stock", warnings: [] }]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    const header = screen.getByRole("columnheader", { name: /Ticker/ });
    expect(header).toHaveAttribute("scope", "col");
    fireEvent.click(screen.getByRole("button", { name: "Ticker" }));
    expect(header).toHaveAttribute("aria-sort", "descending");
  });
});
