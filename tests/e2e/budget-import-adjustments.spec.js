import { expect, test } from "@playwright/test";
import { Buffer } from "node:buffer";
import process from "node:process";
import { EN } from "../../src/i18n/en.js";
import { PT_BR } from "../../src/i18n/pt-BR.js";
import { waitForAppReady } from "./appReady.js";
import { legacySplitTransaction } from "../fixtures/budgetLegacySplit.js";
import { BUDGET_KEY, saveBudgetFixture } from "./budgetAuthority.js";

if (process.env.BUDGET_REVIEW_BROWSER) test.use({ browserName: process.env.BUDGET_REVIEW_BROWSER });

async function verifyKeyboardOrder(page, editor, labels, cancel) {
  const name = editor.getByLabel(labels.name, { exact: true });
  await name.focus();
  await expect(name).toBeFocused();
  const controls = [
    editor.getByRole("textbox", { name: `${labels.amount} (EUR)`, exact: true }),
    editor.getByRole("textbox", { name: labels.note, exact: true }),
  ];
  for (const control of controls) {
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
  }
  await page.keyboard.press("Tab");
  await expect(editor.getByRole("button", { name: labels.undo, exact: true })).toBeFocused();
  if (cancel) {
    await page.keyboard.press("Tab");
    await expect(editor.getByRole("button", { name: cancel, exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      editor.getByRole("button", { name: labels.applyEdits, exact: true })
    ).toBeFocused();
  }
}

async function seedReviewYear(page, lang, transactions = []) {
  const { configs, namespaceId } = await (
    await page.request.get("/api/config/user-configs")
  ).json();
  const budget = configs[BUDGET_KEY];
  delete budget._meta;
  const stamp = new Date().toISOString();
  budget.years[2022] = {
    type: "dynamic",
    incarnationId: `synthetic-review-${stamp}`,
    incarnationCreatedAt: stamp,
    groups: globalThis.structuredClone(budget.years[2026].groups),
    months: transactions.length
      ? {
          1: {
            transactions,
            manualEntries: {},
            manualEntryMeta: {},
            manualEntryItemIds: {},
            imports: [],
          },
        }
      : {},
    schemaTombstones: {},
  };
  budget._mergeMeta ||= { topLevel: {}, years: {} };
  budget._mergeMeta.years[2022] = { __year: stamp, months: {} };
  await saveBudgetFixture(page, namespaceId, budget, "synthetic-import-review");
  await page.addInitScript(
    ({ language, theme }) => {
      globalThis.localStorage.setItem("meridian:lang", JSON.stringify(language));
      if (theme) globalThis.localStorage.setItem("meridian:theme", JSON.stringify(theme));
      globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
      globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("monthly"));
      globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", "2022");
      globalThis.localStorage.setItem("meridian:budget:layout:selectedMonth", "1");
    },
    { language: lang, theme: process.env.BUDGET_REVIEW_THEME }
  );
  await page.goto("/");
  await waitForAppReady(page);
}

async function savedRows(page) {
  const { configs } = await (await page.request.get("/api/config/user-configs")).json();
  return configs[BUDGET_KEY].years[2022].months[1]?.transactions || [];
}

const csv = [
  "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
  "2022-01-06,Synthetic household shop,Household receipt,-100",
  "2022-01-06,Synthetic service station,Fuel receipt,-180",
].join("\n");

for (const lang of ["en", "pt-BR"]) {
  test(`CSV review preserves manual corrections, notes, bank values, replay and explicit Save without splits (${lang})`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: lang === "en" ? 1280 : 390, height: 900 });
    if (process.env.BUDGET_INTER_FONT_PATH) {
      const fontUrl =
        "https://fonts.gstatic.com/s/inter/v20/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2";
      await page.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({
          contentType: "text/css",
          body: `@font-face { font-family: Inter; font-style: normal; font-weight: 100 900; src: url(${fontUrl}) format('woff2'); }`,
        })
      );
      await page.route(fontUrl, (route) =>
        route.fulfill({
          contentType: "font/woff2",
          path: process.env.BUDGET_INTER_FONT_PATH,
        })
      );
    }
    await seedReviewYear(page, lang);
    if (process.env.BUDGET_INTER_FONT_PATH) {
      await expect
        .poll(async () =>
          page.evaluate(async () => {
            await globalThis.document.fonts.load("400 12px Inter");
            await globalThis.document.fonts.ready;
            return (
              [...globalThis.document.fonts].some(
                (font) => font.family === "Inter" && font.status === "loaded"
              ) && globalThis.document.fonts.check("400 12px Inter")
            );
          })
        )
        .toBe(true);
    }
    const copy = lang === "en" ? EN : PT_BR;
    const labels = copy.budget.importReview;
    const auto = copy.budget.autoTag;
    const upload = async () => {
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: copy.budget.monthly.uploadCsv, exact: true }).click();
      await (
        await chooser
      ).setFiles({
        name: "synthetic-household.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv),
      });
    };
    const dialog = page.getByRole("dialog", { name: auto.modalTitle });
    const row = (name) =>
      dialog.locator(".budget-import-row").filter({
        has: page.getByRole("combobox", { name: auto.tagFor.replace("{tx}", name), exact: true }),
      });
    await upload();
    await expect(dialog).toBeVisible();
    await expect(row("Synthetic household shop").getByRole("combobox")).toHaveCSS(
      "appearance",
      "none"
    );
    await row("Synthetic household shop")
      .getByRole("button", { name: labels.edit, exact: true })
      .click();
    await row("Synthetic household shop")
      .getByLabel(labels.note, { exact: true })
      .fill("Cancelled review must not persist");
    await dialog.getByRole("button", { name: copy.common.cancel, exact: true }).click();
    expect(await savedRows(page)).toEqual([]);

    await upload();
    const household = row("Synthetic household shop");
    const fuel = row("Synthetic service station");
    await household
      .getByRole("combobox", {
        name: auto.tagFor.replace("{tx}", "Synthetic household shop"),
        exact: true,
      })
      .selectOption("Groceries");
    await fuel
      .getByRole("combobox", {
        name: auto.tagFor.replace("{tx}", "Synthetic service station"),
        exact: true,
      })
      .selectOption("Groceries");
    await household.getByRole("button", { name: labels.edit, exact: true }).click();
    await household
      .getByLabel(labels.note, { exact: true })
      .fill("Household keeps 3/5; no receivable");
    await expect(household.locator('.budget-import-editor input[type="checkbox"]')).toHaveCount(0);
    await household.getByLabel(`${labels.amount} (EUR)`, { exact: true }).fill("-");
    await expect(household.getByRole("alert")).toBeVisible();
    const applyAdditions = dialog.getByRole("button", {
      name: auto.applyAdditions.replace("{additions}", "2"),
      exact: true,
    });
    await expect(applyAdditions).toBeDisabled();
    await household.getByLabel(`${labels.amount} (EUR)`, { exact: true }).fill("-60");
    await expect(household.getByLabel(`${labels.amount} (EUR)`, { exact: true })).toHaveValue(
      "-60"
    );
    await fuel.getByRole("button", { name: labels.edit, exact: true }).click();
    await fuel.getByLabel(labels.name, { exact: true }).fill("Fuel");
    await fuel
      .getByLabel(`${labels.amount} (EUR)`, { exact: true })
      .fill(lang === "en" ? "-80.00" : "-80,00");
    await fuel.getByLabel(labels.note, { exact: true }).fill("Retained household fuel cost");
    await expect(fuel.getByLabel(`${labels.amount} (EUR)`, { exact: true })).toBeEnabled();
    await expect(fuel.locator('.budget-import-editor input[type="checkbox"]')).toHaveCount(0);
    await expect(applyAdditions).toBeEnabled();
    await verifyKeyboardOrder(page, household, labels);
    if (process.env.BUDGET_REVIEW_SCREENSHOT_DIR)
      await page.screenshot({
        path: `${process.env.BUDGET_REVIEW_SCREENSHOT_DIR}/budget-import-${lang}.png`,
        fullPage: true,
      });
    await applyAdditions.click();
    await expect(dialog).toBeHidden();
    expect(await savedRows(page)).toEqual([]);
    await page.getByRole("button", { name: copy.common.save || "Save", exact: true }).click();
    await expect.poll(async () => (await savedRows(page)).length).toBe(2);
    const saved = await savedRows(page);
    expect(saved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          payee: "Synthetic household shop",
          amount: -60,
          note: "Household keeps 3/5; no receivable",
          importSource: expect.objectContaining({ amount: -100 }),
        }),
        expect.objectContaining({
          payee: "Fuel",
          amount: -80,
          note: "Retained household fuel cost",
          importSource: expect.objectContaining({
            amount: -180,
            payee: "Synthetic service station",
          }),
        }),
      ])
    );
    for (const tx of saved) {
      expect(tx).not.toHaveProperty("householdShare");
      expect(tx).not.toHaveProperty("householdShareIntent");
    }

    await upload();
    for (const bankPayee of ["Synthetic household shop", "Synthetic service station"]) {
      const existing = saved.find((tx) => tx.importSource.payee === bankPayee);
      await dialog
        .getByRole("combobox", {
          name: auto.resolveIdentityFor.replace("{tx}", bankPayee),
          exact: true,
        })
        .selectOption(`existing:${existing.id}`);
    }
    await row("Synthetic service station")
      .getByRole("button", { name: labels.edit, exact: true })
      .click();
    await expect(
      row("Synthetic service station").getByLabel(labels.name, { exact: true })
    ).toHaveValue("Fuel");
    await expect(
      row("Synthetic service station").getByLabel(`${labels.amount} (EUR)`, { exact: true })
    ).toHaveValue("-80");
    await expect(
      row("Synthetic service station").getByRole("textbox", { name: labels.note, exact: true })
    ).toHaveValue("Retained household fuel cost");
    await dialog
      .getByRole("button", { name: auto.applyUpdates.replace("{updates}", "2"), exact: true })
      .click();
    await page.getByRole("button", { name: copy.common.save || "Save", exact: true }).click();
    await expect.poll(async () => await savedRows(page)).toEqual(saved);
    await page.reload();
    await waitForAppReady(page);
    expect(await savedRows(page)).toEqual(saved);
    const transactionRow = page.getByRole("row").filter({
      has: page.getByRole("button", { name: `${labels.monthlyEdit}: Fuel`, exact: true }),
    });
    await expect(transactionRow.locator(".budget-monthly-tag-select")).toHaveCSS(
      "appearance",
      "none"
    );
    await expect(page.getByRole("button", { name: /split|dividir/i })).toHaveCount(0);
    await transactionRow
      .getByRole("button", { name: `${labels.monthlyEdit}: Fuel`, exact: true })
      .click();
    const monthlyEditor = page.locator(".budget-import-editor");
    await monthlyEditor.getByRole("button", { name: labels.applyEdits, exact: true }).click();
    await expect(
      page.getByRole("button", { name: copy.common.save || "Save", exact: true })
    ).toHaveCount(0);
    await transactionRow
      .getByRole("button", { name: `${labels.monthlyEdit}: Fuel`, exact: true })
      .click();
    await monthlyEditor
      .getByRole("textbox", { name: labels.note, exact: true })
      .fill("Cancel main-table edit");
    await monthlyEditor.getByRole("button", { name: copy.common.cancel, exact: true }).click();
    expect(await savedRows(page)).toEqual(saved);
    await expect(
      page.getByRole("button", { name: copy.common.save || "Save", exact: true })
    ).toHaveCount(0);
    await transactionRow
      .getByRole("button", { name: `${labels.monthlyEdit}: Fuel`, exact: true })
      .click();
    await expect(monthlyEditor.getByRole("checkbox")).toHaveCount(0);
    await monthlyEditor.getByLabel(`${labels.amount} (EUR)`, { exact: true }).fill("-48");
    await expect(
      monthlyEditor.getByRole("textbox", { name: `${labels.amount} (EUR)`, exact: true })
    ).toHaveValue("-48");
    await verifyKeyboardOrder(page, monthlyEditor, labels, copy.common.cancel);
    for (const position of [0, 1]) {
      await page.locator(".budget-monthly-table-scroll").evaluate((element, end) => {
        element.scrollLeft = end ? element.scrollWidth : 0;
      }, position);
      const geometry = await monthlyEditor.evaluate((element) => {
        const frame = element.closest(".budget-monthly-table-scroll").getBoundingClientRect();
        return [...element.querySelectorAll("input, textarea, button")].map((control) => {
          const rect = control.getBoundingClientRect();
          return {
            left: rect.left,
            right: rect.right,
            frameLeft: frame.left,
            frameRight: frame.right,
          };
        });
      });
      for (const control of geometry) {
        expect(control.left).toBeGreaterThanOrEqual(control.frameLeft - 1);
        expect(control.right).toBeLessThanOrEqual(control.frameRight + 1);
      }
    }
    await page.locator(".budget-monthly-table-scroll").evaluate((element) => {
      element.scrollLeft = 0;
    });
    if (process.env.BUDGET_REVIEW_SCREENSHOT_DIR)
      await page.screenshot({
        path: `${process.env.BUDGET_REVIEW_SCREENSHOT_DIR}/budget-monthly-editor-${lang}.png`,
        fullPage: true,
      });
    await monthlyEditor.getByRole("button", { name: labels.applyEdits, exact: true }).click();
    await expect(monthlyEditor).toHaveCount(0);
    await expect(
      transactionRow.getByRole("button", { name: `${labels.monthlyEdit}: Fuel`, exact: true })
    ).toHaveText(labels.edit);
    if (process.env.BUDGET_REVIEW_SCREENSHOT_DIR)
      await page.screenshot({
        path: `${process.env.BUDGET_REVIEW_SCREENSHOT_DIR}/budget-monthly-manual-${lang}.png`,
        fullPage: true,
      });
    expect(await savedRows(page)).toEqual(saved);
    await page.getByRole("button", { name: copy.common.save || "Save", exact: true }).click();
    await expect
      .poll(async () => (await savedRows(page)).find((tx) => tx.payee === "Fuel").amount)
      .toBe(-48);
    const amended = (await savedRows(page)).find((tx) => tx.payee === "Fuel");
    expect(amended).toMatchObject({
      importSource: { amount: -180, payee: "Synthetic service station" },
    });
    await page.reload();
    await waitForAppReady(page);
    await transactionRow
      .getByRole("button", { name: `${labels.monthlyEdit}: Fuel`, exact: true })
      .click();
    await expect(monthlyEditor.getByLabel(`${labels.amount} (EUR)`, { exact: true })).toHaveValue(
      "-48"
    );
    await monthlyEditor.getByLabel(`${labels.amount} (EUR)`, { exact: true }).fill("-40");
    await expect(monthlyEditor.getByLabel(`${labels.amount} (EUR)`, { exact: true })).toHaveValue(
      "-40"
    );
    await monthlyEditor.getByRole("button", { name: labels.applyEdits, exact: true }).click();
    await page.getByRole("button", { name: copy.common.save || "Save", exact: true }).click();
    await expect
      .poll(async () => (await savedRows(page)).find((tx) => tx.payee === "Fuel").amount)
      .toBe(-40);
    await transactionRow
      .getByRole("button", { name: `${labels.monthlyEdit}: Fuel`, exact: true })
      .click();
    await monthlyEditor.getByLabel(`${labels.amount} (EUR)`, { exact: true }).fill("-80");
    await expect(monthlyEditor.getByLabel(`${labels.amount} (EUR)`, { exact: true })).toHaveValue(
      "-80"
    );
    await monthlyEditor.getByRole("button", { name: labels.applyEdits, exact: true }).click();
    await page.getByRole("button", { name: copy.common.save || "Save", exact: true }).click();
    await expect
      .poll(async () => (await savedRows(page)).find((tx) => tx.payee === "Fuel").amount)
      .toBe(-80);
    expect((await savedRows(page)).find((tx) => tx.payee === "Fuel")).toMatchObject({
      importSource: { amount: -180 },
    });
    for (const tx of await savedRows(page)) {
      expect(tx).not.toHaveProperty("householdShare");
      expect(tx).not.toHaveProperty("householdShareIntent");
    }
  });
}

