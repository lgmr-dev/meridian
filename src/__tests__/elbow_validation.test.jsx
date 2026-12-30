import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { applyLang } from "../i18n";
import ElbowValidationChart from "../features/strategy/ElbowValidationChart";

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

function evidence() {
  return {
    hierarchyDiagnostic: {
      k_values: Array.from({ length: 10 }, (_, index) => index + 1),
      log_wk: [10, 7.2, 5.5, 4.8, 4.5, 4.3, 4.15, 4.05, 3.98, 3.92],
      elbow_diagnostic: {
        candidate_k: 4,
        strength: 0.5219298245614035,
        cap_audit: [
          { max_k: 8, candidate_k: 3, strength: 0.47058823529411764, location_agrees: true },
          { max_k: 10, candidate_k: 4, strength: 0.5219298245614035, location_agrees: true },
        ],
        cap_stable: true,
        eligible_for_bootstrap: true,
      },
    },
    elbowValidation: {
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
    },
  };
}

describe("Explore hierarchy Monte Carlo evidence", () => {
  afterEach(() => applyLang("en"));

  it("renders the bend, candidate distribution, and search-cap audit accessibly", () => {
    render(<ElbowValidationChart {...evidence()} />);

    const bendTable = screen.getByRole("table", {
      name: "Elbow bend diagnostic. Candidate k=4.",
    });
    expect(within(bendTable).getByRole("row", { name: "4 0.5219" })).toBeInTheDocument();
    const candidateTable = screen.getByRole("table", {
      name: "Cluster-count candidates across bootstrap histories.",
    });
    expect(within(candidateTable).getByRole("row", { name: "4 50" })).toBeInTheDocument();
    expect(within(candidateTable).getByRole("row", { name: "none 10" })).toBeInTheDocument();
    const capTable = screen.getByRole("table", { name: "Nested search-bound audit" });
    expect(within(capTable).getByRole("row", { name: "8 3 true" })).toBeInTheDocument();
  });

  it("rejects internally inconsistent persisted evidence instead of drawing it", () => {
    const props = evidence();
    props.elbowValidation.candidate_counts = { 4: 99 };

    render(<ElbowValidationChart {...props} />);

    expect(
      screen.getByRole("status", { name: "HIERARCHY MONTE CARLO VALIDATION" })
    ).toHaveTextContent("does not contain complete, internally consistent");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("recomputes the nested-cap candidates before trusting persisted evidence", () => {
    const props = evidence();
    props.hierarchyDiagnostic.elbow_diagnostic.cap_audit[0].candidate_k = 4;

    render(<ElbowValidationChart {...props} />);

    expect(
      screen.getByRole("status", { name: "HIERARCHY MONTE CARLO VALIDATION" })
    ).toHaveTextContent("does not contain complete, internally consistent");
  });

  it("renders the inconclusive Monte Carlo status without certifying a count", () => {
    const props = evidence();
    props.elbowValidation = {
      ...props.elbowValidation,
      status: "bootstrap_unstable",
      selected_k: null,
      support_count: 55,
      support_rate: 0.55,
      support_confidence_lower: 0.46,
      monte_carlo_standard_error: Math.sqrt((0.55 * 0.45) / 100),
      candidate_counts: { 4: 55, none: 45 },
    };

    render(<ElbowValidationChart {...props} />);

    expect(screen.getByText(/Dependent-history support is insufficient/)).toBeInTheDocument();
    expect(screen.getByText("55/100 (55.0%)", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("46.0% / 50.0%", { exact: true })).toBeInTheDocument();
  });
});
