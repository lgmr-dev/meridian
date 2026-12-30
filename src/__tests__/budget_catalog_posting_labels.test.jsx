import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider, useI18n } from "../hooks/useI18n";
import { applyLang } from "../i18n";
import BudgetMonthlyView from "../features/budget/BudgetMonthlyView";
import ImportReviewModal from "../features/budget/ImportReviewModal";
import {
  getBudgetCatalogTagOptions,
  makeBudgetCatalogCategory,
  makeBudgetCatalogGroup,
} from "../features/budget/catalog";
import { applyBudgetMountMigration, DEFAULT_BUDGET_CFG } from "../features/budget/useBudgetConfig";
import { makeImportFingerprint } from "../features/budget/importHash";
import { validateBudgetConfig } from "../features/budget/schema";

const timestamp = "2026-01-01T00:00:00.000Z";
const transaction = {
  id: "stored",
  date: "2025-01-05",
  payee: "Synthetic canteen",
  bank: "N26",
  amount: -10,
  currency: "EUR",
  tag: null,
  updatedAt: timestamp,
};
transaction.importFingerprint = makeImportFingerprint(transaction);
const imported = { ...transaction, id: "imported" };

function config() {
  const groups = ["variable_essentials", "discretionary"].map((planningGroup, index) => ({
    ...makeBudgetCatalogGroup(planningGroup, { id: `group-${index}`, timestamp }),
    categories: [
      makeBudgetCatalogCategory("food.work_meals", {
        id: `category-${index}`,
        itemId: `item-${index}`,
        timestamp,
        itemName: index ? "Work meals (2)" : "Work meals",
      }),
    ],
  }));
  const cfg = applyBudgetMountMigration({
    ...globalThis.structuredClone(DEFAULT_BUDGET_CFG),
    schemaVersion: undefined,
    years: {
      2025: {
        type: "dynamic",
        groups,
        months: { 1: { transactions: [transaction], manualEntries: {}, imports: [] } },
      },
    },
  });
  expect(validateBudgetConfig(cfg)).toEqual([]);
  return cfg;
}

function ChangeLanguage() {
  const { setLang } = useI18n();
  return <button onClick={() => setLang("pt-BR")}>Português</button>;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  act(() => applyLang("en"));
});

it("keeps Monthly destinations distinct through a live language switch while submitting raw aliases", () => {
  const cfg = config();
  const updateTransaction = vi.fn();
  render(
    <I18nProvider>
      <ChangeLanguage />
      <BudgetMonthlyView
        config={{ cfg, updateTransaction }}
        year={2025}
        yearData={cfg.years[2025]}
        selectedMonth={1}
        setSelectedMonth={() => {}}
      />
    </I18nProvider>
  );
  const select = screen.getByRole("combobox", { name: "Category for Synthetic canteen" });
  expect(
    within(select).getByRole("option", { name: "Variable essentials / Work meals" })
  ).toHaveValue("Work meals");
  expect(within(select).getByRole("option", { name: "Discretionary / Work meals" })).toHaveValue(
    "Work meals (2)"
  );
  expect(
    Array.from(select.options)
      .slice(1)
      .map((option) => option.text)
  ).toEqual(["Discretionary / Work meals", "Variable essentials / Work meals"]);
  fireEvent.click(screen.getByRole("button", { name: "Português" }));
  expect(
    within(select).getByRole("option", { name: "Essenciais variáveis / Alimentação no trabalho" })
  ).toHaveValue("Work meals");
  expect(
    within(select).getByRole("option", { name: "Discricionárias / Alimentação no trabalho" })
  ).toHaveValue("Work meals (2)");
  expect(
    Array.from(select.options)
      .slice(1)
      .map((option) => option.text)
  ).toEqual([
    "Discricionárias / Alimentação no trabalho",
    "Essenciais variáveis / Alimentação no trabalho",
  ]);
  fireEvent.change(select, { target: { value: "Work meals (2)" } });
  expect(updateTransaction).toHaveBeenCalledWith(2025, 1, "stored", { tag: "Work meals (2)" });
});

