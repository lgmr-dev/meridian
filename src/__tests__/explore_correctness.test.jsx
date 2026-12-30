import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyLang, T } from "../i18n";
import ExploreContent from "../features/strategy/ExploreContent";
import ExploreSidebar from "../features/strategy/ExploreSidebar";
import PortfolioTab from "../features/strategy/PortfolioTab";
import { withStrategyProvenance } from "../features/strategy/resultProvenance";
import {
  buildExplorePayload,
  buildExploreResultIdentityPayload,
  effectiveCategorySelection,
} from "../features/strategy/useExploreConfig";
import useExploreConfig from "../features/strategy/useExploreConfig";
import {
  etfAumExploreResultFixture,
  tradingExploreResultFixture,
  exploreResultFixture,
  fundAssetsExploreResultFixture,
} from "../../tests/e2e/fixtures/explore-result";

globalThis.ResizeObserver ??= class ResizeObserver {
  constructor(callback) {
    this.callback = callback;
  }

  observe(target) {
    this.callback([{ target, contentRect: { width: 800, height: 250 } }]);
  }

  unobserve() {}
  disconnect() {}
};

const cfg = {
  categories: [],
  categorySelection: null,
  minHistoryYears: 20,
  linkageMethod: "ward",
  nClusters: 0,
  maxClusters: 20,
  stabilityBootstrap: 2000,
};

function exploreResult(overrides = {}) {
  return {
    denomination: "USD",
    tickers: [],
    tickers_original_order: [],
    tickers_dropped: [],
    n_clusters: 0,
    silhouette_score: 0,
    elapsed_seconds: 0,
    history_months: 0,
    history_start: "",
    history_end: "",
    clusters: [],
    correlation_matrix: [],
    linkage_matrix: [],
    cluster_labels: {},
    categories: {},
    ...overrides,
  };
}

function hierarchyDiagnostic() {
  return {
    k_values: Array.from({ length: 10 }, (_, index) => index + 1),
    log_wk: [10, 7.2, 5.5, 4.8, 4.5, 4.3, 4.15, 4.05, 3.98, 3.92],
    elbow_diagnostic: {
      candidate_k: 4,
      strength: 0.5219298245614035,
      cap_audit: [
        {
          max_k: 8,
          candidate_k: 3,
          strength: 0.47058823529411764,
          location_agrees: true,
        },
        {
          max_k: 10,
          candidate_k: 4,
          strength: 0.5219298245614035,
          location_agrees: true,
        },
      ],
      cap_stable: true,
      eligible_for_bootstrap: true,
    },
  };
}

function selectedValidation() {
  return {
    status: "selected",
    selected_k: 4,
    bootstrap_samples: 100,
    support_count: 90,
    support_rate: 0.9,
    support_confidence: 0.95,
    support_confidence_lower: 0.82,
    required_support_probability: 0.5,
    location_tolerance: 1,
    monte_carlo_standard_error: Math.sqrt((0.9 * 0.1) / 100),
    candidate_counts: { 3: 20, 4: 50, 5: 20, none: 10 },
  };
}

