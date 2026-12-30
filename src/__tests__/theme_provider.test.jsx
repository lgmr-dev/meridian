import { describe, it, expect, beforeEach } from "vitest";
import { fireEvent, render, cleanup } from "@testing-library/react";
import { C, applyTheme } from "../theme";
import { ThemeProvider, useTheme } from "../hooks/useTheme.jsx";

function ThemeProbe({ onSeen }) {
  const { setThemeName } = useTheme();
  return (
    <button
      type="button"
      onClick={() => {
        setThemeName("dawn");
        onSeen(C.bg);
      }}
    >
      Dawn
    </button>
  );
}

describe("ThemeProvider", () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    applyTheme("rose-pine");
  });

  it("applies the selected palette synchronously from the setter", () => {
    let seenDuringClick = null;
    const { getByRole } = render(
      <ThemeProvider>
        <ThemeProbe onSeen={(value) => (seenDuringClick = value)} />
      </ThemeProvider>
    );

    fireEvent.click(getByRole("button", { name: "Dawn" }));

    expect(seenDuringClick).toBe("#faf4ed");
    expect(C.bg).toBe("#faf4ed");
  });
});
