import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import ResizableSidebar from "../components/ui/ResizableSidebar";

describe("ResizableSidebar", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  });

  it("exposes bounded keyboard resize semantics", () => {
    localStorage.setItem("test:sidebar", JSON.stringify("malformed"));
    render(
      <ResizableSidebar defaultWidth={300} minWidth={240} maxWidth={500} persistKey="test:sidebar">
        content
      </ResizableSidebar>
    );

    const separator = screen.getByRole("separator", { name: "Resize sidebar" });
    expect(separator).toHaveAttribute("aria-valuenow", "300");
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator).toHaveAttribute("aria-valuenow", "308");
    fireEvent.keyDown(separator, { key: "End" });
    expect(separator).toHaveAttribute("aria-valuenow", "500");
  });

  it("restores global drag styles when unmounted mid-drag", () => {
    document.body.style.cursor = "wait";
    document.body.style.userSelect = "text";
    const { unmount } = render(
      <ResizableSidebar defaultWidth={300} persistKey="test:sidebar">
        content
      </ResizableSidebar>
    );

    fireEvent.mouseDown(screen.getByRole("separator", { name: "Resize sidebar" }), {
      clientX: 300,
    });
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    unmount();

    expect(document.body.style.cursor).toBe("wait");
    expect(document.body.style.userSelect).toBe("text");
  });
});
