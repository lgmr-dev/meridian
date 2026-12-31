import { expect, test } from "@playwright/test";
import { holdingsFixture, multiClassHoldingsFixture } from "../fixtures/networth-holdings";

async function openAccounts(
  page,
  {
    width,
    sidebar,
    lang,
    currencyCount = 2,
    theme = "moon",
    sharedOwners = false,
    collapsedSidebar = false,
    fractionalTargets = false,
    history = false,
    multipleClasses = false,
  }
) {
  await page.setViewportSize({ width, height: 1100 });
  const config = multipleClasses ? multiClassHoldingsFixture() : holdingsFixture();
  if (fractionalTargets) {
    const account = config.snapshots[0].accounts[1];
    const cls = account.assetClasses[0];
    cls.target = 100 / 3;
    cls.holdings = Array.from({ length: 12 }, (_, index) => ({
      ...cls.holdings[0],
      id: `fractional-${index}`,
      ticker: `DEMO-${index + 1}`,
      target: 100 / 12,
    }));
    account.assetClasses.push({
      id: "other-class",
      name: "Other investments",
      target: 100 - cls.target,
      holdings: [],
    });
  }
  if (sharedOwners) {
    config.availableTags = ["Alex", "Sam", "Demo", "Rainy day reserve"];
    config.snapshots[0].accounts[1].tags = ["Rainy day reserve"];
    config.snapshots[0].groupTags = { "Demo owner": ["Alex", "Sam"], "Demo solo": ["Alex"] };
    config.snapshots[0].groupTagWeights = { "Demo owner": { Alex: 0.5, Sam: 0.5 } };
    config.snapshots[0].accounts.push({
      ...config.snapshots[0].accounts[0],
      id: "solo",
      person: "Demo solo",
      name: "Synthetic solo",
    });
  }
  delete config.snapshots[0].accounts[0].mode;
  delete config.snapshots[0].accounts[0].cashKnown;
  config.displayCurrencies = ["EUR", "USD", "GBP", "BRL", "CHF", "JPY", "CAD", "AUD"].slice(
    0,
    currencyCount
  );
  for (const currency of config.displayCurrencies.slice(2)) {
    config.snapshots[0].fxRates[`EUR/${currency}`] = {
      rate: 1.4,
      date: "2026-01-30",
      requestedDate: "2026-01-31",
    };
  }
  if (history) {
    const opening = structuredClone(config.snapshots[0]);
    opening.id = "opening-layout-snapshot";
    opening.date = "2025-12-31";
    opening.label = "31/12/2025";
    opening.fxRates = Object.fromEntries(
      Object.entries(opening.fxRates).map(([pair, quote]) => [
        pair,
        { ...quote, date: opening.date, requestedDate: opening.date },
      ])
    );
    config.snapshots.unshift(opening);
  }
  await page.route("**/api/config/user-configs", (route) => {
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    return route.fulfill({
      json: {
        namespaceId: `dir:v1:${"c".repeat(64)}`,
        configs: body?.configs || { "meridian:networth": config },
        ...(body ? { saved: Object.keys(body.configs) } : {}),
      },
    });
  });
  await page.addInitScript(
    ({ sidebar, lang, theme }) => {
      globalThis.localStorage.clear();
      for (const [key, value] of Object.entries({
        "meridian:activeTab": "networth",
        "meridian:lang": lang,
        "meridian:theme": theme,
        "meridian:sidebarWidth": sidebar,
        "meridian:networth:layout:expandedAccounts": { "cash-only": true, mixed: true },
      }))
        globalThis.localStorage.setItem(key, JSON.stringify(value));
    },
    { sidebar, lang, theme }
  );
  await page.goto("/");
  await expect(page.locator("main.networth-main")).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => globalThis.document.fonts.ready);
  await expect(page.getByTestId("account-detail-cash-only")).toBeVisible();
  await expect(page.getByTestId("account-detail-mixed")).toBeVisible();
  if (collapsedSidebar) {
    await page.getByRole("button", { name: "Close Net Worth settings", exact: true }).click();
  }
}

