import { expect, test } from "@playwright/test";

import { waitForAppReady } from "./appReady.js";
import { BUDGET_KEY, saveBudgetFixture } from "./budgetAuthority.js";

const cases = [
  {
    name: "compact columns still scroll when the available width is insufficient",
    viewport: { width: 1600, height: 1080 },
    sidebarWidth: 240,
    overflow: true,
  },
  {
    name: "compact columns fit at the former overflow boundary",
    viewport: { width: 1930, height: 1080 },
    sidebarWidth: 240,
    overflow: false,
  },
];

for (const layout of cases) {
  test(`keeps the yearly Savings Rate clear of the scrollbar: ${layout.name}`, async ({ page }) => {
    await page.setViewportSize(layout.viewport);
    await page.addInitScript((width) => {
      globalThis.localStorage.setItem("meridian:sidebarWidth", JSON.stringify(width));
      globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
    }, layout.sidebarWidth);

    await page.goto("/");
    await waitForAppReady(page);
    await page.getByRole("button", { name: "BUDGET", exact: true }).click();

    const scroller = page.getByTestId("budget-yearly-table-scroll");
    const savingsRate = scroller.getByText("Savings Rate", { exact: true });
    await expect(scroller).toBeVisible();
    await expect(savingsRate).toBeVisible();

    const geometry = await scroller.evaluate((element) => {
      const savings = [...element.querySelectorAll("td")].find(
        (cell) => cell.textContent?.trim() === "Savings Rate"
      );
      if (!savings) throw new Error("Savings Rate cell is missing");
      const scrollerRect = element.getBoundingClientRect();
      const savingsRect = savings.getBoundingClientRect();
      const scrollbarHeight = element.offsetHeight - element.clientHeight;
      return {
        hasOverflow: element.scrollWidth > element.clientWidth,
        clearance: scrollerRect.bottom - scrollbarHeight - savingsRect.bottom,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        scrollbarHeight,
      };
    });

    expect(geometry.hasOverflow, JSON.stringify(geometry)).toBe(layout.overflow);
    expect(geometry.clearance).toBeGreaterThanOrEqual(7);
  });
}

async function seedNarrowImportHistory(page) {
  const loaded = await page.request.get("/api/config/user-configs");
  expect(loaded.ok()).toBe(true);
  const { configs, namespaceId } = await loaded.json();
  const budget = configs[BUDGET_KEY];
  const authoredAt = "2026-01-02T00:00:00.000Z";
  delete budget._meta;
  budget.years["2025"] = {
    type: "dynamic",
    incarnationId: "budget-year-narrow-e2e",
    incarnationCreatedAt: authoredAt,
    groups: globalThis.structuredClone(budget.years["2026"].groups),
    months: {
      1: {
        transactions: [],
        transactionTombstones: {},
        manualEntries: {},
        manualEntryItemIds: {},
        manualEntryMeta: {},
        imports: [
          {
            id: "budget-import-narrow-e2e",
            hash: "budget-import-narrow-e2e-hash",
            fileName: "synthetic-budget.csv",
            bank: "N26",
            importedAt: authoredAt,
            txCount: 1,
            rawTxCount: 1,
            updatedExistingCount: 0,
          },
        ],
        importBatchTombstones: {},
      },
    },
    schemaTombstones: {},
  };
  budget._mergeMeta ||= { topLevel: {}, years: {} };
  budget._mergeMeta.topLevel ||= {};
  budget._mergeMeta.years ||= {};
  budget._mergeMeta.years["2025"] = {
    __year: authoredAt,
    months: { 1: authoredAt },
  };

  const committed = await saveBudgetFixture(page, namespaceId, budget, "synthetic-e2e");
  const readback = await page.request.get("/api/config/user-configs");
  expect(readback.ok()).toBe(true);
  expect((await readback.json()).configs[BUDGET_KEY]).toEqual(committed.configs[BUDGET_KEY]);
}

test("keeps Budget navigation and controls reachable at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedNarrowImportHistory(page);
  await page.addInitScript(() => {
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("monthly"));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", JSON.stringify(2025));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedMonth", JSON.stringify(1));
  });

  await page.goto("/");
  await waitForAppReady(page);

  const visibleTabs = page.getByRole("button", { name: "Visible Tabs" });
  const openSidebar = page.getByRole("button", { name: "Open settings sidebar" });
  await expect(visibleTabs).toBeVisible();
  await expect(openSidebar).toBeVisible();
  const openBox = await openSidebar.boundingBox();

  const geometry = await page.evaluate(() => {
    const menu = globalThis.document.querySelector('button[aria-label="Visible Tabs"]');
    if (!menu) throw new Error("narrow Budget controls are missing");
    const menuRect = menu.getBoundingClientRect();
    return {
      viewportWidth: globalThis.document.documentElement.clientWidth,
      bodyScrollWidth: globalThis.document.body.scrollWidth,
      menuLeft: menuRect.left,
      menuRight: menuRect.right,
    };
  });

  expect(geometry.bodyScrollWidth, JSON.stringify(geometry)).toBeLessThanOrEqual(
    geometry.viewportWidth
  );
  expect(geometry.menuLeft, JSON.stringify(geometry)).toBeGreaterThanOrEqual(0);
  expect(geometry.menuRight, JSON.stringify(geometry)).toBeLessThanOrEqual(geometry.viewportWidth);
  expect(openBox?.width).toBeGreaterThanOrEqual(44);

  await page.getByRole("button", { name: /^IMPORTS \(1\)/ }).click();

  const removeImport = page.getByRole("button", {
    name: "Remove import batch synthetic-budget.csv",
  });
  await expect(removeImport).toBeVisible();
  const importGeometry = await removeImport.evaluate((button) => {
    const panel = button.closest('[role="region"]');
    if (!panel) throw new Error("Budget import-history panel is missing");
    const panelRect = panel.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    return {
      panelLeft: panelRect.left,
      panelRight: panelRect.right,
      buttonLeft: buttonRect.left,
      buttonRight: buttonRect.right,
      visibleWidth: Math.max(
        0,
        Math.min(panelRect.right, buttonRect.right) - Math.max(panelRect.left, buttonRect.left)
      ),
      buttonWidth: buttonRect.width,
      panelScrollWidth: panel.scrollWidth,
      panelClientWidth: panel.clientWidth,
    };
  });
  expect(importGeometry.visibleWidth, JSON.stringify(importGeometry)).toBe(
    importGeometry.buttonWidth
  );
  expect(importGeometry.panelScrollWidth, JSON.stringify(importGeometry)).toBeLessThanOrEqual(
    importGeometry.panelClientWidth
  );
  await removeImport.click();
  await expect(page.getByRole("button", { name: "No", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "No", exact: true }).click();

  await openSidebar.click();
  await expect(page.getByRole("button", { name: "Close settings sidebar" })).toBeVisible();
  await expect(page.getByText("Supported Banks", { exact: true })).toBeVisible();
});

test("keeps desktop Budget sidebar expand and collapse controls reachable", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    globalThis.localStorage.setItem("meridian:sidebarWidth:collapsed", JSON.stringify(true));
  });

  await page.goto("/");
  await waitForAppReady(page);

  const expandSidebar = page.getByRole("button", { name: "Expand sidebar" });
  await expect(expandSidebar).toBeVisible();
  await expandSidebar.click();
  await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
  await expect(page.getByText("Supported Banks", { exact: true })).toBeVisible();
});
