import { useMemo, useState } from "react";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BudgetLibrarySidebar from "../features/budget/BudgetLibrarySidebar";
import BudgetLibraryPicker from "../features/budget/BudgetLibraryPicker";
import { budgetLibraryMessages } from "../features/budget/libraryMessages";
import { getBudgetLibraryView, getBudgetLibraryUsageSignature } from "../features/budget/library";
import { getBudgetLibrarySections } from "../features/budget/libraryPresentation";
import { makeBudgetCatalogCategory, makeBudgetCatalogGroup } from "../features/budget/catalog";
import {
  DEFAULT_BUDGET_CFG,
  applyBudgetMountMigration,
  useBudgetConfig,
} from "../features/budget/useBudgetConfig";
import { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { I18nProvider } from "../hooks/useI18n";
import { applyLang } from "../i18n";
import { applyTheme, C } from "../theme";
import { validateBudgetConfig } from "../features/budget/schema";

const copy = (value) => JSON.parse(JSON.stringify(value));
const timestamp = "2025-01-01T00:00:00.000Z";
const datasetId = "11111111-1111-4111-8111-111111111111";
const preferencesKey = `meridian:budget:layout:sidebar:local:${datasetId}`;
let config;

function fixtureYear(year) {
  const expense = makeBudgetCatalogGroup("variable_essentials", {
    id: `expenses-${year}`,
    timestamp,
  });
  expense.categories = [
    makeBudgetCatalogCategory("food.groceries", {
      id: `groceries-${year}`,
      itemId: `groceries-item-${year}`,
      timestamp,
    }),
  ];
  return {
    type: "dynamic",
    groups: [
      expense,
      {
        id: `custom-group-${year}`,
        name: "Custom essentials",
        type: "expense",
        categories: [
          {
            id: `custom-category-${year}`,
            name: "Activities",
            items: [{ id: `custom-item-${year}`, name: "Classes" }],
          },
        ],
      },
    ],
    months: { 1: { transactions: [], manualEntries: { Groceries: -25, Classes: -5 } } },
  };
}

function Harness({ year = 2025, pickerKind, initialDefinitionId, onShow }) {
  const hook = useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId);
  const libraryView = useMemo(() => getBudgetLibraryView(hook.cfg), [hook.cfg]);
  config = { ...hook, libraryView, showLibraryPlacement: onShow };
  const [open, setOpen] = useState(false);
  if (!pickerKind) return <BudgetLibrarySidebar config={config} year={year} />;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open picker
      </button>
      {open && (
        <BudgetLibraryPicker
          config={config}
          year={year}
          kind={pickerKind}
          definitionId={initialDefinitionId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function mount(props = {}, lang = "en") {
  localStorage.setItem("meridian:lang", JSON.stringify(lang));
  act(() => applyLang(lang));
  return render(
    <I18nProvider>
      <Harness {...props} />
    </I18nProvider>
  );
}

function openPicker(kind, lang = "en") {
  const mounted = mount({ pickerKind: kind }, lang);
  const trigger = screen.getByRole("button", { name: "Open picker" });
  trigger.focus();
  fireEvent.click(trigger);
  return { mounted, trigger, labels: budgetLibraryMessages(lang) };
}

const definition = (name, kind) =>
  config.libraryView.definitions.find((entry) => entry.name === name && entry.kind === kind);

const openDetails = () => {
  const topic = screen.getByRole("button", { name: "Other categories", exact: true });
  if (topic.getAttribute("aria-expanded") === "false") fireEvent.click(topic);
};

beforeEach(() => {
  localStorage.clear();
  const baseline = applyBudgetMountMigration({
    ...copy(DEFAULT_BUDGET_CFG),
    schemaVersion: undefined,
    years: { 2024: fixtureYear(2024), 2025: fixtureYear(2025) },
  });
  localStorage.setItem(CURRENT_BUDGET_KEY, JSON.stringify(baseline));
  localStorage.setItem(
    PREVIEW_BUDGET_KEY,
    JSON.stringify({
      ...baseline,
      _budgetDataset: {
        schemaVersion: 1,
        kind: "catalog-preview",
        id: datasetId,
        sourceFingerprint: "a".repeat(64),
        createdAt: timestamp,
      },
    })
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  act(() => applyLang("en"));
  applyTheme("rose-pine");
});

describe("Budget shared-library sidebar", () => {
  it("restores disclosures for the full supported custom-library capacity", () => {
    const expanded = { income: false };
    for (let index = 0; index < 2000; index += 1) {
      const id = `custom:${String(index).padStart(160, "x")}`;
      expanded[`details:${id}`] = true;
      expanded[`locations:${id}`] = true;
    }
    const raw = JSON.stringify({ expanded });
    localStorage.setItem(preferencesKey, raw);
    mount();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Income", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    expect(localStorage.getItem(preferencesKey)).toBe(raw);
    expect(config.isDirty).toBe(false);
  });

  it("loads partial sidebar preferences additively without rewriting them on mount", () => {
    const raw = JSON.stringify({ expanded: { expense: false } });
    localStorage.setItem(preferencesKey, raw);
    mount();
    expect(screen.getByRole("button", { name: "Income", exact: true })).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    expect(screen.getByRole("button", { name: "Expenses", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    expect(screen.getByRole("textbox", { name: "Search library" })).toHaveValue("");
    expect(localStorage.getItem(preferencesKey)).toBe(raw);
    expect(config.isDirty).toBe(false);
  });

  it.each([
    "{",
    "null",
    "[]",
    '{"query":42}',
    '{"expanded":{"income":"false"}}',
    '{"manageLibrary":"yes"}',
  ])("keeps a malformed sidebar cache usable and lets new choices repair it: %s", (raw) => {
    localStorage.setItem(preferencesKey, raw);
    const original = localStorage.getItem(PREVIEW_BUDGET_KEY);
    mount();
    expect(screen.getByRole("alert")).toHaveTextContent(
      budgetLibraryMessages("en").preferencesUnavailable
    );
    expect(localStorage.getItem(preferencesKey)).toBe(raw);
    fireEvent.click(screen.getByRole("button", { name: "Income", exact: true }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(JSON.parse(localStorage.getItem(preferencesKey)).expanded.income).toBe(false);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(original);
  });

  it("reports unavailable preference storage and retries without making a financial edit", () => {
    const original = localStorage.getItem(PREVIEW_BUDGET_KEY);
    const setItem = window.Storage.prototype.setItem;
    let unavailable = true;
    vi.spyOn(window.Storage.prototype, "setItem").mockImplementation(function (key, value) {
      if (key === preferencesKey && unavailable)
        throw new window.DOMException("synthetic quota", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Income", exact: true }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      budgetLibraryMessages("en").preferencesUnavailable
    );
    expect(screen.getByRole("button", { name: "Income", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    expect(warning).toHaveBeenCalledOnce();
    unavailable = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry saving preferences" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(JSON.parse(localStorage.getItem(preferencesKey)).expanded.income).toBe(false);
    expect(config.isDirty).toBe(false);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(original);
  });

  it("uses stable preferences across languages without copying them into a different Budget", () => {
    const mounted = mount();
    fireEvent.click(screen.getByRole("button", { name: "Income", exact: true }));
    mounted.unmount();
    const translated = mount({}, "pt-BR");
    expect(screen.getByRole("button", { name: "Receitas", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    const first = config;
    translated.unmount();
    const sidebar = (id) => (
      <I18nProvider>
        <BudgetLibrarySidebar
          config={{
            ...first,
            datasetId: id,
            cfg: { ...first.cfg, _budgetDataset: { ...first.cfg._budgetDataset, id } },
          }}
          year={2025}
        />
      </I18nProvider>
    );
    const otherId = "22222222-2222-4222-8222-222222222222";
    const switched = render(sidebar(datasetId));
    const before = localStorage.getItem(preferencesKey);
    switched.rerender(sidebar(otherId));
    expect(screen.getByRole("button", { name: "Receitas", exact: true })).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    expect(localStorage.getItem(preferencesKey)).toBe(before);
    switched.rerender(sidebar(datasetId));
    expect(screen.getByRole("button", { name: "Receitas", exact: true })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
  });

  it("restores manual folders after clearing search and preserves preferences across years", () => {
    const mounted = mount();
    const expenses = () => screen.getByRole("button", { name: "Expenses", exact: true });
    fireEvent.click(expenses());
    const search = screen.getByRole("textbox", { name: "Search library" });
    fireEvent.change(search, { target: { value: "Classes" } });
    expect(expenses()).toHaveAttribute("aria-expanded", "true");
    fireEvent.change(search, { target: { value: "" } });
    expect(expenses()).toHaveAttribute("aria-expanded", "false");
    mounted.unmount();
    mount({ year: 2024 });
    expect(expenses()).toHaveAttribute("aria-expanded", "false");
    expect(config.isDirty).toBe(false);
  });

  it("restores sidebar browsing preferences after remount", () => {
    const labels = budgetLibraryMessages("en");
    const original = localStorage.getItem(PREVIEW_BUDGET_KEY);
    const mounted = mount();
    fireEvent.click(screen.getByRole("button", { name: labels.incomeTopics, exact: true }));
    fireEvent.click(screen.getByRole("button", { name: labels.expenseTopics, exact: true }));
    mounted.unmount();
    const restored = mount();
    expect(screen.getByRole("button", { name: labels.incomeTopics, exact: true })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    expect(screen.getByRole("button", { name: labels.expenseTopics, exact: true })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
    fireEvent.change(screen.getByRole("textbox", { name: labels.search }), {
      target: { value: "Classes" },
    });
    fireEvent.click(screen.getByRole("button", { name: labels.manageLibrary }));
    restored.unmount();
    mount();
    expect(screen.getByRole("textbox", { name: labels.search })).toHaveValue("Classes");
    expect(
      screen.getByRole("button", { name: labels.backToYear.replace("{year}", "2025") })
    ).toBeVisible();
    expect(config.isDirty).toBe(false);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(original);
  });

  it("restores nested folders and Show in table disclosures without changing financial state", async () => {
    const original = localStorage.getItem(PREVIEW_BUDGET_KEY);
    const mounted = mount({ onShow: () => {} });
    openDetails();
    const detail = screen.getByRole("button", { name: "Details for Activities", exact: true });
    fireEvent.click(detail);
    const summary = screen.getAllByText("Show in table", { selector: "summary" })[0];
    const disclosure = summary.closest("details");
    disclosure.open = true;
    fireEvent(disclosure, new window.Event("toggle"));
    await waitFor(() => expect(disclosure).toHaveAttribute("open"));
    mounted.unmount();
    mount({ onShow: () => {} });
    expect(
      screen.getByRole("button", { name: "Details for Activities", exact: true })
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getAllByText("Show in table", { selector: "summary" })[0].closest("details")
    ).toHaveAttribute("open");
    expect(config.isDirty).toBe(false);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(original);
  });

  it("persists a Show in table click before the native asynchronous toggle event", () => {
    const original = localStorage.getItem(PREVIEW_BUDGET_KEY);
    const mounted = mount({ onShow: () => {} });
    const summary = screen.getAllByText("Show in table", { selector: "summary" })[0];
    fireEvent.click(summary);
    mounted.unmount();
    mount({ onShow: () => {} });
    expect(
      screen.getAllByText("Show in table", { selector: "summary" })[0].closest("details")
    ).toHaveAttribute("open");
    expect(config.isDirty).toBe(false);
    expect(localStorage.getItem(PREVIEW_BUDGET_KEY)).toBe(original);
  });

  it("contains custom details to their year without duplicate names or retired alias clutter", () => {
    const data = JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY));
    for (const year of ["2024", "2025"]) {
      const item = data.years[year].groups[1].categories[0].items[0];
      item.libraryDefinitionId = `custom:detail-${year}`;
    }
    data.catalogLibrary = {
      version: 1,
      definitions: [
        ...["2024", "2025"].map((year) => ({
          id: `custom:detail-${year}`,
          kind: "item",
          name: "Same person",
          updatedAt: timestamp,
        })),
        {
          id: "custom:retired-alias",
          kind: "item",
          name: "Obsolete alias",
          retired: true,
          updatedAt: timestamp,
        },
      ],
    };
    data.years[2024].groups[1].categories.push({
      ...copy(data.years[2024].groups[1].categories[0]),
      id: "past-only",
      name: "Past business",
      items: [],
    });
    expect(validateBudgetConfig(data)).toEqual([]);
    localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(data));
    const mounted = mount();
    const search = screen.getByRole("textbox", { name: "Search library" });
    fireEvent.change(search, { target: { value: "Same person" } });
    expect(screen.getAllByRole("checkbox", { name: "Same person", exact: true })).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "Same person", exact: true })).toBeChecked();
    expect(screen.queryByText(/custom:detail/)).toBeNull();
    fireEvent.change(search, { target: { value: "Past business" } });
    expect(screen.queryByRole("checkbox", { name: "Past business", exact: true })).toBeNull();
    mounted.rerender(
      <I18nProvider>
        <Harness year={2024} />
      </I18nProvider>
    );
    expect(screen.getByRole("checkbox", { name: "Past business", exact: true })).toBeChecked();
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.queryByRole("button", { name: "Previously hidden", exact: true })).toBeNull();
    expect(config.isDirty).toBe(false);
  });

  it("shows logical selected-year locations without counting the implicit posting leaves", () => {
    const shown = [];
    mount({ onShow: (location) => shown.push(location) });
    let added;
    act(() => {
      added = config.libraryAddPlacement(2025, {
        kind: "category",
        definitionId: "builtin:category:food.groceries",
        parentId: "expenses-2025",
      });
    });
    fireEvent.click(screen.getAllByText("Show in table")[0]);
    const locations = screen.getAllByRole("button", {
      name: /Variable essentials \/ Groceries · Location/,
    });
    expect(locations).toHaveLength(2);
    fireEvent.click(locations[1]);
    expect(shown).toEqual([{ year: "2025", kind: "category", id: added }]);
    expect(screen.queryByText(/Rows in 2025:/)).toBeNull();
  });

  it.each(["en", "pt-BR"])("shows no year placeholder before a Budget year exists: %s", (lang) => {
    const { container } = mount({ year: null }, lang);
    expect(container).not.toHaveTextContent(/\{year\}|null/);
    fireEvent.click(
      screen.getByRole("button", { name: budgetLibraryMessages(lang).manageLibrary })
    );
    expect(container).not.toHaveTextContent(/\{year\}|null/);
  });

  it("keeps the English and Portuguese message contracts aligned", () => {
    const english = budgetLibraryMessages("en");
    const portuguese = budgetLibraryMessages("pt-BR");
    expect(Object.keys(portuguese).sort()).toEqual(Object.keys(english).sort());
  });

  it("deletes an unused custom definition after one confirmation", () => {
    const data = JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY));
    data.catalogLibrary = {
      version: 1,
      definitions: [
        { id: "custom:unused", kind: "category", name: "Unused definition", updatedAt: timestamp },
      ],
    };
    localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(data));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Manage custom library", exact: true }));
    fireEvent.click(
      screen.getByRole("button", { name: "Delete Unused definition from library", exact: true })
    );
    expect(screen.getByText(/has no table rows/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Review affected rows" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete from library" }));
    expect(
      config.cfg.catalogLibrary.definitions.find((entry) => entry.id === "custom:unused").deletedAt
    ).toBeDefined();
    expect(screen.queryByRole("checkbox", { name: "Unused definition", exact: true })).toBeNull();
  });

  it("does not let a double-click skip the second delete confirmation", () => {
    mount();
    openDetails();
    const id = definition("Custom essentials", "group").id;
    fireEvent.click(
      screen.getByRole("button", { name: "Delete Custom essentials from library", exact: true })
    );
    fireEvent.click(screen.getByRole("button", { name: "Review affected rows" }), { detail: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Delete from library" }), { detail: 2 });
    expect(definition("Custom essentials", "group").deletedAt).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Delete from library" }), { detail: 1 });
    expect(
      config.cfg.catalogLibrary.definitions.find((entry) => entry.id === id).deletedAt
    ).toBeDefined();
  });

  it("repaints delete controls when the theme changes", () => {
    const mounted = mount();
    openDetails();
    applyTheme("dawn");
    mounted.rerender(
      <I18nProvider>
        <Harness />
      </I18nProvider>
    );
    expect(
      screen.getByRole("button", { name: "Delete Custom essentials from library", exact: true })
    ).toHaveStyle({ color: C.textDim, borderColor: C.border });
  });

  it.each(["en", "pt-BR"])(
    "%s: opening the library is read-only and defaults cannot be deleted",
    (lang) => {
      mount({}, lang);
      const labels = budgetLibraryMessages(lang);
      expect(config.isDirty).toBe(false);
      expect(config.cfg.catalogLibrary).toBeUndefined();
      const groceries = lang === "en" ? "Groceries" : "Supermercado";
      expect(screen.getByRole("checkbox", { name: groceries, exact: true })).toBeChecked();
      expect(
        screen.queryByRole("button", { name: `${labels.confirmDelete} ${groceries}`, exact: true })
      ).toBeNull();
      expect(screen.getByRole("textbox", { name: labels.search })).toBeVisible();
    }
  );

  it("deletes selected-year purpose twins only after confirmation and leaves Current and other years untouched", () => {
    mount();
    const before = [config.getYearStats(2024), config.getYearStats(2025)];
    const original = localStorage.getItem(CURRENT_BUDGET_KEY);
    fireEvent.click(screen.getByRole("checkbox", { name: "Groceries", exact: true }));
    expect([config.getYearStats(2024), config.getYearStats(2025)]).toEqual(before);
    expect(screen.getByText("Rows: 2. Entries: 1. Year: 2025. Totals may change.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Delete", exact: true }));
    expect(config.libraryView.placements.some((entry) => entry.id === "groceries-2025")).toBe(
      false
    );
    expect(config.libraryView.placements.some((entry) => entry.id === "groceries-item-2025")).toBe(
      false
    );
    expect(config.getYearStats(2024)).toEqual(before[0]);
    expect(config.cfg.years[2025].months[1].manualEntries).toEqual({ Classes: -5 });
    expect(screen.getByRole("checkbox", { name: "Groceries", exact: true })).not.toBeChecked();
    expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(original);
  });

  it("offers explicit Show existing for old hidden repeated placements without changing amounts", () => {
    mount();
    let second;
    act(() => {
      second = config.libraryAddPlacement(2025, {
        kind: "category",
        definitionId: "builtin:category:food.groceries",
        parentId: "expenses-2025",
      });
    });
    act(() => config.librarySetPlacementVisible(2025, "category", second, false));
    const before = copy(config.cfg.years);
    const checkbox = screen.getByRole("checkbox", { name: "Groceries", exact: true });
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/Hidden in 2025/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show existing Groceries", exact: true }));
    expect(screen.getByRole("checkbox", { name: "Groceries", exact: true })).toBeChecked();
    expect(screen.queryByText(/Rows in 2025:/)).toBeNull();
    expect(screen.queryByText(/Hidden in 2025/)).toBeNull();
    expect(config.cfg.years[2025].months).toEqual(before[2025].months);
    expect(config.cfg.years[2024]).toEqual(before[2024]);
  });

  it("requires two confirmations to delete a used custom definition and all its entries across years", () => {
    mount();
    openDetails();
    const before = copy(config.cfg);
    const id = definition("Custom essentials", "group").id;
    fireEvent.click(
      screen.getByRole("button", { name: "Delete Custom essentials from library", exact: true })
    );
    expect(
      screen.getByText(
        "Rows to delete: 6. Recorded entries: 2. Years: 2024, 2025. Totals may change."
      )
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Delete from library" })).toBeNull();
    expect(config.cfg).toEqual(before);
    fireEvent.click(screen.getByRole("button", { name: "Review affected rows" }));
    expect(config.cfg).toEqual(before);
    fireEvent.click(screen.getByRole("button", { name: "Delete from library" }));
    expect(
      config.cfg.catalogLibrary.definitions.find((entry) => entry.id === id).deletedAt
    ).toBeDefined();
    for (const year of [2024, 2025])
      expect(config.cfg.years[year].months[1].manualEntries).toEqual({ Groceries: -25 });
    expect(config.libraryView.placements.some((entry) => entry.definitionId === id)).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Show existing Custom essentials", exact: true })
    ).toBeNull();
  });

  it("Escape cancels the second confirmation and restores the trigger focus", () => {
    mount();
    openDetails();
    const before = copy(config.cfg);
    const trigger = screen.getByRole("button", {
      name: "Delete Custom essentials from library",
      exact: true,
    });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Review affected rows" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel", exact: true }), {
      key: "Escape",
    });
    expect(config.cfg).toEqual(before);
    expect(screen.queryByRole("button", { name: "Delete from library" })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("cancels confirmation when another placement changes the affected usage", () => {
    mount();
    openDetails();
    const id = definition("Custom essentials", "group").id;
    fireEvent.click(
      screen.getByRole("button", { name: "Delete Custom essentials from library", exact: true })
    );
    fireEvent.click(screen.getByRole("button", { name: "Review affected rows" }));
    act(() => config.libraryAddPlacement(2025, { kind: "group", definitionId: id }));
    expect(screen.queryByRole("button", { name: "Delete from library" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("This action was canceled");
    expect(
      config.libraryView.definitions.find((entry) => entry.id === id).deletedAt
    ).toBeUndefined();
  });

  it("cancels confirmation when a descendant changes visibility", () => {
    mount();
    openDetails();
    fireEvent.click(
      screen.getByRole("button", { name: "Delete Custom essentials from library", exact: true })
    );
    fireEvent.click(screen.getByRole("button", { name: "Review affected rows" }));
    act(() => config.librarySetPlacementVisible(2025, "item", "custom-item-2025", false));
    expect(screen.queryByRole("button", { name: "Delete from library" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("This action was canceled");
    expect(definition("Custom essentials", "group").deletedAt).toBeUndefined();
  });

  it("checking an absent definition opens an explicit picker without adding a row", () => {
    mount();
    const before = copy(config.cfg);
    fireEvent.click(screen.getByRole("button", { name: "Family & education", exact: true }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pets", exact: true }));
    expect(screen.getByRole("region", { name: "Add category" })).toBeVisible();
    expect(config.cfg).toEqual(before);
    fireEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
    expect(config.cfg).toEqual(before);
  });

  it("presents canonical purposes under Income/Expenses and nests personal details", () => {
    mount();
    const sections = getBudgetLibrarySections(config.libraryView, "en");
    const expenses = sections.find((section) => section.id === "expense");
    const housing = expenses.topics.find((topic) => topic.id === "home");
    expect(
      housing.entries.some((entry) => entry.definition.catalogId === "utilities.household")
    ).toBe(true);
    expect(expenses.topics.some((topic) => topic.id === "utilities")).toBe(false);
    const entries = sections.flatMap((section) => section.topics.flatMap((topic) => topic.entries));
    const groceries = entries.filter((entry) => entry.definition.catalogId === "food.groceries");
    expect(groceries).toHaveLength(1);
    expect(groceries[0].definitionIds).toEqual(
      expect.arrayContaining(["builtin:category:food.groceries", "builtin:item:food.groceries"])
    );
    expect(entries.filter((entry) => entry.definition.builtin)).toHaveLength(35);
    expect(sections.map((section) => section.id)).toEqual(["income", "expense"]);
    expect(entries.filter((entry) => entry.definition.name === "Classes")).toHaveLength(0);
    expect(entries.find((entry) => entry.definition.name === "Activities").details[0].label).toBe(
      "Classes"
    );
    expect(screen.queryByRole("checkbox", { name: "Classes", exact: true })).toBeNull();
    expect(screen.queryByText(/Rows in 2025:/)).toBeNull();
    const groceriesCheckbox = screen.getByRole("checkbox", { name: "Groceries", exact: true });
    expect(groceriesCheckbox).toHaveAccessibleDescription(budgetLibraryMessages("en").builtIn);
  });

  it("searches translated aliases and personal details without writing", () => {
    mount();
    const labels = budgetLibraryMessages("en");
    const search = screen.getByRole("textbox", { name: labels.search });
    fireEvent.change(search, { target: { value: "supermercado" } });
    expect(screen.getAllByRole("checkbox", { name: "Groceries", exact: true })).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "Groceries", exact: true })).toBeChecked();
    fireEvent.change(search, { target: { value: "Classes" } });
    expect(screen.getByRole("checkbox", { name: "Classes", exact: true })).toBeChecked();
    fireEvent.change(search, { target: { value: "not-a-category" } });
    expect(screen.getByRole("status")).toHaveTextContent(labels.empty);
    expect(config.isDirty).toBe(false);
  });

  it("keeps legacy retired records intact until Show existing is explicitly chosen", () => {
    mount();
    const id = definition("Custom essentials", "group").id;
    act(() =>
      config.libraryRetireDefinition(id, true, {
        expectedUsage: getBudgetLibraryUsageSignature(config.cfg, id),
      })
    );
    const before = [config.getYearStats(2024), config.getYearStats(2025)];
    fireEvent.click(screen.getByRole("button", { name: "Previously hidden", exact: true }));
    expect(screen.getByRole("checkbox", { name: "Custom essentials", exact: true })).toBeDisabled();
    expect(
      config.libraryView.placements
        .filter((entry) => entry.definitionId === id)
        .every((entry) => entry.hidden)
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Show existing Custom essentials", exact: true })
    );
    expect(definition("Custom essentials", "group").retired).toBe(false);
    expect([config.getYearStats(2024), config.getYearStats(2025)]).toEqual(before);
    expect(config.libraryView.placements.filter((entry) => entry.definitionId === id)).toHaveLength(
      2
    );
  });

  it("cancels a delete when a recorded amount changes after impact review", () => {
    mount();
    fireEvent.click(screen.getByRole("checkbox", { name: "Groceries", exact: true }));
    act(() => config.updateManualEntry(2025, 1, "Groceries", -90));
    expect(screen.queryByRole("button", { name: "Delete", exact: true })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(budgetLibraryMessages("en").stale);
    expect(config.libraryView.placements.some((entry) => entry.id === "groceries-item-2025")).toBe(
      true
    );
  });

  it.each(["picker", "deletion"])(
    "keeps focus on Year when year navigation closes a %s",
    (operation) => {
      function Navigation() {
        const [year, setYear] = useState(2025);
        return (
          <>
            <select
              aria-label="Year"
              value={year}
              onChange={(event) => setYear(Number(event.target.value))}
            >
              <option value={2025}>2025</option>
              <option value={2024}>2024</option>
            </select>
            <Harness year={year} />
          </>
        );
      }
      render(
        <I18nProvider>
          <Navigation />
        </I18nProvider>
      );
      if (operation === "picker") {
        fireEvent.click(screen.getByRole("button", { name: "Family & education", exact: true }));
        const opener = screen.getByRole("checkbox", { name: "Pets", exact: true });
        opener.focus();
        fireEvent.click(opener);
        expect(screen.getByRole("region", { name: "Add category" })).toBeVisible();
      } else fireEvent.click(screen.getByRole("checkbox", { name: "Groceries", exact: true }));
      const before = copy(config.cfg);
      const year = screen.getByRole("combobox", { name: "Year" });
      year.focus();
      fireEvent.change(year, { target: { value: "2024" } });
      expect(year).toHaveFocus();
      expect(screen.queryByRole("region", { name: "Add category" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Delete", exact: true })).toBeNull();
      expect(config.cfg).toEqual(before);
    }
  );

  it("cancels a year-selection delete without touching financial records", () => {
    const mounted = mount();
    fireEvent.click(screen.getByRole("checkbox", { name: "Groceries", exact: true }));
    const before = copy(config.cfg);
    mounted.rerender(
      <I18nProvider>
        <Harness year={2024} />
      </I18nProvider>
    );
    expect(screen.queryByRole("button", { name: "Delete", exact: true })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(budgetLibraryMessages("en").stale);
    expect(config.cfg).toEqual(before);
  });
});

describe("Budget reusable placement picker", () => {
  it.each(["initial", "dropdown"])(
    "%s legacy savings definition creates only an explicitly displayed expense group",
    (selection) => {
      const data = JSON.parse(localStorage.getItem(PREVIEW_BUDGET_KEY));
      const legacyDefinition = {
        id: "custom:legacy-savings",
        kind: "group",
        name: "Legacy allocation",
        type: "savings",
        updatedAt: timestamp,
      };
      data.catalogLibrary = { version: 1, definitions: [legacyDefinition] };
      expect(validateBudgetConfig(data)).toEqual([]);
      localStorage.setItem(PREVIEW_BUDGET_KEY, JSON.stringify(data));
      mount({
        pickerKind: "group",
        ...(selection === "initial" ? { initialDefinitionId: legacyDefinition.id } : {}),
      });
      fireEvent.click(screen.getByRole("button", { name: "Open picker" }));
      const labels = budgetLibraryMessages("en");
      if (selection === "dropdown")
        fireEvent.change(screen.getByRole("combobox", { name: labels.definition }), {
          target: { value: legacyDefinition.id },
        });
      const typePicker = screen.getByRole("combobox", { name: labels.type });
      expect(typePicker).toHaveValue("expense");
      expect(within(typePicker).queryByRole("option", { name: /savings/i })).toBeNull();
      expect(config.isDirty).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: labels.add, exact: true }));
      expect(config.cfg.years[2025].groups.at(-1).name).toBe("Legacy allocation");
      expect(config.cfg.years[2025].groups.at(-1).type).toBe("expense");
      expect(
        config.cfg.catalogLibrary.definitions.find((entry) => entry.id === legacyDefinition.id)
      ).toEqual(legacyDefinition);
    }
  );

  it.each(["group", "category", "item"])(
    "reuses one purpose at the chosen %s row level",
    (kind) => {
      const { labels } = openPicker("category");
      fireEvent.change(screen.getByRole("combobox", { name: labels.definition }), {
        target: { value: "builtin:category:food.groceries" },
      });
      fireEvent.change(screen.getByRole("combobox", { name: labels.rowLevel }), {
        target: { value: kind },
      });
      if (kind !== "group")
        fireEvent.change(screen.getByRole("combobox", { name: labels.destination }), {
          target: { value: kind === "category" ? "expenses-2025" : "groceries-2025" },
        });
      else
        fireEvent.change(screen.getByRole("combobox", { name: labels.type }), {
          target: { value: "discretionary" },
        });
      const before = config.getYearStats(2025);
      const ids = new Set(config.libraryView.placements.map((entry) => entry.id));
      fireEvent.click(screen.getByRole("button", { name: labels.add, exact: true }));
      const placement = config.libraryView.placements.find(
        (entry) => !ids.has(entry.id) && entry.kind === kind
      );
      expect(placement).toBeDefined();
      expect(placement.definitionId).toBe("builtin:category:food.groceries");
      expect(config.getYearStats(2025)).toEqual(before);
    }
  );

  it("offers each purpose once at every row level and leaves personal details independent", () => {
    const { labels } = openPicker("item");
    const options = within(screen.getByRole("combobox", { name: labels.definition }));
    expect(
      options.getAllByRole("option", { name: "Groceries (Default)", exact: true })
    ).toHaveLength(1);
    expect(
      options.getByRole("option", { name: "Classes (Custom · Activities)", exact: true })
    ).toBeDefined();
    expect(
      options.queryByRole("option", { name: "Variable essentials (Default)", exact: true })
    ).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: labels.rowLevel }), {
      target: { value: "group" },
    });
    expect(
      options.getAllByRole("option", { name: "Groceries (Default)", exact: true })
    ).toHaveLength(1);
    expect(
      options.getByRole("option", { name: "Variable essentials (Default)", exact: true })
    ).toBeDefined();
  });
  it.each(["income", "discretionary"])(
    "creates a custom group with the selected %s type",
    (type) => {
      const { labels } = openPicker("group");
      fireEvent.click(screen.getByRole("button", { name: labels.create, exact: true }));
      fireEvent.change(screen.getByRole("textbox", { name: labels.newName }), {
        target: { value: "Custom classification" },
      });
      fireEvent.change(screen.getByRole("combobox", { name: labels.type }), {
        target: { value: type },
      });
      fireEvent.click(screen.getByRole("button", { name: labels.add, exact: true }));
      expect(config.cfg.years[2025].groups.at(-1).type).toBe(type);
    }
  );
  it("repaints inputs and actions when the theme changes", () => {
    const { mounted, labels } = openPicker("group");
    applyTheme("dawn");
    mounted.rerender(
      <I18nProvider>
        <Harness pickerKind="group" />
      </I18nProvider>
    );
    expect(screen.getByRole("textbox", { name: labels.search })).toHaveStyle({
      color: C.text,
      background: C.inputBg,
      borderColor: C.border,
    });
    expect(screen.getByRole("button", { name: labels.cancel, exact: true })).toHaveStyle({
      color: C.text,
      borderColor: C.border,
    });
  });

  it("rejects a pending Add after the same year is deleted and recreated", () => {
    const { labels } = openPicker("group");
    fireEvent.change(screen.getByRole("combobox", { name: labels.definition }), {
      target: { value: "builtin:group:income" },
    });
    act(() => config.deleteYear(2025));
    act(() => config.addYear(2025));
    const before = copy(config.cfg);
    expect(screen.getByRole("button", { name: labels.add, exact: true })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: labels.add, exact: true }));
    expect(config.cfg).toEqual(before);
    expect(screen.getByRole("alert")).toHaveTextContent(labels.stale);
  });

  it("validates new custom names by Unicode characters without truncating the draft", () => {
    const { labels } = openPicker("group");
    fireEvent.click(screen.getByRole("button", { name: labels.create, exact: true }));
    const input = screen.getByRole("textbox", { name: labels.newName });
    const tooLong = "家".repeat(201);
    fireEvent.change(input, { target: { value: tooLong } });
    expect(input).toHaveValue(tooLong);
    expect(screen.getByRole("alert")).toHaveTextContent(labels.invalidName);
    expect(screen.getByRole("button", { name: labels.add, exact: true })).toBeDisabled();
    fireEvent.change(input, { target: { value: "🏡".repeat(200) } });
    expect(screen.getByRole("button", { name: labels.add, exact: true })).toBeEnabled();
    expect(config.isDirty).toBe(false);
  });

  it("canceling custom input never creates on blur", () => {
    const { labels, trigger } = openPicker("group");
    const before = copy(config.cfg);
    fireEvent.click(screen.getByRole("button", { name: labels.create, exact: true }));
    const input = screen.getByRole("textbox", { name: labels.newName });
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Custom group 家" } });
    fireEvent.blur(input);
    expect(config.cfg).toEqual(before);
    fireEvent.click(screen.getByRole("button", { name: labels.cancel, exact: true }));
    expect(config.cfg).toEqual(before);
    expect(trigger).toHaveFocus();
  });

  it.each(["group", "category", "item"])("adds a custom %s only after explicit Add", (kind) => {
    const { labels } = openPicker(kind);
    const before = config.getYearStats(2025);
    fireEvent.click(screen.getByRole("button", { name: labels.create, exact: true }));
    fireEvent.change(screen.getByRole("textbox", { name: labels.newName }), {
      target: { value: "Custom row 家" },
    });
    if (kind !== "group")
      fireEvent.change(screen.getByRole("combobox", { name: labels.destination }), {
        target: { value: kind === "category" ? "expenses-2025" : "groceries-2025" },
      });
    fireEvent.click(screen.getByRole("button", { name: labels.add, exact: true }));
    expect(definition("Custom row 家", kind)).toBeDefined();
    expect(
      config.libraryView.placements.filter(
        (entry) => entry.definitionId === definition("Custom row 家", kind).id
      )
    ).toHaveLength(1);
    expect(config.getYearStats(2025)).toEqual(before);
    expect(screen.queryByRole("region", { name: labels.addGroup })).toBeNull();
  });

  it("allows repeated use without merging financial identities", () => {
    const { labels, trigger } = openPicker("category");
    for (let index = 0; index < 2; index += 1) {
      if (index) fireEvent.click(trigger);
      fireEvent.change(screen.getByRole("combobox", { name: labels.definition }), {
        target: { value: "builtin:category:food.groceries" },
      });
      fireEvent.change(screen.getByRole("combobox", { name: labels.destination }), {
        target: { value: "expenses-2025" },
      });
      fireEvent.click(screen.getByRole("button", { name: labels.add, exact: true }));
    }
    const placements = config.libraryView.placements.filter(
      (entry) => entry.year === "2025" && entry.definitionId === "builtin:item:food.groceries"
    );
    expect(placements).toHaveLength(3);
    expect(new Set(placements.map((entry) => entry.id)).size).toBe(3);
    expect(new Set(placements.map((entry) => entry.node.name)).size).toBe(3);
  });

  it("does not add a previously selected definition after search hides it", () => {
    const { labels } = openPicker("group");
    fireEvent.change(screen.getByRole("combobox", { name: labels.definition }), {
      target: { value: "builtin:group:income" },
    });
    expect(screen.getByRole("button", { name: labels.add, exact: true })).toBeEnabled();
    fireEvent.change(screen.getByRole("textbox", { name: labels.search }), {
      target: { value: "unmatched search" },
    });
    expect(screen.getByRole("button", { name: labels.add, exact: true })).toBeDisabled();
    expect(screen.getByText(labels.noDefinitions)).toBeVisible();
  });

  it("disables income definitions until a compatible destination exists", () => {
    const { labels } = openPicker("category");
    fireEvent.change(screen.getByRole("combobox", { name: labels.definition }), {
      target: { value: "builtin:category:income.salary" },
    });
    expect(
      within(screen.getByRole("combobox", { name: labels.destination })).getAllByRole("option")
    ).toHaveLength(1);
    expect(screen.getByText(labels.noDestination)).toBeVisible();
    expect(screen.getByRole("button", { name: labels.add, exact: true })).toBeDisabled();
  });

  it("rejects a pending Add after the selected year changes", () => {
    const { mounted, labels } = openPicker("group");
    fireEvent.change(screen.getByRole("combobox", { name: labels.definition }), {
      target: { value: "builtin:group:income" },
    });
    mounted.rerender(
      <I18nProvider>
        <Harness pickerKind="group" year={2024} />
      </I18nProvider>
    );
    expect(screen.getByRole("button", { name: labels.add, exact: true })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(labels.stale);
    expect(config.isDirty).toBe(false);
  });
});
