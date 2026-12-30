import { expect, test } from "@playwright/test";
import { Buffer } from "node:buffer";
import process from "node:process";
import { EN } from "../../src/i18n/en.js";
import { routeBudgetAuthority } from "./budgetAuthority.js";

if (process.env.BUDGET_REVIEW_BROWSER) test.use({ browserName: process.env.BUDGET_REVIEW_BROWSER });

test("conflicting bank evidence stays visible and both originals match one saved row", async ({
  page,
}, testInfo) => {
  const copy = EN;
  const labels = copy.budget.importReview;
  await page.setViewportSize({ width: 1440, height: 900 });
  if (process.env.BUDGET_INTER_FONT_PATH) {
    await page.route("https://fonts.googleapis.com/**", (route) =>
      route.fulfill({
        contentType: "text/css",
        body: "@font-face { font-family: Inter; font-weight: 100 900; src: url('/synthetic-inter.woff2') format('woff2'); }",
      })
    );
    await page.route("**/synthetic-inter.woff2", (route) =>
      route.fulfill({ contentType: "font/woff2", path: process.env.BUDGET_INTER_FONT_PATH })
    );
  }
  const source = {
    date: "2026-01-05",
    amount: -100,
    currency: "EUR",
    bank: "N26",
    payee: "Synthetic shop",
    description: "Receipt",
    note: "",
  };
  const cfg = {
    schemaVersion: 1,
    baseCurrency: "EUR",
    decimals: 2,
    availableTags: [],
    fxRates: {},
    fxRatesByDate: {},
    years: {
      2026: {
        type: "dynamic",
        groups: [],
        months: {
          1: {
            manualEntries: {},
            transactions: [
              {
                ...source,
                id: "reviewed",
                amount: -90,
                importSource: source,
                importSourceEvidence: [{ source }, { source: { ...source, amount: -120 } }],
              },
            ],
          },
        },
      },
    },
  };
  await routeBudgetAuthority(page, cfg, `dir:v1:${"6".repeat(64)}`);
  await page.addInitScript(() => {
    for (const [key, value] of Object.entries({
      "meridian:lang": "en",
      "meridian:theme": "moon",
      "meridian:activeTab": "budget",
      "meridian:budget:layout:view": "monthly",
      "meridian:budget:layout:selectedYear": 2026,
      "meridian:budget:layout:selectedMonth": 1,
    }))
      globalThis.localStorage.setItem(key, JSON.stringify(value));
  });
  await page.goto("/");
  const marker = labels.sourceConflict.replace("{count}", "2");
  await expect(page.getByText(marker, { exact: true })).toBeVisible({ timeout: 30000 });
  await page
    .getByRole("button", { name: `${labels.monthlyEdit}: Synthetic shop`, exact: true })
    .click();
  const editor = page.locator(".budget-transaction-editor");
  const summary = editor.locator("summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(editor.locator("details")).toHaveAttribute("open", "");
  await expect(editor.locator("li")).toHaveCount(2);
  await expect(editor).toContainText(labels.sourceConflictHelp);
  await expect(editor.getByLabel(`${labels.amount} (EUR)`, { exact: true })).toHaveValue("-90");
  if (process.env.BUDGET_INTER_FONT_PATH) {
    expect(
      await page.evaluate(async () => {
        await globalThis.document.fonts.load("400 12px Inter");
        return [...globalThis.document.fonts].some(
          (face) => face.family === "Inter" && face.status === "loaded"
        );
      })
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("source-conflict-en.png"),
      fullPage: true,
    });
  }
  await editor.getByRole("button", { name: copy.common.cancel, exact: true }).click();
  for (const amount of [-100, -120]) {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: copy.budget.monthly.uploadCsv, exact: true }).click();
    await (
      await chooser
    ).setFiles({
      name: `synthetic-evidence-${amount}.csv`,
      mimeType: "text/csv",
      buffer: Buffer.from(
        `Booking Date,Partner Name,Payment Reference,Amount (EUR)\n2026-01-05,Synthetic shop,Receipt,${amount}`
      ),
    });
    const dialog = page.getByRole("dialog", { name: copy.budget.autoTag.modalTitle });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".budget-import-row")).toHaveCount(1);
    await expect(dialog).toContainText(copy.budget.autoTag.alreadyInBudget);
    await dialog.getByRole("button", { name: copy.common.cancel, exact: true }).click();
  }
});
