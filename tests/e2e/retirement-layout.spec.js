import { expect, test } from "@playwright/test";

import { waitForAppReady } from "./appReady.js";

const viewports = [
  { width: 320, height: 720 },
  { width: 768, height: 900 },
];

for (const viewport of viewports) {
  test(`keeps Retirement usable at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      localStorage.setItem("meridian:activeTab", JSON.stringify("retirement"));
      localStorage.setItem("meridian:sidebarWidth", JSON.stringify(320));
      localStorage.setItem("meridian:sidebarWidth:collapsed", JSON.stringify(false));
      localStorage.removeItem("meridian:retirement:result");
    });

    await page.goto("/");
    await waitForAppReady(page);

    const runButton = page.getByRole("button", { name: /RUN SIMULATION/i });
    const main = page.getByRole("main");
    await expect(runButton).toBeVisible();
    await expect(main).toBeVisible();

    const geometry = await main.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        width: rect.width,
        viewportWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
      };
    });
    expect(geometry.left, JSON.stringify(geometry)).toBeGreaterThanOrEqual(0);
    expect(geometry.right, JSON.stringify(geometry)).toBeLessThanOrEqual(viewport.width);
    expect(geometry.width, JSON.stringify(geometry)).toBeGreaterThan(200);
    expect(geometry.documentScrollWidth, JSON.stringify(geometry)).toBeLessThanOrEqual(
      geometry.viewportWidth
    );

    const runBounds = await runButton.boundingBox();
    expect(runBounds).not.toBeNull();
    expect(runBounds.x, JSON.stringify(runBounds)).toBeGreaterThanOrEqual(0);
    expect(runBounds.x + runBounds.width, JSON.stringify(runBounds)).toBeLessThanOrEqual(
      viewport.width
    );

    if (viewport.width === 320) {
      const openSidebar = page.getByRole("button", { name: "Open settings sidebar" });
      await expect(openSidebar).toBeVisible();
      await expect(page.getByRole("separator", { name: "Resize sidebar" })).toHaveCount(0);
      await openSidebar.focus();
      await page.keyboard.press("Enter");

      const dialog = page.getByRole("dialog", { name: "Settings sidebar" });
      const drawer = page.getByRole("complementary", { name: "Settings sidebar" });
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      await expect(drawer).toBeVisible();
      const closeSidebar = page.getByRole("button", { name: "Close settings sidebar" });
      await expect(closeSidebar).toBeFocused();
      const drawerBounds = await drawer.boundingBox();
      expect(drawerBounds).not.toBeNull();
      expect(drawerBounds.x, JSON.stringify(drawerBounds)).toBe(0);
      expect(drawerBounds.width, JSON.stringify(drawerBounds)).toBeLessThanOrEqual(272);
      expect(drawerBounds.x + drawerBounds.width, JSON.stringify(drawerBounds)).toBeLessThanOrEqual(
        viewport.width
      );

      const initialWealth = page.getByRole("spinbutton", { name: "Initial Wealth" });
      const initialWealthField = initialWealth.locator("xpath=../..");
      const initialWealthInfo = initialWealthField.getByRole("button", { name: "Information" });
      const infoBounds = await initialWealthInfo.boundingBox();
      expect(infoBounds).not.toBeNull();
      expect(infoBounds.width, JSON.stringify(infoBounds)).toBeGreaterThanOrEqual(24);
      expect(infoBounds.height, JSON.stringify(infoBounds)).toBeGreaterThanOrEqual(24);

      const lastDrawerControl = drawer
        .locator(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
        )
        .last();
      await lastDrawerControl.focus();
      await page.keyboard.press("Tab");
      await expect(closeSidebar).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      expect(
        await drawer.evaluate((element) => element.contains(element.ownerDocument.activeElement))
      ).toBe(true);

      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      await expect(openSidebar).toBeFocused();

      const chartTab = page.getByRole("tab", { name: "Chart" });
      const compareTab = page.getByRole("tab", { name: "Compare" });
      await expect(chartTab).toHaveAttribute("tabindex", "0");
      await expect(compareTab).toHaveAttribute("tabindex", "-1");
      await chartTab.focus();
      await page.keyboard.press("ArrowRight");
      await expect(compareTab).toBeFocused();
      await expect(compareTab).toHaveAttribute("aria-selected", "true");
      const activePanel = page.getByRole("tabpanel");
      await expect(activePanel).toHaveAttribute(
        "aria-labelledby",
        await compareTab.getAttribute("id")
      );
      expect(await compareTab.getAttribute("aria-controls")).toBe(
        await activePanel.getAttribute("id")
      );
      return;
    }

    await expect(page.getByRole("button", { name: "Open settings sidebar" })).toHaveCount(0);
    const separator = page.getByRole("separator", { name: "Resize sidebar" });
    await expect(separator).toBeVisible();
    await separator.focus();
    await expect(separator).toBeFocused();

    await page.keyboard.press("Home");
    const resized = await separator.boundingBox();
    expect(resized).not.toBeNull();
    expect(resized.x, JSON.stringify(resized)).toBeGreaterThanOrEqual(240 - 3);
    expect(resized.x, JSON.stringify(resized)).toBeLessThanOrEqual(240 + 1);
  });
}

test("edits assumptions, runs the real Retirement engine, and verifies honest chart output", async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem("meridian:activeTab", JSON.stringify("retirement"));
    localStorage.setItem("meridian:sidebarWidth", JSON.stringify(320));
    localStorage.setItem("meridian:sidebarWidth:collapsed", JSON.stringify(false));
    localStorage.setItem("meridian:retirement:instructions", JSON.stringify(false));
    localStorage.removeItem("meridian:retirement:result");
  });

  await page.goto("/");
  await waitForAppReady(page);
  await page.getByRole("button", { name: "RETIREMENT", exact: true }).click();
  const retirementMain = page.getByRole("main", { name: "RETIREMENT PLANNER" });
  await expect(retirementMain).toBeVisible({ timeout: 30_000 });

  await page.getByRole("spinbutton", { name: "Initial Wealth" }).fill("360000");
  await page.getByRole("button", { name: "GOALS", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Total Simulation" }).fill("15");
  await page.getByRole("spinbutton", { name: "Display Window" }).fill("15");
  await page.getByRole("button", { name: "FIRE", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Monthly Expenses" }).fill("500");
  await page.getByRole("button", { name: "30×", exact: true }).click();
  await page.getByRole("button", { name: "ADVANCED", exact: true }).click();
  await page.getByRole("spinbutton", { name: "# Simulations" }).fill("200");

  const simulationResponsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === "/api/simulate"
  );
  const runButton = retirementMain.getByRole("button", { name: /RUN SIMULATION/i });
  await expect(runButton).toBeEnabled();
  const workload = retirementMain.getByText("15 yr × 200 paths", { exact: true });
  await expect(workload).toBeHidden();
  const actionBanner = runButton.locator("xpath=..");
  const bannerHeightBeforeRun = await actionBanner.evaluate(
    (element) => element.getBoundingClientRect().height
  );
  await runButton.click();

  const runningButton = retirementMain.getByRole("button", {
    name: "⋯ RUNNING…",
    exact: true,
  });
  await expect(runningButton).toBeDisabled();
  await expect(runningButton).toHaveAttribute("aria-busy", "true");
  await expect(retirementMain.getByRole("progressbar")).toHaveCount(0);
  await expect(workload).toBeVisible();
  const bannerHeightDuringRun = await actionBanner.evaluate(
    (element) => element.getBoundingClientRect().height
  );
  expect(bannerHeightDuringRun).toBe(bannerHeightBeforeRun);

  const simulationResponse = await simulationResponsePromise;
  expect(simulationResponse.status()).toBe(200);
  const simulation = await simulationResponse.json();
  expect(simulation.request_identity.initial_wealth).toBe(360_000);
  expect(simulation.request_identity.n_simulations).toBe(200);
  expect(simulation.percentiles.p50[0]).toBe(360_000);

  await expect(retirementMain.getByRole("button", { name: "Clear", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(retirementMain.getByTitle("Denomination")).toHaveText("USD");
  await expect(retirementMain.getByText("CPI", { exact: true })).toBeVisible();
  const dataWindowNote = retirementMain.getByTestId("data-window-note");
  await expect(dataWindowNote).toContainText(`${simulation.history_months} months`);
  await expect(dataWindowNote.getByRole("status")).toHaveCount(0);

  const charts = [
    retirementMain.getByRole("application", {
      name: "PORTFOLIO VALUE (real, inflation-adjusted) · CPI",
    }),
    retirementMain.getByRole("application", {
      name: "SURVIVAL PROBABILITY — % simulations with wealth > 0",
    }),
    retirementMain.getByRole("application", { name: "EARLY-RETIREMENT VULNERABILITY" }),
    retirementMain.getByRole("application", {
      name: "PASSIVE INCOME PROJECTION · CPI",
    }),
  ];
  const plotStarts = [];
  for (const chart of charts) {
    await expect(chart).toBeVisible();
    plotStarts.push(
      await chart.evaluate((element) => {
        const firstGridLine = element.querySelector(".recharts-cartesian-grid-vertical line");
        if (!firstGridLine) throw new Error("Retirement chart is missing a vertical plot grid");
        return firstGridLine.getBoundingClientRect().left;
      })
    );
  }
  expect(Math.max(...plotStarts) - Math.min(...plotStarts)).toBeLessThanOrEqual(1);

  const survivalChart = charts[1];
  const survivalBounds = await survivalChart.boundingBox();
  const hundredPercentBounds = await survivalChart.getByText("100%", { exact: true }).boundingBox();
  expect(survivalBounds).not.toBeNull();
  expect(hundredPercentBounds).not.toBeNull();
  expect(hundredPercentBounds.x).toBeGreaterThanOrEqual(survivalBounds.x);

  const passiveChart = charts[3];
  await expect(passiveChart.getByText("EXPECTED 1.5×", { exact: true })).toBeVisible();
  await expect(passiveChart.getByText("RETIRE", { exact: true })).toBeVisible();
  const eventLabels = await passiveChart.evaluate((element) =>
    [...element.querySelectorAll("[data-event-reference-label]")].map((label) => ({
      anchor: label.getAttribute("text-anchor"),
      transform: label.getAttribute("transform"),
      y: Number(label.getAttribute("y")),
    }))
  );
  expect(eventLabels).toHaveLength(2);
  expect(eventLabels.every(({ anchor }) => anchor === "end")).toBe(true);
  expect(eventLabels.every(({ transform }) => transform?.startsWith("rotate(-90 "))).toBe(true);
  expect(Math.abs(eventLabels[0].y - eventLabels[1].y)).toBeLessThanOrEqual(1);
  const verticalReferences = await passiveChart.evaluate((element) => {
    const plotLines = [...element.querySelectorAll(".recharts-cartesian-grid-horizontal line")];
    const plotTop = Math.min(...plotLines.map((line) => Number(line.getAttribute("y1"))));
    const plotBottom = Math.max(...plotLines.map((line) => Number(line.getAttribute("y1"))));
    return [...element.querySelectorAll(".recharts-reference-line-line")]
      .filter((line) => line.getAttribute("x1") === line.getAttribute("x2"))
      .map((line) => ({
        top: Math.min(Number(line.getAttribute("y1")), Number(line.getAttribute("y2"))),
        bottom: Math.max(Number(line.getAttribute("y1")), Number(line.getAttribute("y2"))),
        plotTop,
        plotBottom,
      }));
  });
  expect(verticalReferences).toHaveLength(2);
  for (const reference of verticalReferences) {
    expect(Math.abs(reference.top - reference.plotTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(reference.bottom - reference.plotBottom)).toBeLessThanOrEqual(1);
  }

  for (const chart of [charts[0], passiveChart]) {
    const bounds = await chart.boundingBox();
    await chart.hover({ position: { x: bounds.width * 0.55, y: bounds.height * 0.45 } });
    const tooltipValues = chart.locator("xpath=..").locator("[data-chart-tooltip-value]");
    await expect(tooltipValues.first()).toBeVisible();
    const values = await tooltipValues.evaluateAll((elements) =>
      elements.map((element) => Number(element.getAttribute("data-chart-tooltip-value")))
    );
    expect(values).toEqual([...values].sort((left, right) => right - left));
  }
});

test(`keeps the Retirement comparison in bounded scroll regions at 320px in pt-BR`, async ({
  browser,
}) => {
  test.slow();
  const context = await browser.newContext({
    baseURL: process.env.E2E_BASE_URL,
    viewport: { width: 320, height: 640 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.addInitScript((language) => {
    localStorage.setItem("meridian:activeTab", JSON.stringify("retirement"));
    localStorage.setItem("meridian:lang", JSON.stringify(language));
    localStorage.setItem("meridian:retirement:instructions", JSON.stringify(false));
    localStorage.removeItem("meridian:retirement:result");
  }, "pt-BR");

  await page.goto("/");
  await waitForAppReady(page);
  const main = page.locator('div[role="main"]');
  const compareTab = main.locator("#retirement-view-tab-compare");
  await expect(compareTab).toBeVisible({ timeout: 30_000 });
  const config = await page.evaluate(() => JSON.parse(localStorage.getItem("meridian:retirement")));
  const scenarios = [400_000, 500_000].map((initialWealth, index) => ({
    id: `sc-layout-${index}`,
    name: `Layout scenario ${index + 1}`,
    created: "2026-01-01T00:00:00Z",
    denomination: "USD",
    data_source: "yfinance",
    summary: { medianFinal: initialWealth, ruinRate: 0 },
    config: { ...config, denomination: "USD", initialWealth },
  }));
  await page.route("**/api/scenarios**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() !== "GET") return route.fallback();
    if (pathname === "/api/scenarios") {
      return route.fulfill({
        json: { scenarios },
      });
    }
    const scenario = scenarios.find((entry) => pathname.endsWith(`/${entry.id}`));
    return scenario ? route.fulfill({ json: scenario }) : route.fallback();
  });

  await compareTab.click();
  const checkboxes = main.getByRole("checkbox");
  await expect(checkboxes).toHaveCount(2);
  await checkboxes.nth(0).check();
  await checkboxes.nth(1).check();
  await main.getByRole("button", { name: /^(COMPARE|COMPARAR) 2 / }).click();
  const configTable = main.locator("table").last();
  await expect(configTable.locator("tbody td").first()).toBeVisible({ timeout: 60_000 });

  const geometry = await main.evaluate((element) => {
    const valueRow = [...element.querySelectorAll("table")]
      .at(-1)
      .querySelector("tbody tr:has(td + td)");
    return {
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      valueCellWidths: [...valueRow.querySelectorAll("td + td")].map(
        (cell) => cell.getBoundingClientRect().width
      ),
    };
  });
  expect(geometry.scrollWidth, JSON.stringify(geometry)).toBeLessThanOrEqual(geometry.clientWidth);
  for (const width of geometry.valueCellWidths) {
    expect(width, JSON.stringify(geometry)).toBeGreaterThanOrEqual(96);
  }
  await context.close();
});
