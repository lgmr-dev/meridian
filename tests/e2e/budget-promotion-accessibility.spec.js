import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { waitForAppReady } from "./appReady.js";
import { routeBudgetAuthority } from "./budgetAuthority.js";

test.use({ viewport: { width: 720, height: 500 }, deviceScaleFactor: 2 });

test("canonical Budget has clean cutover and reliable year navigation", async ({
  context,
  page,
}, testInfo) => {
  const namespaceId = `dir:v1:${"d".repeat(64)}`;
  const authority = await routeBudgetAuthority(
    context,
    {
      schemaVersion: 1,
      baseCurrency: "EUR",
      years: Object.fromEntries(
        [2022, 2024, 2026].map((year) => [
          year,
          {
            type: "static",
            groups: [{ name: "Expenses", type: "expense", categories: [] }],
            values: {},
          },
        ])
      ),
    },
    namespaceId
  );
  const original = globalThis.structuredClone(authority.saved);
  const legacyRaw = ' {"years":{},"marker":"retired synthetic Budget"} ';
  await context.addInitScript(
    ({ language, namespace, legacy }) => {
      globalThis.localStorage.setItem("meridian:lang", JSON.stringify(language));
      globalThis.localStorage.setItem("meridian:theme", JSON.stringify("moon"));
      globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
      globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
      globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", "2024");
      globalThis.localStorage.setItem("meridian:dataNamespace", namespace);
      globalThis.localStorage.setItem("meridian:budget", legacy);
    },
    { language: "en", namespace: namespaceId, legacy: legacyRaw }
  );
  const writes = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/config/"))
      writes.push(request.url());
  });
  await page.goto("/");
  await waitForAppReady(page);
  const previous = page.getByRole("button", { name: "Previous year", exact: true });
  const next = page.getByRole("button", { name: "Next year", exact: true });
  const table = page.getByTestId("budget-yearly-table-scroll").getByRole("table");
  await expect(table).toHaveAccessibleName(/2024.*EUR/);
  await expect(previous.locator("svg")).toBeVisible();
  await expect(next.locator("svg")).toBeVisible();
  await expect(page.getByRole("button", { name: /Download older Budget recovery/ })).toHaveCount(0);
  await expect(page.getByText(/Older Budget browser data/)).toHaveCount(0);
  await previous.click();
  await expect(table).toHaveAccessibleName(/2022.*EUR/);
  await expect(previous).toBeDisabled();
  await next.focus();
  await next.press("Enter");
  await expect(table).toHaveAccessibleName(/2024.*EUR/);
  await next.press("Space");
  await expect(table).toHaveAccessibleName(/2026.*EUR/);
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(table).toHaveAccessibleName(/2024.*EUR/);
  await previous.focus();
  await expect(previous).toBeFocused();
  for (const button of [previous, next]) {
    const box = await button.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.width).toBeLessThanOrEqual(32);
    expect(box.height).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeLessThanOrEqual(32);
  }
  await page.screenshot({ path: testInfo.outputPath("canonical-year-navigation.png") });
  const cache = await page.evaluate(
    (namespace) => ({
      current: globalThis.localStorage.getItem("meridian:budget"),
      budget: JSON.parse(globalThis.localStorage.getItem("meridian:budget-catalog-preview")),
      archive: JSON.parse(
        globalThis.localStorage.getItem(`meridian:retiredBudgetRecovery:${namespace}`)
      ),
    }),
    namespaceId
  );
  expect(cache.current).toBeNull();
  expect(cache.archive.entries[0].cacheRaw).toBe(legacyRaw);
  expect(cache.budget).toEqual(original);
  expect(authority.saved).toEqual(original);
  expect(writes).toEqual([]);
});