function CorrectionReview({ cfg, onApply }) {
  const { lang } = useI18n();
  const options = getBudgetCatalogTagOptions(cfg.years[2025], lang);
  const existing = {
    ...transaction,
    __budgetPeriod: "2025-01",
    __budgetAvailableTags: options.map(({ value }) => value),
    __budgetTagItemIds: Object.fromEntries(options.map(({ value, itemId }) => [value, itemId])),
    __budgetTagDisplayNames: Object.fromEntries(options.map(({ value, label }) => [value, label])),
  };
  return (
    <ImportReviewModal
      open
      onClose={() => {}}
      transactions={[imported]}
      existingTransactions={[existing]}
      availableTags={["Other year only"]}
      onApply={onApply}
    />
  );
}

it("qualifies cross-year import correction choices and preserves the selected source item ID", () => {
  const cfg = config();
  const onApply = vi.fn();
  render(
    <I18nProvider>
      <ChangeLanguage />
      <CorrectionReview cfg={cfg} onApply={onApply} />
    </I18nProvider>
  );
  fireEvent.change(
    screen.getByRole("combobox", { name: "Resolve duplicate match for Synthetic canteen" }),
    { target: { value: "existing:stored" } }
  );
  const select = screen.getByRole("combobox", { name: "Tag for Synthetic canteen" });
  expect(
    within(select).getByRole("option", { name: "Variable essentials / Work meals" })
  ).toHaveValue("Work meals");
  expect(within(select).getByRole("option", { name: "Discretionary / Work meals" })).toHaveValue(
    "Work meals (2)"
  );
  expect(within(select).queryByRole("option", { name: "Other year only" })).not.toBeInTheDocument();
  expect(
    Array.from(select.options)
      .slice(1)
      .map((option) => option.text)
  ).toEqual(["Discretionary / Work meals", "Variable essentials / Work meals"]);
  fireEvent.click(screen.getByRole("button", { name: "Português" }));
  expect(
    within(select).getByRole("option", { name: "Discricionárias / Alimentação no trabalho" })
  ).toHaveValue("Work meals (2)");
  expect(
    Array.from(select.options)
      .slice(1)
      .map((option) => option.text)
  ).toEqual([
    "Discricionárias / Alimentação no trabalho",
    "Essenciais variáveis / Alimentação no trabalho",
  ]);
  fireEvent.change(select, { target: { value: "Work meals (2)" } });
  fireEvent.click(screen.getByRole("button", { name: /Aplicar/ }));
  expect(onApply.mock.calls[0][0]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        txId: "imported",
        matchAction: "existing:stored",
        tag: "Work meals (2)",
        tagItemId: "item-1",
      }),
    ])
  );
});

function LocalizedImportReview({ onApply }) {
  const { lang } = useI18n();
  return (
    <ImportReviewModal
      open
      onClose={() => {}}
      transactions={[imported]}
      availableTags={["alias-a", "alias-m", "alias-z"]}
      tagDisplayNames={
        lang === "en"
          ? { "alias-a": "Zebra", "alias-m": "Éducation", "alias-z": "apple" }
          : { "alias-a": "Água", "alias-m": "educação", "alias-z": "Zebra" }
      }
      onApply={onApply}
    />
  );
}

it("alphabetizes visible import labels and reorders after translation without changing the selection", () => {
  const onApply = vi.fn();
  render(
    <I18nProvider>
      <ChangeLanguage />
      <LocalizedImportReview onApply={onApply} />
    </I18nProvider>
  );
  const select = screen.getByRole("combobox", { name: "Tag for Synthetic canteen" });
  expect(select.options[0]).toHaveValue("");
  expect(
    Array.from(select.options)
      .slice(1)
      .map((option) => option.text)
  ).toEqual(["apple", "Éducation", "Zebra"]);
  fireEvent.change(select, { target: { value: "alias-z" } });
  fireEvent.click(screen.getByRole("button", { name: "Português" }));
  expect(
    Array.from(select.options)
      .slice(1)
      .map((option) => option.text)
  ).toEqual(["Água", "educação", "Zebra"]);
  expect(select).toHaveValue("alias-z");
  fireEvent.click(screen.getByRole("button", { name: /Aplicar/ }));
  expect(onApply.mock.calls[0][0]).toEqual([{ txId: "imported", tag: "alias-z" }]);
});

