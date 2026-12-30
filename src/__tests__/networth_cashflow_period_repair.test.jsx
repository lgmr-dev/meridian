import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import usePersistedState from "../hooks/usePersistedState";
import { mergeNetWorth } from "../features/networth/persistedMerge";
import CashflowPeriodRepair from "../features/networth/CashflowPeriodRepair";
import {
  applyCashflowPeriodMove,
  planCashflowPeriodMove,
} from "../features/networth/useNetWorthConfig";

const fixture = () => ({
  baseCurrency: "EUR",
  displayCurrencies: ["EUR"],
  snapshots: [
    { id: "open", date: "2099-01-01", accounts: [] },
    { id: "target", date: "2099-02-01", accounts: [] },
    {
      id: "source",
      date: "2099-03-01",
      accounts: [],
      cashflows: [
        {
          id: "flow",
          date: "2099-01-15",
          amount: 125,
          currency: "EUR",
          owner: "Synthetic",
          note: "Example",
        },
      ],
    },
  ],
});

describe("explicit cashflow period recovery", () => {
  it("moves exactly once without changing transaction details or the input", () => {
    const cfg = fixture();
    const before = JSON.stringify(cfg);
    const plan = planCashflowPeriodMove(cfg, "source", "flow");
    const moved = applyCashflowPeriodMove(cfg, plan);
    expect(moved.snapshots[1].cashflows).toEqual(cfg.snapshots[2].cashflows);
    expect(moved.snapshots[2].cashflows).toEqual([]);
    expect(JSON.stringify(cfg)).toBe(before);
    expect(applyCashflowPeriodMove(moved, plan)).toBe(moved);
  });

  it("rejects a stale confirmation", () => {
    const cfg = fixture();
    const plan = planCashflowPeriodMove(cfg, "source", "flow");
    cfg.snapshots[2].cashflows[0].amount = 200;
    expect(applyCashflowPeriodMove(cfg, plan)).toBe(cfg);
  });

  it("rejects a duplicate destination identity", () => {
    const cfg = fixture();
    cfg.snapshots[1].cashflows = [{ ...cfg.snapshots[2].cashflows[0] }];
    expect(planCashflowPeriodMove(cfg, "source", "flow")).toBeNull();
  });

  it.each(["2099-01-01", "2098-12-31", "invalid"])("does not guess a period for %s", (date) => {
    const cfg = fixture();
    cfg.snapshots[2].cashflows[0].date = date;
    expect(planCashflowPeriodMove(cfg, "source", "flow")).toBeNull();
  });

  it("includes the target closing day", () => {
    const cfg = fixture();
    cfg.snapshots[2].cashflows[0].date = "2099-02-01";
    expect(planCashflowPeriodMove(cfg, "source", "flow")?.targetId).toBe("target");
  });

  it("stamps source deletion and survives stale delivery in either merge direction", () => {
    localStorage.clear();
    const cfg = fixture();
    const { result, unmount } = renderHook(() => usePersistedState("meridian:networth", cfg));
    const moved = applyCashflowPeriodMove(cfg, planCashflowPeriodMove(cfg, "source", "flow"));
    act(() => result.current[1](moved));
    const saved = result.current[0];
    for (const restored of [mergeNetWorth(saved, cfg), mergeNetWorth(cfg, saved)]) {
      expect(restored.snapshots.flatMap((snapshot) => snapshot.cashflows || [])).toHaveLength(1);
      expect(restored.snapshots.find((snapshot) => snapshot.id === "target").cashflows[0]).toEqual(
        cfg.snapshots[2].cashflows[0]
      );
    }
    unmount();
  });

  it("requires confirmation and keeps recovery details out of privacy mode", () => {
    let cfg = fixture();
    let calls = 0;
    const config = {
      cfg,
      replacementRevision: 0,
      moveCashflowToPeriod(plan) {
        calls++;
        cfg = applyCashflowPeriodMove(cfg, plan);
        return true;
      },
    };
    const { rerender } = render(<CashflowPeriodRepair config={config} privacy={true} />);
    expect(screen.queryByText(/Synthetic/)).toBeNull();
    rerender(<CashflowPeriodRepair config={config} privacy={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Review period correction" }));
    expect(calls).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Review period correction" }));
    fireEvent.click(screen.getByRole("button", { name: "Move cashflow" }));
    expect(calls).toBe(1);
    expect(cfg.snapshots[2].cashflows).toEqual([]);
  });
});
