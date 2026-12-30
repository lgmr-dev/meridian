import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import RetirementTab from "../features/retirement/RetirementTab";
import { T } from "../i18n";
import { buildSimulationResultIdentity } from "../features/retirement/resultProvenance";

const configMock = vi.hoisted(() => ({
  current: {
    cfg: { marker: "initial" },
    upd: vi.fn(),
    replace: vi.fn(),
    startSum: 100,
    endSum: 100,
    weightsValid: true,
    validation: { valid: true, errors: [] },
  },
}));
const sidebarPresenceMock = vi.hoisted(() => ({ current: true }));

const buildSimulationPayloadMock = vi.hoisted(() =>
  vi.fn((cfg, options) => ({
    cfg,
    ...options,
    initial_wealth: 100,
    display_years: 1,
    simulation_years: 1,
    n_simulations: 100,
    savings: { start_year: 0 },
    retirement: {
      start_year: 0,
      monthly_withdrawal: 1,
      withdrawal_method: "fixed_real",
      withdrawal_rate: 0.04,
    },
    phases: [],
    milestones_equity: [],
    withdrawal_multiplier: 360,
  }))
);
const persistedResultsMock = vi.hoisted(() => ({ initial: null }));
const persistedModeMock = vi.hoisted(() => ({ initial: null }));
const fxRatesMock = vi.hoisted(() => ({
  current: {
    convert: vi.fn((amount) => amount),
    convertSafe: vi.fn((amount) => amount),
    rates: {},
    loading: false,
    error: null,
  },
}));
const realEstateConfigMock = vi.hoisted(() => ({
  current: {
    cfg: { countries: ["de"], baseCurrency: "EUR", usePortfolioCagr: false },
    upd: vi.fn(),
    resetCountry: vi.fn(),
    toApiPayload: vi.fn(),
    allFieldCurrencies: [],
  },
}));

vi.mock("../features/retirement/buildSimulationPayload", () => ({
  buildSimulationPayload: buildSimulationPayloadMock,
}));

vi.mock("../features/retirement/useConfig", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useConfig: () => configMock.current,
  };
});

vi.mock("../features/retirement/useRealEstateConfig", () => ({
  useRealEstateConfig: () => realEstateConfigMock.current,
}));

vi.mock("../hooks/useFxRates", () => ({
  useFxRates: () => fxRatesMock.current,
}));

vi.mock("../hooks/usePersistedState", async () => {
  const React = await import("react");
  function useMockPersistedState(key, defaults) {
    const initial =
      key === "meridian:retirement:result" && persistedResultsMock.initial
        ? persistedResultsMock.initial
        : key === "meridian:retirementMode" && persistedModeMock.initial != null
          ? persistedModeMock.initial
          : defaults;
    return React.useState(initial);
  }
  return {
    default: useMockPersistedState,
  };
});

vi.mock("../components/ui/ResizableSidebar", async () => {
  const React = await import("react");
  return {
    default: ({ children }) =>
      sidebarPresenceMock.current
        ? React.createElement("div", { "data-testid": "sidebar" }, children)
        : null,
  };
});

vi.mock("../features/retirement/RetirementSidebar", async () => {
  const React = await import("react");
  const { default: NumInput } = await import("../components/ui/NumInput");
  return {
    default: ({ totalCagr }) =>
      React.createElement(React.Fragment, {}, [
        React.createElement(NumInput, {
          key: "input",
          ariaLabel: "retirement-test-input",
          value: 1,
          min: 0,
          onChange: vi.fn(),
        }),
        React.createElement(
          "output",
          { key: "cagr", "data-testid": "sidebar-total-cagr" },
          String(totalCagr)
        ),
      ]),
  };
});

