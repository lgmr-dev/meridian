import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import BudgetGroupTypeRepair, {
  budgetGroupTypeRepairs,
} from "../features/budget/BudgetGroupTypeRepair";

it("makes historical classification an explicit, focus-safe draft repair", () => {
  const onChange = vi.fn();
  const repairs = [2000, 2001].map((year) => ({
    year: String(year),
    yearIdentity: `year-${year}`,
    group: { id: `group-${year}`, name: `Archived group ${year}`, type: "unknown" },
  }));
  const { rerender } = render(<BudgetGroupTypeRepair repairs={repairs} onChange={onChange} />);
  const trigger = screen.getByRole("button");
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  fireEvent.click(trigger);
  const first = screen.getAllByRole("combobox")[0];
  first.focus();
  fireEvent.change(first, { target: { value: "expense" } });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(2000, "group-2000", "expense", {
    expectedYearIncarnation: "year-2000",
    expectedGroupType: "unknown",
  });
  rerender(<BudgetGroupTypeRepair repairs={repairs.slice(1)} onChange={onChange} />);
  expect(screen.getByRole("combobox")).toHaveFocus();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "income" } });
  rerender(<BudgetGroupTypeRepair repairs={[]} onChange={onChange} />);
  expect(screen.getByRole("button")).toHaveFocus();
  fireEvent.click(screen.getByRole("button"));
  expect(screen.queryByRole("region")).not.toBeInTheDocument();
  expect(onChange).toHaveBeenCalledTimes(2);
});

it("resolves only group-type issues to stable records without guessing a type", () => {
  const group = { id: "old-group", name: "Historical group", type: "legacy-unknown" };
  const cfg = { years: { 2000: { type: "static", groups: [group] } } };
  const repairs = budgetGroupTypeRepairs(cfg, [
    { code: "group_type", path: "years.2000.groups.0.type" },
    { code: "group_type", path: "years.2000.groups.7.type" },
    { code: "group_type", path: "years.__proto__.groups.0.type" },
    { code: "timestamp_field", path: "years.2000.groups.0.updatedAt" },
  ]);
  expect(repairs).toHaveLength(1);
  expect(repairs[0]).toMatchObject({ year: "2000", group });
  expect(group.type).toBe("legacy-unknown");
});