async function expectTagActionBesideTags(row, addLabel) {
  const chips = row.locator("[data-networth-tag]");
  const add = row.getByRole("button", { name: addLabel, exact: true });
  const bounds = await Promise.all((await chips.all()).map((chip) => chip.boundingBox()));
  const action = await add.boundingBox();
  expect(action.x).toBeGreaterThanOrEqual(Math.max(...bounds.map((b) => b.x + b.width)));
  expect(action.y).toBeGreaterThanOrEqual(Math.min(...bounds.map((b) => b.y)) - 1);
  expect(action.y + action.height).toBeLessThanOrEqual(
    Math.max(...bounds.map((b) => b.y + b.height)) + 1
  );
  expect(action.width).toBeGreaterThanOrEqual(24);
  expect(action.height).toBeGreaterThanOrEqual(24);
}

for (const layout of [
  { width: 1440, sidebar: 320, lang: "en", percentage: "+12.6%" },
  { width: 390, sidebar: 240, lang: "pt-BR", percentage: "+12,6%" },
]) {
  test(`TOTAL shows its cost-basis P/L percentage at ${layout.width}px`, async ({
    page,
  }, testInfo) => {
    await openAccounts(page, layout);
    const percentage = page.getByTestId("account-tree-grand-pl-percent");
    await percentage.scrollIntoViewIfNeeded();
    await expect(percentage).toBeVisible();
    await expect(percentage).toHaveText(layout.percentage);
    await page.screenshot({ path: testInfo.outputPath("total-pl-percentage.png") });
  });
}

async function expectHoldingColumnsAligned(detail) {
  const headerRows = detail.locator('tr:has([data-testid^="holding-sort-"])');
  const columns = await headerRows.evaluateAll((rows) =>
    rows.map((row) =>
      [...row.cells].map((cell) => {
        const rect = cell.getBoundingClientRect();
        return { x: rect.x, width: rect.width };
      })
    )
  );
  expect(columns.length).toBeGreaterThanOrEqual(2);
  for (const row of columns.slice(1)) {
    expect(row).toHaveLength(columns[0].length);
    row.forEach((cell, index) => {
      expect(Math.abs(cell.x - columns[0][index].x)).toBeLessThanOrEqual(1);
      expect(Math.abs(cell.width - columns[0][index].width)).toBeLessThanOrEqual(1);
    });
  }
}

for (const layout of [
  { width: 1920, sidebar: 240, lang: "en", theme: "moon" },
  { width: 390, sidebar: 240, lang: "pt-BR", theme: "moon" },
]) {
  test(`holdings sections share columns through view changes at ${layout.width}`, async ({
    page,
  }, testInfo) => {
    await openAccounts(page, { ...layout, multipleClasses: true });
    const detail = page.getByTestId("account-detail-mixed");
    await detail.getByTestId("holding-sort-reserve-class").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("holdings-sections.png") });
    await expectHoldingColumnsAligned(detail);
    const equity = detail.getByTestId("holding-value-equity-z");
    const holdingRow = equity.locator("xpath=..");
    expect((await holdingRow.boundingBox()).height).toBeGreaterThanOrEqual(36);
    await expect(equity).toHaveCSS("font-size", "13px");
    await expect(detail.getByTestId("holding-value-native-equity-z")).toContainText("USD");
    await detail.getByTestId("holding-sort-equity-class").click();
    await expectHoldingColumnsAligned(detail);
    const collapse = detail.getByRole("button", { name: /(?:Collapse|Recolher).*Reserve/ });
    await collapse.click();
    await expect(detail.getByTestId("holding-sort-reserve-class")).toHaveCount(0);
    await expectHoldingColumnsAligned(detail);
    await detail.getByRole("button", { name: /(?:Expand|Expandir).*Reserve/ }).click();
    await expectHoldingColumnsAligned(detail);
    await detail
      .getByRole("button", { name: layout.lang === "en" ? "EDIT" : "EDITAR", exact: true })
      .click();
    await expectHoldingColumnsAligned(detail);
    const region = detail.getByRole("region").first();
    await region.focus();
    await region.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expectHoldingColumnsAligned(detail);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(layout.width);
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
  });
}

