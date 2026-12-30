import { expect, test } from "@playwright/test";
import { URL } from "node:url";
import process from "node:process";

test.use({
  launchOptions: {
    firefoxUserPrefs: {
      "ui.primaryPointerCapabilities": 6,
      "ui.allPointerCapabilities": 6,
    },
  },
});

const CURRENT = "meridian:budget";
const PREVIEW = "meridian:budget-catalog-preview";
const namespaceId = `dir:v1:${"9".repeat(64)}`;
const copy = (value) => JSON.parse(JSON.stringify(value));

async function mountFixture(context, page, lang = "en", width = 1440, duplicates = false) {
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width, height: 1100 });
  await context.route("**/__canonical-layout-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Synthetic fixture</title>",
    })
  );
  await page.goto("/__canonical-layout-fixture");
  const preview = await page.evaluate(async (duplicates) => {
    const { makeBudgetCatalogCategory } = await import("/src/features/budget/catalog.js");
    const { migrateBudgetSchema, validateBudgetConfig } =
      await import("/src/features/budget/schema.js");
    const stamp = "2026-01-01T00:00:00.000Z";
    const category = (purpose, id) =>
      makeBudgetCatalogCategory(purpose, {
        id,
        itemId: `${id}-item`,
        timestamp: stamp,
      });
    const groups = () => [
      {
        id: "income",
        name: "Earnings",
        type: "income",
        categories: [category("income.salary", "salary")],
      },
      {
        id: "home",
        name: "Household layout",
        type: "expense",
        categories: [
          category("utilities.household", "utilities"),
          {
            id: "details",
            name: "Shared costs",
            items: [
              { id: "alpha", name: "Alpha service" },
              { id: "beta", name: "Beta service" },
            ],
          },
          category("food.groceries", "groceries"),
        ],
      },
      { id: "empty", name: "Empty destination", type: "expense", categories: [] },
      {
        id: "flexible",
        name: "Flexible layout",
        type: "discretionary",
        categories: [category("leisure.leisure", "leisure")],
      },
    ];
    const financial = {
      Salary: 1000,
      Utilities: -50,
      "Alpha service": -10,
      "Beta service": -20,
      Groceries: -80,
      Leisure: -30,
    };
    const value = migrateBudgetSchema({
      baseCurrency: "EUR",
      decimals: 2,
      fxRates: {},
      fxRatesByDate: {},
      availableTags: [],
      availableTagIds: {},
      tagHealthWarnings: [],
      imports: { appliedHashes: [] },
      importRules: [],
      yearTombstones: {},
      _budgetDataset: {
        schemaVersion: 1,
        kind: "catalog-preview",
        id: "99999999-9999-4999-8999-999999999999",
        sourceFingerprint: "a".repeat(64),
        createdAt: stamp,
      },
      years: {
        2022: {
          type: "static",
          groups: groups(),
          values: Object.fromEntries(
            Object.entries(financial).map(([key, amount]) => [key, [amount, ...Array(11).fill(0)]])
          ),
        },
        2026: {
          type: "dynamic",
          groups: groups(),
          months: {
            1: {
              transactions: [],
              manualEntries: financial,
              imports: [],
              transactionTombstones: {},
              importBatchTombstones: {},
            },
          },
        },
      },
    });
    if (duplicates) {
      for (const id of ["trip-one", "trip-two"]) {
        const row = category("leisure.travel", id);
        row.order = value.years[2026].groups[1].categories.length;
        row.items[0].order = 0;
        row.items[0].name = `Travel posting ${id}`;
        value.years[2026].groups[1].categories.push(row);
      }
    }
    const issues = validateBudgetConfig(value);
    if (issues.length) throw new Error(JSON.stringify(issues));
    return value;
  }, duplicates);
  const current = copy(preview);
  delete current._budgetDataset;
  const state = { preview, current, writes: [], currentWrites: [], errors: [] };
  const descriptor = {
    status: "ready",
    key: PREVIEW,
    datasetId: preview._budgetDataset.id,
  };
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/config/user-configs" && request.method() === "GET")
      return route.fulfill({
        json: {
          namespaceId,
          retiredKeys: [CURRENT],
          configs: { [PREVIEW]: state.preview },
          budgetPreview: descriptor,
          errors: {},
        },
      });
    if (path === "/api/config/budget-preview" && request.method() === "POST") {
      const sent = request.postDataJSON();
      expect(sent.namespaceId).toBe(namespaceId);
      expect(sent.datasetId).toBe(descriptor.datasetId);
      state.preview = copy(sent.config);
      state.writes.push(copy(sent.config));
      return route.fulfill({
        json: {
          namespaceId,
          retiredKeys: [CURRENT],
          configs: { [PREVIEW]: state.preview },
          saved: [PREVIEW],
          errors: {},
          budgetPreview: descriptor,
        },
      });
    }
    if (path === "/api/config/user-configs" && request.method() === "POST") {
      const sent = request.postDataJSON();
      if (Object.hasOwn(sent.configs, CURRENT)) state.currentWrites.push(sent.configs[CURRENT]);
      return route.fulfill({
        json: { namespaceId, configs: sent.configs, saved: Object.keys(sent.configs), errors: {} },
      });
    }
    if (!["GET", "HEAD"].includes(request.method()))
      return route.fulfill({ status: 403, json: { detail: "Unexpected synthetic mutation" } });
    return route.continue();
  });
  page.on("pageerror", (error) => state.errors.push(error.message));
  await page.addInitScript((language) => {
    for (const [key, value] of Object.entries({
      "meridian:lang": language,
      "meridian:activeTab": "budget",
      "meridian:budget:layout:view": "yearly",
      "meridian:budget:layout:selectedYear": 2026,
      "meridian:budget:layout:selectedMonth": 1,
    }))
      globalThis.localStorage.setItem(key, JSON.stringify(value));
  }, lang);
  await page.goto("/");
  await openPreview(page, lang);
  const collapsed = page.getByRole("button", {
    name: `${labels(lang).expand} Shared costs`,
    exact: true,
  });
  if (await collapsed.count()) await collapsed.click();
  return state;
}