test("revoked Budget draft can be downloaded without saving", async ({
  context,
  page,
}, testInfo) => {
  const namespace = `dir:v1:${"b".repeat(64)}`;
  const authority = await routeBudgetAuthority(
    context,
    {
      schemaVersion: 1,
      baseCurrency: "EUR",
      years: {
        2026: {
          type: "static",
          groups: [{ name: "Expenses", type: "expense", categories: [] }],
          values: {},
        },
      },
    },
    namespace
  );
  await context.addInitScript((language) => {
    globalThis.localStorage.setItem("meridian:lang", JSON.stringify(language));
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
  }, "en");
  await page.goto("/");
  await waitForAppReady(page);
  await page.getByRole("button", { name: "Open settings sidebar" }).click();
  await page.getByRole("button", { name: "1", exact: true }).click();
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeVisible();
  const original = globalThis.structuredClone(authority.saved);
  const cache = () =>
    page.evaluate(() => ({
      budget: globalThis.localStorage.getItem("meridian:budget-catalog-preview"),
      outbox: globalThis.localStorage.getItem("meridian:pendingSync"),
    }));
  const before = await cache();
  const writes = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/config/"))
      writes.push(request.url());
  });
  await page.evaluate((oldValue) => {
    globalThis.localStorage.setItem("meridian:dataNamespace", `dir:v1:${"c".repeat(64)}`);
    globalThis.dispatchEvent(
      new globalThis.StorageEvent("storage", {
        key: "meridian:dataNamespace",
        oldValue,
      })
    );
  }, namespace);
  const downloadButton = page.getByRole("button", { name: "Download unsaved Budget" });
  await expect(downloadButton).toBeVisible();
  await expect(save).toBeHidden();
  await expect(page.getByRole("button", { name: /RETRY LOADING/i })).toHaveCount(0);
  expect(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth
    )
  ).toBe(true);
  const box = await downloadButton.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  await downloadButton.focus();
  await expect(downloadButton).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("draft-recovery.png") });
  const downloadEvent = page.waitForEvent("download");
  await downloadButton.press("Enter");
  const download = await downloadEvent;
  const recovered = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(recovered.decimals).toBe(1);
  expect(recovered._budgetDataset).toEqual(original._budgetDataset);
  expect(authority.saved).toEqual(original);
  expect(await cache()).toEqual(before);
  expect(writes).toEqual([]);
});

