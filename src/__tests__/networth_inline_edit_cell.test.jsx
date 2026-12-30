import { useState } from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import { InlineEditCell } from "../features/networth/NetWorthContent";

beforeEach(() => cleanup());

function renderEditing(extra = {}) {
  const onCommit = vi.fn();
  const setEditingCell = vi.fn();
  const utils = render(
    <InlineEditCell
      value="Synthetic Broker Active"
      cellKey="acct-0-name"
      editingCell={{ key: "acct-0-name" }}
      setEditingCell={setEditingCell}
      onCommit={onCommit}
      {...extra}
    />
  );
  return { ...utils, onCommit, setEditingCell };
}

describe("InlineEditCell blur behavior", () => {
  it("opens seeded with the current value when edit mode is entered externally (TD path)", () => {
    const { getByRole } = renderEditing();
    expect(getByRole("textbox").value).toBe("Synthetic Broker Active");
  });

  it("keeps the name on blur with no typing without invoking a write", () => {
    const { getByRole, onCommit, setEditingCell } = renderEditing();
    fireEvent.blur(getByRole("textbox"));
    expect(onCommit).not.toHaveBeenCalled();
    expect(setEditingCell).toHaveBeenCalledWith(null);
  });

  it("does not write an untouched numeric value through a string-valued input", () => {
    const { getByRole, onCommit } = renderEditing({ value: 2400.125 });
    fireEvent.blur(getByRole("textbox"));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("reverts (no commit) when the field is cleared and blurred", () => {
    const { getByRole, onCommit, setEditingCell } = renderEditing();
    fireEvent.change(getByRole("textbox"), { target: { value: "   " } });
    fireEvent.blur(getByRole("textbox"));
    expect(onCommit).not.toHaveBeenCalled();
    expect(setEditingCell).toHaveBeenCalledWith(null);
  });

  it("commits a typed rename on blur", () => {
    const { getByRole, onCommit } = renderEditing();
    fireEvent.change(getByRole("textbox"), { target: { value: "Synthetic Broker Passive" } });
    fireEvent.blur(getByRole("textbox"));
    expect(onCommit).toHaveBeenCalledWith("Synthetic Broker Passive");
  });

  it("syncs the draft when value changes externally before editing", () => {
    const { getByRole, rerender } = renderEditing({ editingCell: null, value: "First" });
    rerender(
      <InlineEditCell
        value="Second"
        cellKey="acct-0-name"
        editingCell={{ key: "acct-0-name" }}
        setEditingCell={() => {}}
        onCommit={() => {}}
      />
    );
    expect(getByRole("textbox").value).toBe("Second");
  });
});

function StatefulCell({ onCommit }) {
  const [editingCell, setEditingCell] = useState(null);
  return (
    <InlineEditCell
      value={100}
      cellKey="acct-0-value"
      editingCell={editingCell}
      setEditingCell={setEditingCell}
      onCommit={onCommit}
      parseValue={Number}
      ariaLabel="Synthetic value"
    />
  );
}

describe("InlineEditCell focus", () => {
  it("returns focus to the cell after Enter or Escape", () => {
    const onCommit = vi.fn();
    const { getByRole } = render(<StatefulCell onCommit={onCommit} />);
    fireEvent.click(getByRole("button", { name: "Synthetic value" }));
    fireEvent.change(getByRole("textbox"), { target: { value: "120" } });
    fireEvent.keyDown(getByRole("textbox"), { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith(120);
    expect(getByRole("button", { name: "Synthetic value" })).toHaveFocus();

    fireEvent.click(getByRole("button", { name: "Synthetic value" }));
    fireEvent.keyDown(getByRole("textbox"), { key: "Escape" });
    expect(getByRole("button", { name: "Synthetic value" })).toHaveFocus();
  });
});
