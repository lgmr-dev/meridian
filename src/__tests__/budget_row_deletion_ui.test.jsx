import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import BudgetYearlyTable from "../features/budget/BudgetYearlyTable";
import { useBudgetConfig } from "../features/budget/useBudgetConfig";
import { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { getBudgetLibraryView } from "../features/budget/library";
import { validateBudgetConfig } from "../features/budget/schema";
import { I18nProvider } from "../hooks/useI18n";
import { applyLang } from "../i18n";
import { copy, datasetId, libraryFixture } from "./fixtures/budgetLibrary";

let currentBytes;
beforeEach(() => {
  localStorage.clear();
  act(() => applyLang("en"));
  const fixture = libraryFixture();
  const original = copy(fixture);
  delete original._budgetDataset;
  currentBytes = JSON.stringify(original);
  localStorage.setItem(CURRENT_BUDGET_KEY, currentBytes);
  localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(fixture));
});
afterEach(() => {
  cleanup();
  act(() => applyLang("en"));
});

function mount(year = 2025, lang = "en") {
  localStorage.setItem("meridian:lang", JSON.stringify(lang));
  act(() => applyLang(lang));
  const state = { current: null };
  function Harness({ selectedYear }) {
    const config = useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId);
    state.current = config;
    return (
      <BudgetYearlyTable
        config={{ ...config, libraryView: getBudgetLibraryView(config.cfg) }}
        year={selectedYear}
        yearData={config.cfg.years[selectedYear]}
        stats={config.getYearStats(selectedYear)}
      />
    );
  }
  const ui = render(
    <I18nProvider>
      <Harness selectedYear={year} />
    </I18nProvider>
  );
  return { ui, state, Harness };
}

const rowIds = (config, year) =>
  getBudgetLibraryView(config)
    .placements.filter((entry) => entry.year === String(year))
    .map((entry) => entry.id);
const confirmation = (ui) => within(ui.container.querySelector("[data-confirm-delete]"));

