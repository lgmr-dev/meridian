import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ImportTransactionEditor from "../features/budget/ImportTransactionEditor";
import BudgetMonthlyView from "../features/budget/BudgetMonthlyView";
import { applyLang } from "../i18n";

const original = {
  date: "2026-01-05",
  amount: -100,
  currency: "EUR",
  bank: "N26",
  payee: "Shop",
  description: "Receipt",
  note: "",
};
const tx = { ...original, id: "reviewed", amount: -90, importSource: original };

afterEach(() => {
  cleanup();
  applyLang("en");
});

it.each([
  ["en", "Source versions differ (2)", "Original record"],
  ["pt-BR", "Versões de origem diferentes (2)", "Registro original"],
])(
  "discloses conflicting originals without claiming one is authoritative in %s",
  (lang, label, oldLabel) => {
    applyLang(lang);
    const conflicting = {
      ...tx,
      importSourceEvidence: [{ source: original }, { source: { ...original, amount: -120 } }],
    };
    render(
      <ImportTransactionEditor tx={conflicting} lang={lang} onChange={vi.fn()} onUndo={vi.fn()} />
    );
    expect(screen.getByText(label).tagName).toBe("SUMMARY");
    expect(screen.queryByText(new RegExp(`${oldLabel}:`))).not.toBeInTheDocument();
    const details = screen.getByText(label).closest("details");
    expect(details.querySelectorAll("li")).toHaveLength(2);
    expect(details.textContent).toContain(lang === "en" ? "-100.00" : "-100,00");
    expect(details.textContent).toContain(lang === "en" ? "-120.00" : "-120,00");
    expect(
      screen.getByRole("textbox", {
        name: lang === "en" ? "Budget amount (EUR)" : "Valor no orçamento (EUR)",
      })
    ).toHaveValue("-90");
  }
);

it("keeps ordinary source display quiet and deduplicates identical snapshots", () => {
  render(
    <ImportTransactionEditor
      tx={{ ...tx, importSourceEvidence: [{ source: original }] }}
      lang="en"
      onChange={vi.fn()}
      onUndo={vi.fn()}
    />
  );
  expect(screen.getByText(/Original record:/)).toBeInTheDocument();
  expect(document.querySelector("details")).toBeNull();
});

it("marks conflicting evidence in Monthly even when the chosen source equals the effective amount", () => {
  const transaction = {
    ...tx,
    amount: -100,
    importSourceEvidence: [{ source: original }, { source: { ...original, amount: -120 } }],
  };
  const yearData = {
    type: "dynamic",
    groups: [],
    months: { 1: { transactions: [transaction], manualEntries: {} } },
  };
  render(
    <BudgetMonthlyView
      config={{
        cfg: { baseCurrency: "EUR", fxRates: {}, fxRatesByDate: {}, availableTags: [] },
        updateTransaction: vi.fn(),
        removeTransaction: vi.fn(),
      }}
      year={2026}
      yearData={yearData}
      selectedMonth={1}
      setSelectedMonth={vi.fn()}
    />
  );
  expect(screen.getByText("Source versions differ (2)")).toBeInTheDocument();
  expect(screen.queryByText(/Original record:/)).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("-100");
});
