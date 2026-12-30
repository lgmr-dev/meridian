import { expect, test } from "@playwright/test";
import process from "node:process";
import { en, ptBR } from "../../src/i18n/budgetOverviewMessages.js";
import { routeBudgetAuthority } from "./budgetAuthority.js";

function fixture() {
  const groups = [
    { name: "Work", type: "income", categories: [{ name: "Income", items: [{ name: "Salary" }] }] },
    { name: "Home", type: "expense", categories: [{ name: "Costs", items: [{ name: "Rent" }] }] },
  ];
  const year = () => ({
    type: "dynamic",
    groups,
    months: { 1: { transactions: [], manualEntries: { Salary: 1000 } } },
  });
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    decimals: 2,
    availableTags: [],
    fxRates: {},
    fxRatesByDate: {},
    years: { 2024: year(), 2025: year() },
  };
}

async function openOverview(page, cfg, lang = "en", year = 2025) {
  const financialWrites = [];
  if (process.env.BUDGET_INTER_FONT_PATH) {
    const fontUrl =
      "https://fonts.gstatic.com/s/inter/v20/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2";
    await page.route("https://fonts.googleapis.com/**", (route) =>
      route.fulfill({
        contentType: "text/css",
        body: `@font-face { font-family: 'Inter'; font-style: normal; font-weight: 100 900; src: url('${fontUrl}') format('woff2'); }`,
      })
    );
    await page.route(fontUrl, (route) =>
      route.fulfill({ path: process.env.BUDGET_INTER_FONT_PATH, contentType: "font/woff2" })
    );
  }
  const namespaceId = `dir:v1:${"5".repeat(64)}`;
  await routeBudgetAuthority(page, cfg, namespaceId, (next) => financialWrites.push(next));
  await page.addInitScript(
    ({ lang, year }) => {
      for (const [key, value] of Object.entries({
        "meridian:lang": lang,
        "meridian:theme": lang === "en" ? "moon" : "dawn",
        "meridian:activeTab": "budget",
        "meridian:budget:layout:view": "overview",
        "meridian:budget:layout:selectedYear": year,
      }))
        globalThis.localStorage.setItem(key, JSON.stringify(value));
    },
    { lang, year }
  );
  await page.goto("/");
  await expect(page.locator(".budget-overview")).toBeVisible({ timeout: 30000 });
  if (process.env.BUDGET_INTER_FONT_PATH) {
    await page.waitForFunction(() =>
      [...globalThis.document.fonts].some(
        (face) => face.family.replaceAll("'", "").replaceAll('"', "") === "Inter"
      )
    );
    expect(
      await page.evaluate(async () => {
        await globalThis.document.fonts.load("400 12px Inter");
        return [...globalThis.document.fonts].some(
          (face) =>
            face.family.replaceAll("'", "").replaceAll('"', "") === "Inter" &&
            face.status === "loaded"
        );
      })
    ).toBe(true);
  }
  return financialWrites;
}

