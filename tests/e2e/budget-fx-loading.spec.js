import { expect, test } from "@playwright/test";
import { Buffer } from "node:buffer";
import { EN } from "../../src/i18n/en.js";
import { waitForAppReady } from "./appReady.js";
import { routeBudgetAuthority } from "./budgetAuthority.js";

const csv = [
  "Data Lançamento,Título,Descrição,Entrada,Saída",
  '06/01/2020,Synthetic C6 purchase,Delayed exchange rate,,"100,00"',
].join("\n");

async function prepare(context, page) {
  const namespaceId = `dir:v1:${"8".repeat(64)}`;
  const budget = {
    schemaVersion: 1,
    baseCurrency: "EUR",
    decimals: 2,
    fxRates: {},
    fxRatesByDate: {},
    availableTags: [],
    years: {
      2020: {
        type: "dynamic",
        groups: [
          {
            name: "Living",
            type: "expense",
            categories: [{ name: "Essentials", items: [{ name: "Groceries" }] }],
          },
        ],
        months: {},
      },
    },
  };
  await routeBudgetAuthority(context, budget, namespaceId);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.addInitScript(() => {
    globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("monthly"));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", "2020");
    globalThis.localStorage.setItem("meridian:budget:layout:selectedMonth", "1");
  });
  await page.goto("/");
  await waitForAppReady(page);
}

async function applyC6(page, copy) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: copy.budget.monthly.uploadCsv, exact: true }).click();
  await (
    await chooser
  ).setFiles({ name: "synthetic-c6.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const dialog = page.getByRole("dialog", { name: copy.budget.autoTag.modalTitle });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("combobox", {
      name: copy.budget.autoTag.tagFor.replace("{tx}", "Synthetic C6 purchase"),
      exact: true,
    })
    .selectOption("Groceries");
  await page.evaluate(() => {
    globalThis.budgetFxObservedAlerts = [];
    const recordAlerts = () => {
      for (const element of globalThis.document.querySelectorAll('[role="alert"]')) {
        globalThis.budgetFxObservedAlerts.push(element.textContent);
      }
    };
    new globalThis.MutationObserver(recordAlerts).observe(globalThis.document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
  });
  await dialog
    .getByRole("button", {
      name: copy.budget.autoTag.applyAdditions.replace("{additions}", "1"),
      exact: true,
    })
    .click();
  await expect(dialog).toBeHidden();
}

async function assertPending(page, copy) {
  await expect(
    page.getByRole("status").filter({ hasText: copy.budget.fxLoadingTitle })
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: copy.budget.yearFxUnavailableTitle })
  ).toHaveCount(0);
  await expect(page.getByText(copy.budget.monthly.fxNoRate, { exact: false })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: copy.budget.monthly.retryFx, exact: true })
  ).toHaveCount(0);
}

for (const scenario of ["success", "failure then retry"]) {
  test(`C6 dated FX stays pending until ${scenario}`, async ({ context, page }, testInfo) => {
    const copy = EN;
    const held = [];
    let calls = 0;
    await context.route("**/api/fx-rate**", async (route) => {
      if (!route.request().url().includes("date=2020-01-06")) {
        await route.fulfill({ json: { valid: true, rate: 1, date: "2020-01-06" } });
        return;
      }
      calls += 1;
      expect(route.request().url()).toContain("base=BRL");
      expect(route.request().url()).toContain("target=EUR");
      expect(route.request().url()).toContain("date=2020-01-06");
      held.push(route);
    });
    await prepare(context, page);
    await applyC6(page, copy);
    await expect.poll(() => held.length).toBe(1);
    await assertPending(page, copy);
    expect(await page.evaluate(() => globalThis.budgetFxObservedAlerts)).toEqual([]);

    if (scenario === "failure then retry") {
      await held.shift().fulfill({ json: { valid: false, rate: null } });
      await expect.poll(() => held.length).toBe(1);
      await assertPending(page, copy);
      expect(await page.evaluate(() => globalThis.budgetFxObservedAlerts)).toEqual([]);
      await held
        .shift()
        .fulfill({ status: 503, json: { detail: "Synthetic provider unavailable" } });
      await expect.poll(() => held.length).toBe(1);
      await assertPending(page, copy);
      expect(await page.evaluate(() => globalThis.budgetFxObservedAlerts)).toEqual([]);
      await held
        .shift()
        .fulfill({ status: 503, json: { detail: "Synthetic provider unavailable" } });
      await expect(
        page.getByRole("alert").filter({ hasText: copy.budget.yearFxUnavailableTitle })
      ).toBeVisible({ timeout: 15000 });
      expect(calls).toBe(3);
      await expect(page.getByText(copy.budget.monthly.fxNoRate, { exact: false })).toBeVisible();
      await page
        .getByRole("button", { name: copy.budget.monthly.retryFx, exact: true })
        .first()
        .click();
      await expect.poll(() => held.length).toBe(1);
      await assertPending(page, copy);
    }

    await page.getByRole("button", { name: copy.budget.views.overview, exact: true }).click();
    const overview = page.locator(".budget-overview");
    const row = overview
      .locator("table")
      .first()
      .getByRole("row")
      .filter({
        has: page.getByRole("button", {
          name: `${copy.budget.overview.explore} 2020`,
          exact: true,
        }),
      });
    await expect(row).toContainText(copy.budget.fxLoadingTitle);
    await expect(row.locator("td").nth(2)).toHaveText("—");
    await expect(overview.getByText(copy.budget.overview.missingFx, { exact: true })).toHaveCount(
      0
    );
    await page.screenshot({
      path: testInfo.outputPath("c6-fx-pending-en.png"),
      fullPage: true,
    });
    await held.shift().fulfill({ json: { valid: true, rate: 0.2, date: "2020-01-06" } });
    const twenty = `${new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(20)} EUR`;
    await expect(row.locator("td").nth(2)).toHaveText(twenty);
    await expect(overview.getByText(copy.budget.fxLoadingTitle, { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: copy.budget.views.monthly, exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: copy.budget.fxLoadingTitle })
    ).toHaveCount(0);
    await expect(
      page.getByRole("alert").filter({ hasText: copy.budget.yearFxUnavailableTitle })
    ).toHaveCount(0);
    await expect(page.getByText(copy.budget.monthly.fxNoRate, { exact: false })).toHaveCount(0);
    expect(calls).toBe(scenario === "success" ? 1 : 4);
  });
}
