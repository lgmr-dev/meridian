import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import useTickerValidation from "../features/stockselection/useTickerValidation";
import QualitySidebar from "../features/stockselection/QualitySidebar";
import ValuationSidebar from "../features/stockselection/ValuationSidebar";
import { T } from "../i18n";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function Harness({ source = "yfinance" }) {
  const { validateTicker, validating, validationResult, isValidated } = useTickerValidation(source);
  return (
    <>
      <input aria-label="ticker" onChange={(event) => validateTicker(event.target.value)} />
      <output data-testid="state">
        {JSON.stringify({
          validating,
          validationResult,
          aapl: isValidated("AAPL"),
          msft: isValidated("MSFT"),
        })}
      </output>
    </>
  );
}

describe("Stock Selection ticker validation ownership", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("cannot apply a valid response to a newer ticker draft", async () => {
    const first = deferred();
    const second = deferred();
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);

    fireEvent.change(screen.getByLabelText("ticker"), { target: { value: "AAPL" } });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    const firstSignal = fetchMock.mock.calls[0][1].signal;

    fireEvent.change(screen.getByLabelText("ticker"), { target: { value: "MSFT" } });
    expect(firstSignal.aborted).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(500));

    await act(async () => {
      first.resolve({ ok: true, json: async () => ({ valid: true, name: "Apple" }) });
      await Promise.resolve();
    });
    expect(screen.getByTestId("state").textContent).toContain('"aapl":false');
    expect(screen.getByTestId("state").textContent).toContain('"msft":false');

    await act(async () => {
      second.resolve({ ok: true, json: async () => ({ valid: true, name: "Microsoft" }) });
      await Promise.resolve();
    });
    expect(screen.getByTestId("state").textContent).toContain('"msft":true');
  });

  it("invalidates an in-flight validation when the provider changes", async () => {
    const pending = deferred();
    const fetchMock = vi.fn().mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<Harness source="yfinance" />);

    fireEvent.change(screen.getByLabelText("ticker"), { target: { value: "AAPL" } });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    const signal = fetchMock.mock.calls[0][1].signal;

    view.rerender(<Harness source="sharadar" />);
    expect(signal.aborted).toBe(true);
    await act(async () => {
      pending.resolve({ ok: true, json: async () => ({ valid: true, name: "Apple" }) });
      await Promise.resolve();
    });
    expect(screen.getByTestId("state").textContent).toContain('"aapl":false');
  });

  it("rejects an unsupported Sharadar Brazilian alias without provider access", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness source="sharadar" />);

    fireEvent.change(screen.getByLabelText("ticker"), { target: { value: "AAPL.SA" } });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("state").textContent).toContain('"valid":false');
  });
});

const sidebarCfg = {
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

const sidebars = {
  quality: {
    text: () => T.stockSelection.qualitySidebar,
    render: () =>
      render(
        <QualitySidebar
          cfg={sidebarCfg}
          addTicker={vi.fn()}
          removeTicker={vi.fn()}
          selectedSources={[]}
          toggleSource={vi.fn()}
          loading={false}
          dataSource="sharadar"
          smaPeriods={10}
          setSmaPeriods={vi.fn()}
          defaultSmaPeriods={10}
        />
      ),
  },
  valuation: {
    text: () => T.stockSelection.valuationSidebar,
    render: () =>
      render(
        <ValuationSidebar
          cfg={sidebarCfg}
          upd={vi.fn()}
          setValuationThresholds={vi.fn()}
          addTicker={vi.fn()}
          removeTicker={vi.fn()}
          toggleStar={vi.fn()}
          setModel={vi.fn()}
          dataSource="sharadar"
        />
      ),
  },
};

describe.each(Object.keys(sidebars))("%s sidebar ticker validation text", (name) => {
  const sidebar = sidebars[name];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function validate(response) {
    vi.stubGlobal("fetch", vi.fn(response));
    sidebar.render();
    fireEvent.change(screen.getByLabelText(sidebar.text().tickerSymbol), {
      target: { value: "AAPL" },
    });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    return screen.getByRole("status");
  }

  it.each([502, 422])("reports HTTP %i as a validation failure", async (status) => {
    const output = await validate(async () => ({
      ok: false,
      status,
      json: async () => ({ detail: "provider_unavailable" }),
    }));
    expect(output).toHaveTextContent(sidebar.text().validationUnavailable);
    expect(output).not.toHaveTextContent(sidebar.text().invalidTicker);
  });

  it("reports a network failure as a validation failure", async () => {
    const output = await validate(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(output).toHaveTextContent(sidebar.text().validationUnavailable);
  });

  it("reports a definitive not-found answer as an invalid ticker", async () => {
    const output = await validate(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ valid: false, name: null }),
    }));
    expect(output).toHaveTextContent(sidebar.text().invalidTicker);
    expect(output).not.toHaveTextContent(sidebar.text().validationUnavailable);
  });

  it("keeps the invalid ticker text for an unsupported ticker without provider access", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    sidebar.render();
    fireEvent.change(screen.getByLabelText(sidebar.text().tickerSymbol), {
      target: { value: "AAPL.SA" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent(sidebar.text().invalidTicker);
  });
});