for (const width of [1440, 960, 390]) {
  test(`category contributions preserve refunds, alignment and navigation at ${width}px`, async ({
    page,
  }, testInfo) => {
    const lang = width === 390 ? "pt-BR" : "en";
    const labels = lang === "en" ? en : ptBR;
    await page.setViewportSize({ width, height: 1000 });
    const cfg = fixture();
    cfg.years[2025].groups = [
      ...globalThis.structuredClone(cfg.years[2025].groups),
      {
        name: "Refunds",
        type: "expense",
        categories: [
          { name: "Returned purchases and reimbursements", items: [{ name: "Returned item" }] },
        ],
      },
    ];
    cfg.years[2025].months[1].manualEntries = { Salary: 1000, Rent: -300, "Returned item": 100 };
    const original = JSON.stringify(cfg);
    const writes = await openOverview(page, cfg, lang);
    const overview = page.locator(".budget-overview");
    const categoryView = overview.getByRole("region", {
      name: `${labels.categories} · ${labels.expenses}`,
      exact: true,
    });
    const refund = categoryView.locator("summary").filter({ hasText: "Returned purchases" });
    const costs = categoryView.locator("summary").filter({ hasText: "Costs" });
    const percent = (value) =>
      new Intl.NumberFormat(lang, { style: "percent", minimumFractionDigits: 1 }).format(value);
    await expect(costs).toContainText(percent(1.5));
    await expect(refund).toContainText(percent(-0.5));
    await refund.scrollIntoViewIfNeeded();
    const geometry = await categoryView.evaluate((element) => {
      const rect = (selector) => element.querySelector(selector).getBoundingClientRect();
      const negative = rect('[data-direction="negative"]');
      const negativeZero = element
        .querySelector('[data-direction="negative"]')
        .previousElementSibling.getBoundingClientRect();
      const positive = rect('[data-direction="positive"]');
      const positiveZero = element
        .querySelector('[data-direction="positive"]')
        .previousElementSibling.getBoundingClientRect();
      return {
        negativeLeft: negative.left,
        negativeRight: negative.right,
        negativeZero: negativeZero.left,
        positiveLeft: positive.left,
        positiveZero: positiveZero.left,
        amounts: [...element.querySelectorAll("summary .budget-overview-amount")].map(
          (node) => node.getBoundingClientRect().right
        ),
        shares: [...element.querySelectorAll("summary .budget-overview-share")].map(
          (node) => node.getBoundingClientRect().right
        ),
        labelOffsets: [...element.querySelectorAll(".budget-overview-category-group")].map(
          (group) =>
            group.querySelector("summary .budget-overview-name").getBoundingClientRect().left -
            group.querySelector("h5 .budget-overview-name").getBoundingClientRect().left
        ),
        width: globalThis.document.documentElement.clientWidth,
        scroll: globalThis.document.documentElement.scrollWidth,
      };
    });
    expect(geometry.negativeLeft).toBeLessThan(geometry.negativeZero);
    expect(Math.abs(geometry.negativeRight - geometry.negativeZero)).toBeLessThan(1);
    expect(Math.abs(geometry.positiveLeft - geometry.positiveZero)).toBeLessThan(1);
    if (width === 1440)
      expect(Math.max(...geometry.amounts) - Math.min(...geometry.amounts)).toBeLessThan(1);
    expect(Math.max(...geometry.shares) - Math.min(...geometry.shares)).toBeLessThan(1);
    expect(geometry.labelOffsets.every((offset) => Math.abs(offset) < 1)).toBe(true);
    expect(geometry.scroll).toBe(geometry.width);
    await refund.focus();
    await page.keyboard.press("Enter");
    await expect(refund.locator("..")).toHaveAttribute("open", "");
    await expect(
      categoryView.locator(".budget-overview-leaf").filter({ hasText: "Returned item" })
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`signed-contributions-${width}.png`),
      fullPage: true,
    });
    await overview
      .getByRole("group", { name: labels.categoryScope })
      .getByRole("button", { name: labels.income, exact: true })
      .click();
    await expect(
      overview.getByRole("region", { name: `${labels.categories} · ${labels.income}`, exact: true })
    ).toContainText("Salary");
    await expect(overview.locator(".budget-overview-tree")).not.toContainText("Returned purchases");
    await overview
      .getByRole("combobox", { name: labels.exploreYear, exact: true })
      .selectOption("2024");
    await expect(overview.locator(".budget-overview-detail-heading")).toContainText("2024");
    await overview
      .getByRole("combobox", { name: labels.metric, exact: true })
      .selectOption("median");
    await expect(overview.locator(".budget-overview-categories")).not.toContainText("%");
    expect(writes).toEqual([]);
    expect(JSON.stringify(cfg)).toBe(original);
  });
}

