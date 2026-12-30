import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import InlineSelector from "../components/ui/InlineSelector";

const OPTIONS = [
  { value: "EUR", label: "Euro" },
  { value: "USD", label: "US Dollar" },
];

function openSelector(onChange = vi.fn()) {
  render(<InlineSelector value="EUR" options={OPTIONS} onChange={onChange} />);
  const trigger = screen.getByRole("button", { name: "Euro" });
  trigger.focus();
  fireEvent.click(trigger);
  const option = screen.getByRole("button", { name: "US Dollar" });
  option.focus();
  return { trigger, option, onChange };
}

afterEach(cleanup);

describe("InlineSelector focus", () => {
  it("returns focus to the trigger when Escape closes the menu", () => {
    const { trigger, option } = openSelector();

    fireEvent.keyDown(option, { key: "Escape" });

    expect(screen.queryByRole("button", { name: "US Dollar" })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to the trigger after a selection", () => {
    const { trigger, option, onChange } = openSelector();

    fireEvent.click(option);

    expect(onChange).toHaveBeenCalledWith("USD");
    expect(screen.queryByRole("button", { name: "US Dollar" })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes the menu when Tab moves focus out of it", () => {
    render(
      <>
        <InlineSelector value="EUR" options={OPTIONS} onChange={vi.fn()} />
        <button type="button">Next control</button>
      </>
    );
    const trigger = screen.getByRole("button", { name: "Euro" });
    trigger.focus();
    fireEvent.click(trigger);
    screen.getByRole("button", { name: "US Dollar" }).focus();

    act(() => screen.getByRole("button", { name: "Next control" }).focus());

    expect(screen.queryByRole("button", { name: "US Dollar" })).not.toBeInTheDocument();
  });
});
