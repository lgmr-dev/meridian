import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ImportReviewModal from "../features/budget/ImportReviewModal";
import { C, PALETTES, applyTheme } from "../theme";

const css = (color) => {
  const probe = document.createElement("div");
  probe.style.color = color;
  return probe.style.color;
};

function tx(id, payee) {
  return {
    id,
    date: "2026-05-01",
    bank: "SynthBank",
    payee,
    description: "",
    amount: -10,
    currency: "EUR",
    tag: null,
    note: "",
  };
}

const suggestion = (tag, confidence) => ({
  tag,
  confidence,
  count: 5,
  totalSeen: 6,
  alternatives: [],
});

function modal() {
  return (
    <ImportReviewModal
      open
      onClose={vi.fn()}
      transactions={[tx("c", "READY"), tx("a", "REVIEW"), tx("n", "UNKNOWN")]}
      suggestions={
        new Map([
          ["c", suggestion("Groceries", 0.9)],
          ["a", suggestion("Groceries", 0.7)],
        ])
      }
      availableTags={["Groceries", "Travel"]}
      onApply={vi.fn()}
    />
  );
}

beforeEach(() => {
  applyTheme("rose-pine");
});

afterEach(() => {
  cleanup();
  applyTheme("rose-pine");
});

it("paints every review row from the active theme after a live theme switch", () => {
  const view = render(modal());
  for (const theme of Object.keys(PALETTES)) {
    applyTheme(theme);
    view.rerender(modal());
    for (const payee of ["READY", "REVIEW", "UNKNOWN"]) {
      const select = screen.getByLabelText(`Tag for ${payee}`);
      const row = select.closest(".budget-import-row");
      const edit = row.querySelector(".budget-import-controls button");
      const where = `${theme} ${payee}`;
      expect(row.style.borderColor, where).toBe(css(C.border));
      expect(row.style.backgroundColor, where).toBe(css(C.panel));
      expect(select.style.backgroundColor, where).toBe(css(C.inputBg));
      expect(edit.style.borderColor, where).toBe(css(C.border));
    }
  }
});