function incomeManualConfig() {
  const group = makeBudgetCatalogGroup("income", { id: "income-group", timestamp });
  group.categories = ["salary", "dividends"].map((kind) => {
    const category = makeBudgetCatalogCategory(`income.${kind}`, {
      id: `${kind}-category`,
      itemId: `${kind}-first`,
      timestamp,
    });
    const members = kind === "salary" ? ["Alpha", "Beta"] : ["Alpha", "Beta", "Shared"];
    const en = kind === "salary" ? "Salary" : "Dividends";
    const pt = kind === "salary" ? "Salário" : "Dividendos";
    category.items = members.map((member) => ({
      ...category.items[0],
      id: `${kind}-${member}`,
      name: `${kind} ${member}`,
      localizedNames: { en: `${en} — ${member}`, "pt-BR": `${pt} — ${member}` },
    }));
    return category;
  });
  const cfg = applyBudgetMountMigration({
    ...globalThis.structuredClone(DEFAULT_BUDGET_CFG),
    schemaVersion: undefined,
    years: {
      2025: {
        type: "dynamic",
        groups: [group],
        months: {
          1: {
            transactions: [],
            manualEntries: { "salary Alpha": 100, "dividends Alpha": 12 },
            imports: [],
          },
        },
      },
    },
  });
  expect(validateBudgetConfig(cfg)).toEqual([]);
  return cfg;
}

it("distinguishes every Salary and Dividends manual row while preserving its posting identity", () => {
  const cfg = incomeManualConfig();
  const before = JSON.stringify(cfg);
  const updateManualEntry = vi.fn();
  render(
    <I18nProvider>
      <ChangeLanguage />
      <BudgetMonthlyView
        config={{ cfg, updateManualEntry }}
        year={2025}
        yearData={cfg.years[2025]}
        selectedMonth={1}
        setSelectedMonth={() => {}}
      />
    </I18nProvider>
  );
  for (const label of [
    "Salary / Alpha",
    "Salary / Beta",
    "Dividends / Alpha",
    "Dividends / Beta",
    "Dividends / Shared",
  ]) {
    expect(screen.getByText(label, { exact: true })).toBeVisible();
    expect(screen.getByRole("textbox", { name: `Manual amount for ${label}` })).toBeVisible();
  }
  const salary = screen.getByRole("textbox", { name: "Manual amount for Salary / Alpha" });
  const dividend = screen.getByRole("textbox", { name: "Manual amount for Dividends / Alpha" });
  expect(salary).toHaveValue("100");
  expect(dividend).toHaveValue("12");
  fireEvent.click(screen.getByRole("button", { name: "Português" }));
  expect(screen.getByText("Salários / Alpha", { exact: true })).toBeVisible();
  expect(screen.getByText("Dividendos / Shared", { exact: true })).toBeVisible();
  expect(updateManualEntry).not.toHaveBeenCalled();
  expect(JSON.stringify(cfg)).toBe(before);
  fireEvent.focus(dividend);
  fireEvent.change(dividend, { target: { value: "15" } });
  fireEvent.blur(dividend);
  expect(updateManualEntry).toHaveBeenCalledExactlyOnceWith(
    2025,
    1,
    "dividends Alpha",
    15,
    expect.objectContaining({ expectedItemId: "dividends-Alpha", itemName: "dividends Alpha" })
  );
  expect(salary).toHaveValue("100");
});
