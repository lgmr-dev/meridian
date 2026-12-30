import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import PeriodNavigationButton from "../components/ui/PeriodNavigationButton";
import { SnapshotNav } from "../features/networth/NetWorthContent";

describe("period navigation", () => {
  it.each(["previous", "next"])("renders a named, font-independent %s button", (direction) => {
    const onClick = vi.fn();
    render(<PeriodNavigationButton direction={direction} label={direction} onClick={onClick} />);
    const button = screen.getByRole("button", { name: direction });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveTextContent(/^$/);
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  function snapshots(count) {
    return Array.from({ length: count }, (_, index) => ({
      id: `snapshot-${index}`,
      date: `2026-0${index + 1}-15`,
      label: `15/0${index + 1}/2026`,
      accounts: [],
      cashflows: [],
    }));
  }

  function Navigation({ records }) {
    const [index, setIndex] = useState(null);
    return (
      <SnapshotNav
        snapshots={records}
        viewingIdx={index}
        setViewingIdx={setIndex}
        config={{ cfg: { snapshots: records } }}
        dirtyMap={{}}
      />
    );
  }

  it("omits arrows when no snapshots exist", () => {
    render(<Navigation records={[]} />);
    expect(screen.queryByRole("button", { name: "Previous snapshot" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next snapshot" })).toBeNull();
  });

  it("disables both arrows for a single snapshot", () => {
    render(<Navigation records={snapshots(1)} />);
    expect(screen.getByRole("button", { name: "Previous snapshot" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next snapshot" })).toBeDisabled();
  });

  it("navigates real snapshots without changing their records", () => {
    const records = snapshots(3);
    const original = globalThis.structuredClone(records);
    render(<Navigation records={records} />);
    const previous = screen.getByRole("button", { name: "Previous snapshot" });
    const next = screen.getByRole("button", { name: "Next snapshot" });
    expect(previous.querySelector("svg")).not.toBeNull();
    expect(next).toBeDisabled();
    fireEvent.click(previous);
    expect(screen.getByText("15/02/2026")).toBeVisible();
    fireEvent.click(previous);
    expect(previous).toBeDisabled();
    fireEvent.click(next);
    fireEvent.click(next);
    expect(screen.getByText("15/03/2026")).toBeVisible();
    expect(next).toBeDisabled();
    expect(records).toEqual(original);
  });
});