test("shared holdings columns survive resize, visibility and drag/drop into an empty class", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await openAccounts(page, {
    width: 1920,
    sidebar: 240,
    lang: "en",
    multipleClasses: true,
  });
  const detail = page.getByTestId("account-detail-mixed");
  await expect(detail.getByRole("region")).toHaveCount(1);
  for (const name of ["Cost basis", "Value", "P/L"]) {
    const toggle = page.getByRole("checkbox", { name, exact: true });
    await toggle.uncheck();
    await expectHoldingColumnsAligned(detail);
    await toggle.check();
    await expectHoldingColumnsAligned(detail);
  }
  await page.setViewportSize({ width: 1440, height: 1100 });
  await expectHoldingColumnsAligned(detail);
  await page.setViewportSize({ width: 1920, height: 1100 });
  await expectHoldingColumnsAligned(detail);

  const holding = detail.locator('tr[data-rfd-draggable-id="equity-a"]');
  const grip = holding.locator("[data-rfd-drag-handle-draggable-id]");
  await grip.scrollIntoViewIfNeeded();
  const widths = await holding
    .locator(":scope > td")
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
  await grip.focus();
  await page.keyboard.press("Space");
  await expect(holding).toHaveCSS("position", "fixed");
  const liftedWidths = await holding
    .locator(":scope > td")
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
  liftedWidths.forEach((width, index) => expect(Math.abs(width - widths[index])).toBeLessThan(1));
  await page.keyboard.press("Escape");
  await expect(holding).not.toHaveCSS("position", "fixed");
  await expectHoldingColumnsAligned(detail);
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);

  const destination = detail.locator('table[data-holdings-table="unassigned-class"]');
  const from = await grip.boundingBox();
  const to = await destination.locator("tbody").boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 8);
  await expect(holding).toHaveCSS("position", "fixed");
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 12 });
  await expect(
    page.locator('[id^="rfd-announcement-"]').filter({ hasText: "unassigned-class" })
  ).toHaveCount(1);
  await page.mouse.up();
  await expect(destination.getByTestId("holding-value-equity-a")).toBeVisible();
  await expect(detail.locator('table[data-holdings-table="equity-class"]')).not.toContainText(
    "ALPHA LONG SYNTHETIC HOLDING NAME"
  );
  await expectHoldingColumnsAligned(detail);

  const classGrip = detail.locator('[data-rfd-drag-handle-draggable-id="cls-reserve-class"]');
  await classGrip.scrollIntoViewIfNeeded();
  await classGrip.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(detail.locator("table[data-holdings-table]").first()).toHaveAttribute(
    "data-holdings-table",
    "equity-class"
  );
  await expectHoldingColumnsAligned(detail);
  expect(errors).toEqual([]);
});

test("shared holdings columns contain inline errors without losing the scroll position", async ({
  page,
}) => {
  await openAccounts(page, { width: 1000, sidebar: 240, lang: "en", multipleClasses: true });
  const detail = page.getByTestId("account-detail-mixed");
  await detail.getByRole("button", { name: "EDIT", exact: true }).click();
  const target = detail.getByTestId("holding-target-equity-z");
  const input = target.getByRole("textbox");
  await input.scrollIntoViewIfNeeded();
  const region = detail.getByRole("region");
  const scroll = await region.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
    return el.scrollLeft;
  });
  expect(scroll).toBeGreaterThan(0);
  await input.fill("101");
  await input.press("Enter");
  const error = target.getByRole("alert");
  await expect(error).toBeVisible();
  await expectHoldingColumnsAligned(detail);
  const bounds = await target.boundingBox();
  const errorBounds = await error.boundingBox();
  expect(errorBounds.x).toBeGreaterThanOrEqual(bounds.x);
  expect(errorBounds.x + errorBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(await region.evaluate((el) => el.scrollLeft)).toBeCloseTo(scroll, 0);
  await input.fill("50");
  await input.press("Enter");
  await expect(error).toHaveCount(0);
  await expectHoldingColumnsAligned(detail);
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
});

