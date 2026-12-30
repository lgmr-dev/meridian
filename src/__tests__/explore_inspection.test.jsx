import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyLang, T } from "../i18n";
import ExploreContent from "../features/strategy/ExploreContent";
import useExploreResult from "../features/strategy/useExploreResult";
import { readExploreCache } from "../features/strategy/exploreResultCache";
import { validatePersistedExploreResult } from "../features/strategy/strategyResultPersistence";
import {
  exploreResultFixture,
  fundAssetsExploreResultFixture,
  etfAumExploreResultFixture,
} from "../../tests/e2e/fixtures/explore-result";

beforeEach(() => localStorage.clear());

describe("cut inspection", () => {
  it("changes the displayed cut without changing original evidence or calling run", () => {
    const result = exploreResultFixture();
    const run = vi.fn();
    render(<ExploreContent result={result} loading={false} run={run} />);
    const slider = screen.getByRole("slider", { name: "Inspect clusters", exact: true });
    expect(within(screen.getByTestId("tab-action-banner")).getByRole("slider")).toBe(slider);
    fireEvent.change(slider, { target: { value: "3" } });
    expect(
      screen.getByRole("button", { name: "Highlight cluster 3", exact: true })
    ).toBeInTheDocument();
    expect(result.n_clusters).toBe(2);
    expect(result.cluster_count_selection.target).toBe(2);
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Restore original cut", exact: true }));
    expect(slider).toHaveValue("2");
  });

  it("resets inspection for a new run and leaves legacy results usable without an invented cut", () => {
    const first = exploreResultFixture();
    const { rerender } = render(<ExploreContent result={first} loading={false} run={vi.fn()} />);
    fireEvent.change(screen.getByRole("slider"), { target: { value: "3" } });
    rerender(<ExploreContent result={exploreResultFixture()} loading={false} run={vi.fn()} />);
    expect(screen.getByRole("slider")).toHaveValue("2");
    const legacy = { ...first };
    delete legacy.cluster_cuts;
    rerender(<ExploreContent result={legacy} loading={false} run={vi.fn()} />);
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    expect(screen.getByText("CLUSTER SUMMARY")).toBeInTheDocument();
  });

  it.each(["fixed", "hierarchy_bootstrap"])(
    "keeps %s count evidence explicitly tied to the original run during inspection",
    (mode) => {
      const result = exploreResultFixture();
      Object.assign(result, result.cluster_cuts[1]);
      result.cluster_count_selection = {
        mode,
        requested: 30,
        target: 2,
        actual: 1,
        clamped: mode === "fixed",
        selection_status: "inconclusive",
        elbow_validation: { status: "no_observed_elbow" },
      };
      render(<ExploreContent result={result} loading={false} run={vi.fn()} />);
      fireEvent.change(screen.getByRole("slider"), { target: { value: "3" } });
      expect(
        screen.getByRole("button", { name: "Highlight cluster 3", exact: true })
      ).toBeInTheDocument();
      if (mode === "fixed") {
        expect(
          screen.getByText(/Original run: requested 30 clusters;.*hierarchy produced 1/)
        ).toBeInTheDocument();
      } else {
        expect(screen.getByText(/Original run: Auto could not certify/)).toHaveTextContent(
          "Its 1-cluster cut is not a certified optimum"
        );
        expect(
          screen.getByText(
            /Original run: the automatic method selected 2 clusters, but the hierarchy produced 1/
          )
        ).toBeInTheDocument();
      }
      expect(
        screen.queryByText(/Results use the actual cluster count|cut is shown for inspection/)
      ).not.toBeInTheDocument();
    }
  );
});

