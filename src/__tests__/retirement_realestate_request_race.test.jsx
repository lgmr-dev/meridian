import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import RetirementTab from "../features/retirement/RetirementTab";
import { T } from "../i18n";
import { realEstateMainResult, realEstateSweepResult } from "./retirementRealEstateFixtures";

vi.mock("../features/retirement/useConfig", () => ({
  useConfig: () => ({
    cfg: {
      savings: { monthlyContribution: 1000 },
      retirement: { monthlyWithdrawal: 3000 },
      fire: { fiMultiple: 30 },
    },
    upd: vi.fn(),
    replace: vi.fn(),
    startSum: 100,
    endSum: 100,
    weightsValid: true,
    validation: { valid: true, errors: [] },
  }),
}));

const requestPayloadMock = vi.hoisted(() => ({
  current: {
    property_price: 100000,
    holding_years: 1,
    initial_wealth: 200000,
    monthly_savings: 1000,
    monthly_rent: 1000,
    rent_growth_annual_pct: 0.02,
    investment_return_annual: 0.05,
    inflation_rate: 0.02,
    appreciation_mode: "inflation",
    fixed_appreciation_rate: 0,
    country: "de",
    usage: "primary",
    vacancy_rate: 0.05,
    property_mgmt_pct: 0,
    mortgage: {
      type: "annuity",
      annual_rate: 0.03,
      term_years: 30,
      down_payment_pct: 0.2,
      initial_tilgung_pct: 0.02,
      sondertilgung_annual: 0,
    },
    closing_costs: { transfer_tax_pct: 0.03, notary_pct: 0.01, broker_pct: 0.06 },
    ongoing: {
      property_tax_annual_pct: 0.002,
      insurance_annual: 500,
      maintenance_pct: 0.01,
      hoa_monthly: 100,
    },
    rental_income_tax: { annual_rate: 0, deductible_expenses_pct: 0 },
    tax_on_sale: {
      tax_year: 2025,
      capital_gains_pct: 0,
      holding_period_exempt_years: 10,
      mortgage_interest_deductible: false,
      selling_cost_pct: 0.02,
      depreciation_claimed_annual: null,
      br_exemption: "none",
      br_reinvestment_pct: 0,
    },
  },
}));
const toApiPayloadMock = vi.hoisted(() =>
  vi.fn(() => JSON.parse(JSON.stringify(requestPayloadMock.current)))
);

const realEstateConfigMock = vi.hoisted(() => ({
  current: { countries: ["de"], baseCurrency: "EUR", usePortfolioCagr: false },
}));
const realEstatePersistedConfigErrorMock = vi.hoisted(() => ({ current: null }));
const persistedResultsMock = vi.hoisted(() => ({ initial: null }));
const useFxRatesMock = vi.hoisted(() =>
  vi.fn(() => ({
    convert: vi.fn((amount) => amount),
    convertSafe: vi.fn((amount) => amount),
    rates: {},
    loading: false,
    error: null,
  }))
);

vi.mock("../features/retirement/useRealEstateConfig", () => ({
  useRealEstateConfig: () => ({
    cfg: realEstateConfigMock.current,
    upd: vi.fn(),
    resetCountry: vi.fn(),
    toApiPayload: toApiPayloadMock,
    allFieldCurrencies: [],
    persistedConfigErrorPath: realEstatePersistedConfigErrorMock.current,
  }),
}));

vi.mock("../hooks/useFxRates", () => ({
  useFxRates: (...args) => useFxRatesMock(...args),
}));

vi.mock("../hooks/usePersistedState", async () => {
  const React = await import("react");
  function useMockPersistedState(key, defaults) {
    const modeState = React.useState("realestate");
    const initial =
      key === "meridian:retirement:result" && persistedResultsMock.initial
        ? persistedResultsMock.initial
        : defaults;
    const defaultState = React.useState(initial);
    return key === "meridian:retirementMode" ? modeState : defaultState;
  }
  return { default: useMockPersistedState };
});

vi.mock("../components/ui/ResizableSidebar", async () => {
  const React = await import("react");
  return {
    default: ({ children }) => React.createElement("div", { "data-testid": "sidebar" }, children),
  };
});

