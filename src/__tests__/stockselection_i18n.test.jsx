import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyLang } from "../i18n";
import QualitySidebar from "../features/stockselection/QualitySidebar";
import QualityTable, { STOCK_COLUMNS } from "../features/stockselection/QualityTable";
import ValuationSidebar from "../features/stockselection/ValuationSidebar";
import ValuationContent from "../features/stockselection/ValuationContent";
import ValuationTable, { STOCK_VAL_COLUMNS } from "../features/stockselection/ValuationTable";
import { localizeValidationReason } from "../features/stockselection/StockSelectionTab";

const cfg = {
  watchlist: [],
  starred: [],
  valuationSettings: {
    perpetualGrowth: 2,
    projectionYears: 5,
    brGrowthRate: 5,
    undervaluedBelow: 0.85,
    overvaluedAbove: 1.15,
  },
};

function Harness() {
  return (
    <>
      <QualitySidebar
        cfg={cfg}
        addTicker={vi.fn()}
        removeTicker={vi.fn()}
        selectedSources={[]}
        toggleSource={vi.fn()}
        loading={false}
        dataSource="yfinance"
        smaPeriods={3}
        setSmaPeriods={vi.fn()}
        defaultSmaPeriods={3}
      />
      <ValuationSidebar
        cfg={cfg}
        upd={vi.fn()}
        setValuationThresholds={vi.fn()}
        addTicker={vi.fn()}
        removeTicker={vi.fn()}
        toggleStar={vi.fn()}
        setModel={vi.fn()}
        dataSource="yfinance"
      />
      <QualityTable
        columns={STOCK_COLUMNS}
        results={[{ ticker: "AAPL", sector: "Technology", price: 100, currency: "USD" }]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
      <ValuationTable
        columns={STOCK_VAL_COLUMNS}
        results={[
          {
            ticker: "AAPL",
            name: "Apple",
            price: 100,
            currency: "USD",
            pe_history: {
              current: 20,
              current_percentile: 0.75,
              p25: 12,
              median: 15,
              p75: 20,
              values: [10, 12, 15, 18, 20],
            },
          },
        ]}
        starred={[]}
        onToggleStar={vi.fn()}
      />
    </>
  );
}

describe("Stock Selection live localization", () => {
  beforeEach(() => {
    localStorage.clear();
    applyLang("en");
  });

  afterEach(() => applyLang("en"));

  it("updates sidebar and table chrome after a live language switch without remounting modules", () => {
    const { rerender } = render(<Harness />);

    expect(screen.getAllByText("Add Ticker")).toHaveLength(2);
    expect(screen.getByText("INDICES")).toBeInTheDocument();
    expect(screen.getByText("CURATED BRAZILIAN FII SUBSETS")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Sector" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader", { name: "Price" }).length).toBeGreaterThan(0);
    const englishPeDetails = screen.getByRole("button", {
      name: "Information: Historical P/E details for AAPL",
    });
    fireEvent.click(englishPeDetails);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Historical fiscal P/E band");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    applyLang("pt-BR");
    rerender(<Harness />);

    expect(screen.getAllByText("Adicionar ticker")).toHaveLength(2);
    expect(screen.getByText("ÍNDICES")).toBeInTheDocument();
    expect(screen.getByText("SUBCONJUNTOS CURADOS DE FIIs BRASILEIROS")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Setor" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader", { name: "Preço" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Informações" }).length).toBeGreaterThan(0);
    const portuguesePeDetails = screen.getByRole("button", {
      name: "Informações: Detalhes do histórico de P/L para AAPL",
    });
    expect(portuguesePeDetails).toHaveClass("stock-selection-icon-action");
    fireEvent.click(portuguesePeDetails);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Faixa histórica de P/L fiscal");
    expect(screen.getByRole("tooltip")).toHaveTextContent("Amostra: 5 anos fiscais");
    fireEvent.keyDown(document, { key: "Escape" });

    const peHeader = screen.getAllByRole("button", { name: "P/L" })[0].closest("th");
    fireEvent.click(within(peHeader).getByRole("button", { name: "Informações" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Menor pode sinalizar subvalorização");
  });

  it("localizes filter-empty table states at render time", () => {
    const tableProps = {
      results: [{ ticker: "AAPL", name: "Apple", price: 100, currency: "USD" }],
      starred: [],
      onToggleStar: vi.fn(),
      search: "MSFT",
    };
    const { rerender } = render(
      <>
        <QualityTable columns={STOCK_COLUMNS} {...tableProps} />
        <ValuationTable columns={STOCK_VAL_COLUMNS} {...tableProps} />
      </>
    );

    expect(screen.getAllByText("No results match the current filters.")).toHaveLength(2);

    applyLang("pt-BR");
    rerender(
      <>
        <QualityTable columns={STOCK_COLUMNS} {...tableProps} />
        <ValuationTable columns={STOCK_VAL_COLUMNS} {...tableProps} />
      </>
    );

    expect(screen.getAllByText("Nenhum resultado corresponde aos filtros atuais.")).toHaveLength(2);
  });

  it("uses locale-aware singular and plural valuation error counts", () => {
    applyLang("pt-BR");
    const row = (ticker) => ({ ticker, type: "stock", error: "Synthetic error" });
    const props = {
      loading: false,
      run: vi.fn(),
      error: null,
      starred: [],
      onToggleStar: vi.fn(),
    };
    const { rerender } = render(<ValuationContent result={{ results: [row("ONE")] }} {...props} />);

    expect(screen.getByText("1 ticker teve erro")).toBeInTheDocument();

    rerender(<ValuationContent result={{ results: [row("ONE"), row("TWO")] }} {...props} />);

    expect(screen.getByText("2 tickers tiveram erros")).toBeInTheDocument();
  });

  it("localizes exact malformed Valuation request fields and constraints", () => {
    const reason = 'Valuation request field "projection_years" must be an integer from 1 to 50.';

    expect(localizeValidationReason(reason)).toBe(
      "Valuation request field “Projection years” (projection_years) is invalid; expected an integer from 1 to 50."
    );

    applyLang("pt-BR");

    expect(localizeValidationReason(reason)).toBe(
      "O campo “Anos de projeção” (projection_years) da solicitação de Avaliação é inválido; esperado um inteiro de 1 a 50."
    );
  });

  it("localizes exact saved-result fields instead of collapsing them into provenance errors", () => {
    const qualityReason =
      'Saved quality field "_request_payload.tickers" must match the result row order and provider identity.';
    const valuationReason =
      'Saved valuation field "source_fetched_at" must equal the oldest result-defining source timestamp.';

    expect(localizeValidationReason(qualityReason)).toContain("_request_payload.tickers");
    expect(localizeValidationReason(qualityReason)).toContain("result row order");
    expect(localizeValidationReason(valuationReason)).toContain("source_fetched_at");
    expect(localizeValidationReason(valuationReason)).toContain("oldest result-defining source");

    applyLang("pt-BR");

    expect(localizeValidationReason(qualityReason)).toContain("_request_payload.tickers");
    expect(localizeValidationReason(qualityReason)).toContain("ordem das linhas");
    expect(localizeValidationReason(valuationReason)).toContain("source_fetched_at");
    expect(localizeValidationReason(valuationReason)).toContain("timestamp mais antigo");
  });

  it("localizes every deep saved-result invariant in both supported languages", () => {
    const reasons = [
      'Saved quality field "meta" must be an object.',
      'Saved quality field "meta.total" must be a non-negative integer.',
      'Saved quality field "meta.cache_hits" must be a non-negative integer.',
      'Saved quality field "meta.computed" must be a non-negative integer.',
      'Saved quality counters must satisfy "meta.cache_hits + meta.computed = meta.total".',
      'Saved quality field "meta.total" must equal the number of result rows.',
      'Saved quality field "_request_key" must match "_request_payload".',
      'Saved quality field "_selection_payload" must be an object.',
      'Saved quality field "_selection_key" must match "_selection_payload".',
      'Saved quality fields "_selection_payload" and "_request_payload" must agree on tickers, provider, and analysis periods.',
      'Saved quality field "_request_payload.tickers" must match the result row order and provider identity.',
      'Saved quality field "request_id" must match "request_provenance.request_id".',
      'Saved quality field "request_provenance" must contain the complete screening request identity.',
      'Saved quality field "universe_provenance" must match the selected universe evidence.',
      'Saved quality field "fii_market_data" must match the requested FII cohort and inputs.',
      'Every saved quality field "results[].cached_at" must be a valid non-future timestamp.',
      'Saved valuation field "market_data" must satisfy its status-specific provenance contract.',
      'Saved valuation field "market_data.provenance.*.retrieved_at" must be at or after "source_fetched_at".',
      'Saved valuation field "source_fetched_at" must be a valid non-future timestamp.',
      'Saved valuation field "source_fetched_at" must equal the oldest result-defining source timestamp.',
      'Saved valuation field "_request_key" must match "_request_payload".',
      'Saved valuation field "_request_payload.tickers" must match the result row order and provider identity.',
      'Saved valuation field "request_id" must match "request_provenance.request_id".',
      'Saved valuation field "request_provenance" must contain the complete valuation request identity.',
    ];

    for (const reason of reasons) {
      expect(localizeValidationReason(reason)).not.toBe(reason);
    }

    applyLang("pt-BR");
    for (const reason of reasons) {
      expect(localizeValidationReason(reason)).not.toBe(reason);
    }
  });
});