describe("linked branch selection and cluster details", () => {
  it("uses one branch tab stop with arrow and Home/End navigation, retaining click and activation", () => {
    render(<ExploreContent result={exploreResultFixture()} loading={false} run={vi.fn()} />);
    const branches = screen.getAllByRole("button", { name: /^Branch:/ });
    expect(branches.filter((branch) => branch.tabIndex === 0)).toHaveLength(1);
    act(() => branches[0].focus());
    fireEvent.keyDown(branches[0], { key: "ArrowUp" });
    expect(branches.at(-1)).toHaveFocus();
    fireEvent.keyDown(branches.at(-1), { key: "ArrowDown" });
    expect(branches[0]).toHaveFocus();
    fireEvent.keyDown(branches[0], { key: "ArrowLeft" });
    expect(branches[0]).toHaveFocus();
    fireEvent.keyDown(branches[0], { key: "ArrowRight" });
    expect(branches[1]).toHaveFocus();
    expect(branches.filter((branch) => branch.tabIndex === 0)).toHaveLength(1);
    expect(branches[1]).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(branches[1], { key: "ArrowLeft" });
    expect(branches[0]).toHaveFocus();
    fireEvent.keyDown(branches[0], { key: "End" });
    expect(branches.at(-1)).toHaveFocus();
    fireEvent.keyDown(branches.at(-1), { key: "Home" });
    expect(branches[0]).toHaveFocus();
    fireEvent.keyDown(branches[0], { key: "Enter" });
    expect(branches[0]).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(branches[0], { key: "Escape" });
    expect(branches[0]).toHaveAttribute("aria-pressed", "false");
  });
  it("pins membership across pointer exit and other hover previews; a second click clears it", () => {
    render(<ExploreContent result={exploreResultFixture()} loading={false} run={vi.fn()} />);
    const branch = screen.getByRole("button", { name: /Branch: 2 ETFs.*AAA, BBB/ });
    const other = screen.getByRole("button", { name: /Branch: 2 ETFs.*CCC, DDD/ });
    fireEvent.click(branch);
    fireEvent.mouseLeave(branch);
    fireEvent.mouseEnter(other);
    expect(branch).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Selected branch: 2 ETFs/)).toBeInTheDocument();
    const svg = branch.closest("svg");
    expect(within(svg).getByText("AAA")).toHaveAttribute("font-weight", "700");
    expect(within(svg).getByText("CCC")).toHaveAttribute("font-weight", "400");
    fireEvent.click(branch);
    expect(branch).toHaveAttribute("aria-pressed", "false");
    expect(within(svg).getByText("AAA")).toHaveAttribute("font-weight", "400");
  });

  it("replaces a pinned branch and clears on outside pointer or Escape from another control", () => {
    render(<ExploreContent result={exploreResultFixture()} loading={false} run={vi.fn()} />);
    const branch = screen.getByRole("button", { name: /Branch: 2 ETFs.*AAA, BBB/ });
    const other = screen.getByRole("button", { name: /Branch: 2 ETFs.*CCC, DDD/ });
    fireEvent.click(branch);
    fireEvent.click(other);
    expect(branch).toHaveAttribute("aria-pressed", "false");
    expect(other).toHaveAttribute("aria-pressed", "true");
    fireEvent.pointerDown(screen.getByText("CLUSTER DETAILS"));
    expect(other).toHaveAttribute("aria-pressed", "false");
    fireEvent.keyDown(branch, { key: " " });
    expect(branch).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(branch, { key: " ", repeat: true });
    expect(branch).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(screen.getByRole("slider"), { key: "Escape" });
    expect(branch).toHaveAttribute("aria-pressed", "false");
  });

  it("drops selection from a replaced run rather than highlighting old membership", () => {
    const { rerender } = render(
      <ExploreContent result={exploreResultFixture()} loading={false} run={vi.fn()} />
    );
    fireEvent.click(screen.getByRole("button", { name: /Branch: 2 ETFs.*AAA, BBB/ }));
    rerender(<ExploreContent result={exploreResultFixture()} loading={false} run={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Branch: 2 ETFs.*AAA, BBB/ })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(screen.queryByText(/Selected branch:/)).not.toBeInTheDocument();
  });

  it("expands and collapses every group, including after an individual toggle", () => {
    render(<ExploreContent result={exploreResultFixture()} loading={false} run={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Expand all", exact: true }));
    const groups = within(screen.getByRole("region", { name: "CLUSTER DETAILS" })).getAllByRole(
      "button",
      { name: /Cluster [12]/ }
    );
    expect(groups).toHaveLength(2);
    groups.forEach((group) => expect(group).toHaveAttribute("aria-expanded", "true"));
    fireEvent.click(groups[0]);
    fireEvent.click(screen.getByRole("button", { name: "Expand all", exact: true }));
    groups.forEach((group) => expect(group).toHaveAttribute("aria-expanded", "true"));
    fireEvent.click(screen.getByRole("button", { name: "Collapse all", exact: true }));
    groups.forEach((group) => expect(group).toHaveAttribute("aria-expanded", "false"));
  });

  it("remembers ETF-name display with complete text, bounded visual width, and missing-name fallback", () => {
    const result = exploreResultFixture();
    const fullName = "Synthetic AAA long descriptive ETF name beyond thirty characters";
    result.names.AAA = fullName;
    delete result.names.BBB;
    const { unmount } = render(<ExploreContent result={result} loading={false} run={vi.fn()} />);
    const details = within(screen.getByRole("region", { name: "CLUSTER DETAILS" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand all", exact: true }));
    expect(details.queryByText(fullName, { exact: true })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show ETF names", exact: true }));
    expect(details.getByText(fullName, { exact: true }).parentElement).toHaveAttribute(
      "title",
      fullName
    );
    expect(details.getByText("BBB", { selector: "span", exact: true })).toBeInTheDocument();
    unmount();
    render(<ExploreContent result={result} loading={false} run={vi.fn()} />);
    expect(screen.getByRole("checkbox", { name: "Show ETF names", exact: true })).toBeChecked();
  });
});

describe("Explore cache boundaries", () => {
  it("reports an unreadable saved result when IndexedDB is unavailable without changing its pointer", async () => {
    const key = "meridian:portfolio:result:explore";
    const pointer = JSON.stringify({ _explore_cache: 1, revision: "saved", status: "ready" });
    localStorage.setItem(key, pointer);
    await expect(readExploreCache()).rejects.toMatchObject({ persistenceIssue: "unreadable" });
    const { result } = renderHook(() => useExploreResult());
    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("unreadable"));
    expect(result.current[0]).toBeNull();
    expect(localStorage.getItem(key)).toBe(pointer);
  });

  it("classifies an interrupted save without claiming an in-memory result exists", async () => {
    localStorage.setItem(
      "meridian:portfolio:result:explore",
      JSON.stringify({
        _explore_cache: 1,
        revision: "interrupted",
        status: "pending",
      })
    );
    await expect(readExploreCache()).rejects.toMatchObject({ persistenceIssue: "incomplete" });
    const { result } = renderHook(() => useExploreResult());
    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("incomplete"));
    expect(result.current[0]).toBeNull();
  });

  it.each(["provider_unavailable", "invalid_metadata"])(
    "retains older %s results without the retired lookup or retry UI",
    (status) => {
      const value = etfAumExploreResultFixture();
      value.representative_selection.ranking_policy = "largest_available_reported";
      value.representative_selection.observations.BBB = {
        value: null,
        precision: null,
        reported_value: null,
        as_of: null,
        retrieved_at: null,
        status,
      };
      for (const cut of Object.values(value.cluster_cuts)) {
        for (const cluster of cut.clusters) {
          if (cluster.representative === "BBB")
            cluster.representative = cluster.tickers.includes("DDD") ? "DDD" : "AAA";
        }
      }
      expect(validatePersistedExploreResult(value)).toBe(true);
      const before = JSON.stringify(value);
      render(<ExploreContent result={value} loading={false} run={vi.fn()} />);
      expect(screen.queryByRole("status", { name: "AUM lookup incomplete" })).toBeNull();
      expect(screen.getByRole("cell", { name: /AAA.*Synthetic AAA/ })).toBeInTheDocument();
      fireEvent.change(screen.getByRole("slider"), { target: { value: "1" } });
      expect(screen.getByRole("cell", { name: /DDD.*Synthetic DDD/ })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry ETF assets" })).toBeNull();
      expect(JSON.stringify(value)).toBe(before);
    }
  );

  it("discloses a reported precision tie without restoring an amount line", () => {
    const value = etfAumExploreResultFixture();
    value.representative_selection.observations.AAA = {
      ...value.representative_selection.observations.BBB,
    };
    render(<ExploreContent result={value} loading={false} run={vi.fn()} />);
    const cell = screen.getByRole("cell", { name: /AAA.*Synthetic AAA/ });
    fireEvent.click(within(cell).getByRole("button", { name: /Information/ }));
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "AUM tied at reported precision; ticker order used."
    );
    expect(screen.queryByText("$400.0 M")).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "AUM lookup incomplete" })).not.toBeInTheDocument();
  });
  it.each([
    ["en", false, "Size unavailable"],
    ["pt-BR", true, "AUM indisponível"],
  ])("preserves missing-size wording for %s, ETF-only=%s", (language, etfOnly, label) => {
    applyLang(language);
    let view;
    try {
      const value = etfOnly ? etfAumExploreResultFixture() : fundAssetsExploreResultFixture();
      value.representative_selection.observations.BBB = {
        value: null,
        retrieved_at: null,
        status: "missing_assets",
        ...(etfOnly ? { precision: null, reported_value: null, as_of: null } : {}),
      };
      if (etfOnly)
        value.representative_selection.observations.AAA = {
          ...value.representative_selection.observations.BBB,
        };
      for (const cut of Object.values(value.cluster_cuts)) {
        for (const cluster of cut.clusters) {
          if (cluster.tickers.includes("BBB")) cluster.representative = null;
        }
      }
      expect(validatePersistedExploreResult(value)).toBe(true);
      view = render(<ExploreContent result={value} loading={false} run={vi.fn()} />);
      expect(screen.getByRole("cell", { name: label, exact: true })).toBeInTheDocument();
      expect(
        within(screen.getByRole("region", { name: T.explore.clusterDetails })).getByText(label)
      ).toBeInTheDocument();
    } finally {
      view?.unmount();
      applyLang("en");
    }
  });

  it("preserves the separate ETF-only contract and rejects relabeled proxy evidence", () => {
    const value = etfAumExploreResultFixture();
    value.provenance = { request: { representative_method: "etf_aum" } };
    expect(validatePersistedExploreResult(value)).toBe(true);
    value.provenance.request.representative_method = "market_cap";
    expect(validatePersistedExploreResult(value)).toBe(false);
    const legacy = fundAssetsExploreResultFixture();
    legacy.provenance = { request: { representative_method: "etf_aum" } };
    expect(validatePersistedExploreResult(legacy)).toBe(false);
  });

  it.each([
    (v) => {
      v.representative_selection.metric = "fundTotalNetAssets";
    },
    (v) => {
      v.representative_selection.source_url = "https://example.invalid";
    },
    (v) => {
      v.representative_selection.observations.AAA.precision = 1;
    },
    (v) => {
      v.representative_selection.observations.AAA.reported_value = "$999.0 M";
    },
    (v) => {
      v.representative_selection.observations.AAA.as_of = "2026-01-01";
    },
    (v) => {
      v.representative_selection.observations.AAA.reported_value = ["$100.0 M"];
    },
  ])("rejects inconsistent ETF-only observations", (mutate) => {
    const value = etfAumExploreResultFixture();
    mutate(value);
    expect(validatePersistedExploreResult(value)).toBe(false);
  });

  it("rejects an invented winner when displayed AUM precision overlaps", () => {
    const value = etfAumExploreResultFixture();
    const observations = value.representative_selection.observations;
    observations.AAA = { ...observations.BBB };
    expect(validatePersistedExploreResult(value)).toBe(false);
    for (const cut of Object.values(value.cluster_cuts)) {
      for (const cluster of cut.clusters) {
        if (cluster.tickers.includes("AAA") && cluster.tickers.includes("BBB"))
          cluster.representative = null;
      }
    }
    expect(validatePersistedExploreResult(value)).toBe(true);
  });

  it("keeps ticker and name without the extra AUM amount line", () => {
    const value = etfAumExploreResultFixture();
    render(<ExploreContent result={value} loading={false} run={vi.fn()} />);
    expect(screen.getByRole("columnheader", { name: /Largest ETF \(AUM\)/ })).toBeInTheDocument();
    expect(screen.queryByText("$400.0 M")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /reporting date unavailable/ })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: /Market Cap/ })).toBeNull();
  });

  it.each([undefined, "largest_available_reported"])(
    "shows the largest available ETF from saved observations (policy=%s) without rewriting them",
    (policy) => {
      const value = etfAumExploreResultFixture();
      if (policy) value.representative_selection.ranking_policy = policy;
      const observations = value.representative_selection.observations;
      observations.BBB = { ...observations.AAA };
      observations.DDD = {
        value: null,
        precision: null,
        reported_value: null,
        as_of: null,
        retrieved_at: null,
        status: "missing_assets",
      };
      for (const cut of Object.values(value.cluster_cuts)) {
        for (const cluster of cut.clusters) {
          cluster.representative = policy
            ? cluster.tickers.includes("CCC")
              ? "CCC"
              : cluster.tickers.includes("AAA")
                ? "AAA"
                : null
            : cluster.tickers.length === 1 && cluster.tickers[0] === "CCC"
              ? "CCC"
              : null;
        }
      }
      expect(validatePersistedExploreResult(value)).toBe(true);
      const before = JSON.stringify(value);
      render(<ExploreContent result={value} loading={false} run={vi.fn()} />);
      expect(screen.getByRole("cell", { name: /AAA.*Synthetic AAA/ })).toBeInTheDocument();
      const partial = screen.getByRole("cell", { name: /CCC.*Synthetic CCC/ });
      fireEvent.click(within(partial).getByRole("button", { name: /Information/ }));
      expect(screen.getByRole("tooltip")).toHaveTextContent(
        "Largest among ETFs with reported AUM."
      );
      expect(screen.queryByText("No clear largest ETF")).not.toBeInTheDocument();
      fireEvent.change(screen.getByRole("slider", { name: "Inspect clusters", exact: true }), {
        target: { value: "1" },
      });
      expect(screen.getByRole("cell", { name: /CCC.*Synthetic CCC/ })).toBeInTheDocument();
      expect(JSON.stringify(value)).toBe(before);
    }
  );

  it("validates the new ranking policy, including exact ties, without accepting lower winners", () => {
    const value = etfAumExploreResultFixture();
    value.representative_selection.ranking_policy = "largest_available_reported";
    const observations = value.representative_selection.observations;
    observations.AAA = { ...observations.BBB };
    expect(validatePersistedExploreResult(value)).toBe(false);
    for (const cut of Object.values(value.cluster_cuts)) {
      for (const cluster of cut.clusters) {
        if (cluster.tickers.includes("AAA")) cluster.representative = "AAA";
      }
    }
    expect(validatePersistedExploreResult(value)).toBe(true);
    value.cluster_cuts[1].clusters[0].representative = "DDD";
    expect(validatePersistedExploreResult(value)).toBe(false);
    value.cluster_cuts[1].clusters[0].representative = "AAA";
    value.representative_selection.ranking_policy = "unknown";
    expect(validatePersistedExploreResult(value)).toBe(false);
  });

  it("binds the representative evidence to the explicit server request", () => {
    const value = fundAssetsExploreResultFixture();
    value.provenance = { request: { representative_method: "market_cap" } };
    expect(validatePersistedExploreResult(value)).toBe(true);
    value.provenance.request.representative_method = "correlation";
    expect(validatePersistedExploreResult(value)).toBe(false);
    delete value.representative_selection;
    expect(validatePersistedExploreResult(value)).toBe(true);
    value.provenance.request.representative_method = "market_cap";
    expect(validatePersistedExploreResult(value)).toBe(false);
    value.provenance.request.representative_method = null;
    expect(validatePersistedExploreResult(value)).toBe(false);
  });

  it("preserves a fund-size snapshot and checks winners for every cut", () => {
    const value = fundAssetsExploreResultFixture();
    expect(validatePersistedExploreResult(value)).toBe(true);
    value.cluster_cuts[1].clusters[0].representative = "AAA";
    expect(validatePersistedExploreResult(value)).toBe(false);
  });

  it.each([
    (v) => {
      v.representative_selection = null;
    },
    (v) => {
      v.representative_selection.currency = "EUR";
    },
    (v) => {
      v.representative_selection.provider = "sharadar";
    },
    (v) => {
      v.representative_selection.observations.AAA.value = -1;
    },
    (v) => {
      v.representative_selection.observations.AAA.retrieved_at = "yesterday";
    },
    (v) => {
      delete v.representative_selection.observations.AAA;
    },
    (v) => {
      v.cluster_cuts = { 1: null };
    },
  ])("rejects malformed fund-size evidence without throwing", (mutate) => {
    const value = fundAssetsExploreResultFixture();
    mutate(value);
    expect(validatePersistedExploreResult(value)).toBe(false);
  });

  it("requires no winner when any group member has unknown size", () => {
    const value = fundAssetsExploreResultFixture();
    value.representative_selection.observations.AAA = {
      value: null,
      retrieved_at: null,
      status: "missing_assets",
    };
    expect(validatePersistedExploreResult(value)).toBe(false);
    for (const cut of Object.values(value.cluster_cuts)) {
      for (const cluster of cut.clusters) {
        if (cluster.tickers.includes("AAA")) cluster.representative = null;
      }
    }
    expect(validatePersistedExploreResult(value)).toBe(true);
  });

  it("renders the proxy basis, follows the cut and preserves legacy medoid labels", () => {
    const value = fundAssetsExploreResultFixture();
    const { rerender } = render(<ExploreContent result={value} loading={false} run={vi.fn()} />);
    const table = screen
      .getByRole("columnheader", { name: /Market Cap \(proxy\)/ })
      .closest("table");
    expect(within(table).getByText("BBB")).toBeInTheDocument();
    expect(within(table).getByText("DDD")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "1" } });
    expect(within(table).getByText("BBB")).toBeInTheDocument();
    expect(within(table).queryByText("DDD")).not.toBeInTheDocument();
    rerender(<ExploreContent result={exploreResultFixture()} loading={false} run={vi.fn()} />);
    expect(
      screen.getByRole("columnheader", { name: /Correlation representative/ })
    ).toBeInTheDocument();
  });

  it("validates additive cuts and keeps legacy shapes readable", () => {
    const value = exploreResultFixture();
    expect(validatePersistedExploreResult(value)).toBe(true);
    delete value.cluster_cuts;
    expect(validatePersistedExploreResult(value)).toBe(true);
  });

  it.each([
    (v) => {
      v.cluster_cuts = [];
    },
    (v) => {
      v.cluster_cuts[2].clusters[0] = null;
    },
    (v) => {
      v.cluster_cuts[2].clusters[0].tickers = ["MISSING"];
    },
    (v) => {
      v.cluster_cuts[2].clusters[0].avg_volatility = -1;
    },
    (v) => {
      v.cluster_cuts[2].stability.co_association_matrix[0] = null;
    },
    (v) => {
      v.cluster_cuts[2].stability.co_association_matrix[0][0] = 2;
    },
    (v) => {
      delete v.cluster_cuts[2];
    },
    (v) => {
      v.cluster_cuts[2].silhouette_per_ticker.AAA = null;
    },
  ])("rejects malformed cut data without throwing", (mutate) => {
    const value = exploreResultFixture();
    mutate(value);
    expect(validatePersistedExploreResult(value)).toBe(false);
  });

  it("does not let asynchronous legacy hydration overwrite a newly cleared result", async () => {
    localStorage.setItem(
      "meridian:portfolio:result:explore",
      JSON.stringify(exploreResultFixture())
    );
    const { result } = renderHook(() => useExploreResult());
    act(() => result.current[1](null));
    await waitFor(() => expect(result.current[2].persistenceIssue).toBeNull());
    expect(result.current[0]).toBeNull();
  });

  it("keeps a full current result and exposes storage failure when IndexedDB is unavailable", async () => {
    const fixture = exploreResultFixture();
    const { result } = renderHook(() => useExploreResult());
    act(() => result.current[1](fixture));
    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("storage"));
    expect(result.current[0]).toBe(fixture);
    expect(JSON.parse(localStorage.getItem("meridian:portfolio:result:explore")).status).toBe(
      "pending"
    );
  });

  it("revokes an async supplement as soon as a peer replacement read starts", async () => {
    const key = "meridian:portfolio:result:explore";
    localStorage.setItem(key, JSON.stringify(exploreResultFixture()));
    const { result } = renderHook(() => useExploreResult());
    await waitFor(() => expect(result.current[0]?.n_clusters).toBe(2));
    const publish = result.current[2].captureUpdate();
    const pending = JSON.stringify({
      _explore_cache: 1,
      revision: "peer-generation",
      status: "pending",
    });
    localStorage.setItem(key, pending);
    act(() => window.dispatchEvent(new window.StorageEvent("storage", { key, newValue: pending })));
    let accepted;
    act(() => {
      accepted = publish((current) => ({ ...current, representative_assets: {} }));
    });
    expect(accepted).toBe(false);
    expect(localStorage.getItem(key)).toBe(pending);
    expect(result.current[0]).not.toHaveProperty("representative_assets");
    await waitFor(() => expect(result.current[2].persistenceIssue).toBe("incomplete"));
  });
});
