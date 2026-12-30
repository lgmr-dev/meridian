import {
  seedCanonicalBudget,
  useCanonicalBudgetFixture as useBudgetConfig,
} from "./helpers/budgetHookFixture";
import { useState } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import BudgetContent from "../features/budget/BudgetContent";
import { DEFAULT_BUDGET_CFG, applyBudgetMountMigration } from "../features/budget/useBudgetConfig";
import { migrateBudgetSchema } from "../features/budget/schema";

beforeEach(() => {
  localStorage.clear();
  seedCanonicalBudget(DEFAULT_BUDGET_CFG);
});

function BudgetView({ config }) {
  const [selectedYear, setSelectedYear] = useState(2026);
  const [view, setView] = useState("yearly");
  const [selectedMonth, setSelectedMonth] = useState(1);
  return (
    <>
      <output aria-label="Live years">{config.sortedYears.join(",")}</output>
      <BudgetContent
        {...{
          config,
          selectedYear,
          setSelectedYear,
          view,
          setView,
          selectedMonth,
          setSelectedMonth,
        }}
      />
    </>
  );
}

function App() {
  return <BudgetView config={useBudgetConfig()} />;
}

it("cancels a pending deletion when another tab saves removal of the other year", async () => {
  const cfg = applyBudgetMountMigration(
    migrateBudgetSchema({
      ...JSON.parse(JSON.stringify(DEFAULT_BUDGET_CFG)),
      schemaVersion: 1,
      years: {
        2025: { type: "static", groups: [], values: {} },
        2026: { type: "static", groups: [], values: {} },
      },
    })
  );
  seedCanonicalBudget(cfg);
  render(<App />);
  const peer = renderHook(() => useBudgetConfig());
  fireEvent.click(screen.getByRole("button", { name: "Delete Year", exact: true }));
  expect(screen.getByText("Delete 2026?")).toBeInTheDocument();
  act(() => peer.result.current.deleteYear(2025));
  act(() => peer.result.current.saveDraft());
  expect(
    Object.keys(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview")).years)
  ).toEqual(["2026"]);
  act(() =>
    window.dispatchEvent(
      new window.StorageEvent("storage", {
        key: "meridian:budget-catalog-preview",
        newValue: localStorage.getItem("meridian:budget-catalog-preview"),
      })
    )
  );
  await waitFor(() => expect(screen.getByLabelText("Live years")).toHaveTextContent(/^2026$/));
  expect(screen.queryByText("Delete 2026?")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Yes", exact: true })).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Delete Year", exact: true })
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save", exact: true })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Live years")).toHaveTextContent(/^2026$/);
});

it("rechecks the UI last-year precondition at the current-draft mutation boundary", () => {
  const hook = renderHook(() => useBudgetConfig());
  act(() => hook.result.current.addYear(2026));
  let outcome;
  act(() => {
    outcome = hook.result.current.deleteYear(2026, { preserveLastYear: true });
  });
  expect(outcome).toEqual({ deleted: false, reason: "last_year" });
  expect(hook.result.current.sortedYears).toEqual([2026]);
});

for (const action of ["Save", "Reset"]) {
  it(`keeps ${action} functional for an empty dirty draft`, () => {
    const hook = renderHook(() => useBudgetConfig());
    act(() => hook.result.current.addYear(2026));
    act(() => hook.result.current.saveDraft());
    act(() => hook.result.current.deleteYear(2026));
    expect(hook.result.current.isDirty).toBe(true);
    const view = render(<BudgetView config={hook.result.current} />);
    fireEvent.click(screen.getByRole("button", { name: action, exact: true }));
    view.rerender(<BudgetView config={hook.result.current} />);
    expect(hook.result.current.isDirty).toBe(false);
    expect(hook.result.current.sortedYears).toEqual(action === "Save" ? [] : [2026]);
    expect(
      Object.keys(JSON.parse(localStorage.getItem("meridian:budget-catalog-preview")).years)
    ).toEqual(action === "Save" ? [] : ["2026"]);
    expect(screen.queryByRole("button", { name: "Save", exact: true })).not.toBeInTheDocument();
  });
}