vi.mock("../features/retirement/RetirementContent", async () => {
  const React = await import("react");
  return {
    default: ({
      run,
      result,
      resultCompletedAt,
      resultConfig,
      resultDenomination,
      staleResult,
      loading,
      error,
      status,
      formIsValid,
      onLoadScenario,
      mode,
      setMode,
    }) =>
      React.createElement("div", {}, [
        React.createElement(
          "button",
          { key: "run", type: "button", onClick: run, disabled: !formIsValid },
          "run-simulation"
        ),
        React.createElement(
          "output",
          { key: "result", "data-testid": "simulation-result" },
          JSON.stringify(result)
        ),
        React.createElement(
          "output",
          { key: "completed-at", "data-testid": "simulation-completed-at" },
          String(resultCompletedAt)
        ),
        React.createElement(
          "output",
          { key: "loading", "data-testid": "simulation-loading" },
          String(Boolean(loading))
        ),
        React.createElement(
          "output",
          { key: "stale", "data-testid": "simulation-stale" },
          String(Boolean(staleResult))
        ),
        React.createElement(
          "output",
          { key: "config", "data-testid": "simulation-result-config" },
          JSON.stringify(resultConfig)
        ),
        React.createElement(
          "output",
          { key: "denomination", "data-testid": "simulation-result-denomination" },
          String(resultDenomination)
        ),
        React.createElement(
          "output",
          { key: "mode-output", "data-testid": "retirement-mode" },
          String(mode)
        ),
        React.createElement(
          "button",
          {
            key: "load",
            type: "button",
            onClick: () =>
              onLoadScenario(
                { marker: "loaded", denomination: "EUR" },
                { label: "CACHED" },
                "sharadar",
                "Saved plan"
              ),
          },
          "load-cached-scenario"
        ),
        React.createElement(
          "button",
          {
            key: "load-empty",
            type: "button",
            onClick: () => onLoadScenario({ marker: "empty" }, null, "yfinance"),
          },
          "load-empty-scenario"
        ),
        React.createElement(
          "button",
          { key: "mode", type: "button", onClick: () => setMode("realestate") },
          "switch-retirement-mode"
        ),
        error
          ? React.createElement(
              "output",
              { key: "error", "data-testid": "simulation-error" },
              error
            )
          : null,
        status ? React.createElement("output", { key: "status", role: "status" }, status) : null,
      ]),
  };
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function okJson(data) {
  return {
    ok: true,
    json: async () => data,
  };
}

function retirementResult(label, requestOrId, overrides = {}) {
  const submittedPayload =
    requestOrId && typeof requestOrId === "object"
      ? requestOrId
      : {
          ...buildSimulationPayloadMock(
            { ...configMock.current.cfg, denomination: "USD", dataSource: "yfinance" },
            { dataSource: "yfinance" }
          ),
          request_id: requestOrId,
        };
  const { request_id: requestId, ...requestIdentity } = submittedPayload;
  const values = Array.from({ length: 13 }, (_, month) => 100 + month);
  const milestoneStats = {
    probability: 1,
    never_pct: 0,
    p90_months: 0,
    p50_months: 0,
    p10_months: 0,
  };
  return {
    schema_version: 6,
    simulation_months: submittedPayload.simulation_years * 12,
    request_identity: requestIdentity,
    display_months: 12,
    months: Array.from({ length: 13 }, (_, month) => month),
    percentiles: Object.fromEntries(
      ["p5", "p10", "p25", "p50", "p75", "p90", "p95"].map((key) => [key, values])
    ),
    survival: Array(13).fill(1),
    sample_paths: [values],
    extreme_paths: { best: values, worst: values },
    ruin_rate: 0,
    history_months: 120,
    history_start: "2015-01-31",
    history_end: "2024-12-31",
    retire_month: 0,
    survival_retire_plus_30_month: 12,
    survival_retire_plus_30_clipped: true,
    cumulative_survival_retire_plus_30: 1,
    n_simulations: 100,
    milestones: {
      equity: {},
      withdrawal: Object.fromEntries(
        [3000, 5000, 7500, 10000].map((target) => [
          target,
          { ...milestoneStats, portfolio_needed: target * 360 },
        ])
      ),
    },
    total_cagr: 0.05,
    phases: [
      { name: "Savings", start_month: 0, type: "saving" },
      { name: "Retirement", start_month: 0, type: "withdrawal" },
    ],
    vulnerability_score: 0.25,
    vulnerability_progression: Array.from({ length: 13 }, (_, month) => (month === 0 ? 0 : 0.25)),
    vulnerability_horizon_months: 60,
    vulnerability_horizon_months_actual: 12,
    vulnerability_horizon_clipped: true,
    vulnerability_target_month: 12,
    request_id: requestId,
    label,
    ...overrides,
  };
}

describe("RetirementTab simulation request binding", () => {
  beforeEach(() => {
    configMock.current = {
      cfg: { marker: "initial" },
      upd: vi.fn(),
      replace: vi.fn(),
      startSum: 100,
      endSum: 100,
      weightsValid: true,
      validation: { valid: true, errors: [] },
    };
    sidebarPresenceMock.current = true;
    buildSimulationPayloadMock.mockClear();
    persistedResultsMock.initial = null;
    persistedModeMock.initial = null;
    fxRatesMock.current = {
      convert: vi.fn((amount) => amount),
      convertSafe: vi.fn((amount) => amount),
      rates: {},
      loading: false,
      error: null,
    };
    realEstateConfigMock.current = {
      cfg: { countries: ["de"], baseCurrency: "EUR", usePortfolioCagr: false },
      upd: vi.fn(),
      resetCountry: vi.fn(),
      toApiPayload: vi.fn(),
      allFieldCurrencies: [],
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps whole-config validation authoritative when the settings sidebar is unmounted", () => {
    configMock.current = {
      ...configMock.current,
      validation: {
        valid: false,
        errors: [{ code: "future_schema", path: "schemaVersion" }],
      },
    };
    sidebarPresenceMock.current = false;
    vi.stubGlobal("fetch", vi.fn());

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.queryByTestId("sidebar")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "run-simulation" })).toBeDisabled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aborts an in-flight simulation when cfg changes and ignores the stale response", async () => {
    const fetchCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) => {
        const pending = deferred();
        fetchCalls.push({ url, options, ...pending });
        return pending.promise;
      })
    );

    const { rerender } = render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(1));
    const firstId = JSON.parse(fetchCalls[0].options.body).request_id;

    configMock.current = {
      ...configMock.current,
      cfg: { marker: "changed" },
    };
    rerender(<RetirementTab dataSource="yfinance" />);
    expect(fetchCalls[0].options.signal.aborted).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(2));
    const secondId = JSON.parse(fetchCalls[1].options.body).request_id;
    expect(firstId).not.toBe(secondId);

    await act(async () => {
      fetchCalls[0].resolve(okJson(retirementResult("STALE", firstId)));
      fetchCalls[1].resolve(okJson(retirementResult("FRESH", secondId)));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId("simulation-result").textContent).toContain("FRESH")
    );
    expect(screen.getByTestId("simulation-result").textContent).not.toContain("STALE");
    expect(screen.getByTestId("simulation-completed-at").textContent).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
    );
  });

  it("marks a retained result stale on changed inputs and fresh on exact restore", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, options) => {
        const requestId = JSON.parse(options.body).request_id;
        return Promise.resolve(okJson(retirementResult("PROVEN", requestId)));
      })
    );
    const initialCfg = { marker: "initial" };
    configMock.current = { ...configMock.current, cfg: initialCfg };
    const { rerender } = render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() =>
      expect(screen.getByTestId("simulation-result").textContent).toContain("PROVEN")
    );
    expect(screen.getByTestId("simulation-stale")).toHaveTextContent("false");
    expect(screen.getByTestId("simulation-result-config").textContent).toContain("initial");

    configMock.current = { ...configMock.current, cfg: { marker: "changed" } };
    rerender(<RetirementTab dataSource="yfinance" />);
    expect(screen.getByTestId("simulation-stale")).toHaveTextContent("true");
    expect(screen.getByTestId("simulation-result-config").textContent).toContain("initial");

    configMock.current = { ...configMock.current, cfg: initialCfg };
    rerender(<RetirementTab dataSource="yfinance" />);
    expect(screen.getByTestId("simulation-stale")).toHaveTextContent("false");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects a malformed 200 response and retains the prior complete simulation", async () => {
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, options) => {
        const requestId = JSON.parse(options.body).request_id;
        call += 1;
        return Promise.resolve(
          okJson(
            call === 1
              ? retirementResult("COMPLETE", requestId)
              : retirementResult("MALFORMED", requestId, { months: [0] })
          )
        );
      })
    );
    render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() =>
      expect(screen.getByTestId("simulation-result")).toHaveTextContent("COMPLETE")
    );
    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));

    expect(await screen.findByTestId("simulation-error")).toHaveTextContent(
      T.retirement.invalidResult
    );
    expect(screen.getByTestId("simulation-result")).toHaveTextContent("COMPLETE");
    expect(screen.getByTestId("simulation-result")).not.toHaveTextContent("MALFORMED");
  });

  it("rejects a schema-valid response whose simulation count does not match the submitted body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, options) => {
        const requestId = JSON.parse(options.body).request_id;
        return Promise.resolve(
          okJson(retirementResult("WRONG-REQUEST", requestId, { n_simulations: 99 }))
        );
      })
    );
    render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));

    expect(await screen.findByTestId("simulation-error")).toHaveTextContent(
      T.retirement.invalidResult
    );
    expect(screen.getByTestId("simulation-result")).toHaveTextContent("null");
  });

  it("surfaces malformed response JSON and retains the prior complete simulation", async () => {
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, options) => {
        const requestId = JSON.parse(options.body).request_id;
        call += 1;
        return call === 1
          ? Promise.resolve(okJson(retirementResult("COMPLETE", requestId)))
          : Promise.resolve({
              ok: true,
              json: async () => {
                throw new SyntaxError("invalid JSON");
              },
            });
      })
    );
    render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() =>
      expect(screen.getByTestId("simulation-result")).toHaveTextContent("COMPLETE")
    );
    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));

    expect(await screen.findByTestId("simulation-error")).toHaveTextContent(
      T.retirement.invalidResult
    );
    expect(screen.getByTestId("simulation-result")).toHaveTextContent("COMPLETE");
  });

  it.each([undefined, "wrong-request"])(
    "rejects response request_id %s and retains the prior complete simulation",
    async (responseRequestId) => {
      let call = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn((_url, options) => {
          const requestId = JSON.parse(options.body).request_id;
          call += 1;
          return Promise.resolve(
            okJson(
              call === 1
                ? retirementResult("COMPLETE", requestId)
                : retirementResult("UNBOUND", responseRequestId)
            )
          );
        })
      );
      render(<RetirementTab dataSource="yfinance" />);

      fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
      await waitFor(() =>
        expect(screen.getByTestId("simulation-result")).toHaveTextContent("COMPLETE")
      );
      fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));

      expect(await screen.findByTestId("simulation-error")).toHaveTextContent(
        T.retirement.responseIdentityMismatch
      );
      expect(screen.getByTestId("simulation-result")).toHaveTextContent("COMPLETE");
      expect(screen.getByTestId("simulation-result")).not.toHaveTextContent("UNBOUND");
    }
  );

  it("aborts active work and blocks submission while a mounted draft is invalid", async () => {
    const fetchCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, options) => {
        const pending = deferred();
        fetchCalls.push({ options, ...pending });
        return pending.promise;
      })
    );
    render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(1));
    const input = screen.getByRole("spinbutton", { name: "retirement-test-input" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "" } });

    await waitFor(() => expect(fetchCalls[0].options.signal.aborted).toBe(true));
    await act(async () => {
      const firstId = JSON.parse(fetchCalls[0].options.body).request_id;
      fetchCalls[0].resolve(okJson(retirementResult("INVALIDATED", firstId)));
      await Promise.resolve();
    });
    expect(screen.getByTestId("simulation-result").textContent).not.toContain("INVALIDATED");
    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    expect(fetchCalls).toHaveLength(1);

    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.blur(input);
    await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "false"));
    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() => expect(fetchCalls).toHaveLength(2));
  });

  it("loads legacy scenario config but never authenticates its cached result arrays", async () => {
    configMock.current = {
      ...configMock.current,
      replace: vi.fn((nextCfg) => {
        configMock.current = { ...configMock.current, cfg: nextCfg };
      }),
    };
    render(<RetirementTab dataSource="yfinance" setDataSource={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "load-cached-scenario" }));
    await waitFor(() => expect(configMock.current.replace).toHaveBeenCalled());
    expect(screen.getByText(/Loaded.*Saved plan/)).toBeInTheDocument();
    expect(screen.getByTestId("simulation-result")).toHaveTextContent("null");
    expect(screen.getByTestId("simulation-result-config")).toHaveTextContent("null");
    expect(screen.getByTestId("simulation-result-denomination")).toHaveTextContent("null");

    fireEvent.click(screen.getByRole("button", { name: "load-empty-scenario" }));
    await waitFor(() => expect(screen.getByTestId("simulation-result")).toHaveTextContent("null"));
    expect(screen.getByTestId("simulation-result-config")).toHaveTextContent("null");
    expect(screen.getByTestId("simulation-result-denomination")).toHaveTextContent("null");
  });

  it("suppresses a malformed persisted v6 result instead of rendering or trusting it", () => {
    persistedResultsMock.initial = {
      result: retirementResult("MALFORMED", "old", { months: [0] }),
      resultKey: "fabricated-key",
      resultConfig: { marker: "initial" },
      resultDenomination: "USD",
      resultsByCountry: {},
    };

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByTestId("simulation-result")).toHaveTextContent("null");
    expect(screen.getByTestId("simulation-stale")).toHaveTextContent("false");
  });

  it("suppresses valid arrays with incomplete persisted provenance", () => {
    persistedResultsMock.initial = {
      result: retirementResult("UNAUTHENTICATED", "old"),
      resultKey: "fabricated-key",
      resultConfig: null,
      resultDenomination: null,
      resultsByCountry: {},
    };

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByTestId("simulation-result")).toHaveTextContent("null");
    expect(screen.getByTestId("simulation-result-config")).toHaveTextContent("null");
    expect(screen.getByTestId("simulation-result-denomination")).toHaveTextContent("null");
  });

  it("renders a complete stale envelope only with its retained config and denomination", () => {
    const retainedIdentity = buildSimulationResultIdentity(
      { marker: "retained", denomination: "EUR" },
      { dataSource: "sharadar", denomination: "EUR" }
    );
    persistedResultsMock.initial = {
      result: retirementResult("RETAINED", {
        ...retainedIdentity.requestPayload,
        request_id: "old",
      }),
      resultKey: retainedIdentity.key,
      resultInputKey: retainedIdentity.requestKey,
      resultRequestPayload: retainedIdentity.requestPayload,
      resultConfig: retainedIdentity.displayConfig,
      resultDataSource: retainedIdentity.dataSource,
      resultDenomination: retainedIdentity.denomination,
      resultsByCountry: {},
    };

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByTestId("simulation-result")).toHaveTextContent("RETAINED");
    expect(screen.getByTestId("simulation-stale")).toHaveTextContent("true");
    expect(screen.getByTestId("simulation-result-config")).toHaveTextContent("retained");
    expect(screen.getByTestId("simulation-result-denomination")).toHaveTextContent("EUR");
    expect(screen.getByTestId("simulation-completed-at").textContent).not.toMatch(/\d/);
  });

  it("defaults an unknown persisted Retirement mode to simulation with a cached result", () => {
    const retainedIdentity = buildSimulationResultIdentity(
      { marker: "retained", denomination: "USD" },
      { dataSource: "yfinance", denomination: "USD" }
    );
    persistedModeMock.initial = "projection";
    persistedResultsMock.initial = {
      result: retirementResult("RETAINED", {
        ...retainedIdentity.requestPayload,
        request_id: "old",
      }),
      resultKey: retainedIdentity.key,
      resultInputKey: retainedIdentity.requestKey,
      resultRequestPayload: retainedIdentity.requestPayload,
      resultConfig: retainedIdentity.displayConfig,
      resultDataSource: retainedIdentity.dataSource,
      resultDenomination: retainedIdentity.denomination,
      resultsByCountry: {},
    };

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByTestId("retirement-mode")).toHaveTextContent("simulation");
    expect(screen.getByTestId("simulation-result")).toHaveTextContent("RETAINED");
  });

  it("keeps an active simulation loading while an unrelated FX request settles", async () => {
    const pending = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise)
    );
    fxRatesMock.current = { ...fxRatesMock.current, loading: true };
    const { rerender } = render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() => expect(screen.getByTestId("simulation-loading")).toHaveTextContent("true"));

    fxRatesMock.current = { ...fxRatesMock.current, loading: false };
    rerender(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByTestId("simulation-loading")).toHaveTextContent("true");
    const requestId = JSON.parse(fetch.mock.calls[0][1].body).request_id;
    await act(async () => {
      pending.resolve(okJson(retirementResult("COMPLETE", requestId)));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId("simulation-loading")).toHaveTextContent("false")
    );
  });

  it("retains a simulation failure when an unrelated FX request settles", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 503,
          json: async () => ({ detail: "simulation failed" }),
        })
      )
    );
    fxRatesMock.current = { ...fxRatesMock.current, loading: true };
    const { rerender } = render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    expect(await screen.findByTestId("simulation-error")).toHaveTextContent("simulation failed");

    fxRatesMock.current = { ...fxRatesMock.current, loading: false };
    rerender(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByTestId("simulation-error")).toHaveTextContent("simulation failed");
  });

  it("does not expose result CAGR to FIRE controls when portfolio CAGR mode is off", () => {
    const currentIdentity = buildSimulationResultIdentity(
      { marker: "initial", denomination: "USD" },
      { dataSource: "yfinance", denomination: "USD" }
    );
    persistedResultsMock.initial = {
      result: retirementResult("CURRENT", {
        ...currentIdentity.requestPayload,
        request_id: "old",
      }),
      resultKey: currentIdentity.key,
      resultInputKey: currentIdentity.requestKey,
      resultRequestPayload: currentIdentity.requestPayload,
      resultConfig: currentIdentity.displayConfig,
      resultDataSource: currentIdentity.dataSource,
      resultDenomination: currentIdentity.denomination,
      resultsByCountry: {},
    };
    realEstateConfigMock.current = {
      ...realEstateConfigMock.current,
      cfg: { countries: ["de"], baseCurrency: "USD", usePortfolioCagr: false },
    };

    render(<RetirementTab dataSource="yfinance" />);

    expect(screen.getByTestId("sidebar-total-cagr")).toHaveTextContent("null");
  });

  it("aborts an active simulation when the Retirement mode changes", async () => {
    const pending = deferred();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise)
    );
    render(<RetirementTab dataSource="yfinance" />);

    fireEvent.click(screen.getByRole("button", { name: "run-simulation" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const signal = fetch.mock.calls[0][1].signal;
    fireEvent.click(screen.getByRole("button", { name: "switch-retirement-mode" }));

    expect(signal.aborted).toBe(true);
    expect(screen.getByTestId("simulation-loading")).toHaveTextContent("false");
  });
});
