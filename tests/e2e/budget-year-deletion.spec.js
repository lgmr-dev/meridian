import { expect, test } from "@playwright/test";
import { waitForAppReady } from "./appReady.js";
import { routeBudgetAuthority } from "./budgetAuthority.js";

test("cancels an open last-year deletion after a peer saves the sibling deletion", async ({
  context,
  page,
}, testInfo) => {
  const namespaceId = `dir:v1:${"e".repeat(64)}`;
  let budget = {
    schemaVersion: 1,
    baseCurrency: "EUR",
    years: {
      2025: { type: "static", groups: [], values: {} },
      2026: { type: "static", groups: [], values: {} },
    },
  };
  await routeBudgetAuthority(context, budget, namespaceId, (next) => {
    budget = next;
  });
  await context.addInitScript(() => {
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", JSON.stringify(2026));
  });
  await page.goto("/");
  await waitForAppReady(page);
  await page.getByRole("button", { name: "Delete Year", exact: true }).click();
  await expect(page.getByText("Delete 2026?", { exact: true })).toBeVisible();
  const peer = await context.newPage();
  await peer.goto("/");
  await waitForAppReady(peer);
  await peer.getByRole("button", { name: "Previous year", exact: true }).click();
  await peer.getByRole("button", { name: "Delete Year", exact: true }).click();
  await expect(peer.getByText("Delete 2025?", { exact: true })).toBeVisible();
  await peer.getByRole("button", { name: "Yes", exact: true }).click();
  await peer.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => Object.keys(budget.years)).toEqual(["2026"]);
  await expect(page.getByText("Delete 2026?", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete Year", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Yes", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "+ New Year", exact: true })).toBeFocused();
  await expect(page.getByTestId("budget-yearly-table-scroll")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "canceled" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("last-year-guard.png"), fullPage: true });
});