test("compact Net Worth reading tables preserve hierarchy and multi-line figures", async ({
  page,
}) => {
  await openAccounts(page, {
    width: 1920,
    sidebar: 240,
    lang: "en",
    sharedOwners: true,
    history: true,
  });
  const tree = page.getByTestId("account-tree-container");
  const solo = tree.getByRole("row").filter({
    has: page.getByText("Demo solo", { exact: true }),
  });
  expect((await solo.boundingBox()).height).toBeLessThanOrEqual(36);
  await expect(solo.locator(":scope > td").nth(1)).toHaveCSS("font-size", "15px");
  await expect(solo.locator(":scope > td").first()).toHaveCSS("font-size", "15px");
  const account = tree.getByRole("row").filter({
    has: page.getByText("Synthetic cash account", { exact: true }),
  });
  await expect(account.locator(":scope > td").nth(1)).toHaveCSS("font-size", "14px");

  const mixed = page.getByTestId("account-detail-mixed");
  const value = mixed.getByTestId("holding-value-deposit");
  const native = mixed.getByTestId("holding-value-native-deposit");
  const row = value.locator("xpath=..");
  expect((await row.boundingBox()).height).toBeGreaterThanOrEqual(36);
  expect((await row.boundingBox()).height).toBeLessThanOrEqual(42);
  await expect(value).toHaveCSS("font-size", "13px");
  await expect(native).toHaveCSS("font-size", "10px");
  await expect(native).toContainText("USD");
  expect((await native.boundingBox()).y).toBeGreaterThan((await value.boundingBox()).y);

  const tables = page.getByRole("table");
  expect(await tables.count()).toBeGreaterThanOrEqual(7);
  const excessPadding = await tables.evaluateAll((elements) =>
    elements.flatMap((table) =>
      [...table.querySelectorAll("th, td")]
        .filter((cell) => parseFloat(getComputedStyle(cell).paddingTop) > 4)
        .map((cell) => cell.textContent)
    )
  );
  expect(excessPadding).toEqual([]);
  const period = tables.filter({
    has: page.getByRole("columnheader", { name: "Period", exact: true }),
  });
  await expect(period).toHaveCount(1);
  expect((await period.locator("tbody tr").first().boundingBox()).height).toBeLessThanOrEqual(26);
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
});

for (const lang of ["en", "pt-BR"]) {
  test(`account figures stay in columns below one header beside a wide sidebar (${lang})`, async ({
    page,
  }) => {
    await openAccounts(page, { width: 1360, sidebar: 320, lang, sharedOwners: true });
    const tree = page.getByTestId("account-tree-container");
    const textRights = (row) =>
      row.locator(":scope > :is(th, td)").evaluateAll((cells) =>
        cells.slice(1, 7).map((cell) => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          const texts = [...range.getClientRects()].filter((rect) => rect.width > 0);
          return Math.max(...texts.map((rect) => rect.right));
        })
      );
    const table = tree.locator(".networth-account-tree");
    const header = table.locator(":scope > thead > tr");
    await expect(header).toBeVisible();
    const headerRights = await textRights(header);
    const rows = table.locator("xpath=./tbody/tr[count(td) > 6]");
    expect(await rows.count()).toBeGreaterThanOrEqual(8);
    for (const row of await rows.all()) {
      (await textRights(row)).forEach((right, index) =>
        expect(Math.abs(right - headerRights[index])).toBeLessThanOrEqual(2)
      );
      const cells = row.locator(":scope > td");
      const name = await cells.first().boundingBox();
      const figure = await cells.nth(1).boundingBox();
      expect(figure.y).toBeLessThan(name.y + name.height);
      expect(
        await cells.nth(1).evaluate((cell) => getComputedStyle(cell, "::before").content)
      ).toBe("none");
      expect((await row.boundingBox()).height).toBeLessThanOrEqual(72);
    }
    expect(await tree.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });
}