test("Saved legacy split keeps its amount and supports manual review without split controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const legacy = legacySplitTransaction({
    id: "synthetic-legacy-split-en",
    date: "2022-01-06",
    amount: -100,
    currency: "EUR",
    bank: "N26",
    payee: "Synthetic legacy expense",
    description: "Saved bank receipt",
    note: "",
    tag: null,
    tagItemId: null,
    created: "2022-01-06T00:00:00.000Z",
  });
  await seedReviewYear(page, "en", [legacy]);
  const copy = EN;
  const labels = copy.budget.importReview;
  const edit = page.getByRole("button", {
    name: `${labels.monthlyEdit}: ${legacy.payee}`,
    exact: true,
  });
  const editor = page.locator(".budget-import-editor");
  const amount = editor.getByLabel(`${labels.amount} (EUR)`, { exact: true });
  const save = page.getByRole("button", { name: copy.common.save || "Save", exact: true });
  const before = await savedRows(page);
  expect(before[0]).toMatchObject({ amount: -60, householdShare: legacy.householdShare });
  await edit.click();
  await expect(amount).toHaveValue("-60");
  await expect(amount).toBeEnabled();
  await expect(editor.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /split|dividir/i })).toHaveCount(0);
  await editor.getByRole("button", { name: labels.applyEdits, exact: true }).click();
  await expect(save).toHaveCount(0);
  expect(await savedRows(page)).toEqual(before);

  await edit.click();
  await editor.getByLabel(labels.note, { exact: true }).fill("Reviewed without changing amount");
  await editor.getByRole("button", { name: labels.applyEdits, exact: true }).click();
  await save.click();
  await expect
    .poll(async () => (await savedRows(page))[0].note)
    .toBe("Reviewed without changing amount");
  expect((await savedRows(page))[0]).toMatchObject({
    amount: -60,
    householdShare: legacy.householdShare,
  });

  await edit.click();
  await amount.fill("-70");
  await editor.getByRole("button", { name: labels.applyEdits, exact: true }).click();
  await save.click();
  await expect.poll(async () => (await savedRows(page))[0].amount).toBe(-70);
  await page.reload();
  await waitForAppReady(page);
  expect((await savedRows(page))[0]).toMatchObject({
    amount: -70,
    importSource: { amount: -100 },
    householdShare: null,
    householdShareIntent: { value: null },
    note: "Reviewed without changing amount",
  });
  await edit.click();
  await expect(amount).toHaveValue("-70");
  await editor.getByRole("button", { name: copy.common.cancel, exact: true }).click();
  await expect(save).toHaveCount(0);
});