vi.mock("../features/retirement/RetirementSidebar", async () => {
  const React = await import("react");
  return { default: () => React.createElement("div", { "data-testid": "retirement-sidebar" }) };
});

vi.mock("../features/retirement/RetirementContent", async () => {
  const React = await import("react");
  return {
    default: ({
      run,
      resultsByCountry,
      sweepResults,
      realEstateResultConfig,
      realEstateRequestPlan,
      staleRealEstateResult,
      formIsValid,
      invalidReason,
      error,
    }) =>
      React.createElement("div", {}, [
        React.createElement(
          "button",
          { key: "run", type: "button", onClick: run, disabled: !formIsValid },
          "run-realestate"
        ),
        React.createElement(
          "output",
          { key: "sweep", "data-testid": "realestate-sweep" },
          JSON.stringify(sweepResults)
        ),
        React.createElement(
          "output",
          { key: "result", "data-testid": "realestate-result" },
          JSON.stringify(resultsByCountry)
        ),
        React.createElement(
          "output",
          { key: "stale", "data-testid": "realestate-stale" },
          String(Boolean(staleRealEstateResult))
        ),
        React.createElement(
          "output",
          { key: "config", "data-testid": "realestate-result-config" },
          JSON.stringify(realEstateResultConfig)
        ),
        React.createElement(
          "output",
          { key: "plan", "data-testid": "realestate-request-plan" },
          JSON.stringify(realEstateRequestPlan)
        ),
        invalidReason
          ? React.createElement(
              "output",
              { key: "invalid", "data-testid": "realestate-invalid" },
              invalidReason
            )
          : null,
        error
          ? React.createElement(
              "output",
              { key: "error", "data-testid": "realestate-error" },
              error
            )
          : null,
      ]),
  };
});

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function okJson(data) {
  return {
    ok: true,
    json: async () => data,
  };
}

function errorJson(status, detail) {
  return {
    ok: false,
    status,
    json: async () => ({ detail }),
  };
}

function validResponse(url, options, label, overrides = {}) {
  const request = JSON.parse(options.body);
  const result = url.endsWith("/sweep")
    ? realEstateSweepResult(request, request.request_id)
    : realEstateMainResult(request, request.request_id);
  return okJson({ ...result, label, ...overrides });
}

