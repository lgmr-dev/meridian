import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ResizableSidebar from "../components/ui/ResizableSidebar";
import { installLocalStorage } from "./helpers/installLocalStorage";

function installMatchMedia(initialMatches) {
  let matches = initialMatches;
  const listeners = new Set();
  window.matchMedia = vi.fn(() => ({
    get matches() {
      return matches;
    },
    media: "(max-width: 767px)",
    addEventListener: (_event, listener) => listeners.add(listener),
    removeEventListener: (_event, listener) => listeners.delete(listener),
  }));
  return (next) => {
    matches = next;
    for (const listener of listeners) listener({ matches: next });
  };
}

beforeEach(() => {
  installLocalStorage();
});

describe("ResizableSidebar narrow layout", () => {
  it.each([
    [1_000_000_000, 500],
    [-1, 240],
    ["420", 320],
    [null, 320],
  ])("repairs malformed persisted desktop width %j to %d", async (stored, expected) => {
    installMatchMedia(false);
    localStorage.setItem("synthetic:sidebar", JSON.stringify(stored));

    render(
      <ResizableSidebar persistKey="synthetic:sidebar">
        <div>Budget controls</div>
      </ResizableSidebar>
    );

    const separator = screen.getByRole("separator", { name: "Resize sidebar" });
    expect(separator).toHaveAttribute("aria-valuenow", String(expected));
    expect(screen.getByText("Budget controls").parentElement.parentElement).toHaveStyle({
      width: `${expected}px`,
    });
    await waitFor(() => {
      expect(localStorage.getItem("synthetic:sidebar")).toBe(JSON.stringify(expected));
    });
  });

  it("uses a 44px modal-drawer affordance and preserves the desktop preference", () => {
    const setNarrow = installMatchMedia(true);
    render(
      <div style={{ position: "relative", width: 390, height: 600 }}>
        <ResizableSidebar persistKey="synthetic:sidebar">
          <div>Budget controls</div>
        </ResizableSidebar>
      </div>
    );

    const open = screen.getByRole("button", { name: "Open settings sidebar" });
    expect(open).toHaveStyle({ width: "44px", minWidth: "44px", height: "44px" });
    expect(localStorage.getItem("synthetic:sidebar:collapsed")).toBeNull();

    fireEvent.click(open);
    expect(screen.getByRole("dialog", { name: "Settings sidebar" })).toBeInTheDocument();
    expect(screen.getByText("Budget controls")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close settings sidebar" }));
    expect(localStorage.getItem("synthetic:sidebar:collapsed")).toBeNull();

    act(() => setNarrow(false));
    expect(screen.getByText("Budget controls")).toBeInTheDocument();
  });
});