for (const width of [1440, 390]) {
  test(`local year changes keep the reading position at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    const cfg = fixture();
    const groups = Array.from({ length: 7 }, (_, groupIndex) => ({
      name: `Group ${groupIndex}`,
      type: groupIndex === 0 ? "income" : "expense",
      categories: Array.from({ length: 2 }, (_, categoryIndex) => ({
        name: `Category ${groupIndex}-${categoryIndex}`,
        items: [{ name: `Item ${groupIndex}-${categoryIndex}` }],
      })),
    }));
    const year = {
      type: "dynamic",
      groups,
      months: {
        1: {
          transactions: [],
          manualEntries: Object.fromEntries(
            groups.flatMap((group) =>
              group.categories.map((category) => [
                category.items[0].name,
                group.type === "income" ? 2000 : -100,
              ])
            )
          ),
        },
      },
    };
    cfg.years = Object.fromEntries(
      [2023, 2024, 2025].map((key) => [key, globalThis.structuredClone(year)])
    );
    const writes = await openOverview(page, cfg, "en", 2024);
    await page.getByRole("button", { name: "Explore 2024", exact: true }).click();
    const localYear = page.getByRole("combobox", { name: "Explore year", exact: true });
    await localYear.focus();
    const position = () => localYear.evaluate((element) => element.getBoundingClientRect().top);
    const before = await position();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(localYear).toHaveValue("2025");
    await expect(page.locator(".budget-overview-detail-heading")).toHaveText(
      "2025 · Year in detail"
    );
    await expect(localYear).toBeFocused();
    expect(Math.abs((await position()) - before)).toBeLessThan(1);
    await localYear.selectOption("2024");
    await expect(page.locator(".budget-overview-detail-heading")).toHaveText(
      "2024 · Year in detail"
    );
    expect(Math.abs((await position()) - before)).toBeLessThan(1);
    expect(writes).toEqual([]);
  });
}

test.describe("Overview real-clock maturity", () => {
  test.use({ timezoneId: "Pacific/Kiritimati" });
  test("withholds a matured provisional quote at UTC rollover while offline", async ({ page }) => {
    await page.clock.install({ time: new Date("2025-12-31T23:59:00Z") });
    const cfg = fixture();
    cfg.years = { 2026: cfg.years[2025] };
    cfg.years[2026].months[1].transactions = [
      { id: "maturity", date: "2026-01-01", currency: "USD", amount: -100, tag: "Rent" },
    ];
    cfg.fxRatesByDate = {
      "USD/EUR": {
        "2026-01-01": {
          rate: 0.9,
          date: "2025-12-31",
          fetchedAt: "2025-12-31T12:00:00Z",
          provisional: true,
        },
      },
    };
    await page.route("**/api/fx-rate**", (route) =>
      route.fulfill({ status: 503, json: { detail: "Synthetic offline" } })
    );
    await openOverview(page, cfg, "en", 2026);
    await page.clock.pauseAt(new Date("2025-12-31T23:59:59Z"));
    const table = page.locator(".budget-overview table").first();
    await expect(table).toContainText("910.00 EUR");
    await page.clock.runFor(2000);
    await expect(table).not.toContainText("910.00 EUR");
    await expect(page.locator(".budget-overview").getByRole("status")).toContainText(
      "Loading dated exchange rates"
    );
    await expect(
      table
        .getByRole("row")
        .filter({ has: page.getByRole("button", { name: "Explore 2026", exact: true }) })
    ).toContainText("Current year");
  });
});

for (const lang of ["en", "pt-BR"]) {
  test(`nonselected exclusions and failed FX remain visible and recoverable (${lang})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: lang === "en" ? 1440 : 390, height: 1000 });
    const cfg = fixture();
    cfg.years[2024].months[1].transactions = [
      { id: "excluded", date: "2024-01-05", currency: "USD", amount: -900, tag: null },
    ];
    let recover = false;
    await page.route("**/api/fx-rate**", (route) =>
      route.fulfill(
        recover
          ? { json: { rate: 1, date: "2024-01-05", valid: true } }
          : { status: 503, json: { detail: "Synthetic offline" } }
      )
    );
    await openOverview(page, cfg, lang);
    const overview = page.locator(".budget-overview");
    const excluded = overview.getByTestId("overview-exclusions");
    await expect(excluded).toContainText(
      lang === "en" ? "Excluded / uncategorized" : "Excluídos / sem categoria"
    );
    await expect(excluded).toContainText("—");
    await expect(overview.getByRole("alert")).toContainText("2024", { timeout: 15000 });
    await page.screenshot({
      path: testInfo.outputPath(`overview-recovery-${lang}.png`),
      fullPage: true,
    });
    recover = true;
    const retry = overview.getByRole("button", {
      name: lang === "en" ? "Retry FX" : "Tentar câmbio novamente",
    });
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(overview.getByRole("alert")).toHaveCount(0);
    await expect(excluded).toContainText(lang === "en" ? "-900.00 EUR" : "-900,00 EUR");
    await expect(overview.locator("table").first().locator("tfoot")).toContainText(
      lang === "en" ? "2,000.00 EUR" : "2.000,00 EUR"
    );
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBe(
      lang === "en" ? 1440 : 390
    );
  });
}