const labels = (lang) =>
  lang === "en"
    ? {
        structure: "Structure",
        save: "Save",
        reset: "Reset",
        utilities: "Utilities",
        leisure: "Leisure",
        collapse: "Collapse",
        expand: "Expand",
        search: "Search library",
        show: "Show in table",
      }
    : {
        structure: "Estrutura",
        save: "Salvar",
        reset: "Redefinir",
        utilities: "Contas da casa",
        leisure: "Lazer",
        collapse: "Recolher",
        expand: "Expandir",
        search: "Buscar na biblioteca",
        show: "Exibir na tabela",
      };

async function openPreview(page, lang) {
  const structure = page.getByRole("combobox", { name: labels(lang).structure, exact: true });
  await expect(page.getByRole("button", { name: "Household layout", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(structure).toHaveCount(0);
}

async function keyboardDrag(page, sourceName, destinationName, cancel = false) {
  const source = page.getByRole("button", { name: sourceName, exact: true });
  const destination = page.getByRole("button", { name: destinationName, exact: true });
  const from = await source.locator("xpath=ancestor::tr").getAttribute("data-rfd-draggable-id");
  const to = await destination.locator("xpath=ancestor::tr").getAttribute("data-rfd-draggable-id");
  const ids = await page
    .locator("[data-rfd-draggable-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-rfd-draggable-id")));
  const distance = ids.indexOf(to) - ids.indexOf(from);
  expect(ids).toContain(from);
  expect(ids).toContain(to);
  const announcement = page.locator('[id^="rfd-announcement-"]');
  await source.focus();
  await source.press("Space");
  await expect(announcement).toContainText("You have lifted");
  for (let step = 0; step < Math.abs(distance); step += 1) {
    await page.keyboard.press(distance > 0 ? "ArrowDown" : "ArrowUp");
    await expect(announcement).toContainText(
      "to position " + (ids.indexOf(from) + Math.sign(distance) * (step + 1) + 1)
    );
  }
  await page.keyboard.press(cancel ? "Escape" : "Space");
  await expect(announcement).toContainText(cancel ? "cancelled" : "You have dropped");
}

async function save(page, state, lang = "en") {
  const before = state.writes.length;
  await page.getByRole("button", { name: labels(lang).save, exact: true }).click();
  await expect.poll(() => state.writes.length).toBe(before + 1);
  await expect(page.getByRole("button", { name: labels(lang).save, exact: true })).toHaveCount(0);
}

async function pointerDrag(page, sourceName, destinationName) {
  const source = page.getByRole("button", { name: sourceName, exact: true });
  const destination = page.getByRole("button", { name: destinationName, exact: true });
  const announcement = page.locator('[id^="rfd-announcement-"]');
  await source.scrollIntoViewIfNeeded();
  const from = await source.boundingBox();
  const to = await destination.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 8);
  await expect(announcement).toContainText("You have lifted");
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
  await expect(announcement).toContainText("You have moved");
  await page.mouse.up();
  await expect(announcement).toContainText("You have dropped");
}

