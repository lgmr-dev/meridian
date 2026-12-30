import { expect, test } from "@playwright/test";

import { waitForAppReady } from "./appReady.js";

const OVERVIEW =
  /GERMANY\s*Break-Even Year[\s\S]*?-€504\.7K[\s\S]*?€104\.0K[\s\S]*?BRAZIL\s*Break-Even Year[\s\S]*?-€152\.2K[\s\S]*?€32\.3K/;

test("runs the Retirement rent-vs-buy analysis and keeps it after a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("rent-vs-buy-seeded")) return;
    sessionStorage.setItem("rent-vs-buy-seeded", "1");
    localStorage.setItem("meridian:activeTab", JSON.stringify("retirement"));
    localStorage.removeItem("meridian:retirement:result");
  });
  const analysisResponses = [];
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname === "/api/realestate" || pathname === "/api/realestate/sweep") {
      analysisResponses.push({ pathname, status: response.status() });
    }
  });

  await page.goto("/");
  await waitForAppReady(page);

  const sidebar = page.getByRole("complementary", { name: "Settings sidebar" });
  await sidebar.getByRole("button", { name: "REAL ESTATE" }).click();
  await expect(sidebar.getByRole("button", { name: "REAL ESTATE" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(sidebar.getByRole("button", { name: "Germany", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(sidebar.getByRole("button", { name: "Brazil", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );

  const runButton = page.getByRole("main").getByRole("button", { name: /RUN SIMULATION/ });
  await sidebar.getByRole("button", { name: "Portfolio CAGR" }).click();
  await expect(runButton).toBeDisabled();
  await sidebar.getByRole("button", { name: "Manual Override" }).click();
  const manualReturn = sidebar.getByRole("spinbutton", { name: "Manual Override" });
  await manualReturn.fill("7");
  await expect(runButton).toBeEnabled();
  await runButton.click();

  const chart = page.getByRole("tabpanel", { name: "Chart" });
  await expect(chart.getByText("OVERVIEW: RENT VS BUY")).toBeVisible({ timeout: 30_000 });
  expect(analysisResponses).toEqual(
    expect.arrayContaining([
      { pathname: "/api/realestate", status: 200 },
      { pathname: "/api/realestate/sweep", status: 200 },
    ])
  );
  expect(analysisResponses).toHaveLength(4);
  await expect(chart).toHaveText(OVERVIEW);
  await expect(chart.getByRole("table", { name: "FIRE price-sweep chart data" })).toBeVisible();

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("meridian:realestate")));
  expect(saved).toMatchObject({ usePortfolioCagr: false });

  await page.reload();
  await waitForAppReady(page);
  await expect(sidebar.getByRole("button", { name: "Manual Override" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(chart).toHaveText(OVERVIEW, { timeout: 30_000 });
});
