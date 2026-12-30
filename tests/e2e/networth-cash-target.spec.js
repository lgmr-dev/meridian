import { expect, test } from "@playwright/test";
import { holdingsFixture } from "../fixtures/networth-holdings";

async function openCashAccounts(page, config, { width = 1440, lang = "en" } = {}) {
  const state = { stored: config, saved: false };
  await page.setViewportSize({ width, height: 1000 });
  await page.route("**/api/config/user-configs", (route) => {
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    if (body?.configs?.["meridian:networth"]) {
      state.stored = body.configs["meridian:networth"];
      state.saved = true;
    }
    return route.fulfill({
      json: {
        namespaceId: `dir:v1:${"d".repeat(64)}`,
        configs: body?.configs || { "meridian:networth": state.stored },
        ...(body ? { saved: Object.keys(body.configs) } : {}),
      },
    });
  });
  await page.addInitScript((language) => {
    localStorage.clear();
    localStorage.setItem("meridian:activeTab", JSON.stringify("networth"));
    localStorage.setItem("meridian:lang", JSON.stringify(language));
    localStorage.setItem("meridian:theme", JSON.stringify("moon"));
    localStorage.setItem(
      "meridian:networth:layout:expandedAccounts",
      JSON.stringify({ "cash-only": true, mixed: true })
    );
  }, lang);
  await page.goto("/");
  await expect(page.getByTestId("account-detail-cash-only")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => state.saved).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean(
          JSON.parse(localStorage.getItem("meridian:pendingSync"))?.configs?.["meridian:networth"]
        )
      )
    )
    .toBe(false);
  expect(state.stored.snapshots[0].accounts.map((account) => account.cashTarget)).toEqual(
    config.snapshots[0].accounts.map((account) => account.cashTarget)
  );
  state.saved = false;
  return state;
}

test("group-only targets remain actionable without inventing holding targets", async ({ page }) => {
  const config = holdingsFixture();
  const account = config.snapshots[0].accounts[1];
  account.cashCurrency = "EUR";
  account.rebalanceMode = "full";
  account.assetClasses = [15, 30, 30, 20, 5].map((target, index) => ({
    id: `group-only-${index}`,
    name: `Allocation ${index + 1}`,
    target,
    holdings: [
      {
        id: `holding-only-${index}`,
        ticker: `FUND${index}`,
        currency: "EUR",
        qty: 1,
        costBasis: 800,
        currentValue: 1000,
        ...(index % 2 ? { target: 0 } : {}),
      },
    ],
  }));
  const state = await openCashAccounts(page, config);
  const detail = page.getByTestId("account-detail-mixed");
  await expect(detail.locator('[data-testid^="holding-target-warning-"]')).toHaveCount(0);
  await expect(detail).not.toContainText("Rebalance paused");
  await expect(detail).toContainText("Targets: 100%");
  await expect(detail.getByTestId("holding-group-action-group-only-0")).toHaveText("+€200");
  for (let index = 0; index < 5; index++) {
    await expect(detail.getByTestId(`holding-target-holding-only-${index}`)).toHaveText("—");
    await expect(
      detail.getByTestId(`holding-target-holding-only-${index}`).locator("..").locator("td").last()
    ).toHaveText("—");
  }
  expect(state.stored.snapshots[0].accounts[1].assetClasses).toEqual(account.assetClasses);
  expect(state.saved).toBe(false);
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
});

test("cash-target currency opens directly and preserves the cash denomination", async ({
  page,
}) => {
  const config = holdingsFixture();
  config.snapshots[0].accounts[0].cashTarget = { amount: 10000, currency: "EUR" };
  const state = await openCashAccounts(page, config);
  const account = page.getByTestId("account-detail-cash-only");
  const currency = account.getByRole("button", { name: "Cash target currency", exact: true });
  await currency.dblclick();
  const select = account.getByRole("combobox", { name: "Cash target currency", exact: true });
  await expect(select).toBeFocused();
  await expect(account.getByRole("checkbox")).toHaveCount(0);
  await select.press("Escape");
  await expect(currency).toBeFocused();
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
  expect(state.saved).toBe(false);
  await currency.press("F2");
  await select.selectOption("USD");
  await expect(currency).toBeFocused();
  await expect(account.getByRole("button", { name: "Cash currency", exact: true })).toHaveText(
    "EUR"
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => state.stored.snapshots[0].accounts[0].cashTarget)
    .toEqual({ amount: 10000, currency: "USD" });
  expect(state.stored.snapshots[0].accounts[0].cashCurrency).toBe("EUR");
  expect(state.stored.snapshots[0].accounts[0].cash).toBe(2400);
});

