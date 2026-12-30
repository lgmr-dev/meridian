import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { FxRatesCard } from "../features/networth/NetWorthContent";

afterEach(() => cleanup());

const noop = () => {};

describe("FxRatesCard — two dates always shown", () => {
  it("shows both Last updated (fetch time) and Rates as of (quotation date)", () => {
    const snap = {
      date: "2024-06-15",
      fxRatesFetchedAt: "2026-05-25T10:00:00.000Z",
      fxRates: { "EUR/BRL": { rate: 5.42, date: "2024-06-14" } },
    };
    const { container } = render(
      <FxRatesCard
        snap={snap}
        snapIdx={0}
        refreshFxRates={noop}
        refreshAllFxRates={noop}
        snapshotCount={1}
        fxLoading={false}
        privacy={false}
      />
    );
    expect(container.textContent).toContain("Last updated");
    expect(container.textContent).toContain("Rates as of");
    expect(container.textContent).toMatch(/2024/);
  });

  it("falls back to 'Never refreshed' / em-dash when there is no fetch or dated rate", () => {
    const snap = { date: "2024-06-15", fxRates: { "EUR/BRL": 5.0 } };
    const { container } = render(
      <FxRatesCard
        snap={snap}
        snapIdx={0}
        refreshFxRates={noop}
        refreshAllFxRates={noop}
        snapshotCount={1}
        fxLoading={false}
        privacy={false}
      />
    );
    expect(container.textContent).toContain("Never refreshed");
    expect(container.textContent).toContain("—");
  });
});