const group = (state, id) => state.preview.years[2026].groups.find((entry) => entry.id === id);
const category = (state, id) =>
  state.preview.years[2026].groups
    .flatMap((entry) => entry.categories)
    .find((entry) => entry.id === id);
function assertUnchanged(state, original) {
  expect(state.current).toEqual(original.current);
  expect(state.currentWrites).toEqual([]);
  expect(state.preview.years[2022]).toEqual(original.preview.years[2022]);
  expect(state.preview.years[2026].months).toEqual(original.preview.years[2026].months);
  expect(state.errors).toEqual([]);
}

test("year-local keyboard moves handle empty/collapsed destinations, details, cancel, reset and cold reload", async ({
  context,
  page,
}) => {
  test.setTimeout(90_000);
  const state = await mountFixture(context, page);
  const original = copy(state);
  await keyboardDrag(page, "Move item Utilities", "Move group Empty destination", true);
  await expect(
    page.getByRole("button", { name: "Move item Utilities", exact: true })
  ).toBeFocused();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Collapse Empty destination", exact: true }).click();
  await keyboardDrag(page, "Move item Utilities", "Move group Empty destination");
  await expect(page.getByRole("button", { name: "Utilities", exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Move item Utilities", exact: true })
  ).toBeFocused();
  await save(page, state);
  expect(group(state, "empty").categories.map((entry) => entry.id)).toEqual(["utilities"]);
  await keyboardDrag(page, "Move category Shared costs", "Move item Leisure");
  await save(page, state);
  expect(group(state, "flexible").categories.map((entry) => entry.id)).toEqual([
    "details",
    "leisure",
  ]);
  await keyboardDrag(page, "Move item Beta service", "Move item Leisure");
  await expect(page.getByRole("button", { name: "Beta service", exact: true })).toBeVisible();
  await save(page, state);
  expect(category(state, "leisure").items.map((entry) => entry.id)).toEqual([
    "beta",
    "leisure-item",
  ]);
  await keyboardDrag(page, "Move item Beta service", "Move item Leisure");
  await save(page, state);
  expect(category(state, "leisure").items.map((entry) => entry.id)).toEqual([
    "leisure-item",
    "beta",
  ]);
  await keyboardDrag(page, "Move item Beta service", "Move item Leisure");
  await save(page, state);
  expect(group(state, "empty").categories.map((entry) => entry.id)).toEqual(["utilities"]);
  expect(group(state, "flexible").categories.map((entry) => entry.id)).toEqual([
    "details",
    "leisure",
  ]);
  expect(category(state, "leisure").items.map((entry) => entry.id)).toEqual([
    "beta",
    "leisure-item",
  ]);
  assertUnchanged(state, original);
  const saved = copy(state.preview);
  await keyboardDrag(page, "Move group Household layout", "Move group Flexible layout");
  await expect(page.getByRole("button", { name: /^Move group / }).last()).toHaveAccessibleName(
    "Move group Household layout"
  );
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  expect(state.preview).toEqual(saved);
  await page.evaluate(() => globalThis.localStorage.clear());
  await page.reload();
  await openPreview(page, "en");
  await page.getByRole("button", { name: "Expand Leisure", exact: true }).click();
  await expect(page.getByRole("button", { name: "Beta service", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Collapse Empty destination", exact: true }).click();
  await page.getByRole("textbox", { name: "Search library", exact: true }).fill("Utilities");
  await page.getByText("Show in table", { exact: true }).click();
  await page.getByRole("button", { name: "Empty destination / Utilities", exact: true }).click();
  await expect(page.getByRole("button", { name: "Utilities", exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Move item Utilities", exact: true })
  ).toBeFocused();
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  await page.getByRole("button", { name: "Yearly", exact: true }).click();
  await expect(page.getByRole("button", { name: "Yearly", exact: true })).toBeFocused();
  expect(state.preview).toEqual(saved);
  assertUnchanged(state, original);
});

test("real pointer and keyboard drag sensors preserve category descendants and isolate the selected year", async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const state = await mountFixture(context, page);
  const original = copy(state);
  const alpha = page.getByRole("button", { name: "Move item Alpha service", exact: true });
  const announcement = page.locator('[id^="rfd-announcement-"]');
  await alpha.focus();
  await alpha.press("Space");
  await expect(announcement).toContainText("You have lifted");
  await page.keyboard.press("ArrowDown");
  await expect(announcement).toContainText("You have moved");
  await expect(
    page
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: "Move item Beta service", exact: true }) })
  ).toHaveCSS("box-shadow", /0px -2px/);
  await page.keyboard.press("Escape");
  await expect(announcement).toContainText("cancelled");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await alpha.focus();
  await alpha.press("Space");
  await expect(announcement).toContainText("You have lifted");
  await page.keyboard.press("ArrowDown");
  await expect(announcement).toContainText("You have moved");
  await page.keyboard.press("Space");
  await expect(announcement).toContainText("You have dropped");
  await save(page, state);
  expect(category(state, "details").items.map((entry) => entry.id)).toEqual(["beta", "alpha"]);
  await pointerDrag(page, "Move item Utilities", "Move group Empty destination");
  await save(page, state);
  expect(group(state, "empty").categories.map((entry) => entry.id)).toEqual(["utilities"]);
  expect(category(state, "utilities").items.map((entry) => entry.id)).toEqual(["utilities-item"]);
  await pointerDrag(page, "Move category Shared costs", "Move item Leisure");
  await save(page, state);
  expect(group(state, "flexible").categories.map((entry) => entry.id)).toEqual([
    "details",
    "leisure",
  ]);
  expect(category(state, "details").items.map((entry) => entry.id)).toEqual(["beta", "alpha"]);
  await pointerDrag(page, "Move group Earnings", "Move group Flexible layout");
  await save(page, state);
  expect(state.preview.years[2026].groups.map((entry) => entry.id)).toEqual([
    "home",
    "empty",
    "flexible",
    "income",
  ]);
  assertUnchanged(state, original);
});

test("repeated default names retain distinct identities when dragged", async ({
  context,
  page,
}) => {
  const state = await mountFixture(context, page, "en", 1440, true);
  const original = copy(state);
  const second = page.getByRole("button", { name: "Move item Travel", exact: true }).nth(1);
  await second.focus();
  await second.press("Space");
  const announcement = page.locator('[id^="rfd-announcement-"]');
  await expect(announcement).toContainText("You have lifted");
  await page.keyboard.press("ArrowUp");
  await expect(announcement).toContainText("You have moved");
  await page.keyboard.press("Space");
  await expect(announcement).toContainText("You have dropped");
  await save(page, state);
  expect(group(state, "home").categories.map((entry) => entry.id)).toEqual([
    "utilities",
    "details",
    "groceries",
    "trip-two",
    "trip-one",
  ]);
  assertUnchanged(state, original);
});

test("Portuguese narrow layout keeps keyboard drag and cancellation usable without whole-page overflow", async ({
  context,
  page,
}) => {
  const state = await mountFixture(context, page, "pt-BR", 390);
  const original = copy(state);
  await keyboardDrag(page, "Mover categoria Shared costs", "Mover grupo Empty destination", true);
  await expect(
    page.getByRole("button", { name: "Mover categoria Shared costs", exact: true })
  ).toBeFocused();
  await keyboardDrag(page, "Mover categoria Shared costs", "Mover grupo Empty destination");
  await expect(page.getByRole("button", { name: "Redefinir", exact: true })).toBeVisible();
  await save(page, state, "pt-BR");
  expect(group(state, "empty").categories.map((entry) => entry.id)).toEqual(["details"]);
  expect(category(state, "details").items.map((entry) => entry.id)).toEqual(["alpha", "beta"]);
  expect(
    await page.evaluate(
      () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth
    )
  ).toBe(true);
  assertUnchanged(state, original);
});

for (const [lang, width] of [
  ["en", 1440],
  ["pt-BR", 390],
  ["en", 320],
]) {
  test(`${lang} ${width}px: category summaries, bulk expansion and safe deletion fit`, async ({
    context,
    page,
  }) => {
    const state = await mountFixture(context, page, lang, width);
    const original = globalThis.structuredClone(state);
    const row = page
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name: "Shared costs", exact: true }) });
    const cells = row.getByRole("cell");
    const expected = lang === "en" ? "(30.00)" : "(30,00)";
    for (const column of [12, 13, 14]) await expect(cells.nth(column)).toHaveText(expected);
    const collapse = lang === "en" ? "Collapse all" : "Recolher tudo";
    const expand = lang === "en" ? "Expand all" : "Expandir tudo";
    await page.getByRole("button", { name: collapse, exact: true }).click();
    await expect(page.getByRole("button", { name: "Alpha service", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: expand, exact: true }).click();
    await expect(page.getByRole("button", { name: "Alpha service", exact: true })).toBeVisible();
    const remove = page.getByRole("button", {
      name: `${lang === "en" ? "Delete" : "Excluir"} Shared costs`,
      exact: true,
    });
    await remove.click();
    const panel = page.locator("[data-confirm-delete]");
    const cancel = panel.getByRole("button", {
      name: lang === "en" ? "Cancel" : "Cancelar",
      exact: true,
    });
    await expect(cancel).toBeFocused();
    const bounds = await panel.evaluate((node) => {
      const panel = node.getBoundingClientRect();
      const buttons = [...node.querySelectorAll("button")].map((button) =>
        button.getBoundingClientRect()
      );
      const copy = node.querySelector("span").getBoundingClientRect();
      return {
        fits: panel.left >= 0 && panel.right <= globalThis.innerWidth,
        separated: buttons[0].right <= buttons[1].left || buttons[0].bottom <= buttons[1].top,
        belowCopy: buttons.every((button) => button.top >= copy.bottom),
        inside: buttons.every((button) => button.left >= panel.left && button.right <= panel.right),
      };
    });
    expect(bounds).toEqual({ fits: true, separated: true, belowCopy: true, inside: true });
    await page.screenshot({ path: test.info().outputPath(`confirmation-${lang}-${width}.png`) });
    await cancel.press("Escape");
    await expect(remove).toBeFocused();
    await expect(panel).toHaveCount(0);
    expect(state.preview).toEqual(original.preview);
    expect(state.writes).toEqual([]);
    assertUnchanged(state, original);
  });
}