test("inconsistent holding targets require explicit correction without blocking cash edits", async ({
  page,
}) => {
  const config = holdingsFixture();
  const account = config.snapshots[0].accounts[1];
  account.cash = 4000.5;
  account.cashCurrency = "EUR";
  account.cashTarget = { amount: 10000, currency: "EUR" };
  account.targetMode = "cash";
  account.rebalanceMode = "full";
  account.assetClasses[0].target = 100000;
  account.assetClasses[0].holdings = [1, 2].map((index) => ({
    id: `reserve-${index}`,
    ticker: `Reserve deposit ${index}`,
    currency: "EUR",
    qty: 1,
    costBasis: 70000,
    currentValue: 75000,
    target: 45000,
  }));
  const state = await openCashAccounts(page, config);
  const detail = page.getByTestId("account-detail-mixed");
  const warning = detail.getByTestId("holding-target-warning-deposit-class");
  await expect(warning).toContainText(
    "Holding targets total €90,000.00; group target is €100,000.00"
  );
  await expect(detail.getByTestId("cash-target-net-transfer")).toHaveCount(0);
  await expect(detail.getByTestId("cash-target-gap")).toHaveText("To add: €5,999.50");
  await expect(
    detail.getByRole("button", { name: "Import IBKR statement", exact: true })
  ).toBeEnabled();
  await detail.getByRole("button", { name: `Cash: ${account.name}`, exact: true }).dblclick();
  const cash = detail.getByRole("textbox", { name: `Cash: ${account.name}`, exact: true });
  await cash.fill("7000");
  await cash.press("Enter");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.stored.snapshots[0].accounts[1].cash).toBe(7000);
  expect(state.stored.snapshots[0].accounts[1].assetClasses[0].target).toBe(100000);
  await detail.getByRole("button", { name: "Use €90,000.00 for group", exact: true }).click();
  await expect(warning).toHaveCount(0);
  await expect(detail.getByTestId("holding-group-header-deposit-class")).toBeFocused();
  await expect(detail).toContainText("Total target: €100.0K");
  await expect(detail.getByTestId("cash-target-net-transfer")).toContainText("transfer out €57.0K");
  await expect(detail.getByTestId("cash-target-gap")).toHaveText("To add: €3,000.00");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => state.stored.snapshots[0].accounts[1].assetClasses[0].target).toBe(90000);
  expect(
    state.stored.snapshots[0].accounts[1].assetClasses[0].holdings.map((holding) => holding.target)
  ).toEqual([45000, 45000]);
  expect(state.stored.snapshots[0].accounts[1].cashTarget).toEqual({
    amount: 10000,
    currency: "EUR",
  });
});

test("narrow Portuguese target warning and repair remain within the account viewport", async ({
  page,
}) => {
  const config = holdingsFixture();
  const account = config.snapshots[0].accounts[1];
  account.targetMode = "cash";
  account.rebalanceMode = "full";
  account.cashTarget = { amount: 3000, currency: "EUR" };
  account.assetClasses[0].target = 10000;
  account.assetClasses[0].holdings[0].target = 8000;
  const state = await openCashAccounts(page, config, { width: 390, lang: "pt-BR" });
  const detail = page.getByTestId("account-detail-mixed");
  const warning = detail.getByTestId("holding-target-warning-deposit-class");
  await expect(warning).toContainText(
    "As metas dos investimentos somam € 8.000,00; a meta do grupo é € 10.000,00."
  );
  await warning.scrollIntoViewIfNeeded();
  const bounds = await warning.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await warning.getByRole("button", { name: "Usar € 8.000,00 para o grupo" }).click();
  await expect(warning).toHaveCount(0);
  await expect(detail.getByTestId("cash-target-net-transfer")).toBeVisible();
  const currency = detail.getByRole("button", { name: "Moeda da meta de saldo", exact: true });
  await currency.press("Enter");
  await detail
    .getByRole("combobox", { name: "Moeda da meta de saldo", exact: true })
    .press("Escape");
  await expect(currency).toBeFocused();
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect.poll(() => state.stored.snapshots[0].accounts[1].assetClasses[0].target).toBe(8000);
  expect(state.stored.snapshots[0].accounts[1].cashTarget).toEqual({
    amount: 3000,
    currency: "EUR",
  });
});

