import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import QualityContent from "../features/stockselection/QualityContent";
import QualityTable, {
  FII_COLUMNS,
  FINANCIAL_COLUMNS,
  STOCK_COLUMNS,
} from "../features/stockselection/QualityTable";

describe("Stock Selection Quality ETF diagnostics", () => {
  beforeEach(() => localStorage.clear());

  it("explains every ranking pillar on hover and to assistive technology", () => {
    render(
      <QualityContent
        result={{
          status: "complete",
          meta: { total: 1, cache_hits: 0, computed: 1 },
          results: [
            {
              ticker: "AAPL",
              name: "Apple",
              type: "stock",
              currency: "USD",
              price: 200,
              f_score: 15,
              f_score_max: 18,
              f_score_sma: 14,
              eps_momentum: 0.4,
              price_momentum: 0.3,
              warnings: [],
            },
          ],
        }}
        valuationResult={null}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    const expectations = [
      [/^(?:✓ )?Quality$/, "F-SMA"],
      [/^(?:✓ )?Value$/, "P/FV"],
      [/^(?:✓ )?Momentum$/, "100 × slope × R²"],
      [/^(?:✓ )?Growth$/, "exactly Analysis Periods aligned annual observations"],
    ];
    for (const [name, detail] of expectations) {
      const pill = screen.getByRole("button", { name });
      expect(pill).toHaveAttribute("title", expect.stringContaining(detail));
      const description = document.getElementById(pill.getAttribute("aria-describedby"));
      expect(description).toHaveTextContent(detail);
    }
  });

  it("keeps successful unranked ETFs visible with native price and screening status", () => {
    render(
      <QualityContent
        result={{
          status: "complete",
          meta: { total: 2, cache_hits: 0, computed: 2 },
          results: [
            {
              ticker: "AAPL",
              name: "Apple",
              type: "stock",
              currency: "USD",
              price: 200,
              f_score: 12,
              f_score_max: 18,
              warnings: [],
            },
            {
              ticker: "BOVA11.SA",
              name: "iShares Ibovespa",
              type: "etf",
              currency: "BRL",
              price: 100,
              f_score: null,
              f_score_max: null,
              warnings: ["ETFs skipped — no fundamental screening"],
            },
          ],
        }}
        valuationResult={null}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    const etfs = screen.getByRole("button", { name: "ETFs (1)" });
    expect(etfs).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(etfs);
    expect(etfs).toHaveAttribute("aria-pressed", "true");

    expect(screen.getByText("BOVA11.SA")).toBeInTheDocument();
    expect(screen.getByText("iShares Ibovespa")).toBeInTheDocument();
    expect(screen.getByText("Currency: BRL")).toBeInTheDocument();
    expect(screen.getByText("100.00")).toBeInTheDocument();
    expect(screen.getByText("ETFs skipped — no fundamental screening")).toBeInTheDocument();
    expect(screen.queryByText("RANK BY:")).not.toBeInTheDocument();
  });

  it("does not expose or apply stock F-Score controls to REIT and FII rows", () => {
    render(
      <QualityContent
        result={{
          status: "complete",
          meta: { total: 3, cache_hits: 0, computed: 3 },
          results: [
            {
              ticker: "AAPL",
              name: "Apple",
              type: "stock",
              currency: "USD",
              price: 200,
              f_score: 15,
              f_score_max: 18,
              f_score_sma: 14,
              eps_momentum: 0.4,
              price_momentum: 0.3,
              warnings: [],
            },
            {
              ticker: "O",
              name: "Realty Income",
              type: "reit",
              currency: "USD",
              price: 60,
              f_score: null,
              f_score_max: null,
              f_score_sma: null,
              earnings_plus_da_per_share: 4,
              earnings_plus_da_momentum: 0.2,
              price_momentum: 0.1,
              warnings: [],
            },
            {
              ticker: "HGLG11.SA",
              name: "CSHG Logistica",
              type: "fii",
              currency: "BRL",
              price: 160,
              f_score: null,
              f_score_max: null,
              valor_patrimonial: 150,
              p_pv_damo: 1.1,
              warnings: [],
            },
          ],
        }}
        valuationResult={null}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "high" } });
    fireEvent.click(screen.getByRole("button", { name: "REITs (1)" }));

    expect(screen.getByText("O")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "F-Score" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "F-SMA" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "#Qual" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Quality/ })).not.toBeInTheDocument();

    const fiis = screen.getByRole("button", { name: "FIIs (1)" });
    fireEvent.click(fiis);
    expect(fiis).toHaveAttribute("aria-pressed", "true");

    expect(screen.getByText("HGLG11.SA")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "F-Score" })).not.toBeInTheDocument();
  });

  it("does not rank stale Quality rows with otherwise current Valuation evidence", () => {
    localStorage.setItem(
      "meridian:rankPillars",
      JSON.stringify({ quality: true, growth: false, momentum: false, value: true })
    );
    render(
      <QualityContent
        result={{
          status: "complete",
          meta: { total: 1, cache_hits: 0, computed: 1 },
          results: [
            {
              ticker: "AAPL",
              name: "Apple",
              type: "stock",
              currency: "USD",
              price: 200,
              f_score: 15,
              f_score_max: 18,
              warnings: [],
              data_provenance: { provider: "yfinance" },
            },
          ],
        }}
        valuationResult={{
          results: [
            {
              ticker: "AAPL",
              price_to_fair_value: 0.8,
              data_provenance: { provider: "sharadar" },
            },
          ],
        }}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
        stale
      />
    );

    expect(screen.getByRole("button", { name: /Value/ }).getAttribute("title")).toMatch(
      /Valuation/
    );
    expect(screen.getByRole("button", { name: /Value/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /Value/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("columnheader", { name: /#Val/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Value/ }));
    expect(screen.getByRole("button", { name: /Value/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("allows Value to be enabled without P/FV and fails the composite rank closed", () => {
    localStorage.setItem(
      "meridian:rankPillars",
      JSON.stringify({ quality: true, growth: true, momentum: true, value: false })
    );
    render(
      <QualityContent
        result={{
          status: "complete",
          meta: { total: 2, cache_hits: 0, computed: 2 },
          results: [
            {
              ticker: "BEST",
              name: "Best",
              type: "stock",
              currency: "USD",
              price: 100,
              f_score: 16,
              f_score_max: 18,
              f_score_sma: 15,
              eps_momentum: 2,
              price_momentum: 3,
              warnings: [],
            },
            {
              ticker: "SECOND",
              name: "Second",
              type: "stock",
              currency: "USD",
              price: 90,
              f_score: 14,
              f_score_max: 18,
              f_score_sma: 13,
              eps_momentum: 1,
              price_momentum: 2,
              warnings: [],
            },
          ],
        }}
        valuationResult={null}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    const value = screen.getByRole("button", { name: /Value/ });
    const rankIndex = screen
      .getAllByRole("columnheader")
      .findIndex((header) => header.textContent.includes("Rank"));
    expect(value).toBeEnabled();
    expect(value).toHaveAttribute("aria-pressed", "false");
    expect(within(screen.getAllByRole("row")[1]).getAllByRole("cell")[rankIndex]).toHaveTextContent(
      "1"
    );

    fireEvent.click(value);

    expect(value).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/affected composite ranks are unavailable/)).toBeInTheDocument();
    expect(within(screen.getAllByRole("row")[1]).getAllByRole("cell")[rankIndex]).toHaveTextContent(
      "—"
    );
  });

  it("omits stock multiple columns that are unavailable for the complete cohort", () => {
    render(
      <QualityContent
        result={{
          status: "complete",
          meta: { total: 1, cache_hits: 0, computed: 1 },
          results: [
            {
              ticker: "AAPL",
              name: "Apple",
              type: "stock",
              currency: "USD",
              price: 200,
              f_score: 16,
              f_score_max: 18,
              f_score_sma: 15,
              eps_momentum: 2,
              price_momentum: 3,
              pe_ratio: null,
              peg_ratio: null,
              warnings: [],
            },
          ],
        }}
        valuationResult={null}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.queryByRole("columnheader", { name: "PE" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "PEG" })).not.toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Rank/ })).toBeInTheDocument();
  });

  it.each(["PE", "PEG"])("retains the %s column when at least one row supplies it", (label) => {
    render(
      <QualityContent
        result={{
          status: "complete",
          meta: { total: 1, cache_hits: 0, computed: 1 },
          results: [
            {
              ticker: "AAPL",
              name: "Apple",
              type: "stock",
              currency: "USD",
              price: 200,
              f_score: 16,
              f_score_max: 18,
              f_score_sma: 15,
              eps_momentum: 2,
              price_momentum: 3,
              pe_ratio: 20,
              peg_ratio: 1.5,
              warnings: [],
            },
          ],
        }}
        valuationResult={null}
        loading={false}
        run={vi.fn()}
        error={null}
        status=""
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    expect(screen.getByRole("columnheader", { name: label })).toBeInTheDocument();
  });

  it.each(["#P/VP", "#P/PV"])("sorts the %s component rank best-first on first use", (label) => {
    render(
      <QualityTable
        columns={FII_COLUMNS.filter(({ key }) =>
          ["ticker", "p_vp_score", "p_pv_score"].includes(key)
        )}
        results={[
          { ticker: "WORSE", p_vp_score: 2, p_pv_score: 2 },
          { ticker: "BEST", p_vp_score: 1, p_pv_score: 1 },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
        defaultSort={null}
      />
    );

    const header = screen.getByRole("columnheader", { name: label });
    fireEvent.click(screen.getByRole("button", { name: label }));

    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("BEST");
  });

  it("resets a hidden stock-only sort when the active asset columns change", async () => {
    const results = [
      { ticker: "RANK1", rank: 1, pe_ratio: 10 },
      { ticker: "RANK2", rank: 2, pe_ratio: 30 },
    ];
    const { rerender } = render(
      <QualityTable columns={STOCK_COLUMNS} results={results} starred={[]} onToggleStar={vi.fn()} />
    );

    fireEvent.click(screen.getByRole("button", { name: "PE" }));
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("RANK2");

    rerender(
      <QualityTable
        columns={FINANCIAL_COLUMNS}
        results={results}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Rank" }).closest("th")).toHaveAttribute(
        "aria-sort",
        "ascending"
      )
    );
    expect(screen.queryByRole("button", { name: "PE" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("row")[1]).toHaveTextContent("RANK1");
  });
});
