import { expect, test } from "@playwright/test";

test("renders the plug-in typed sections without page overflow at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/tests/e2e/fixtures/typed-sections-probe.html");

  await expect(page.getByText("12.345,67 €").first()).toBeVisible();
  await expect(page.getByText("Unavailable").first()).toBeVisible();
  await expect(page.locator("script:not([type])")).toHaveCount(0);
  await expect(page.getByText("alert(1)")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Not registered" })).toHaveCount(0);

  const geometry = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
  }));
  expect(geometry.documentScrollWidth, JSON.stringify(geometry)).toBeLessThanOrEqual(
    geometry.viewportWidth
  );

  const table = page.getByRole("region", { name: "Income items" });
  await table.focus();
  await expect(table).toBeFocused();

  await page.getByRole("checkbox", { name: "Joint assessment" }).check();
  await page.getByRole("combobox", { name: "Surcharge rate" }).selectOption({ label: "9 %" });
  const allowance = page.getByRole("textbox", { name: "Allowance", exact: true });
  await allowance.fill("2500.75");
  await allowance.press("Enter");
  await expect(page.locator('output[aria-label="Stored values"]')).toHaveText(
    /"married":true.*"churchRate":0.09.*"allowance":2500.75/
  );

  const taxableIncomeInfo = page
    .getByRole("button", { name: "Information: Taxable income" })
    .first();
  await taxableIncomeInfo.scrollIntoViewIfNeeded();
  await taxableIncomeInfo.click();
  await expect(page.getByText("The synthetic sum of all taxable items of the year.")).toBeVisible();

  await page.getByRole("button", { name: "Compute again" }).click();
  await page.getByRole("button", { name: "year rule" }).click();
  await expect(page.locator('output[aria-label="Events"]')).toHaveText(
    "computeChain,rules/source-years.md"
  );
});

test("does not save a record when Save is clicked directly after a value outside the bounds", async ({
  page,
}) => {
  await page.goto("/tests/e2e/fixtures/typed-sections-probe.html");
  const events = page.locator('output[aria-label="Events"]');
  const share = page.locator("#record-ZZ0000000001-share");
  const save = page.getByRole("button", { name: "Save" }).first();
  await share.fill("250");
  await save.click();
  await expect(page.getByRole("alert")).toHaveText("Enter a number from 0 to 100.");
  await expect(save).toBeDisabled();
  await expect(events).toHaveText("");
  await share.fill("75");
  await share.press("Enter");
  await save.click();
  await expect(events).toHaveText("putOverride");
});
