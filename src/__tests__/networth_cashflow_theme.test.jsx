import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CashflowEditor from "../features/networth/CashflowEditor";
import { C, applyTheme, hexToRgb } from "../theme";
import { installLocalStorage } from "./helpers/installLocalStorage";

const rgb = (hex) => `rgb(${hexToRgb(hex).join(", ")})`;

function editor() {
  return (
    <CashflowEditor
      snapshot={{
        id: "snap-2",
        date: "2026-02-28",
        cashflows: [{ id: "flow-1", date: "2026-02-15", amount: 10, currency: "EUR" }],
      }}
      snapIdx={1}
      periodStartDate="2026-01-31"
      baseCurrency="EUR"
      displayCurrencies={["EUR"]}
      persons={[]}
      addCashflow={vi.fn()}
      updateCashflow={vi.fn()}
      removeCashflow={vi.fn()}
    />
  );
}

beforeEach(() => {
  applyTheme("rose-pine");
  installLocalStorage();
  localStorage.setItem("meridian:networth:layout:cashflowExpanded", "true");
});

afterEach(() => {
  cleanup();
  applyTheme("rose-pine");
});

it("repaints the cashflow table and inputs after a live theme switch", () => {
  const view = render(editor());
  applyTheme("dawn");
  view.rerender(editor());

  expect(screen.getByRole("columnheader", { name: "Date" }).style.color).toBe(rgb(C.muted));
  const note = screen.getByRole("textbox", { name: "Note" });
  expect(note.style.background).toBe(rgb(C.inputBg));
  expect(note.style.color).toBe(rgb(C.text));
  expect(screen.getByRole("combobox", { name: "Cur" }).style.background).toBe(rgb(C.inputBg));
});