describe("Explore selection payload", () => {
  it("defaults legacy config to trading activity without changing its saved bytes", () => {
    const raw = JSON.stringify(cfg);
    localStorage.setItem("meridian:explore", raw);
    const { result, unmount } = renderHook(() => useExploreConfig());
    expect(result.current.cfg.representativeMethod).toBe("most_traded");
    expect(result.current.toApiPayload().representative_method).toBe("most_traded");
    expect(localStorage.getItem("meridian:explore")).toBe(raw);
    unmount();
    localStorage.clear();
  });

  it("persists the explicit representative choice across remount", async () => {
    localStorage.clear();
    const first = renderHook(() => useExploreConfig());
    act(() => first.result.current.upd("representativeMethod", "correlation"));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem("meridian:explore")).representativeMethod).toBe(
        "correlation"
      )
    );
    first.unmount();
    const second = renderHook(() => useExploreConfig());
    expect(second.result.current.toApiPayload().representative_method).toBe("correlation");
    second.unmount();
    localStorage.clear();
  });

  it("upgrades a saved proxy choice for new requests without changing stored bytes", () => {
    const raw = JSON.stringify({ ...cfg, representativeMethod: "market_cap" });
    localStorage.setItem("meridian:explore", raw);
    const { result, unmount } = renderHook(() => useExploreConfig());
    expect(result.current.toApiPayload().representative_method).toBe("most_traded");
    expect(localStorage.getItem("meridian:explore")).toBe(raw);
    unmount();
    localStorage.clear();
  });

  it.each([null, "unknown"])(
    "rejects a malformed saved representative method: %j",
    (representativeMethod) => {
      localStorage.setItem("meridian:explore", JSON.stringify({ ...cfg, representativeMethod }));
      const { result, unmount } = renderHook(() => useExploreConfig());
      expect(result.current.canRun).toBe(false);
      expect(result.current.toApiPayload().representative_method).toEqual(representativeMethod);
      unmount();
      localStorage.clear();
    }
  );

  it("preserves both legacy selection meanings additively", () => {
    expect(effectiveCategorySelection({ categories: [] })).toBe("all");
    expect(effectiveCategorySelection({ categories: ["Commodities"] })).toBe("selected");
  });

  it("migrates the legacy none sentinel to a client-only none state", () => {
    const legacy = { ...cfg, categories: ["__none__"], categorySelection: null };

    expect(effectiveCategorySelection(legacy)).toBe("none");
    expect(buildExplorePayload(legacy).categories).toEqual([]);
    expect(JSON.stringify(buildExplorePayload(legacy))).not.toContain("__none__");
  });

  it("never sends the additive selection mode across the API boundary", () => {
    const payload = buildExplorePayload({
      ...cfg,
      categories: ["Commodities"],
      categorySelection: "selected",
    });

    expect(payload.categories).toEqual(["Commodities"]);
    expect(payload).not.toHaveProperty("categorySelection");
  });

  it("keeps all, selected, and none distinct in client result identity only", () => {
    const all = buildExploreResultIdentityPayload({ ...cfg, categorySelection: "all" });
    const selected = buildExploreResultIdentityPayload({
      ...cfg,
      categories: ["Commodities"],
      categorySelection: "selected",
    });
    const none = buildExploreResultIdentityPayload({ ...cfg, categorySelection: "none" });

    expect(
      new Set([JSON.stringify(all), JSON.stringify(selected), JSON.stringify(none)]).size
    ).toBe(3);
    expect(buildExplorePayload({ ...cfg, categorySelection: "none" })).toEqual(
      buildExplorePayload({ ...cfg, categorySelection: "all" })
    );
    expect(buildExplorePayload({ ...cfg, categorySelection: "none" })).not.toHaveProperty(
      "_client_category_selection"
    );
  });
});

