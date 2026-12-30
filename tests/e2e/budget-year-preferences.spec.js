import { expect, test } from "@playwright/test";
import process from "node:process";
import { routeBudgetAuthority } from "./budgetAuthority.js";
import { waitForAppReady } from "./appReady.js";

const namespaceId = `dir:v1:${"7".repeat(64)}`;

test.beforeEach(async ({ context }) => {
  if (!process.env.BUDGET_INTER_FONT_PATH) return;
  await context.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({
      contentType: "text/css",
      body: "@font-face { font-family: Inter; font-weight: 100 900; src: url('/synthetic-inter.woff2') format('woff2'); }",
    })
  );
  await context.route("**/synthetic-inter.woff2", (route) =>
    route.fulfill({ contentType: "font/woff2", path: process.env.BUDGET_INTER_FONT_PATH })
  );
});

async function openBudget(context, page, lang = "en", expenseGroups = []) {
  const writes = [];
  const authority = await routeBudgetAuthority(
    context,
    {
      baseCurrency: "EUR",
      years: Object.fromEntries(
        [2025, 2026].map((year) => [
          year,
          {
            type: "dynamic",
            groups: [
              {
                id: "income",
                name: "Income",
                type: "income",
                categories: [
                  {
                    id: "salary",
                    name: "Salary",
                    catalogId: "income.salary",
                    catalogLabelMode: "default",
                    items: [
                      { id: "first", name: "First" },
                      { id: "second", name: "Second" },
                    ],
                  },
                ],
              },
              ...expenseGroups,
            ],
            months: { 1: { transactions: [], manualEntries: { First: 2000, Second: 1000 } } },
          },
        ])
      ),
    },
    namespaceId,
    (saved) => writes.push(saved)
  );
  const original = globalThis.structuredClone(authority.saved);
  await context.addInitScript(
    ({ language, namespace }) => {
      const storage = globalThis.localStorage;
      storage.setItem("meridian:lang", JSON.stringify(language));
      storage.setItem("meridian:activeTab", JSON.stringify("budget"));
      storage.setItem("meridian:theme", JSON.stringify("moon"));
      if (!storage.getItem("meridian:budget:layout:selectedYear"))
        storage.setItem("meridian:budget:layout:selectedYear", "2025");
      storage.setItem("meridian:dataNamespace", namespace);
    },
    { language: lang, namespace: namespaceId }
  );
  await page.clock.setFixedTime(new Date("2026-09-25T10:00:00Z"));
  await page.goto("/");
  await waitForAppReady(page);
  const table = page.getByTestId("budget-yearly-table-scroll").getByRole("table");
  await expect(table).toHaveAccessibleName(/2025.*EUR/);
  if (process.env.BUDGET_INTER_FONT_PATH) {
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const faces = await globalThis.document.fonts.load("14px Inter");
          return faces.some((face) => face.family === "Inter" && face.status === "loaded");
        })
      )
      .toBe(true);
  }
  return { authority, original, writes, table };
}

