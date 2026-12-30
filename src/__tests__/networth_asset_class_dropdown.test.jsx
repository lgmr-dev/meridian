import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import { AssetClassNameCell } from "../features/networth/AccountDetail";

beforeEach(() => cleanup());

function setup(extra = {}) {
  const onCommit = vi.fn();
  const onCreateNew = vi.fn();
  const utils = render(
    <AssetClassNameCell
      value=""
      availableClasses={["Stocks", "Bonds", "Real Estate"]}
      onCommit={onCommit}
      onCreateNew={onCreateNew}
      editing={true}
      cellKey="ac-1-name"
      editingCell={null}
      setEditingCell={() => {}}
      {...extra}
    />
  );
  return { ...utils, onCommit, onCreateNew };
}

describe("AssetClassNameCell — global-pool dropdown", () => {
  it("commits the chosen pool class without creating a new one", () => {
    const { getByRole, onCommit, onCreateNew } = setup();
    const option = getByRole("option", { name: "Real Estate" });
    fireEvent.change(getByRole("combobox"), { target: { value: option.value } });
    expect(onCommit).toHaveBeenCalledWith("Real Estate");
    expect(onCreateNew).not.toHaveBeenCalled();
  });

  it("reveals a text field on '+ Create…' and creates a canonical new class", () => {
    const { getByRole, onCommit, onCreateNew } = setup();
    const option = getByRole("option", { name: "+ Create…" });
    fireEvent.change(getByRole("combobox"), {
      target: { value: option.value },
    });
    const input = getByRole("textbox");
    fireEvent.change(input, { target: { value: "Commodities" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith("Commodities");
    expect(onCreateNew).toHaveBeenCalledWith("Commodities");
  });

  it("does not re-add an existing pool class when '+ Create…' retypes it (canonical reuse)", () => {
    const { getByRole, onCommit, onCreateNew } = setup();
    const option = getByRole("option", { name: "+ Create…" });
    fireEvent.change(getByRole("combobox"), {
      target: { value: option.value },
    });
    const input = getByRole("textbox");
    fireEvent.change(input, { target: { value: "  stocks " } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith("Stocks");
    expect(onCreateNew).not.toHaveBeenCalled();
  });

  it("preselects the current class when it is already in the pool", () => {
    const { getByRole } = setup({ value: "Bonds" });
    expect(getByRole("option", { name: "Bonds" }).selected).toBe(true);
  });
});
