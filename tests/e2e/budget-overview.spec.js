import { expect, test } from "@playwright/test";
import process from "node:process";
import { en, ptBR } from "../../src/i18n/budgetOverviewMessages.js";
import { waitForAppReady } from "./appReady.js";
import { routeBudgetAuthority } from "./budgetAuthority.js";

function fixture() {
  const groups = [
    {
      name: "Work",
      type: "income",
      categories: [{ name: "Earnings", items: [{ name: "Salary" }] }],
    },
    { name: "Home", type: "expense", categories: [{ name: "Housing", items: [{ name: "Rent" }] }] },
  ];
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    decimals: 2,
    availableTags: [],
    fxRates: {},
    fxRatesByDate: {},
    years: {
      2020: {
        type: "static",
        groups: globalThis.structuredClone(groups),
        values: {
          Salary: [1000, 1000, ...Array(10).fill(0)],
          Rent: [-300, -500, ...Array(10).fill(0)],
        },
      },
      2021: {
        type: "dynamic",
        groups: globalThis.structuredClone(groups),
        months: {
          1: { transactions: [], manualEntries: { Salary: 1000, Rent: -300 } },
          2: { transactions: [], manualEntries: { Salary: 2000, Rent: -500 } },
          3: { transactions: [], manualEntries: { Salary: 9000, Rent: -100 } },
        },
      },
      2035: {
        type: "dynamic",
        groups: globalThis.structuredClone(groups),
        months: {
          1: {
            transactions: [
              {
                id: "synthetic-overview-fx",
                date: "2035-01-10",
                amount: 100,
                currency: "USD",
                tag: "Salary",
              },
            ],
            manualEntries: {},
          },
        },
      },
    },
  };
}