describe("RetirementTab real-estate request freshness", () => {
  beforeEach(() => {
    toApiPayloadMock.mockClear();
    useFxRatesMock.mockClear();
    persistedResultsMock.initial = null;
    realEstatePersistedConfigErrorMock.current = null;
    requestPayloadMock.current = {
      property_price: 100000,
      holding_years: 1,
      initial_wealth: 200000,
      monthly_savings: 1000,
      monthly_rent: 1000,
      rent_growth_annual_pct: 0.02,
      investment_return_annual: 0.05,
      inflation_rate: 0.02,
      appreciation_mode: "inflation",
      fixed_appreciation_rate: 0,
      country: "de",
      usage: "primary",
      vacancy_rate: 0.05,
      property_mgmt_pct: 0,
      mortgage: {
        type: "annuity",
        annual_rate: 0.03,
        term_years: 30,
        down_payment_pct: 0.2,
        initial_tilgung_pct: 0.02,
        sondertilgung_annual: 0,
      },
      closing_costs: { transfer_tax_pct: 0.03, notary_pct: 0.01, broker_pct: 0.06 },
      ongoing: {
        property_tax_annual_pct: 0.002,
        insurance_annual: 500,
        maintenance_pct: 0.01,
        hoa_monthly: 100,
      },
      rental_income_tax: { annual_rate: 0, deductible_expenses_pct: 0 },
      tax_on_sale: {
        tax_year: 2025,
        capital_gains_pct: 0,
        holding_period_exempt_years: 10,
        mortgage_interest_deductible: false,
        selling_cost_pct: 0.02,
        depreciation_claimed_annual: null,
        br_exemption: "none",
        br_reinvestment_pct: 0,
      },
    };
    realEstateConfigMock.current = {
      countries: ["de"],
      baseCurrency: "EUR",
      usePortfolioCagr: false,
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("blocks execution on an explicit malformed persisted Real Estate assumption", () => {
    realEstatePersistedConfigErrorMock.current = "de.mortgage";

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByRole("button", { name: "run-realestate" })).toBeDisabled();
    expect(screen.getByTestId("realestate-invalid")).toHaveTextContent("de.mortgage");
  });

  it("aborts older real-estate runs and ignores late responses", async () => {
    const fetchCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) => {
        const pending = deferred();
        fetchCalls.push({ url, options, ...pending });
        return pending.promise;
      })
    );

    render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(4));

    expect(fetchCalls[0].options.signal.aborted).toBe(true);
    expect(fetchCalls[1].options.signal.aborted).toBe(true);

    await act(async () => {
      fetchCalls[0].resolve(validResponse(fetchCalls[0].url, fetchCalls[0].options, "STALE"));
      fetchCalls[1].resolve(validResponse(fetchCalls[1].url, fetchCalls[1].options, "STALE-SWEEP"));
      fetchCalls[2].resolve(validResponse(fetchCalls[2].url, fetchCalls[2].options, "FRESH"));
      fetchCalls[3].resolve(validResponse(fetchCalls[3].url, fetchCalls[3].options, "FRESH-SWEEP"));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId("realestate-result").textContent).toContain("FRESH")
    );
    expect(screen.getByTestId("realestate-result").textContent).not.toContain("STALE");
  });

  it("invalidates an active request when real-estate inputs change", async () => {
    const fetchCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, options) => {
        const pending = deferred();
        fetchCalls.push({ options, ...pending });
        return pending.promise;
      })
    );
    const { rerender } = render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(2));
    realEstateConfigMock.current = { ...realEstateConfigMock.current, marker: "changed" };
    rerender(<RetirementTab dataSource="yfinance" />);

    expect(fetchCalls[0].options.signal.aborted).toBe(true);
    expect(fetchCalls[1].options.signal.aborted).toBe(true);
    await act(async () => {
      fetchCalls[0].resolve(validResponse("/api/realestate", fetchCalls[0].options, "LATE"));
      fetchCalls[1].resolve(
        validResponse("/api/realestate/sweep", fetchCalls[1].options, "LATE-SWEEP")
      );
      await Promise.resolve();
    });
    expect(screen.getByTestId("realestate-result").textContent).not.toContain("LATE");
  });

  it("retains an immutable config and clears staleness on exact restore", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) =>
        Promise.resolve(validResponse(url, options, url.endsWith("/sweep") ? "SWEEP" : "CURRENT"))
      )
    );
    const original = realEstateConfigMock.current;
    const { rerender } = render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));
    await waitFor(() =>
      expect(screen.getByTestId("realestate-result").textContent).toContain("CURRENT")
    );
    expect(screen.getByTestId("realestate-stale")).toHaveTextContent("false");
    expect(screen.getByTestId("realestate-request-plan")).toHaveTextContent('"fx"');

    realEstateConfigMock.current = { ...original, marker: "changed" };
    rerender(<RetirementTab dataSource="yfinance" />);
    expect(screen.getByTestId("realestate-stale")).toHaveTextContent("true");
    expect(screen.getByTestId("realestate-result-config").textContent).not.toContain("changed");

    realEstateConfigMock.current = original;
    rerender(<RetirementTab dataSource="yfinance" />);
    expect(screen.getByTestId("realestate-stale")).toHaveTextContent("false");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("commits main and sweep atomically and retains the prior complete plan on failure", async () => {
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) => {
        const currentCall = call;
        call += 1;
        if (currentCall < 2) {
          return Promise.resolve(
            validResponse(url, options, url.endsWith("/sweep") ? "COMPLETE-SWEEP" : "COMPLETE-MAIN")
          );
        }
        if (url.endsWith("/sweep")) {
          return Promise.resolve(errorJson(503, "sweep unavailable"));
        }
        return Promise.resolve(validResponse(url, options, "INCOMPLETE-NEW-MAIN"));
      })
    );
    const { rerender } = render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));
    await waitFor(() =>
      expect(screen.getByTestId("realestate-result")).toHaveTextContent("COMPLETE-MAIN")
    );
    expect(screen.getByTestId("realestate-sweep")).toHaveTextContent("COMPLETE-SWEEP");
    expect(screen.getByTestId("realestate-stale")).toHaveTextContent("false");

    realEstateConfigMock.current = { ...realEstateConfigMock.current, marker: "replacement" };
    rerender(<RetirementTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));

    expect(await screen.findByTestId("realestate-error")).toHaveTextContent("sweep unavailable");
    expect(screen.getByTestId("realestate-result")).toHaveTextContent("COMPLETE-MAIN");
    expect(screen.getByTestId("realestate-result")).not.toHaveTextContent("INCOMPLETE-NEW-MAIN");
    expect(screen.getByTestId("realestate-sweep")).toHaveTextContent("COMPLETE-SWEEP");
    expect(screen.getByTestId("realestate-stale")).toHaveTextContent("true");
  });

  it.each(["main", "sweep"])(
    "rejects a missing %s request_id and retains the prior complete plan",
    async (missingType) => {
      let call = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn((url, options) => {
          const currentCall = call;
          call += 1;
          const type = url.endsWith("/sweep") ? "sweep" : "main";
          const requestId = JSON.parse(options.body).request_id;
          return Promise.resolve(
            validResponse(url, options, currentCall < 2 ? `COMPLETE-${type}` : `UNBOUND-${type}`, {
              request_id: currentCall < 2 || type !== missingType ? requestId : undefined,
            })
          );
        })
      );
      const { rerender } = render(<RetirementTab dataSource="yfinance" />);

      fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));
      await waitFor(() =>
        expect(screen.getByTestId("realestate-result")).toHaveTextContent("COMPLETE-main")
      );
      realEstateConfigMock.current = { ...realEstateConfigMock.current, marker: missingType };
      rerender(<RetirementTab dataSource="yfinance" />);
      fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));

      expect(await screen.findByTestId("realestate-error")).toHaveTextContent(
        T.retirement.responseIdentityMismatch
      );
      expect(screen.getByTestId("realestate-result")).toHaveTextContent("COMPLETE-main");
      expect(screen.getByTestId("realestate-result")).not.toHaveTextContent("UNBOUND-main");
      expect(screen.getByTestId("realestate-sweep")).toHaveTextContent("COMPLETE-sweep");
      expect(screen.getByTestId("realestate-sweep")).not.toHaveTextContent("UNBOUND-sweep");
      expect(screen.getByTestId("realestate-stale")).toHaveTextContent("true");
    }
  );

  it("disables the mounted real-estate Run action before fetch when upfront cash is unaffordable", () => {
    requestPayloadMock.current = {
      ...requestPayloadMock.current,
      initial_wealth: 29999.99,
    };
    vi.stubGlobal("fetch", vi.fn());

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByRole("button", { name: "run-realestate" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "run-realestate" }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requests BRL FX provenance whenever Brazil is selected", () => {
    realEstateConfigMock.current = {
      countries: ["br"],
      baseCurrency: "EUR",
      usePortfolioCagr: false,
    };

    render(<RetirementTab dataSource="yfinance" />);

    expect(useFxRatesMock).toHaveBeenCalledWith("EUR", expect.arrayContaining(["BRL"]));
  });

  it("suppresses persisted real-estate output with an incomplete display envelope", () => {
    persistedResultsMock.initial = {
      resultsByCountry: { de: { label: "UNAUTHENTICATED" } },
      sweepResults: { de: { label: "UNAUTHENTICATED-SWEEP" } },
      realEstateResultKey: "fabricated",
      realEstateResultConfig: null,
    };

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByTestId("realestate-result")).toHaveTextContent("{}");
    expect(screen.getByTestId("realestate-sweep")).toHaveTextContent("null");
    expect(screen.getByTestId("realestate-result-config")).toHaveTextContent("null");
    expect(screen.getByTestId("realestate-stale")).toHaveTextContent("false");
  });
});
