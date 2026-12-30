import { expect, test } from "@playwright/test";
import { holdingsFixture } from "../fixtures/networth-holdings";

async function openFixture(page, width, { unbound = false, lang = "en", theme = "moon" } = {}) {
  const config = holdingsFixture();
  config.displayCurrencies = ["EUR"];
  config.snapshots[0].accounts = [config.snapshots[0].accounts[1]];
  if (!unbound)
    config.snapshots[0].accounts[0].brokerBinding = { provider: "ibkr", accountId: "U9000017" };
  const submissions = [];
  await page.setViewportSize({ width, height: 1000 });
  await page.clock.setFixedTime(new Date("2026-05-31T12:00:00Z"));
  await page.route("**/api/config/user-configs", (route) => {
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    if (body?.configs?.["meridian:networth"]) submissions.push(body.configs["meridian:networth"]);
    return route.fulfill({
      json: {
        namespaceId: `dir:v1:${"c".repeat(64)}`,
        configs: body?.configs || { "meridian:networth": config },
        ...(body ? { saved: Object.keys(body.configs) } : {}),
      },
    });
  });
  await page.addInitScript(
    ({ lang, theme }) => {
      localStorage.clear();
      localStorage.setItem("meridian:activeTab", JSON.stringify("networth"));
      localStorage.setItem("meridian:lang", JSON.stringify(lang));
      localStorage.setItem("meridian:theme", JSON.stringify(theme));
      localStorage.setItem(
        "meridian:networth:layout:expandedAccounts",
        JSON.stringify({ mixed: true })
      );
    },
    { lang, theme }
  );
  await page.goto("/");
  await expect(page.getByTestId("account-detail-mixed")).toBeVisible({ timeout: 30_000 });
  return { config, submissions };
}

for (const scenario of [
  { width: 1440, lang: "en", theme: "moon", statementDate: "2026-01-30" },
  { width: 390, lang: "pt-BR", theme: "dawn", statementDate: "2026-02-01" },
]) {
  test(`different statement date warns but imports after account confirmation at ${scenario.width}px`, async ({
    page,
  }, testInfo) => {
    const { config, submissions } = await openFixture(page, scenario.width, {
      ...scenario,
      unbound: true,
    });
    const statement = [
      `Statement,Data,Period,${scenario.statementDate}`,
      "Account Information,Data,Account,U9000017",
      "Account Information,Data,Base Currency,EUR",
      "Open Positions,Header,Asset Category,Currency,Symbol,Quantity,Cost Basis,Value",
      "Open Positions,Data,Stocks,USD,DEPOSIT,5,8000,10000",
      "Net Asset Value,Header,Asset Class,Current Total",
      "Net Asset Value,Data,Cash,50",
      "Net Asset Value,Data,Stock,9000",
      "Net Asset Value,Data,Total,9050",
      "Base Currency Exchange Rate,Header,Currency,Rate",
      "Base Currency Exchange Rate,Data,USD,0.9",
    ].join("\n");
    const file = {
      name: "synthetic-different-date.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(statement),
    };
    const detail = page.getByTestId("account-detail-mixed");
    await detail.locator('input[type="file"]').setInputFiles(file);
    const dialog = page.getByRole("dialog");
    const confirmation = dialog.getByRole("checkbox");
    const apply = dialog.getByRole("button", { name: /^(Apply|Aplicar) / });
    await expect(apply).toBeDisabled();
    await confirmation.check();
    await page.screenshot({ path: testInfo.outputPath("date-confirmed.png") });
    await expect(apply).toBeEnabled();
    await expect(confirmation).toHaveAccessibleName(/U9000017/);
    const warning = dialog.getByTestId("ibkr-date-warning");
    await expect(warning).toHaveAttribute("role", "status");
    await expect(warning).toContainText(scenario.statementDate);
    await expect(warning).toContainText("2026-01-31");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    const bounds = await warning.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(scenario.width);
    await apply.click();
    await expect(dialog).toHaveCount(0);
    await page
      .getByRole("button", { name: scenario.lang === "en" ? "Save" : "Salvar", exact: true })
      .click();
    await expect.poll(() => submissions.at(-1)?.snapshots[0].accounts[0].cash).toBe(50);
    const saved = submissions.at(-1).snapshots[0];
    expect(saved.date).toBe("2026-01-31");
    expect(saved.fxRates).toEqual(config.snapshots[0].fxRates);
    expect(saved.accounts[0].brokerBinding).toEqual({ provider: "ibkr", accountId: "U9000017" });
    expect(saved.accounts[0].appliedImportIds).toHaveLength(1);
    await detail.locator('input[type="file"]').setInputFiles(file);
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await expect(apply).toBeDisabled();
    await expect(dialog.getByRole("alert")).toContainText(
      scenario.lang === "en" ? "already imported" : "já foi importado"
    );
  });
}

