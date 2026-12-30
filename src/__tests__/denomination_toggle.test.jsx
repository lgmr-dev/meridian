import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import DenominationToggle from "../components/ui/DenominationToggle";
import useDenomination from "../hooks/useDenomination";

const KEY = "meridian:denomination";

function installLocalStorage() {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

function Harness() {
  const [denomination, setDenomination] = useDenomination();
  return (
    <>
      <div data-testid="denomination-value">{denomination}</div>
      <DenominationToggle value={denomination} onChange={setDenomination} />
    </>
  );
}

describe("DenominationToggle", () => {
  beforeEach(() => {
    installLocalStorage();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("defaults to USD and persists across remounts", async () => {
    const { unmount } = render(<Harness />);

    expect(screen.getByTestId("denomination-value")).toHaveTextContent("USD");
    expect(screen.getByRole("button", { name: "USD" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "EUR" }));

    await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY))).toBe("EUR"));
    unmount();

    render(<Harness />);
    expect(screen.getByTestId("denomination-value")).toHaveTextContent("EUR");
    expect(screen.getByRole("button", { name: "EUR" })).toHaveAttribute("aria-pressed", "true");
  });

  it("falls back to USD for an unknown stored value", () => {
    localStorage.setItem(KEY, JSON.stringify("foo"));

    render(<Harness />);

    expect(screen.getByTestId("denomination-value")).toHaveTextContent("USD");
    expect(screen.getByRole("button", { name: "USD" })).toHaveAttribute("aria-pressed", "true");
  });
});