for (const [width, lang, expected] of [
  [1440, "en", "To add: €5,999.50"],
  [390, "pt-BR", "A adicionar: € 5.999,50"],
]) {
  test(`cash top-up shows cents without compact notation at ${width}px (${lang})`, async ({
    page,
  }, testInfo) => {
    const config = holdingsFixture();
    config.snapshots[0].accounts[0].cash = 4000.5;
    config.snapshots[0].accounts[0].cashTarget = { amount: 10000, currency: "EUR" };
    const state = await openCashAccounts(page, config, { width, lang });
    const account = page.getByTestId("account-detail-cash-only");
    const gap = account.getByTestId("cash-target-gap");
    await expect(gap).toHaveText(expected);
    await gap.scrollIntoViewIfNeeded();
    const bounds = await gap.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    await account.getByTestId("account-cash-control").screenshot({
      path: testInfo.outputPath(`cash-top-up-cents-${width}.png`),
    });
    expect(state.saved).toBe(false);
    expect(state.stored.snapshots[0].accounts[0].cash).toBe(4000.5);
  });
}

for (const [width, lang, initialTarget] of [
  [1440, "en", undefined],
  [390, "pt-BR", null],
]) {
  test(`optional cash target stays separate from investment trades at ${width}px (${lang})`, async ({
    page,
  }, testInfo) => {
    const config = holdingsFixture();
    if (initialTarget !== undefined) config.snapshots[0].accounts[0].cashTarget = initialTarget;
    const mixed = config.snapshots[0].accounts[1];
    mixed.targetMode = "cash";
    mixed.rebalanceMode = "full";
    mixed.cashTarget = { amount: 3000, currency: "EUR" };
    mixed.assetClasses[0].target = 8000;
    mixed.assetClasses[0].holdings[0].target = 8000;
    const state = await openCashAccounts(page, config, { width, lang });
    const detail = page.getByTestId("account-detail-mixed");
    await expect(detail).toBeVisible({ timeout: 30_000 });
    await expect(detail.getByTestId("cash-target-gap")).toContainText(
      lang === "en" ? "To add: €500" : "A adicionar:"
    );
    await expect(detail.getByTestId("cash-target-net-transfer")).toContainText(
      lang === "en" ? "transfer out" : "transferir da conta"
    );
    const cashOnly = page.getByTestId("account-detail-cash-only");
    await expect(cashOnly.getByTestId("cash-target-control")).toHaveCount(0);
    await expect(detail.getByRole("checkbox")).toHaveCount(0);
    await expect(detail.getByRole("combobox")).toHaveCount(0);
    const settingsName =
      lang === "en" ? "Cash balance settings" : "Configurações do saldo em caixa";
    await cashOnly.getByRole("button", { name: settingsName }).focus();
    await page.keyboard.press("Enter");
    const toggle = cashOnly.getByRole("checkbox");
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
    await toggle.uncheck();
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
    expect(state.saved).toBe(false);
    await toggle.press("Escape");
    await expect(cashOnly.getByTestId("cash-target-control")).toHaveCount(0);
    await expect(cashOnly.getByRole("button", { name: settingsName })).toBeFocused();
    await cashOnly.getByRole("button", { name: settingsName }).dblclick();
    await toggle.check();
    const amountName = lang === "en" ? "Cash target amount" : "Valor da meta de saldo";
    await cashOnly.getByRole("button", { name: amountName }).focus();
    await page.keyboard.press("Enter");
    const input = cashOnly.getByRole("textbox", { name: amountName });
    await input.fill("3000");
    await input.press("Enter");
    await expect(cashOnly.getByTestId("cash-target-gap")).toContainText("600");
    expect(state.saved).toBe(false);
    await toggle.press("Escape");
    await expect(cashOnly.getByRole("checkbox")).toHaveCount(0);
    for (const account of [cashOnly, detail]) {
      const controls = account.getByTestId("account-cash-control");
      await controls.scrollIntoViewIfNeeded();
      const bounds = await controls.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      const native = await account.getByTestId("cash-native-value").boundingBox();
      const target = await account.getByTestId("cash-target-control").boundingBox();
      if (target.x >= native.x + native.width) {
        expect(Math.abs(target.y - native.y)).toBeLessThanOrEqual(1);
      }
      await controls.screenshot({
        path: testInfo.outputPath(
          `cash-control-${width}-${await account.getAttribute("data-testid")}.png`
        ),
      });
    }
    await detail.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`cash-target-${width}.png`),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: lang === "en" ? "Save" : "Salvar", exact: true })
      .click();
    await expect.poll(() => state.saved).toBe(true);
    await expect
      .poll(() => state.stored.snapshots[0].accounts[0].cashTarget)
      .toEqual({
        amount: 3000,
        currency: "EUR",
      });
    expect(state.stored.snapshots[0].accounts[1].cashTarget).toEqual({
      amount: 3000,
      currency: "EUR",
    });
  });
}