describe("Explore request identity", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it.each([
    ["correlation", "yfinance"],
    ["most_traded", "sharadar"],
  ])(
    "switches cached representatives from %s for %s without any lookup or rerun",
    async (initial, dataSource) => {
      const savedCfg = { ...cfg, representativeMethod: initial };
      const saved = withStrategyProvenance(tradingExploreResultFixture(initial, dataSource), {
        ...buildExploreResultIdentityPayload(savedCfg),
        data_source: dataSource,
        denomination: "USD",
      });
      const bytes = JSON.stringify(saved);
      localStorage.setItem("meridian:portfolioMode", JSON.stringify("explore"));
      localStorage.setItem("meridian:explore", JSON.stringify(savedCfg));
      localStorage.setItem("meridian:portfolio:result:explore", bytes);
      const fetcher = vi.fn(async () => ({
        ok: true,
        json: async () => ({ categories: { Synthetic: ["AAA", "BBB", "CCC", "DDD"] } }),
      }));
      vi.stubGlobal("fetch", fetcher);
      const view = render(<PortfolioTab dataSource={dataSource} />);
      const selector = await screen.findByRole("combobox", {
        name: T.explore.representativeMethod,
      });
      const slider = screen.getByRole("slider", { name: "Inspect clusters" });
      fireEvent.change(slider, { target: { value: "1" } });
      for (const method of ["correlation", "most_traded", "correlation", "most_traded"]) {
        fireEvent.change(selector, { target: { value: method } });
        expect(
          screen.getByRole("columnheader", {
            name: method === "correlation" ? /Correlation representative/ : /Most traded/,
          })
        ).toBeVisible();
        expect(
          screen.getByRole("cell", {
            name: method === "correlation" ? /AAA Synthetic AAA/ : /BBB Synthetic BBB/,
          })
        ).toBeVisible();
        expect(slider).toHaveValue("1");
        expect(screen.queryByRole("status", { name: T.common.strategyResultStale })).toBeNull();
      }
      expect(localStorage.getItem("meridian:portfolio:result:explore")).toBe(bytes);
      expect(fetcher.mock.calls.every(([url]) => String(url).endsWith("/api/etf-universe"))).toBe(
        true
      );
      view.unmount();
    }
  );

  it.each([
    ["market_cap", fundAssetsExploreResultFixture],
    ["etf_aum", etfAumExploreResultFixture],
    ["correlation", exploreResultFixture],
  ])(
    "keeps older %s results readable without fetching or inventing trading activity",
    async (legacyMethod, fixture) => {
      const rawCfg = JSON.stringify({ ...cfg, representativeMethod: legacyMethod });
      const saved = withStrategyProvenance(fixture(), {
        ...buildExploreResultIdentityPayload(cfg),
        representative_method: legacyMethod,
        data_source: "yfinance",
        denomination: "USD",
      });
      const bytes = JSON.stringify(saved);
      localStorage.setItem("meridian:portfolioMode", JSON.stringify("explore"));
      localStorage.setItem("meridian:explore", rawCfg);
      localStorage.setItem("meridian:portfolio:result:explore", bytes);
      const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ categories: {} }) }));
      vi.stubGlobal("fetch", fetcher);
      const view = render(<PortfolioTab dataSource="yfinance" />);
      const selector = await screen.findByRole("combobox", {
        name: T.explore.representativeMethod,
      });
      expect(localStorage.getItem("meridian:explore")).toBe(rawCfg);
      fireEvent.change(selector, { target: { value: "most_traded" } });
      expect(screen.getByText(T.explore.tradingLegacy)).toBeVisible();
      expect(screen.queryByRole("cell", { name: /BBB Synthetic BBB/ })).toBeNull();
      expect(screen.queryByRole("link", { name: T.explore.etfAumSource })).toBeNull();
      fireEvent.change(selector, { target: { value: "correlation" } });
      expect(screen.getByRole("cell", { name: /AAA Synthetic AAA/ })).toBeVisible();
      expect(screen.queryByText(T.explore.tradingLegacy)).toBeNull();
      expect(localStorage.getItem("meridian:portfolio:result:explore")).toBe(bytes);
      expect(fetcher.mock.calls.every(([url]) => String(url).endsWith("/api/etf-universe"))).toBe(
        true
      );
      view.unmount();
    }
  );

  it("keeps an active run alive when only its representative display choice changes", async () => {
    localStorage.setItem("meridian:portfolioMode", JSON.stringify("explore"));
    localStorage.setItem(
      "meridian:explore",
      JSON.stringify({ ...cfg, representativeMethod: "most_traded" })
    );
    let complete;
    const requests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options) => {
        if (String(url).endsWith("/api/cluster")) {
          requests.push(options);
          return new Promise((resolve) => {
            complete = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({ categories: { Synthetic: ["AAA"] } }),
        });
      })
    );
    const view = render(<PortfolioTab dataSource="yfinance" />);
    fireEvent.click(screen.getByRole("button", { name: /run clustering/i }));
    await waitFor(() => expect(requests).toHaveLength(1));
    fireEvent.change(screen.getByRole("combobox", { name: T.explore.representativeMethod }), {
      target: { value: "correlation" },
    });
    expect(requests[0].signal.aborted).toBe(false);
    expect(screen.getByRole("button", { name: /cancel/i })).toBeEnabled();
    await act(async () =>
      complete(
        new globalThis.Response(
          JSON.stringify({ type: "done", data: tradingExploreResultFixture() }) + "\n"
        )
      )
    );
    await screen.findByRole("columnheader", { name: /Correlation representative/ });
    expect(screen.getByRole("cell", { name: /AAA Synthetic AAA/ })).toBeVisible();
    expect(screen.queryByRole("status", { name: T.common.strategyResultStale })).toBeNull();
    expect(JSON.parse(requests[0].body).representative_method).toBe("most_traded");
    expect(requests).toHaveLength(1);
    view.unmount();
  });

  it("makes All to None stale immediately, disables Run, and aborts without another request", async () => {
    const allCfg = { ...cfg, categorySelection: "all" };
    const identity = {
      ...buildExploreResultIdentityPayload(allCfg),
      data_source: "yfinance",
      denomination: "USD",
    };
    localStorage.setItem("meridian:portfolioMode", JSON.stringify("explore"));
    localStorage.setItem("meridian:explore", JSON.stringify(allCfg));
    localStorage.setItem(
      "meridian:portfolio:result:explore",
      JSON.stringify(withStrategyProvenance(exploreResult(), identity))
    );

    const clusterRequests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url, options = {}) => {
        if (String(url).includes("/api/etf-universe")) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ categories: { Commodities: ["GLD"] } }),
          });
        }
        if (String(url).includes("/api/cluster")) {
          clusterRequests.push(options);
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () => {
              const error = new Error("Aborted");
              error.name = "AbortError";
              reject(error);
            });
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({ valid: true }) });
      })
    );

    render(<PortfolioTab dataSource="yfinance" />);
    const run = screen.getByRole("button", { name: /run clustering/i });
    fireEvent.click(run);

    await waitFor(() => expect(clusterRequests).toHaveLength(1));
    expect(JSON.parse(clusterRequests[0].body)).not.toHaveProperty("_client_category_selection");
    expect(clusterRequests[0].signal.aborted).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "None" }));

    await waitFor(() => expect(clusterRequests[0].signal.aborted).toBe(true));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /run clustering/i })).toBeDisabled()
    );
    expect(screen.getByRole("status", { name: T.common.strategyResultStale })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /run clustering/i }));
    expect(clusterRequests).toHaveLength(1);
  });
});