for (const [lang, width] of [
  ["en", 1440],
  ["pt-BR", 390],
]) {
  test(`compact group labels align income shares and retain trailing drag targets (${lang}, ${width}px)`, async ({
    context,
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    const expenseGroups = [
      ["fixed_essentials", "Fixed essentials"],
      ["variable_essentials", "Variable essentials"],
      ["non_monthly_essentials", "Non-monthly essentials"],
      ["discretionary", "Discretionary"],
    ].map(([id, name]) => ({
      id,
      name,
      type: id === "discretionary" ? "discretionary" : "expense",
      planningGroup: id,
      catalogLabelMode: "default",
      categories: [],
    }));
    const { authority, original, writes, table } = await openBudget(
      context,
      page,
      lang,
      expenseGroups
    );
    const percentageLabel = lang === "en" ? "% of Income" : "% da Receita";
    const labels = table.getByRole("rowheader", { name: percentageLabel, exact: true });
    await expect(labels).toHaveCount(4);
    const assertAlignment = async () => {
      for (const label of await labels.all()) {
        const geometry = await label.evaluate((cell) => {
          const group = cell.closest("tr").previousElementSibling;
          const name = group
            .querySelector("[aria-expanded]")
            .nextElementSibling.querySelector("button");
          const text = globalThis.document.createRange();
          text.selectNodeContents(cell);
          return {
            labelX: text.getClientRects()[0].left,
            nameX: name.getBoundingClientRect().left,
            cellX: cell.getBoundingClientRect().left,
          };
        });
        expect(Math.abs(geometry.labelX - geometry.nameX), JSON.stringify(geometry)).toBeLessThan(
          1
        );
        const inset = geometry.nameX - geometry.cellX;
        expect(inset, JSON.stringify(geometry)).toBeGreaterThanOrEqual(24);
        expect(inset, JSON.stringify(geometry)).toBeLessThanOrEqual(32);
      }
      for (const grip of await table.locator(".budget-yearly-drag-handle").all()) {
        const geometry = await grip.evaluate((element) => {
          const target = element.getBoundingClientRect();
          const cell = element.closest("td").getBoundingClientRect();
          const label = element.previousElementSibling.getBoundingClientRect();
          return {
            width: target.width,
            height: target.height,
            gap: target.left - label.right,
            rightInset: cell.right - target.right,
          };
        });
        expect(geometry.width, JSON.stringify(geometry)).toBeGreaterThanOrEqual(24);
        expect(geometry.height, JSON.stringify(geometry)).toBeGreaterThanOrEqual(24);
        expect(geometry.gap, JSON.stringify(geometry)).toBeGreaterThanOrEqual(6);
        expect(geometry.rightInset, JSON.stringify(geometry)).toBeGreaterThanOrEqual(6);
        expect(geometry.rightInset, JSON.stringify(geometry)).toBeLessThan(8);
      }
    };
    await page
      .getByRole("button", {
        name: lang === "en" ? "Expand all" : "Expandir tudo",
        exact: true,
      })
      .click();
    await assertAlignment();
    await page.screenshot({ path: testInfo.outputPath("expanded-groups.png"), fullPage: true });
    await table.locator(".budget-yearly-group").nth(1).hover();
    await assertAlignment();
    await page
      .getByRole("button", {
        name: lang === "en" ? "Collapse all" : "Recolher tudo",
        exact: true,
      })
      .click();
    await assertAlignment();
    expect(
      (await table.locator(".budget-yearly-group").nth(3).boundingBox()).height
    ).toBeGreaterThan(30);
    await page.screenshot({ path: testInfo.outputPath("aligned-groups.png") });
    await page.getByTestId("budget-yearly-table-scroll").evaluate((element) => {
      element.scrollLeft = 100;
    });
    await assertAlignment();
    expect(authority.saved).toEqual(original);
    expect(writes).toEqual([]);
  });
}

for (const [lang, width] of [
  ["en", 1440],
  ["pt-BR", 390],
]) {
  test(`year changes keep summary and navigation geometry stable (${lang}, ${width}px)`, async ({
    context,
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await openBudget(context, page, lang);
    const previous = page.getByRole("button", {
      name: lang === "en" ? "Previous year" : "Ano anterior",
      exact: true,
    });
    const next = page.getByRole("button", {
      name: lang === "en" ? "Next year" : "Próximo ano",
      exact: true,
    });
    const geometry = async () =>
      page.evaluate(() => {
        const summary = globalThis.document.querySelector(".budget-summary");
        const table = globalThis.document.querySelector(".budget-yearly-table");
        return {
          height: summary.getBoundingClientRect().height,
          tableOffset: table.getBoundingClientRect().top - summary.getBoundingClientRect().top,
        };
      });
    const historical = await geometry();
    await expect(page.locator(".budget-summary-card")).toHaveCount(3);
    const previousY = (await previous.boundingBox()).y;
    await next.click();
    await expect(
      page.getByRole("button", { name: /Information: Projected Year-End|Informações: Projeção/ })
    ).toBeVisible();
    const current = await geometry();
    await expect(page.locator(".budget-summary-card")).toHaveCount(4);
    expect(current.height).toBe(historical.height);
    expect(current.tableOffset).toBe(historical.tableOffset);
    expect((await previous.boundingBox()).y).toBe(previousY);
    await page.screenshot({ path: testInfo.outputPath("current.png") });
    await previous.click();
    expect(await geometry()).toEqual(historical);
    await page.screenshot({ path: testInfo.outputPath("historical.png") });
  });
}

test("each year restores bulk and individual expansion after navigation, remount and hard refresh without financial writes", async ({
  context,
  page,
}) => {
  const { authority, original, writes, table } = await openBudget(context, page);
  const previous = page.getByRole("button", { name: "Previous year", exact: true });
  const next = page.getByRole("button", { name: "Next year", exact: true });
  const expandAll = () => page.getByRole("button", { name: "Expand all", exact: true }).click();
  const collapseAll = () => page.getByRole("button", { name: "Collapse all", exact: true }).click();
  await expandAll();
  await collapseAll();
  await expect(table.locator(".budget-yearly-group [aria-expanded]")).toHaveAttribute(
    "aria-expanded",
    "false"
  );
  await next.click();
  await expect(table.locator(".budget-yearly-group [aria-expanded]")).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  await expandAll();
  await previous.click();
  await expect(table.locator(".budget-yearly-group [aria-expanded]")).toHaveAttribute(
    "aria-expanded",
    "false"
  );
  await page.reload();
  await expect(table).toHaveAccessibleName(/2025.*EUR/);
  await expect(table.locator(".budget-yearly-group [aria-expanded]")).toHaveAttribute(
    "aria-expanded",
    "false"
  );
  await next.click();
  await expect(page.getByRole("button", { name: "Collapse all", exact: true })).toBeVisible();
  const salary = table.getByRole("button", { name: /^(Expand|Collapse) Salary$/ });
  await salary.click();
  await expect(salary).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await page.getByRole("button", { name: "Yearly", exact: true }).click();
  await expect(salary).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(table).toHaveAccessibleName(/2026.*EUR/);
  await expect(salary).toHaveAttribute("aria-expanded", "false");
  expect(authority.saved).toEqual(original);
  expect(writes).toEqual([]);
  expect(
    await page.evaluate(() =>
      JSON.parse(globalThis.localStorage.getItem("meridian:budget-catalog-preview"))
    )
  ).toEqual(original);
});