for (const lang of ["en", "pt-BR"]) {
  test(`recorded overview is exact, read-only and usable (${lang})`, async ({
    context,
    page,
  }, testInfo) => {
    const labels = lang === "en" ? en : ptBR;
    if (process.env.BUDGET_INTER_FONT_PATH) {
      const fontUrl =
        "https://fonts.gstatic.com/s/inter/v20/UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7.woff2";
      await context.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({
          contentType: "text/css",
          body: `@font-face { font-family: 'Inter'; font-style: normal; font-weight: 100 900; font-display: swap; src: url('${fontUrl}') format('woff2'); }`,
        })
      );
      await context.route(fontUrl, (route) =>
        route.fulfill({ path: process.env.BUDGET_INTER_FONT_PATH, contentType: "font/woff2" })
      );
    }
    const budget = fixture();
    const original = JSON.stringify(budget);
    const financialWrites = [];
    const namespaceId = `dir:v1:${"7".repeat(64)}`;
    await routeBudgetAuthority(context, budget, namespaceId, (next) => financialWrites.push(next));
    await context.route("**/api/fx-rate**", () => {});
    await page.setViewportSize({ width: lang === "en" ? 1440 : 390, height: 1000 });
    await page.addInitScript((language) => {
      globalThis.localStorage.setItem("meridian:lang", JSON.stringify(language));
      globalThis.localStorage.setItem(
        "meridian:theme",
        JSON.stringify(language === "en" ? "moon" : "dawn")
      );
      globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
      globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("overview"));
      globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", "2021");
    }, lang);
    await page.goto("/");
    await waitForAppReady(page);
    if (process.env.BUDGET_INTER_FONT_PATH) {
      await page.waitForFunction(() =>
        [...globalThis.document.fonts].some(
          (face) => face.family.replaceAll("'", "").replaceAll('"', "") === "Inter"
        )
      );
      const fontProof = await page.evaluate(async () => {
        await globalThis.document.fonts.load("400 12px Inter");
        await globalThis.document.fonts.ready;
        return {
          checked: globalThis.document.fonts.check("400 12px Inter"),
          loaded: [...globalThis.document.fonts].some(
            (face) =>
              face.family.replaceAll("'", "").replaceAll('"', "") === "Inter" &&
              face.status === "loaded"
          ),
        };
      });
      expect(fontProof).toEqual({ checked: true, loaded: true });
      await testInfo.attach("inter-font-proof", {
        body: JSON.stringify(fontProof),
        contentType: "application/json",
      });
    }
    const overview = page.locator(".budget-overview");
    if (lang === "pt-BR") await expect(overview).toHaveCSS("color", "rgb(87, 82, 121)");
    const measure = overview.getByRole("combobox", { name: labels.metric, exact: true });
    await expect(measure).toHaveCSS("appearance", "none");
    const selectTheme = await measure.evaluate((element) => {
      const style = globalThis.getComputedStyle(element);
      const surface = globalThis.getComputedStyle(element.closest(".budget-overview"));
      return {
        text: style.color,
        expectedText: surface.color,
        background: style.backgroundColor,
      };
    });
    expect(selectTheme.text).toBe(selectTheme.expectedText);
    expect(selectTheme.background).not.toBe("rgb(255, 255, 255)");
    expect(selectTheme.background).not.toBe("rgba(0, 0, 0, 0)");
    await expect(overview.getByRole("heading", { name: labels.title, exact: true })).toBeVisible();
    const table = overview.locator("table").first();
    const yearRow = table
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: `${labels.explore} 2021`, exact: true }) });
    const money = (value) =>
      `${new Intl.NumberFormat(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)} EUR`;
    await expect(yearRow).toContainText(money(12000));
    await expect(yearRow).toContainText(money(900));
    await expect(yearRow).toContainText(money(11100));
    await expect(yearRow).toContainText("92");
    const missingRow = table
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: `${labels.explore} 2035`, exact: true }) });
    await expect(missingRow).toContainText(
      lang === "en" ? "Loading dated exchange rates" : "Carregando câmbio das datas"
    );
    await expect(missingRow.locator("td").nth(1)).toHaveText("—");
    await expect(table.locator("tfoot")).not.toContainText(money(14000));
    await expect(overview.getByText(labels.comparisonHelp, { exact: true })).toBeVisible();
    await expect(overview.locator(".budget-overview-comparison")).toContainText(money(10000));
    await expect(overview.locator(".budget-overview-comparison")).not.toContainText("%");
    await expect(overview.getByText(labels.signedHelp, { exact: true })).toBeVisible();
    const picker = overview.locator(".budget-overview-column-picker");
    const columnsTrigger = picker.getByRole("button", {
      name: new RegExp(`^${labels.columns} \\(`),
    });
    await expect(columnsTrigger).toHaveAttribute("aria-expanded", "false");
    await columnsTrigger.scrollIntoViewIfNeeded();
    const beforeMenu = await table.boundingBox();
    await columnsTrigger.click();
    await expect(picker.getByRole("searchbox")).toBeFocused();
    const menuBounds = await picker.locator(".budget-overview-column-options").boundingBox();
    expect(menuBounds.width).toBeLessThanOrEqual(380);
    expect(menuBounds.x).toBeGreaterThanOrEqual(0);
    expect(menuBounds.y).toBeGreaterThanOrEqual(0);
    expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(1000);
    expect((await table.boundingBox()).y).toBeCloseTo(beforeMenu.y, 0);
    await picker.getByRole("checkbox", { name: labels.expense, exact: true }).check();
    await picker
      .getByRole("checkbox", { name: `Home › Housing · ${labels.expense}`, exact: true })
      .check();
    const fullShare = new Intl.NumberFormat(lang, {
      style: "percent",
      minimumFractionDigits: 1,
    }).format(1);
    await expect(yearRow).toContainText(fullShare);
    await expect(
      table.getByRole("columnheader", { name: `${labels.expenses} · ${labels.total}`, exact: true })
    ).toBeVisible();
    await expect(missingRow.locator("td").last()).toContainText("—");
    await expect(picker.getByRole("searchbox")).toBeInViewport();
    await page.screenshot({
      path: testInfo.outputPath(`budget-columns-${lang}.png`),
      fullPage: true,
    });
    await picker.getByRole("searchbox", { name: labels.findColumns }).fill("Housing");
    await expect(picker.getByRole("checkbox")).toHaveCount(1);
    await picker.getByRole("searchbox").fill("");
    await picker.getByRole("checkbox", { name: labels.balance, exact: true }).uncheck();
    await expect(
      table.getByRole("columnheader", { name: `${labels.balance} · ${labels.total}`, exact: true })
    ).toHaveCount(0);
    await picker.getByRole("button", { name: labels.resetColumns }).click();
    await expect(
      table.getByRole("columnheader", { name: `${labels.balance} · ${labels.total}`, exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(columnsTrigger).toBeFocused();
    await expect(columnsTrigger).toHaveAttribute("aria-expanded", "false");
    await columnsTrigger.click();
    await overview.getByRole("heading", { name: labels.compareYears, exact: true }).click();
    await expect(columnsTrigger).toHaveAttribute("aria-expanded", "false");
    await expect(
      overview.locator(".budget-overview-tree").locator("summary").first()
    ).toContainText(fullShare);
    const beforeFilter = await table.innerText();
    const chartTrigger = overview.getByRole("button", {
      name: `${labels.show} ${labels.allSelected}`,
      exact: true,
    });
    const show = overview.getByRole("group", { name: labels.show, exact: true });
    await expect(show).toHaveCount(0);
    await chartTrigger.scrollIntoViewIfNeeded();
    const chartBefore = await overview.locator(".budget-overview-chart").boundingBox();
    await chartTrigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(chartTrigger).toHaveAttribute("aria-expanded", "true");
    await expect(show.getByRole("checkbox")).toHaveCount(3);
    await expect(show.getByRole("checkbox", { name: labels.income, exact: true })).toBeFocused();
    const choicesBounds = await show.boundingBox();
    expect(choicesBounds.x).toBeGreaterThanOrEqual(0);
    expect(choicesBounds.x + choicesBounds.width).toBeLessThanOrEqual(lang === "en" ? 1440 : 390);
    expect(choicesBounds.y + choicesBounds.height).toBeLessThanOrEqual(1000);
    expect((await overview.locator(".budget-overview-chart").boundingBox()).y).toBeCloseTo(
      chartBefore.y,
      0
    );
    await page.screenshot({
      path: testInfo.outputPath(`budget-chart-selector-${lang}.png`),
      fullPage: true,
    });
    await show.getByRole("checkbox", { name: labels.income, exact: true }).uncheck();
    await expect(show.getByRole("checkbox", { name: labels.expenses, exact: true })).toBeDisabled();
    await expect(
      overview.getByRole("img", { name: `${labels.expensesChart} · ${labels.total}` })
    ).toBeVisible();
    await expect(overview.locator(".recharts-bar")).toHaveCount(1);
    await show.getByRole("checkbox", { name: labels.income, exact: true }).check();
    await show.getByRole("checkbox", { name: labels.expenses, exact: true }).uncheck();
    await expect(
      overview.getByRole("img", { name: `${labels.incomeChart} · ${labels.total}` })
    ).toBeVisible();
    await expect(overview.locator(".recharts-bar")).toHaveCount(1);
    await expect(
      overview.getByRole("button", { name: `${labels.show} ${labels.income}`, exact: true })
    ).toHaveAttribute("aria-expanded", "true");
    await expect(show.getByRole("checkbox", { name: labels.selectAll, exact: true })).toBeChecked({
      indeterminate: true,
    });
    await show.getByRole("checkbox", { name: labels.selectAll, exact: true }).check();
    await expect(overview.locator(".recharts-bar")).toHaveCount(2);
    expect(await table.innerText()).toBe(beforeFilter);
    await page.keyboard.press("Escape");
    await expect(chartTrigger).toBeFocused();
    await expect(show).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(show).toBeVisible();
    await measure.focus();
    await expect(show).toHaveCount(0);
    const firstBar = overview.locator(".recharts-bar-rectangle").first();
    await firstBar.hover();
    await expect(overview.locator(".recharts-tooltip-wrapper")).toBeVisible();
    await expect(overview.locator(".recharts-tooltip-cursor")).toHaveAttribute(
      "fill-opacity",
      "0.05"
    );
    await expect(overview.locator('[data-active-year="true"]')).toHaveText("2020");
    await expect(overview.locator('[data-active-year="true"]')).toHaveAttribute(
      "font-weight",
      "700"
    );
    await page.screenshot({
      path: testInfo.outputPath(`budget-hover-${lang}.png`),
      fullPage: true,
    });
    await page.mouse.move(0, 0);
    await overview.locator(".budget-overview-help summary").focus();
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() =>
        Boolean(globalThis.document.activeElement.closest(".recharts-wrapper"))
      )
    ).toBe(false);
    await expect(overview.getByText("Static · coverage unknown", { exact: true })).toHaveCount(0);
    const help = overview.locator(".budget-overview-help");
    await help.locator("summary").click();
    await expect(help).toContainText(labels.coverageHelp);
    await expect(help).toContainText(labels.monthlyHelp);
    await help.locator("summary").click();
    await page.screenshot({
      path: testInfo.outputPath(`budget-overview-total-${lang}.png`),
      fullPage: true,
    });
    await measure.selectOption("average");
    await expect(picker).toBeVisible();
    await expect(overview.locator(".budget-overview-tree")).not.toContainText("%");
    await expect(overview.getByText(labels.signedHelp, { exact: true })).toHaveCount(0);
    await expect(overview.getByText(labels.recorded, { exact: true })).toHaveCount(0);
    await expect(overview.getByText(labels.recordedMonthly, { exact: true })).toBeVisible();
    await expect(overview.getByText(labels.independentHelp, { exact: true })).toBeVisible();
    await expect(yearRow).toContainText(`3 ${labels.nonzeroMonths}`);
    await expect(yearRow).toContainText(money(4000));
    await expect(table.locator("tfoot")).toHaveCount(0);
    await expect(overview.locator(".budget-overview-comparison")).toHaveCount(0);
    await expect(overview.locator(".budget-overview-year-totals")).toContainText(money(4000));
    await expect(overview.locator(".budget-overview-year-totals")).toContainText(money(300));
    await measure.selectOption("median");
    await expect(picker).toBeVisible();
    await expect(overview.locator(".budget-overview-tree")).not.toContainText("%");
    await expect(yearRow).toContainText(money(2000));
    await expect(overview.locator(".budget-overview-year-totals")).toContainText(money(2000));
    await overview.locator("summary").filter({ hasText: "Housing" }).click();
    await expect(
      overview.locator(".budget-overview-leaf").filter({ hasText: "Rent" })
    ).toContainText(money(300));
    await overview.locator(".budget-overview-detail-heading").evaluate((element) => {
      element.addEventListener("focus", () => {
        element.dataset.focusedYearText = element.textContent;
      });
    });
    await overview.getByRole("button", { name: `${labels.explore} 2020`, exact: true }).click();
    await expect(
      overview.getByRole("heading", { name: `2020 · ${labels.breakdown}`, exact: true })
    ).toBeVisible();
    await expect(overview.getByText(labels.staticCoverage, { exact: true })).toBeVisible();
    await expect(overview.locator(".budget-overview-detail-heading")).toBeFocused();
    await expect(overview.locator(".budget-overview-detail-heading")).toHaveAttribute(
      "data-focused-year-text",
      `2020 · ${labels.breakdown}`
    );
    const detailPosition = await overview
      .locator(".budget-overview-detail-heading")
      .evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, viewport: globalThis.innerHeight };
      });
    expect(detailPosition.top).toBeGreaterThanOrEqual(0);
    expect(detailPosition.bottom).toBeLessThanOrEqual(detailPosition.viewport);
    await overview.getByRole("button", { name: `${labels.explore} 2020`, exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(
      overview.getByRole("button", { name: `${labels.explore} 2021`, exact: true })
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      overview.getByRole("heading", { name: `2021 · ${labels.breakdown}`, exact: true })
    ).toBeVisible();
    const housingDisclosure = overview.locator("summary").filter({ hasText: "Housing" });
    await housingDisclosure.focus();
    await page.keyboard.press("Enter");
    await expect(housingDisclosure.locator("..")).toHaveAttribute("open", "");
    const geometry = await overview.evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      scrollWidth: element.scrollWidth,
      pageWidth: globalThis.document.documentElement.clientWidth,
      pageScroll: globalThis.document.documentElement.scrollWidth,
    }));
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
    expect(geometry.pageScroll).toBeLessThanOrEqual(geometry.pageWidth + 1);
    expect(financialWrites).toEqual([]);
    expect(JSON.stringify(budget)).toBe(original);
    await page.screenshot({
      path: testInfo.outputPath(`budget-overview-${lang}.png`),
      fullPage: true,
    });
  });
}