test(`new snapshot fetches dated FX with a neutral loading state at 390px`, async ({
  page,
}, testInfo) => {
  await openFixture(page, 390);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const requestedDates = [];
  await page.route("**/api/fx-rate?**", async (route) => {
    const date = new URL(route.request().url()).searchParams.get("date");
    if (date == null) return route.continue();
    requestedDates.push(date);
    await gate;
    await route.fulfill({ json: { valid: true, rate: 1.25, date: "2026-05-29" } });
  });
  await page.getByRole("button", { name: "+ New", exact: true }).click();
  const loading = page.getByRole("status").filter({ hasText: "Fetching exchange rates" });
  await expect(loading).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "Return analytics unavailable" })
  ).toHaveCount(0);
  await expect.poll(() => requestedDates).toEqual(["2026-05-31"]);
  await loading.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath(`snapshot-loading-390.png`) });
  const bounds = await loading.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  release();
  await expect(loading).toHaveCount(0);
  await expect(page.getByText("Return analytics unavailable", { exact: false })).toHaveCount(0);
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
});

test("failed creation FX remains retryable and a broker-rate import reaches acknowledged Apply", async ({
  page,
}, testInfo) => {
  await openFixture(page, 1440);
  let failed = true;
  await page.route("**/api/fx-rate?**", (route) => {
    const date = new URL(route.request().url()).searchParams.get("date");
    return route.fulfill({ json: failed ? { valid: false } : { valid: true, rate: 1.2, date } });
  });
  await page.getByRole("button", { name: "+ New", exact: true }).click();
  const warning = page.getByRole("alert").filter({ hasText: "Return analytics unavailable" });
  await expect(warning).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("snapshot-retry.png") });
  failed = false;
  await warning.getByRole("button", { name: "Refresh all FX" }).click();
  await expect(warning).toHaveCount(0);
  const statement = [
    "Statement,Data,Period,2026-05-31",
    "Account Information,Data,Account,U9000017",
    "Account Information,Data,Base Currency,EUR",
    "Open Positions,Header,Asset Category,Currency,Symbol,Quantity,Cost Basis,Value",
    "Open Positions,Data,Stocks,USD,DEPOSIT,5,8000,10000",
    "Net Asset Value,Header,Asset Class,Current Total",
    "Net Asset Value,Data,Cash,50",
    "Net Asset Value,Data,Stock,9000",
    "Net Asset Value,Data,Total,9050",
    "Base Currency Exchange Rate,Header,Currency,Rate",
    "Base Currency Exchange Rate,Data,USD,0.9",
  ].join("\n");
  await page
    .getByTestId("account-detail-mixed")
    .locator('input[type="file"]')
    .setInputFiles({
      name: "synthetic-statement.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(statement),
    });
  const dialog = page.getByRole("dialog", { name: "Import IBKR Statement" });
  await expect(dialog.getByTestId("ibkr-nav-reconcile-banner")).toContainText(
    "Reconciles with IBKR NAV"
  );
  const apply = dialog.getByRole("button", { name: /Apply .* imports/ });
  await expect(apply).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("statement-reconciled.png") });
  await apply.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("account-detail-mixed")).toContainText("50");
});