describe("Catalog table X deletes rows and financial entries", () => {
  it.each([
    ["en", 2024, "Essentials", ["expenses", "food", "groceries"]],
    ["en", 2025, "Food", ["food", "groceries"]],
    ["en", 2025, "Groceries", ["groceries"]],
    ["pt-BR", 2024, "Food", ["food", "groceries"]],
    ["pt-BR", 2025, "Essentials", ["expenses", "food", "groceries"]],
  ])("deletes %s %s %s only after confirmation", (lang, year, label, removed) => {
    const { ui, state } = mount(year, lang);
    const before = copy(state.current.cfg);
    const otherYear = year === 2024 ? 2025 : 2024;
    const originalDefinition = getBudgetLibraryView(before).placements.find(
      (entry) => entry.year === String(year) && entry.id === removed[0]
    ).definitionId;
    fireEvent.click(
      ui.getByRole("button", {
        name: `${lang === "en" ? "Delete" : "Excluir"} ${label}`,
        exact: true,
      })
    );
    expect(state.current.cfg).toEqual(before);
    expect(state.current.isDirty).toBe(false);
    const prompt = confirmation(ui);
    expect(ui.container.querySelector("[data-confirm-delete]")).toHaveTextContent(
      /entries|registros|lançamentos/i
    );
    fireEvent.click(
      prompt.getByRole("button", { name: lang === "en" ? "Delete" : "Excluir", exact: true })
    );
    expect(removed.every((id) => !rowIds(state.current.cfg, year).includes(id))).toBe(true);
    const other = copy(state.current.cfg.years[otherYear]);
    for (const group of other.groups) {
      delete group.libraryDefinitionId;
      for (const category of group.categories) {
        delete category.libraryDefinitionId;
        for (const item of category.items) delete item.libraryDefinitionId;
      }
    }
    expect(other).toEqual(before.years[otherYear]);
    expect(
      getBudgetLibraryView(state.current.cfg).definitions.some(
        (entry) => entry.id === originalDefinition
      )
    ).toBe(true);
    if (year === 2024) {
      expect(state.current.cfg.years[year].values).not.toHaveProperty("Groceries");
      expect(state.current.cfg.years[year].values.Payroll).toEqual(
        before.years[year].values.Payroll
      );
    } else {
      expect(state.current.cfg.years[year].months[1].transactions).toEqual([]);
      expect(state.current.cfg.years[year].months[1].manualEntries).toEqual({ Payroll: 1200 });
    }
    expect(state.current.getYearStats(year).totalExpenses.every((amount) => amount === 0)).toBe(
      true
    );
    expect(state.current.isDirty).toBe(true);
    expect(validateBudgetConfig(state.current.cfg)).toEqual([]);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(currentBytes);
  });

  it("deletes the implicit category with its single displayed leaf, without leaving an empty parent", () => {
    const fixture = libraryFixture();
    fixture.years[2025].groups[1].categories[0].name = "Groceries";
    localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(fixture));
    const { ui, state } = mount();
    expect(
      ui.getAllByRole("rowheader").filter((cell) => cell.textContent.includes("Groceries"))
    ).toHaveLength(1);
    fireEvent.click(ui.getByRole("button", { name: "Delete Groceries", exact: true }));
    expect(confirmation(ui).getByText(/category.*entries/i)).toBeVisible();
    fireEvent.click(confirmation(ui).getByRole("button", { name: "Delete", exact: true }));
    expect(state.current.cfg.years[2025].groups[1].categories).toEqual([]);
    expect(state.current.cfg.years[2025].months[1].transactions).toEqual([]);
    expect(rowIds(state.current.cfg, 2025)).toContain("expenses");
  });

  it.each(["cancel", "Escape"])("leaves data clean and restores focus after %s", (method) => {
    const { ui, state } = mount();
    const before = copy(state.current.cfg);
    const trigger = ui.getByRole("button", { name: "Delete Food", exact: true });
    fireEvent.click(trigger);
    const cancel = confirmation(ui).getByRole("button", { name: "Cancel", exact: true });
    expect(cancel).toHaveFocus();
    if (method === "cancel") fireEvent.click(cancel);
    else fireEvent.keyDown(cancel, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(state.current.cfg).toEqual(before);
    expect(state.current.isDirty).toBe(false);
  });

  it("cancels a destructive prompt when a recorded amount changes", () => {
    const { ui, state } = mount();
    fireEvent.click(ui.getByRole("button", { name: "Delete Essentials", exact: true }));
    act(() => state.current.updateTransaction(2025, 1, "bank-row", { amount: -80 }));
    expect(ui.container.querySelector("[data-confirm-delete]")).toBeNull();
    expect(ui.getByRole("status")).toHaveTextContent(/changed|canceled/i);
    expect(rowIds(state.current.cfg, 2025)).toContain("expenses");
    expect(state.current.cfg.years[2025].months[1].transactions[0].amount).toBe(-80);
  });

  it("cancels a destructive prompt when a child is added", () => {
    const { ui, state } = mount();
    fireEvent.click(ui.getByRole("button", { name: "Delete Essentials", exact: true }));
    act(() =>
      state.current.libraryAddPlacement(2025, {
        kind: "item",
        parentId: "food",
        customName: "New child",
      })
    );
    expect(ui.container.querySelector("[data-confirm-delete]")).toBeNull();
    expect(rowIds(state.current.cfg, 2025)).toContain("expenses");
    expect(state.current.cfg.years[2025].groups[1].categories[0].items).toHaveLength(2);
  });

  it("can reset before saving, and a saved deletion survives remount without touching Current", async () => {
    const { ui, state } = mount();
    const before = copy(state.current.cfg);
    const remove = () => {
      fireEvent.click(ui.getByRole("button", { name: "Delete Groceries", exact: true }));
      fireEvent.click(confirmation(ui).getByRole("button", { name: "Delete", exact: true }));
    };
    remove();
    act(() => state.current.resetDraft());
    expect(state.current.cfg).toEqual(before);
    remove();
    act(() => state.current.saveDraft());
    await waitFor(() => expect(state.current.isDirty).toBe(false));
    ui.unmount();
    const restored = mount();
    expect(rowIds(restored.state.current.cfg, 2025)).not.toContain("groceries");
    expect(restored.state.current.cfg.years[2025].months[1].transactions).toEqual([]);
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(currentBytes);
  });
});