for (const layout of [
  { width: 1920, sidebar: 320, lang: "en", theme: "moon" },
  { width: 1440, sidebar: 320, lang: "en", theme: "moon" },
  { width: 1440, sidebar: 320, lang: "en", theme: "moon", collapsedSidebar: true },
  { width: 1440, sidebar: 240, lang: "en", theme: "dawn" },
  { width: 768, sidebar: 320, lang: "pt-BR", theme: "moon" },
]) {
  test(`readable owner tags and themed delete confirmations ${layout.width}/${layout.lang}/${layout.theme}${layout.collapsedSidebar ? "/collapsed-sidebar" : ""}`, async ({
    page,
  }, testInfo) => {
    await openAccounts(page, { ...layout, sharedOwners: true });
    const tree = page.getByTestId("account-tree-container");
    const shared = tree
      .getByRole("row")
      .filter({ has: page.getByText("Demo owner", { exact: true }) });
    const solo = tree
      .getByRole("row")
      .filter({ has: page.getByText("Demo solo", { exact: true }) });
    const chips = shared.locator("[data-networth-tag]");
    await expect(chips).toHaveCount(2);
    await expect(chips.nth(0)).toContainText("Alex50%");
    await expect(chips.nth(1)).toContainText("Sam50%");
    for (const chip of await chips.all()) {
      expect(
        await chip
          .locator(":scope > span")
          .first()
          .evaluate((label) => {
            const range = document.createRange();
            range.selectNodeContents(label);
            return range.getClientRects().length;
          })
      ).toBe(1);
    }
    const addLabel =
      layout.lang === "en" ? "Add an existing tag" : "Adicionar uma etiqueta existente";
    const mixedRow = tree.getByRole("row").filter({
      has: page.getByText("Synthetic mixed account", { exact: true }),
    });
    await expectTagActionBesideTags(shared, addLabel);
    await expectTagActionBesideTags(solo, addLabel);
    await expectTagActionBesideTags(mixedRow, addLabel);
    const add = mixedRow.getByRole("button", { name: addLabel, exact: true });
    await add.click();
    await expect(mixedRow.getByRole("group", { name: addLabel })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    await mixedRow.screenshot({ path: testInfo.outputPath("long-tag-row.png") });
    for (const button of await chips.getByRole("button").all()) {
      const bounds = await button.boundingBox();
      expect(bounds.width).toBeGreaterThanOrEqual(24);
      expect(bounds.height).toBeGreaterThanOrEqual(24);
    }
    if (layout.width === 1920 || layout.collapsedSidebar) {
      await expect(shared).toHaveCSS("display", "table-row");
      await expect(solo).toHaveCSS("display", "table-row");
      const emptyTags = tree
        .getByRole("row")
        .filter({
          has: page.getByText("Savings", { exact: true }),
        })
        .first();
      const actionX = (await add.boundingBox()).x;
      for (const row of [shared, solo, emptyTags]) {
        expect(
          Math.abs(
            (await row.getByRole("button", { name: addLabel, exact: true }).boundingBox()).x -
              actionX
          )
        ).toBeLessThanOrEqual(1);
      }
      const row = await shared.boundingBox();
      for (const cell of await shared.locator(":scope > td").all()) {
        const box = await cell.boundingBox();
        expect(Math.abs(box.y - row.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(box.height - row.height)).toBeLessThanOrEqual(1);
      }
    }
    await tree.screenshot({ path: testInfo.outputPath("owner-tags.png") });
    const english = layout.lang === "en";
    for (const label of [
      english ? "Delete group?" : "Excluir grupo?",
      english ? "Delete category?" : "Excluir categoria?",
      english
        ? "Delete account Synthetic mixed account?"
        : "Excluir a conta Synthetic mixed account?",
    ]) {
      const opener = tree.getByRole("button", { name: label, exact: true }).first();
      await opener.click();
      const dialog = page.getByRole("alertdialog", { name: label, exact: true });
      const cancel = dialog.getByRole("button", {
        name: english ? "CANCEL" : "CANCELAR",
        exact: true,
      });
      await expect(cancel).toBeFocused();
      const box = await dialog.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(7);
      expect(box.x + box.width).toBeLessThanOrEqual(layout.width - 7);
      await page.screenshot({
        path: testInfo.outputPath(
          `delete-${label.includes("account") || label.includes("conta") ? "account" : label.includes("group") || label.includes("grupo") ? "group" : "category"}.png`
        ),
      });
      await cancel.click();
      await expect(dialog).toHaveCount(0);
      await expect(opener).toBeFocused();
    }
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("account-detail-mixed")).toBeVisible();
    expect(await tree.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await shared.locator('button[aria-expanded="true"]').first().click();
    await solo.locator('button[aria-expanded="true"]').first().click();
    await tree.screenshot({ path: testInfo.outputPath("owner-tags-collapsed.png") });
  });
}

for (const layout of [
  { width: 1440, sidebar: 320, lang: "en" },
  { width: 768, sidebar: 320, lang: "pt-BR" },
]) {
  test(`holdings typography preserves complete figures and exact target edits ${layout.width}/${layout.lang}`, async ({
    page,
  }, testInfo) => {
    await openAccounts(page, { ...layout, fractionalTargets: true });
    const mixed = page.getByTestId("account-detail-mixed");
    const sort = mixed.getByTestId("holding-sort-deposit-class");
    await expect(sort).toHaveCSS("font-size", "11px");
    const target = mixed.getByTestId("holding-target-fractional-0");
    await expect(target).toHaveText(layout.lang === "en" ? "8.3%" : "8,3%");
    const classTarget = mixed.getByRole("button", {
      name: `${layout.lang === "en" ? "Target" : "Meta"}: Cash equivalents`,
      exact: true,
    });
    await expect(classTarget).toHaveText(layout.lang === "en" ? "33.3%" : "33,3%");
    for (const [control, value] of [
      [target.getByRole("button"), 100 / 12],
      [classTarget, 100 / 3],
    ]) {
      await control.dblclick();
      const editor = mixed.getByRole("textbox").filter({ visible: true });
      await expect(editor).toHaveValue(
        layout.lang === "en" ? String(value) : String(value).replace(".", ",")
      );
      await page.keyboard.press("Escape");
    }
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
    for (const button of await mixed
      .locator(":scope > td > div > div")
      .first()
      .getByRole("button")
      .all()) {
      const box = await button.boundingBox();
      if (box) expect(box.height).toBeGreaterThanOrEqual(24);
    }
    const fragmented = await mixed
      .locator("table")
      .first()
      .evaluate((table) => {
        const failures = [];
        for (const row of table.tBodies[0].rows) {
          for (const cell of [...row.cells].slice(2)) {
            const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              if (!/\d/.test(node.textContent)) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const lines = new Set(
                [...range.getClientRects()].filter((r) => r.width).map((r) => r.top)
              );
              if (lines.size > 1) failures.push(node.textContent);
            }
          }
        }
        return failures;
      });
    expect(fragmented).toEqual([]);
    const region = mixed.getByRole("region").first();
    await expect(region).toHaveAttribute("tabindex", "0");
    await region.focus();
    await page.keyboard.press("End");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(layout.width);
    await mixed.screenshot({ path: testInfo.outputPath("holdings-type.png") });
  });
}

for (const layout of [
  { width: 1440, sidebar: 240, lang: "en" },
  { width: 768, sidebar: 320, lang: "pt-BR" },
  { width: 1440, sidebar: 240, lang: "en", currencyCount: 8 },
]) {
  test(`cash-only and mixed holdings layout ${layout.width}/${layout.sidebar}/${layout.lang}/${layout.currencyCount || 2}/${layout.theme || "moon"}`, async ({
    page,
  }, testInfo) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openAccounts(page, layout);
    const cash = page.getByTestId("account-detail-cash-only");
    const mixed = page.getByTestId("account-detail-mixed");
    const editLabel = layout.lang === "en" ? "EDIT" : "EDITAR";
    await expect(cash.getByRole("alert")).toHaveCount(0);
    await expect(cash.getByRole("table")).toHaveCount(0);
    await expect(mixed.getByText("DEPOSIT", { exact: true })).toBeVisible();
    const unsaved = page.getByText("Unsaved changes", { exact: true });
    await expect(unsaved).toHaveCount(0);
    const cashEditorName =
      layout.lang === "en" ? "Cash: Synthetic cash account" : "Caixa: Synthetic cash account";
    for (const editor of [
      page.getByRole("button", { name: cashEditorName, exact: true }).first(),
      cash.getByRole("button", { name: cashEditorName, exact: true }),
    ]) {
      await editor.dblclick();
      await expect(page.getByRole("textbox", { name: cashEditorName, exact: true })).toHaveValue(
        "2400"
      );
      await cash
        .getByText(layout.lang === "en" ? "Cash balance" : "Saldo em caixa", { exact: true })
        .click();
      await expect(page.getByRole("textbox", { name: cashEditorName, exact: true })).toHaveCount(0);
      await expect(unsaved).toHaveCount(0);
    }
    await expect(cash.getByTestId("cash-fx-note")).toHaveCount(0);
    const note = mixed.getByTestId("cash-fx-note");
    await expect(note).toContainText(layout.lang === "en" ? "2.5K" : "2,5 mil");
    await expect(note).not.toContainText(layout.lang === "en" ? "FX ·" : "Câmbio ·");
    await expect(note.getByRole("button")).toHaveCount(0);
    const primary = mixed.getByTestId("cash-primary-line");
    const fxTip = primary.getByRole("button", { name: /Cash conversion|Conversão do caixa/ });
    await expect(fxTip).toHaveCount(1);
    const native = mixed.getByTestId("cash-native-value");
    const converted = note.getByTestId("cash-converted-value");
    expect(
      Math.abs((await native.boundingBox()).x - (await converted.boundingBox()).x)
    ).toBeLessThanOrEqual(1);
    await expect(native).not.toContainText("$");
    await expect(note).toContainText("EUR");
    await expect(note).not.toContainText("€");
    if (layout.width >= 1440) {
      expect((await cash.boundingBox()).height).toBeLessThanOrEqual(48);
    }
    expect(
      (await note.boundingBox()).y -
        ((await primary.boundingBox()).y + (await primary.boundingBox()).height)
    ).toBeLessThanOrEqual(1);
    await note.scrollIntoViewIfNeeded();
    await expect(note).toBeInViewport();
    await fxTip.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("tooltip")).toContainText(
      layout.lang === "en" ? "1 USD ≈ 0.833333 EUR" : "1 USD ≈ 0,833333 EUR"
    );
    await expect(page.getByRole("tooltip")).toContainText(
      layout.lang === "en" ? "FX ·" : "Câmbio ·"
    );
    await page.screenshot({ path: testInfo.outputPath("cash-fx-tooltip.png") });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(unsaved).toHaveCount(0);
    for (const detail of [cash, mixed]) {
      expect(
        await detail.evaluate((row) => {
          const cell = row.firstElementChild;
          const panel = cell.firstElementChild;
          const a = cell.getBoundingClientRect();
          const b = panel.getBoundingClientRect();
          return Math.abs(a.left - b.left) <= 1 && Math.abs(a.right - b.right) <= 1;
        })
      ).toBe(true);
    }
    const container = page.getByTestId("account-tree-container");
    const measure = () =>
      container.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const details = [...el.querySelectorAll('[data-testid^="account-detail-"]')];
        const controls = details
          .flatMap((row) => [...row.querySelectorAll("button, input, select")])
          .filter(
            (node) => !node.closest('[role="region"]') && node.getBoundingClientRect().width > 0
          );
        return {
          numbersFit: [
            ...el.querySelectorAll(".networth-account-tree > tbody > tr > td:not([colspan])"),
          ].every((cell) => {
            const bounds = cell.getBoundingClientRect();
            const walker = globalThis.document.createTreeWalker(
              cell,
              globalThis.NodeFilter.SHOW_TEXT
            );
            let node;
            while ((node = walker.nextNode())) {
              if (!/\d/.test(node.textContent)) continue;
              const range = globalThis.document.createRange();
              range.selectNodeContents(node);
              for (const rect of range.getClientRects()) {
                if (rect.width && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1))
                  return false;
              }
            }
            return true;
          }),
          overflow: el.scrollWidth - el.clientWidth,
          controlsFit: controls.every((node) => {
            const r = node.getBoundingClientRect();
            return r.left >= box.left && r.right <= box.right;
          }),
          holdingsOverflow: [...el.querySelectorAll('[role="region"]')].map(
            (node) => node.scrollWidth - node.clientWidth
          ),
        };
      });
    expect((await measure()).controlsFit).toBe(true);
    expect((await measure()).numbersFit).toBe(true);
    expect((await measure()).overflow).toBeLessThanOrEqual(1);
    if (layout.width >= 1440)
      expect((await measure()).holdingsOverflow.every((n) => n <= 1)).toBe(true);
    await expect(cash.getByRole("button", { name: editLabel, exact: true })).toHaveCount(0);
    await mixed.getByRole("button", { name: editLabel, exact: true }).click();
    expect((await measure()).controlsFit).toBe(true);
    expect((await measure()).numbersFit).toBe(true);
    expect((await measure()).overflow).toBeLessThanOrEqual(1);
    if (layout.width >= 1440)
      expect((await measure()).holdingsOverflow.every((n) => n <= 1)).toBe(true);
    await container.screenshot({ path: testInfo.outputPath("holdings-edit.png") });
    await mixed
      .getByRole("button", { name: layout.lang === "en" ? "DONE" : "CONCLUIR", exact: true })
      .click();
    await container.screenshot({ path: testInfo.outputPath("holdings-view.png") });
    await mixed.getByTestId("account-cash-control").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("cash-fx-viewport.png") });
    const addInvestment = cash.getByRole("button", {
      name: layout.lang === "en" ? "+ Add investment" : "+ Adicionar investimento",
      exact: true,
    });
    await expect(addInvestment).toHaveCount(0);
    const currencyName = layout.lang === "en" ? "Cash currency" : "Moeda do caixa";
    const currencyButton = cash.getByRole("button", { name: currencyName, exact: true });
    await currencyButton.dblclick();
    await expect(cash.getByRole("combobox", { name: currencyName })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(cash.getByRole("combobox", { name: currencyName })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(currencyButton).toBeFocused();
    await expect(unsaved).toHaveCount(0);
    await currencyButton.dblclick();
    await cash.getByRole("combobox", { name: currencyName }).selectOption("USD");
    await expect(currencyButton).toHaveText("USD");
    await expect(cash.getByTestId("cash-fx-note")).toContainText(
      layout.lang === "en" ? "2.0K EUR" : "2,0 mil EUR"
    );
    await expect(unsaved).toBeVisible();
    expect(errors).toEqual([]);
  });
}