for (const target of [
  { currency: "EUR", amount: 0 },
  { currency: "USD", amount: 3600 },
]) {
  test(`saved ${target.amount} ${target.currency} target survives cancel and off/on but can be removed`, async ({
    page,
  }) => {
    const config = holdingsFixture();
    config.snapshots[0].accounts[0].cashTarget = target;
    const state = await openCashAccounts(page, config);
    const account = page.getByTestId("account-detail-cash-only");
    const dirty = page.getByText("Unsaved changes", { exact: true });
    const amount = account.getByRole("button", { name: "Cash target amount" });
    await expect(dirty).toHaveCount(0);
    await amount.dblclick();
    const input = account.getByRole("textbox", { name: "Cash target amount" });
    await input.fill("5000");
    await input.press("Escape");
    await expect(dirty).toHaveCount(0);
    await expect(account.getByRole("checkbox")).toHaveCount(0);
    await expect(amount).toContainText(target.amount === 0 ? "0" : "3.6K");
    await account
      .getByRole("button", { name: "Cash: Synthetic cash account", exact: true })
      .dblclick();
    await account
      .getByRole("textbox", { name: "Cash: Synthetic cash account", exact: true })
      .press("Tab");
    await page.getByRole("button", { name: "Close Net Worth settings", exact: true }).focus();
    await expect(account.getByRole("checkbox")).toHaveCount(0);
    await expect(dirty).toHaveCount(0);
    await account.getByRole("button", { name: "Cash balance settings" }).dblclick();
    const toggle = account.getByRole("checkbox", { name: "Cash target" });
    await toggle.uncheck();
    await expect(dirty).toBeVisible();
    await toggle.check();
    await expect(dirty).toHaveCount(0);
    await expect(account.getByRole("combobox", { name: "Cash target currency" })).toHaveValue(
      target.currency
    );
    expect(state.saved).toBe(false);
    await toggle.uncheck();
    await toggle.press("Escape");
    await expect(account.getByTestId("cash-target-control")).toHaveCount(0);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => state.saved).toBe(true);
    await expect.poll(() => state.stored.snapshots[0].accounts[0].cashTarget).toBeNull();
    await expect(dirty).toHaveCount(0);
    await page.reload();
    await expect(account).toBeVisible();
    await expect(account.getByTestId("cash-target-control")).toHaveCount(0);
    await expect(dirty).toHaveCount(0);
  });
}