for (const lang of ["en", "pt-BR"]) {
  test(`canonical Budget table and deletion remain usable at 200%-equivalent layout in ${lang}`, async ({
    context,
    page,
    browser,
    browserName,
  }, testInfo) => {
    const name = "Rent and housing costs";
    const other = "Electricity and household services";
    const authority = await routeBudgetAuthority(
      context,
      {
        schemaVersion: 1,
        baseCurrency: "EUR",
        decimals: 2,
        years: {
          2026: {
            type: "static",
            groups: [
              {
                name: "Household expenses",
                type: "expense",
                categories: [
                  { name: "Core household commitments", items: [{ name }, { name: other }] },
                ],
              },
            ],
            values: {
              [name]: [-1234.56, ...Array(11).fill(0)],
              [other]: [-55.44, ...Array(11).fill(0)],
            },
          },
        },
      },
      `dir:v1:${"a".repeat(64)}`
    );
    const identity = globalThis.structuredClone(authority.saved._budgetDataset);
    const original = globalThis.structuredClone(authority.saved);
    await context.addInitScript((language) => {
      globalThis.localStorage.setItem("meridian:lang", JSON.stringify(language));
      globalThis.localStorage.setItem("meridian:theme", JSON.stringify("moon"));
      globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
      globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
      globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", "2026");
    }, lang);
    await page.goto("/");
    await waitForAppReady(page);
    const scroller = page.getByTestId("budget-yearly-table-scroll");
    await scroller.scrollIntoViewIfNeeded();
    await expect(scroller.getByRole("table")).toHaveAccessibleName(/2026.*EUR/);
    const title = scroller.getByRole("button", { name, exact: true });
    await expect(title).toBeVisible();
    const left = (await title.boundingBox()).x;
    const measure = () =>
      page.evaluate(() => {
        const element = globalThis.document.querySelector(
          '[data-testid="budget-yearly-table-scroll"]'
        );
        return {
          viewport: globalThis.innerWidth,
          documentWidth: globalThis.document.documentElement.scrollWidth,
          clientWidth: globalThis.document.documentElement.clientWidth,
          tableClientWidth: element.clientWidth,
          tableScrollWidth: element.scrollWidth,
          tableScrollLeft: element.scrollLeft,
        };
      });
    const initialLayout = await measure();
    expect(initialLayout.viewport).toBe(720);
    expect(initialLayout.documentWidth).toBeLessThanOrEqual(initialLayout.clientWidth + 1);
    expect(initialLayout.tableScrollWidth).toBeGreaterThan(initialLayout.tableClientWidth);
    await page.screenshot({ path: testInfo.outputPath("table-200-percent-equivalent.png") });
    await scroller.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await expect.poll(async () => (await measure()).tableScrollLeft).toBeGreaterThan(0);
    expect((await title.boundingBox()).x).toBeCloseTo(left, 0);
    const deleteLabel = `${lang === "en" ? "Delete" : "Excluir"} ${name}`;
    const remove = scroller.getByRole("button", { name: deleteLabel, exact: true });
    await remove.focus();
    await expect(remove).toBeFocused();
    const removeBox = await remove.boundingBox();
    const tableBox = await scroller.boundingBox();
    expect(removeBox.x).toBeGreaterThanOrEqual(tableBox.x);
    expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(tableBox.x + tableBox.width + 1);
    await page.screenshot({
      path: testInfo.outputPath("table-scrolled-200-percent-equivalent.png"),
    });
    await remove.press("Enter");
    const confirmation = page.getByRole("group", { name: deleteLabel, exact: true });
    const cancel = confirmation.getByRole("button", {
      name: lang === "en" ? "Cancel" : "Cancelar",
      exact: true,
    });
    const confirm = confirmation.getByRole("button", {
      name: lang === "en" ? "Delete" : "Excluir",
      exact: true,
    });
    await expect(cancel).toBeFocused();
    await expect(confirmation).toContainText(
      lang === "en" ? "Rows: 1. Entries: 12. Year: 2026." : "Linhas: 1. Lançamentos: 12. Ano: 2026."
    );
    const bounds = await confirmation.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(720);
    expect(
      await confirmation.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)
    ).toBe(true);
    for (const action of [cancel, confirm]) {
      await expect(action).toBeInViewport();
      const box = await action.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
    await page.screenshot({ path: testInfo.outputPath("confirmation-200-percent-equivalent.png") });
    await cancel.press("Escape");
    await expect(confirmation).toHaveCount(0);
    await expect(remove).toBeFocused();
    expect(authority.saved).toEqual(original);
    await remove.press("Enter");
    await expect(cancel).toBeFocused();
    await cancel.press("Shift+Tab");
    await expect(confirm).toBeFocused();
    await confirm.press("Enter");
    await expect(title).toHaveCount(0);
    expect(authority.saved).toEqual(original);
    await page
      .getByRole("button", { name: lang === "en" ? "Save" : "Salvar", exact: true })
      .click();
    await expect.poll(() => authority.saved.years[2026].values[name]).toBeUndefined();
    expect(authority.saved.years[2026].values[other][0]).toBe(-55.44);
    expect(authority.saved._budgetDataset).toEqual(identity);
    expect((await measure()).documentWidth).toBeLessThanOrEqual(720);
    await testInfo.attach("layout-engine-evidence", {
      body: JSON.stringify(
        {
          browserName,
          version: browser.version(),
          zoomEquivalent: "200%: 1440x1000 / 2",
          initialLayout,
        },
        null,
        2
      ),
      contentType: "application/json",
    });
  });
}
