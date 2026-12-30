import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BudgetYearlyTable from "../features/budget/BudgetYearlyTable";
import {
  DEFAULT_BUDGET_CFG,
  applyBudgetMountMigration,
  useBudgetConfig,
} from "../features/budget/useBudgetConfig";
import {
  getBudgetCatalogLabel,
  makeBudgetCatalogCategory,
  makeBudgetCatalogGroup,
} from "../features/budget/catalog";
import { CURRENT_BUDGET_KEY, PREVIEW_BUDGET_KEY } from "../features/budget/datasetIdentity";
import { budgetCausalTimestamp, validateBudgetConfig } from "../features/budget/schema";
import { getBudgetLibraryView } from "../features/budget/library";
import { I18nProvider } from "../hooks/useI18n";
import { applyLang } from "../i18n";

const timestamp = "2025-01-01T00:00:00.000Z";
const datasetId = "11111111-1111-4111-8111-111111111111";
const copy = (value) => JSON.parse(JSON.stringify(value));
let config;

function nodeFor(level) {
  const group = config.cfg.years[2025].groups[0];
  if (level === "group") return group;
  if (level === "category") return group.categories[0];
  return group.categories[0].items[0];
}

function definitionFor(cfg, kind, id) {
  const view = getBudgetLibraryView(cfg);
  const placement = view.placements.find(
    (entry) => entry.year === "2025" && entry.kind === kind && entry.id === id
  );
  return view.definitions.find((entry) => entry.id === placement.definitionId);
}

function Harness() {
  config = useBudgetConfig(PREVIEW_BUDGET_KEY, datasetId);
  return <BudgetYearlyTable config={config} year={2025} yearData={config.cfg.years[2025]} />;
}

function mountEditor(level, lang, labelSource = "reviewed", singleItem = false) {
  const group = makeBudgetCatalogGroup("discretionary", { id: "group", timestamp });
  const category = makeBudgetCatalogCategory("leisure.entertainment", {
    id: "category",
    itemId: "item",
    timestamp,
  });
  const item = category.items[0];
  if (!singleItem)
    category.items.push({ id: "second-item", name: "Tickets", updatedAt: timestamp });
  group.categories = [category];
  if (labelSource !== "default") {
    [group, category, item].forEach((node, index) => {
      node.name = ["Despesas adicionais", "Lazer", "Passeios"][index];
      node.catalogLabelMode = "custom";
      if (labelSource === "reviewed")
        node.localizedNames = [
          { en: "Discretionary", "pt-BR": "Discricionárias" },
          { en: "Entertainment", "pt-BR": "Entretenimento" },
          { en: "Outings", "pt-BR": "Passeios e visitas" },
        ][index];
    });
  }
  const baseline = applyBudgetMountMigration({
    ...copy(DEFAULT_BUDGET_CFG),
    schemaVersion: undefined,
    years: {
      2025: {
        type: "dynamic",
        groups: [group],
        months: {
          1: {
            transactions: [],
            manualEntries: { [item.name]: -25.75, ...(!singleItem ? { Tickets: -5 } : {}) },
          },
        },
      },
    },
  });
  expect(validateBudgetConfig(baseline, { allowLegacy: false })).toEqual([]);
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
  localStorage.setItem("meridian:lang", JSON.stringify(lang));
  act(() => applyLang(lang));
  render(
    <I18nProvider>
      <Harness />
    </I18nProvider>
  );
  const categoryLabel = getBudgetCatalogLabel(config.cfg.years[2025].groups[0].categories[0], lang);
  if (!singleItem)
    fireEvent.click(
      screen.getByRole("button", {
        name: `${lang === "en" ? "Expand" : "Expandir"} ${categoryLabel}`,
        exact: true,
      })
    );
  const label = getBudgetCatalogLabel(nodeFor(level), lang);
  const buttons = screen.getAllByRole("button", { name: label, exact: true });
  fireEvent.click(buttons.at(level === "item" ? -1 : 0));
  return { input: screen.getByRole("textbox"), label };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(Date, "now").mockReturnValue(new Date("2026-06-15T12:00:00.000Z").getTime());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  act(() => applyLang("en"));
});