test.describe("desktop pointer", () => {
  test("pointer collapse does not leave a drag grip stuck after the pointer leaves", async ({
    context,
    page,
  }) => {
    const state = await mountFixture(context, page);
    const original = globalThis.structuredClone(state);
    const grip = page.getByRole("button", { name: "Move category Shared costs", exact: true });
    await page.getByRole("button", { name: "Collapse Shared costs", exact: true }).click();
    await page.mouse.move(1, 1);
    await expect(grip).toHaveCSS("opacity", "0");
    await page.keyboard.press("Tab");
    await grip.focus();
    await expect(grip).toHaveCSS("opacity", "1");
    expect(state.preview).toEqual(original.preview);
    expect(state.writes).toEqual([]);
    assertUnchanged(state, original);
  });

  test("desktop row actions reveal on hover and focus without repeated Move text", async ({
    context,
    page,
  }) => {
    await mountFixture(context, page);
    expect(
      await page.evaluate(() => globalThis.matchMedia("(hover: hover) and (pointer: fine)").matches)
    ).toBe(true);
    const grip = page.getByRole("button", { name: "Move category Shared costs", exact: true });
    const move = page.getByRole("button", { name: "Move Shared costs", exact: true });
    await page.mouse.move(0, 0);
    await expect(grip).toHaveCSS("opacity", "0");
    await expect(move).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Row destination", exact: true })).toHaveCount(
      0
    );
    await grip.hover();
    await expect(grip).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await page.keyboard.press("Tab");
    await grip.focus();
    await expect(grip).toHaveCSS("opacity", "1");
  });
});

test("touch row actions remain available without hover", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: process.env.E2E_BASE_URL,
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    await mountFixture(context, page, "en", 390);
    await expect(
      page.getByRole("button", { name: "Move category Shared costs", exact: true })
    ).toHaveCSS("opacity", "1");
    await expect(page.getByRole("button", { name: "Move Shared costs", exact: true })).toHaveCount(
      0
    );
  } finally {
    await context.close();
  }
});