describe("Explore result trust affordances", () => {
  afterEach(() => applyLang("en"));

  it("offers cancellation while a clustering run is active", () => {
    const onCancel = vi.fn();
    render(
      <ExploreContent loading progress={{ phase: "filtering" }} onCancel={onCancel} run={vi.fn()} />
    );

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("keeps a cached result visible and flags staleness through the error text", () => {
    render(
      <ExploreContent
        result={exploreResult()}
        loading={false}
        run={vi.fn()}
        onPurge={vi.fn()}
        hasCachedResult
        staleResult
      />
    );

    expect(screen.getByRole("button", { name: /clear/i })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: T.common.strategyResultStale })).toBeInTheDocument();
    expect(screen.getByText(T.explore.clusterSummary)).toBeInTheDocument();
  });

  it("labels an EUR-denominated Explore result", () => {
    render(
      <ExploreContent
        result={exploreResult({ denomination: "EUR" })}
        loading={false}
        run={vi.fn()}
        denomination="EUR"
      />
    );
    expect(screen.getByText(T.common.eurInvestorShort || "EUR")).toBeInTheDocument();
  });

  it("surfaces fixed cluster counts that were clamped or collapsed", () => {
    render(
      <ExploreContent
        result={exploreResult({
          n_clusters: 2,
          cluster_count_selection: {
            mode: "fixed",
            requested: 30,
            target: 2,
            actual: 2,
            clamped: true,
          },
        })}
        loading={false}
        run={vi.fn()}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Original run: requested 30 clusters; the feasible target was 2, and the hierarchy produced 2"
    );
  });

  it("uses one explicit count label and no redundant success notice", async () => {
    render(
      <ExploreContent
        result={exploreResult({
          n_clusters: 4,
          cluster_count_selection: {
            mode: "hierarchy_bootstrap",
            requested: null,
            target: 4,
            actual: 4,
            clamped: false,
            selection_status: "elbow_selected",
            selection_method: "bootstrap_validated_elbow",
            elbow_strength: 0.52193,
            elbow_validation: selectedValidation(),
          },
          hierarchy_diagnostic: hierarchyDiagnostic(),
          gap_statistics: null,
        })}
        loading={false}
        run={vi.fn()}
      />
    );

    expect(
      screen.queryByText(/Automatic cluster count is Monte Carlo-supported/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: /automatic cluster count/i })
    ).not.toBeInTheDocument();
    expect(screen.getByText("Auto-clustering", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("4 auto-selected clusters", { exact: true })).toBeNull();
    expect(screen.getByText("Auto-selected clusters", { exact: true })).toBeInTheDocument();
    expect(
      await screen.findByRole("img", { name: "Elbow bend diagnostic. Candidate k=4." })
    ).toBeInTheDocument();
    expect(screen.getByText(/Passed dependent-history validation/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Gap-statistic|GAP-STATISTIC/);
  });

  it("keeps Explore hero pills to run parameters and explains the used universe in its tile", () => {
    const tickers = Array.from({ length: 59 }, (_, index) => `ETF${index + 1}`);
    const historyDropped = Array.from({ length: 61 }, (_, index) => `OLD${index + 1}`);
    render(
      <ExploreContent
        result={exploreResult({
          denomination: "USD",
          tickers,
          correlation_matrix: tickers.map((_, row) =>
            tickers.map((__, column) => (row === column ? 1 : 0))
          ),
          tickers_history_dropped: historyDropped,
          tickers_download_failed: [],
          tickers_dropped: historyDropped,
          n_clusters: 6,
          silhouette_score: 0.32,
          elapsed_seconds: 12.4,
          stability: { n_bootstrap: 2000 },
          cluster_count_selection: {
            mode: "hierarchy_bootstrap",
            target: 6,
            actual: 6,
            selection_status: "inconclusive",
            elbow_validation: { status: "bootstrap_unavailable" },
          },
        })}
        loading={false}
        run={vi.fn()}
      />
    );

    expect(screen.getByText("USD", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Auto-clustering", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("2,000 histories", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("12.4s", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("59 ETFs", { exact: true })).toBeNull();
    expect(screen.queryByText("Silhouette 0.32", { exact: true })).toBeNull();
    expect(screen.queryByText("61 insufficient history", { exact: true })).toBeNull();
    const universeTile = screen.getByText("ETF universe", { exact: true }).parentElement;
    expect(universeTile).toHaveTextContent("59 / 120");
    expect(universeTile).toHaveTextContent("61 excluded · insufficient history");
    fireEvent.mouseEnter(
      screen.getByRole("button", { name: "Information: ETF universe", exact: true })
    );
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "59 clustered; 61 excluded for insufficient history."
    );
  });

  it("labels an uncertified hierarchy cut as inconclusive", async () => {
    const validation = {
      ...selectedValidation(),
      status: "bootstrap_unstable",
      selected_k: null,
      support_count: 55,
      support_rate: 0.55,
      support_confidence_lower: 0.46,
      monte_carlo_standard_error: Math.sqrt((0.55 * 0.45) / 100),
      candidate_counts: { 4: 55, none: 45 },
    };
    render(
      <ExploreContent
        result={exploreResult({
          n_clusters: 4,
          cluster_count_selection: {
            mode: "hierarchy_bootstrap",
            requested: null,
            target: 4,
            actual: 4,
            clamped: false,
            selection_status: "inconclusive",
            selection_method: "hierarchy_elbow",
            elbow_validation: validation,
          },
          hierarchy_diagnostic: hierarchyDiagnostic(),
          gap_statistics: null,
        })}
        loading={false}
        run={vi.fn()}
      />
    );

    expect(
      screen.getByRole("status", { name: "Automatic cluster count is inconclusive" })
    ).toHaveTextContent(/dependent-history support is insufficient/i);
    expect(screen.getByText("Auto-clustering", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("4 shown", { exact: true })).toBeNull();
    expect(screen.getByText("Clusters shown", { exact: true })).toBeInTheDocument();
    expect(await screen.findByText("55/100 (55.0%)", { exact: true })).toBeInTheDocument();
  });

  it("treats legacy Gap results as unverified without rendering their retired diagnostic", () => {
    render(
      <ExploreContent
        result={exploreResult({
          n_clusters: 2,
          cluster_count_selection: { mode: "gap_statistic", target: 2, actual: 2 },
          gap_statistics: {
            k_values: [1, 2, 3],
            gaps: [0.1, 0.3, 0.25],
            s_values: [0.01, 0.02, 0.01],
            optimal_k: 2,
          },
        })}
        loading={false}
        run={vi.fn()}
      />
    );

    expect(
      screen.getByRole("status", { name: "Automatic cluster count is unverified" })
    ).toHaveTextContent("predates the current automatic-selection evidence");
    expect(screen.getByText("Auto-clustering", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("2 shown", { exact: true })).toBeNull();
    expect(screen.getByText("Clusters shown", { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/Gap-statistic|GAP-STATISTIC/)).not.toBeInTheDocument();
  });

  it("treats pre-selection-metadata automatic results as unverified", () => {
    render(
      <ExploreContent
        result={exploreResult({
          n_clusters: 2,
          gap_statistics: { k_values: [1, 2], gaps: [0.1, 0.2], optimal_k: 2 },
        })}
        loading={false}
        run={vi.fn()}
      />
    );
    expect(
      screen.getByRole("status", { name: "Automatic cluster count is unverified" })
    ).toBeInTheDocument();
  });

  it("never renders undefined for corrupt automatic-count metadata", () => {
    render(
      <ExploreContent
        result={exploreResult({
          n_clusters: undefined,
          cluster_count_selection: {
            mode: "hierarchy_bootstrap",
            target: undefined,
            actual: undefined,
            selection_status: "inconclusive",
            elbow_validation: { status: "bootstrap_unavailable" },
          },
        })}
        loading={false}
        run={vi.fn()}
      />
    );
    expect(document.body).not.toHaveTextContent(/undefined|NaN/);
    expect(screen.getAllByText(/unavailable/).length).toBeGreaterThan(0);
  });
});

describe("Explore asset class names", () => {
  afterEach(() => {
    applyLang("en");
    vi.unstubAllGlobals();
  });

  it("shows the asset classes in Brazilian Portuguese and keeps the server names", async () => {
    applyLang("pt-BR");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ categories: { "US Large Cap": ["AAA"], Commodities: ["BBB"] } }),
      }))
    );
    const upd = vi.fn();
    const result = exploreResultFixture();
    for (const cluster of result.clusters) cluster.categories = ["Commodities"];
    render(
      <>
        <ExploreSidebar cfg={cfg} upd={upd} />
        <ExploreContent result={result} loading={false} run={vi.fn()} />
      </>
    );

    fireEvent.click(await screen.findByRole("checkbox", { name: /Matérias-primas/ }));
    expect(upd).toHaveBeenCalledWith("categories", ["US Large Cap"]);
    expect(screen.getAllByText(/Matérias-primas/).length).toBeGreaterThan(1);
    expect(screen.queryByText(/Commodities|US Large Cap/)).toBeNull();
  });
});