const localizedCases = [
  ["group", "en", "legacy"],
  ["category", "pt-BR", "default"],
  ["item", "en", "reviewed"],
];
const levelLangCases = [
  ["group", "en"],
  ["item", "pt-BR"],
];
const noOpCases = [
  ...["Enter", "whitespace", "reverted edit", "empty", "Escape then blur"].map((action) => [
    "item",
    "en",
    action,
  ]),
  ["group", "en", "whitespace"],
  ["category", "en", "whitespace"],
];

describe("Budget name editor intent", () => {
  it.each(["group", "category", "item"])(
    "%s: an intentional alternate-locale default label remains a real rename",
    (level) => {
      const { input, label } = mountEditor(level, "pt-BR", "default");
      const english = getBudgetCatalogLabel(nodeFor(level), "en");
      expect(english).not.toBe(label);
      const financials = copy(config.cfg.years[2025].months);
      const stats = config.getYearStats(2025);
      fireEvent.change(input, { target: { value: english } });
      fireEvent.blur(input);
      expect(getBudgetCatalogLabel(nodeFor(level), "pt-BR")).toBe(english);
      expect(config.isDirty).toBe(true);
      expect(config.cfg.years[2025].months).toEqual(financials);
      expect(config.getYearStats(2025)).toEqual(stats);
      act(() => config.saveDraft());
      cleanup();
      render(
        <I18nProvider>
          <Harness />
        </I18nProvider>
      );
      expect(getBudgetCatalogLabel(nodeFor(level), "pt-BR")).toBe(english);
      expect(config.isDirty).toBe(false);
      expect(config.getYearStats(2025)).toEqual(stats);
    }
  );

  it.each(localizedCases)(
    "%s / %s / %s: opening and abandoning an editor never authors a rename",
    (level, lang, source) => {
      const { input, label } = mountEditor(level, lang, source);
      const before = copy(config.cfg);
      const originalBytes = localStorage.getItem(CURRENT_BUDGET_KEY);
      expect(input).toHaveValue(label);
      fireEvent.blur(input);
      expect(config.cfg).toEqual(before);
      expect(config.isDirty).toBe(false);
      expect(localStorage.getItem(CURRENT_BUDGET_KEY)).toBe(originalBytes);
    }
  );

  it.each(noOpCases)("%s / %s: %s does not author a rename", (level, lang, action) => {
    const { input, label } = mountEditor(level, lang);
    const before = copy(config.cfg);
    if (action === "Enter") fireEvent.keyDown(input, { key: "Enter" });
    else if (action === "Escape then blur") {
      fireEvent.change(input, { target: { value: "Abandoned name" } });
      act(() => {
        fireEvent.keyDown(input, { key: "Escape" });
        fireEvent.blur(input);
      });
    } else {
      if (action === "reverted edit")
        fireEvent.change(input, { target: { value: "Abandoned name" } });
      fireEvent.change(input, { target: { value: action === "empty" ? " " : `  ${label}  ` } });
      fireEvent.blur(input);
    }
    expect(config.cfg).toEqual(before);
    expect(config.isDirty).toBe(false);
  });

  it.each(levelLangCases)(
    "%s / %s: deliberately choosing the original alias renames once without touching financial records",
    (level, lang) => {
      const { input } = mountEditor(level, lang);
      const before = copy(config.cfg);
      const originalAlias = nodeFor(level).name;
      const originalDefinition = copy(definitionFor(before, level, nodeFor(level).id));
      const stats = config.getYearStats(2025);
      const expectedClock = budgetCausalTimestamp(before);
      fireEvent.change(input, { target: { value: originalAlias } });
      act(() => {
        fireEvent.keyDown(input, { key: "Enter" });
        fireEvent.blur(input);
      });
      expect(nodeFor(level).name).toBe(originalAlias);
      if (level === "item")
        expect(nodeFor(level).localizedNames).toEqual({
          en: originalAlias,
          "pt-BR": originalAlias,
        });
      else expect(nodeFor(level).localizedNames).toBeUndefined();
      const newDefinition = definitionFor(config.cfg, level, nodeFor(level).id);
      expect(newDefinition.id).not.toBe(originalDefinition.id);
      expect(newDefinition).toMatchObject({
        kind: level,
        name: originalAlias,
        updatedAt: expectedClock,
      });
      expect(
        getBudgetLibraryView(config.cfg).definitions.find(
          (entry) => entry.id === originalDefinition.id
        )
      ).toEqual(originalDefinition);
      expect(nodeFor(level).updatedAt).toBe(expectedClock);
      expect(config.isDirty).toBe(true);
      expect(config.cfg.years[2025].months).toEqual(before.years[2025].months);
      expect(config.getYearStats(2025)).toEqual(stats);
      expect(validateBudgetConfig(config.cfg, { allowLegacy: false })).toEqual([]);
    }
  );

  it.each(levelLangCases)(
    "%s / %s: a changed label commits on blur and preserves totals",
    (level, lang) => {
      const { input } = mountEditor(level, lang);
      const stats = config.getYearStats(2025);
      const id = nodeFor(level).id;
      const before = copy(config.cfg);
      const originalAlias = nodeFor(level).name;
      const originalDefinition = copy(definitionFor(before, level, id));
      fireEvent.change(input, { target: { value: "  Custom name  " } });
      fireEvent.blur(input);
      expect(nodeFor(level)).toMatchObject({
        id,
        name: level === "item" ? originalAlias : "Custom name",
      });
      expect(nodeFor(level)).not.toHaveProperty("catalogId");
      expect(nodeFor(level)).not.toHaveProperty("planningGroup");
      expect(nodeFor(level)).not.toHaveProperty("catalogLabelMode");
      if (level === "item")
        expect(nodeFor(level).localizedNames).toEqual({
          en: "Custom name",
          "pt-BR": "Custom name",
        });
      else expect(nodeFor(level).localizedNames).toBeUndefined();
      const newDefinition = definitionFor(config.cfg, level, id);
      expect(newDefinition.id).not.toBe(originalDefinition.id);
      expect(newDefinition).toMatchObject({ kind: level, name: "Custom name" });
      expect(
        getBudgetLibraryView(config.cfg).definitions.find(
          (entry) => entry.id === originalDefinition.id
        )
      ).toEqual(originalDefinition);
      expect(getBudgetCatalogLabel(nodeFor(level), lang)).toBe("Custom name");
      expect(config.cfg.years[2025].months).toEqual(before.years[2025].months);
      expect(config.isDirty).toBe(true);
      expect(config.getYearStats(2025)).toEqual(stats);
      expect(validateBudgetConfig(config.cfg, { allowLegacy: false })).toEqual([]);
    }
  );

  it("keeps keyboard focus on a static value cell after Enter commits it", () => {
    const group = makeBudgetCatalogGroup("discretionary", { id: "group", timestamp });
    const category = makeBudgetCatalogCategory("leisure.entertainment", {
      id: "category",
      itemId: "item",
      itemName: "Outings",
      timestamp,
    });
    group.categories = [category];
    const baseline = applyBudgetMountMigration({
      ...copy(DEFAULT_BUDGET_CFG),
      schemaVersion: undefined,
      years: {
        2025: { type: "static", groups: [group], values: { Outings: new Array(12).fill(0) } },
      },
    });
    expect(validateBudgetConfig(baseline, { allowLegacy: false })).toEqual([]);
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
    render(
      <I18nProvider>
        <Harness />
      </I18nProvider>
    );
    const cell = screen.getByRole("button", { name: /^Edit .*, January$/ });
    const name = cell.getAttribute("aria-label");
    fireEvent.click(cell);
    const input = screen.getByRole("textbox", { name });
    fireEvent.change(input, { target: { value: "40" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name }));
    expect(config.cfg.years[2025].values.Outings[0]).toBe(-40);
  });

  it("pt-BR: the compact single-leaf row retains its default translation after unchanged blur", () => {
    const lang = "pt-BR";
    const { input, label } = mountEditor("item", lang, "default", true);
    const before = copy(config.cfg);
    expect(input).toHaveValue(label);
    fireEvent.blur(input);
    expect(config.cfg).toEqual(before);
    expect(config.isDirty).toBe(false);
    expect(screen.getAllByRole("button", { name: label, exact: true })).toHaveLength(1);
  });
});
