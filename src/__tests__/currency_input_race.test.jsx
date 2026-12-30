import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CurrencyInput, DisplayCurrencies } from "../components/ui/CurrencyInput";
import { validateCurrency } from "../utils/fetchFxRate";

vi.mock("../utils/fetchFxRate", () => ({
  validateCurrency: vi.fn(),
}));

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  validateCurrency.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("currency validation identity", () => {
  it("commits only the latest CurrencyInput validation response", async () => {
    const usd = deferred();
    const jpy = deferred();
    validateCurrency.mockImplementation((code) => (code === "USD" ? usd.promise : jpy.promise));
    const onChange = vi.fn();
    render(<CurrencyInput value="EUR" onChange={onChange} ariaLabel="Base currency" />);
    const input = screen.getByRole("textbox");

    fireEvent.change(input, { target: { value: "USD" } });
    await act(async () => vi.advanceTimersByTime(600));
    fireEvent.change(input, { target: { value: "JPY" } });
    await act(async () => vi.advanceTimersByTime(600));
    await act(async () => jpy.resolve("valid"));
    await act(async () => usd.resolve("valid"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("JPY");
  });

  it("does not commit a DisplayCurrencies response after the canonical list changes", async () => {
    const usd = deferred();
    validateCurrency.mockReturnValue(usd.promise);
    const onChange = vi.fn();
    const view = render(
      <DisplayCurrencies
        currencies={["EUR"]}
        onChange={onChange}
        inputAriaLabel="Display currencies"
        addAriaLabel="Add display currency"
      />
    );

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "USD" } });
    fireEvent.click(screen.getByRole("button", { name: "Add display currency" }));
    view.rerender(
      <DisplayCurrencies
        currencies={["EUR", "JPY"]}
        onChange={onChange}
        inputAriaLabel="Display currencies"
        addAriaLabel="Add display currency"
      />
    );
    await act(async () => usd.resolve("valid"));

    expect(onChange).not.toHaveBeenCalled();
    const addButton = screen.getByRole("button", { name: "Add display currency" });
    expect(addButton).toBeEnabled();

    fireEvent.click(addButton);
    await act(async () => Promise.resolve());
    expect(onChange).toHaveBeenCalledWith(["EUR", "JPY", "USD"]);
  });

  it("does not commit after CurrencyInput unmount", async () => {
    const usd = deferred();
    validateCurrency.mockReturnValue(usd.promise);
    const onChange = vi.fn();
    const view = render(
      <CurrencyInput value="EUR" onChange={onChange} ariaLabel="Base currency" />
    );

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "USD" } });
    await act(async () => vi.advanceTimersByTime(600));
    view.unmount();
    await act(async () => usd.resolve("valid"));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("associates an invalid-currency diagnostic with its named input", async () => {
    validateCurrency.mockResolvedValue("invalid");
    render(<CurrencyInput value="EUR" onChange={vi.fn()} ariaLabel="Base currency" />);
    const input = screen.getByRole("textbox", { name: "Base currency" });

    fireEvent.change(input, { target: { value: "ZZZ" } });
    await act(async () => vi.advanceTimersByTime(600));
    await act(async () => Promise.resolve());

    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Unknown currency");
  });
});
