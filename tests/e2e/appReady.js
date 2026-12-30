import { expect } from "@playwright/test";

export async function waitForAppReady(page) {
  await expect(page.locator("#root > *").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Loading...", { exact: true })).toHaveCount(0, {
    timeout: 30_000,
  });
}
