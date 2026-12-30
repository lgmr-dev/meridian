import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyLang } from "../i18n";
import { FxRatesCard, SnapshotNav } from "../features/networth/NetWorthContent";
import { formatPercent } from "../features/networth/formatPercent";

afterEach(() => {
  cleanup();
  applyLang("en");
});

describe("Net Worth round-seventeen regressions", () => {
  it("formats percentages with the selected application locale", () => {
    applyLang("en");
    expect(formatPercent(0.125)).toBe("12.5%");
    applyLang("pt-BR");
    expect(formatPercent(0.125)).toMatch(/^12,5/);
    expect(formatPercent(0.125)).toContain("%");
    expect(formatPercent(null)).toBe("—");
  });

  it("recomputes FX date labels on a live language switch", () => {
    const snap = {
      date: "2024-06-15",
      fxRatesFetchedAt: "2026-05-25T10:00:00.000Z",
      fxRates: { "EUR/BRL": { rate: 5.42, date: "2024-06-14" } },
    };
    const props = {
      snap,
      snapIdx: 0,
      refreshFxRates: vi.fn(),
      refreshAllFxRates: vi.fn(),
      snapshotCount: 1,
      fxLoading: false,
      privacy: false,
    };
    applyLang("en");
    const view = render(<FxRatesCard {...props} />);
    expect(view.container.textContent).toContain("May");

    applyLang("pt-BR");
    view.rerender(<FxRatesCard {...props} />);
    expect(view.container.textContent).not.toContain("May");
    expect(view.container.textContent).toMatch(/mai/i);
  });

  it("focuses snapshot deletion, supports Escape, and restores its opener", async () => {
    const snapshots = [{ id: "snapshot-a", date: "2026-01-31", label: "31/01/2026" }];
    render(
      <SnapshotNav
        snapshots={snapshots}
        viewingIdx={0}
        setViewingIdx={vi.fn()}
        config={{
          cfg: { snapshots },
          duplicateSnapshot: vi.fn(),
          updateSnapshot: vi.fn(),
          deleteSnapshot: vi.fn(),
        }}
        dirtyMap={{}}
      />
    );
    const opener = screen.getByRole("button", { name: "Delete" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Delete" })).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus());
  });
});
