import { fireEvent, render, screen } from "@testing-library/react";
import { useId } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ResizableSidebar from "../components/ui/ResizableSidebar";
import useModalFocus from "../components/ui/useModalFocus";
import { applyLang } from "../i18n";
import ReturnsChart from "../features/networth/ReturnsChart";
import VariationChart from "../features/networth/VariationChart";

function installLocalStorage() {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

function setNarrowViewport(matches) {
  window.matchMedia = vi.fn(() => ({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

function FocusFixture({ onClose }) {
  const titleId = useId();
  const ref = useModalFocus({ onClose });
  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
      <h2 id={titleId}>Review import</h2>
      <button type="button">First</button>
      <button type="button">Last</button>
    </div>
  );
}

beforeEach(() => {
  installLocalStorage();
  applyLang("en");
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  setNarrowViewport(false);
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe("Net Worth responsive and keyboard access", () => {
  it("uses a discoverable drawer instead of consuming the phone viewport", () => {
    setNarrowViewport(true);
    render(
      <ResizableSidebar
        responsive
        ariaLabel="Net Worth settings"
        expandLabel="Open Net Worth settings"
        collapseLabel="Close Net Worth settings"
      >
        <div>Settings body</div>
      </ResizableSidebar>
    );

    const launcher = screen.getByRole("button", { name: "Open Net Worth settings" });
    expect(launcher).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("complementary", { name: "Net Worth settings" })).toBeNull();
    fireEvent.click(launcher);
    expect(screen.getByRole("complementary", { name: "Net Worth settings" })).toBeVisible();
    expect(launcher).toHaveAttribute("aria-expanded", "true");
  });

  it("exposes the desktop resize handle as a keyboard separator", () => {
    render(
      <ResizableSidebar
        responsive
        ariaLabel="Net Worth settings"
        resizeLabel="Resize Net Worth settings"
      >
        Settings
      </ResizableSidebar>
    );
    const separator = screen.getByRole("separator", { name: "Resize Net Worth settings" });
    expect(separator).toHaveAttribute("aria-valuenow", "320");
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator).toHaveAttribute("aria-valuenow", "330");
  });

  it("restores the caller's body interaction styles on blur and unmount", () => {
    document.body.style.cursor = "wait";
    document.body.style.userSelect = "text";
    const view = render(
      <ResizableSidebar ariaLabel="Net Worth settings">Settings</ResizableSidebar>
    );
    const separator = screen.getByRole("separator");

    fireEvent.mouseDown(separator, { clientX: 320 });
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");
    fireEvent(window, new window.Event("blur"));
    expect(document.body.style.cursor).toBe("wait");
    expect(document.body.style.userSelect).toBe("text");

    fireEvent.mouseDown(separator, { clientX: 320 });
    view.unmount();
    expect(document.body.style.cursor).toBe("wait");
    expect(document.body.style.userSelect).toBe("text");
  });

  it("traps modal focus, closes on Escape, and restores the opener", () => {
    const onClose = vi.fn();
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const view = render(<FocusFixture onClose={onClose} />);

    const first = screen.getByRole("button", { name: "First" });
    const last = screen.getByRole("button", { name: "Last" });
    expect(first).toHaveFocus();
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("gives realized-performance charts programmatic names", () => {
    const { rerender } = render(
      <VariationChart
        variations={[{ label: "Jan", deltas: { EUR: 10 } }]}
        currency="EUR"
        privacy={false}
        ariaLabel="Net worth change by period"
      />
    );
    expect(screen.getByRole("img", { name: "Net worth change by period" })).toHaveAttribute(
      "aria-description",
      expect.stringContaining("Jan")
    );

    rerender(
      <ReturnsChart
        perPeriod={[
          {
            openDate: "2026-01-01",
            closeDate: "2026-01-31",
            r: 0.02,
            simpleReturn: 0.03,
          },
        ]}
        privacy={false}
        ariaLabel="Cumulative returns"
      />
    );
    expect(screen.getByRole("img", { name: "Cumulative returns" })).toHaveAttribute(
      "aria-description",
      expect.stringContaining("TWR 2.0%")
    );
  });
});
