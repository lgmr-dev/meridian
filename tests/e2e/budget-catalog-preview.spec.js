import { expect, test } from "@playwright/test";
import { Buffer } from "node:buffer";
import { budgetLibraryMessages } from "../../src/features/budget/libraryMessages.js";
import {
  BUDGET_KEY as BUDGET,
  routeBudgetAuthority,
  saveBudgetFixture,
} from "./budgetAuthority.js";

const CURRENT = "meridian:budget";

const SIDEBAR_PREFERENCE_FIXTURE = {
  schemaVersion: 1,
  baseCurrency: "USD",
  decimals: 2,
  years: {
    2026: {
      type: "static",
      groups: [
        {
          name: "Income",
          type: "income",
          categories: [
            {
              name: "Salary",
              catalogId: "income.salary",
              catalogLabelMode: "default",
              items: [{ name: "Payroll A" }, { name: "Payroll B" }],
            },
          ],
        },
      ],
      values: {
        "Payroll A": [1000, ...Array(11).fill(0)],
        "Payroll B": [500, ...Array(11).fill(0)],
      },
    },
  },
};

async function openBudgetSidebar(page, lang, width) {
  await waitForBudgetReady(page, lang);
  if (width === 390)
    await page
      .getByRole("button", {
        name: lang === "en" ? "Open settings sidebar" : "Abrir barra lateral de configurações",
      })
      .click();
  return page.getByRole("complementary", {
    name: lang === "en" ? "Settings sidebar" : "Barra lateral de configurações",
  });
}

test("Budget sidebar keeps preferences isolated between data directories", async ({
  context,
  page,
}) => {
  const initial = {
    schemaVersion: 1,
    baseCurrency: "USD",
    years: {
      2026: {
        type: "static",
        groups: [{ name: "Income", type: "income", categories: [] }],
        values: {},
      },
    },
  };
  const firstNamespace = `dir:v1:${"d".repeat(64)}`;
  const secondNamespace = `dir:v1:${"e".repeat(64)}`;
  const first = await routeBudgetAuthority(context, initial, firstNamespace);
  await context.addInitScript(() => {
    globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
  });
  await page.goto("/");
  await waitForBudgetReady(page);
  const income = page
    .getByRole("complementary")
    .getByRole("button", { name: "Income", exact: true });
  await income.click();
  await expect(income).toHaveAttribute("aria-expanded", "false");
  await routeBudgetAuthority(context, first.saved, secondNamespace);
  await page.reload();
  await waitForBudgetReady(page);
  await expect(income).toHaveAttribute("aria-expanded", "true");
  await routeBudgetAuthority(context, first.saved, firstNamespace);
  await page.reload();
  await waitForBudgetReady(page);
  await expect(income).toHaveAttribute("aria-expanded", "false");
});

for (const width of [390, 1440]) {
  const lang = "en";
  test(`Budget sidebar restores all browsing preferences after hard reload (${lang}, ${width}px)`, async ({
    context,
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 1000 });
    const labels = budgetLibraryMessages(lang);
    const namespaceId = `dir:v1:${"e".repeat(64)}`;
    const authority = await routeBudgetAuthority(context, SIDEBAR_PREFERENCE_FIXTURE, namespaceId);
    const original = globalThis.structuredClone(authority.saved);
    await context.addInitScript((language) => {
      globalThis.localStorage.setItem("meridian:lang", JSON.stringify(language));
      globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    }, lang);
    const posts = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/api/config/"))
        posts.push(request.url());
    });
    const reload = async () => {
      await page.reload();
      await openBudgetSidebar(page, lang, width);
    };
    await page.goto("/");
    const sidebar = await openBudgetSidebar(page, lang, width);
    const folder = (name) => sidebar.getByRole("button", { name, exact: true });
    const search = sidebar.getByRole("textbox", { name: labels.search });
    await folder(labels.incomeTopics).click();
    await folder(labels.expenseTopics).click();
    await reload();
    await expect(folder(labels.incomeTopics)).toHaveAttribute("aria-expanded", "false");
    await expect(folder(labels.expenseTopics)).toHaveAttribute("aria-expanded", "false");
    await folder(labels.incomeTopics).click();
    await folder(labels.expenseTopics).click();
    const home = folder("Home");
    await home.click();
    const detail = folder(labels.categoryDetails.replace("{name}", "Salary"));
    await detail.click();
    const location = sidebar.locator("details").first();
    if (width === 390) await location.locator("summary").click();
    else await location.locator("summary").press("Enter");
    await reload();
    await expect(home).toHaveAttribute("aria-expanded", "true");
    await expect(detail).toHaveAttribute("aria-expanded", "true");
    await expect(location).toHaveAttribute("open", "");
    await location.locator("summary").press(" ");
    await expect(location).not.toHaveAttribute("open", "");
    await search.fill("Payroll");
    await folder(labels.manageLibrary).click();
    await reload();
    await expect(search).toHaveValue("Payroll");
    await expect(folder(labels.backToYear.replace("{year}", "2026"))).toBeVisible();
    await sidebar
      .getByRole("button", {
        name: /^Delete .+ from library$/,
      })
      .first()
      .click();
    await expect(folder(labels.continue)).toBeVisible();
    await reload();
    await expect(folder(labels.continue)).toHaveCount(0);
    await expect(search).toHaveValue("Payroll");
    await folder(labels.backToYear.replace("{year}", "2026")).click();
    await search.fill("");
    await expect(home).toHaveAttribute("aria-expanded", "true");
    await expect(location).not.toHaveAttribute("open", "");
    if (width === 1440) {
      const resize = page.getByRole("separator", {
        name: "Resize sidebar",
      });
      await resize.press("End");
      await page
        .getByRole("button", {
          name: "Collapse sidebar",
        })
        .click();
      await reload();
      await page
        .getByRole("button", {
          name: "Expand sidebar",
        })
        .click();
      await expect(resize).toHaveAttribute("aria-valuenow", "500");
    }
    await page.screenshot({ path: testInfo.outputPath("sidebar-preferences-restored.png") });
    expect(posts).toEqual([]);
    expect(authority.saved).toEqual(original);
  });

  test(`Budget sidebar retains explicitly saved settings after reload (${lang}, ${width}px)`, async ({
    context,
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    const authority = await routeBudgetAuthority(
      context,
      SIDEBAR_PREFERENCE_FIXTURE,
      `dir:v1:${"e".repeat(64)}`
    );
    const original = globalThis.structuredClone(authority.saved);
    await context.addInitScript((language) => {
      globalThis.localStorage.setItem("meridian:lang", JSON.stringify(language));
      globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    }, lang);
    await page.goto("/");
    const sidebar = await openBudgetSidebar(page, lang, width);
    const decimal = sidebar.getByRole("button", { name: "1", exact: true });
    await decimal.click();
    const tag = sidebar.getByRole("textbox", {
      name: "Add tag",
    });
    await tag.fill("Saved preference proof");
    await tag.press("Enter");
    expect(authority.saved).toEqual(original);
    if (width === 390)
      await page
        .getByRole("button", {
          name: "Close settings sidebar",
        })
        .click();
    const save = page.getByRole("button", {
      name: "Save",
      exact: true,
    });
    await save.click();
    await expect.poll(() => authority.saved.decimals).toBe(1);
    await expect(save).toBeHidden();
    await page.reload();
    await openBudgetSidebar(page, lang, width);
    await expect(decimal).toHaveAttribute("aria-pressed", "true");
    await expect(
      sidebar.getByRole("button", {
        name: "Remove tag Saved preference proof",
        exact: true,
      })
    ).toBeVisible();
    expect(authority.saved.availableTags).toEqual(["Saved preference proof"]);
    await expect(
      sidebar.getByRole("combobox", {
        name: "Budget base currency",
      })
    ).toHaveValue("USD");
    expect(authority.saved.years).toEqual(original.years);
    expect(authority.saved._budgetDataset).toEqual(original._budgetDataset);
  });
}

async function waitForBudgetReady(page, lang = "en") {
  const navigation = page.getByRole("button", {
    name: lang === "en" ? "BUDGET" : "ORÇAMENTO",
    exact: true,
  });
  await expect(navigation).toBeVisible({ timeout: 30_000 });
  if ((await navigation.getAttribute("aria-current")) !== "page") await navigation.click();
  await expect(
    page.getByRole("table", {
      name: lang === "en" ? /^Budget for \d{4}, amounts in / : /^Orçamento de \d{4}, valores em /,
    })
  ).toBeVisible({ timeout: 30_000 });
}

for (const lang of ["en", "pt-BR"]) {
  test(`mapped labels are consistent and single destinations do not repeat (${lang})`, async ({
    context,
    page,
  }) => {
    test.setTimeout(60_000);
    const localizedNames = (en, pt) => ({ en, "pt-BR": pt });
    const category = {
      name: "Original market category",
      catalogId: "food.groceries",
      catalogLabelMode: "default",
      items: [
        { name: "Original market alias", catalogId: "food.groceries", catalogLabelMode: "default" },
      ],
    };
    const cfg = {
      schemaVersion: 1,
      baseCurrency: "EUR",
      decimals: 2,
      availableTags: [],
      fxRates: {},
      fxRatesByDate: {},
      years: {
        2021: {
          type: "dynamic",
          groups: [
            {
              name: "Original household group",
              type: "expense",
              planningGroup: "fixed_essentials",
              catalogLabelMode: "default",
              categories: [
                category,
                {
                  name: "Original housing group",
                  localizedNames: localizedNames("Housing", "Moradia"),
                  items: [
                    {
                      name: "Original rent alias",
                      localizedNames: localizedNames("Rent", "Aluguel"),
                    },
                    {
                      name: "Original waste alias",
                      localizedNames: localizedNames("Waste collection", "Coleta de lixo"),
                    },
                  ],
                },
              ],
            },
          ],
          months: {
            1: {
              transactions: [],
              manualEntries: {
                "Original market alias": -20,
                "Original rent alias": -300,
                "Original waste alias": -5,
              },
            },
          },
        },
      },
    };
    const original = JSON.stringify(cfg);
    const writes = [];
    await context.route("**/api/**", async (route) => {
      if (!["GET", "HEAD"].includes(route.request().method())) {
        const body = route.request().postDataJSON();
        if (body?.config || body?.configs?.[CURRENT] || body?.configs?.[BUDGET]) writes.push(body);
        return route.fulfill({ status: 403, json: { detail: "Read-only fixture" } });
      }
      return route.continue();
    });
    await routeBudgetAuthority(context, cfg, `dir:v1:${"4".repeat(64)}`, (config) =>
      writes.push(config)
    );
    await page.setViewportSize({ width: lang === "en" ? 1440 : 390, height: 1000 });
    await page.addInitScript((language) => {
      for (const [key, value] of Object.entries({
        "meridian:lang": language,
        "meridian:activeTab": "budget",
        "meridian:budget:layout:view": "yearly",
        "meridian:budget:layout:selectedYear": 2021,
        "meridian:budget:layout:selectedMonth": 1,
      }))
        globalThis.localStorage.setItem(key, JSON.stringify(value));
    }, lang);
    await page.goto("/");
    await waitForBudgetReady(page, lang);
    const grocery = lang === "en" ? "Groceries" : "Supermercado";
    const housing = lang === "en" ? "Housing" : "Moradia";
    const rent = lang === "en" ? "Rent" : "Aluguel";
    await expect(page.getByRole("button", { name: grocery, exact: true })).toBeVisible({
      timeout: 30000,
    });
    await expect(page.getByRole("rowheader").filter({ hasText: grocery })).toHaveCount(1);
    await expect(page.getByRole("button", { name: housing, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: rent, exact: true })).toBeVisible();
    await expect(page.getByText(/Original .* alias/)).toHaveCount(0);
    const fixed = lang === "en" ? "Fixed essentials" : "Essenciais fixas";
    const dirty = lang === "en" ? "Unsaved changes" : "Alterações não salvas";
    const renamePrefix = lang === "en" ? "Rename" : "Renomear";
    for (const label of [fixed, housing, rent, grocery]) {
      for (const action of ["blur", "Enter", "Escape"]) {
        await page.getByRole("button", { name: label, exact: true }).click();
        const editor = page.getByRole("textbox", { name: `${renamePrefix} ${label}`, exact: true });
        await expect(editor).toHaveValue(label);
        if (action === "Escape") await editor.fill("Canceled name");
        if (action === "blur") await editor.press("Tab");
        else await editor.press(action);
        await expect(page.getByRole("button", { name: label, exact: true })).toBeVisible();
        await expect(page.getByText(dirty, { exact: true })).toHaveCount(0);
      }
    }
    await page
      .getByRole("button", { name: lang === "en" ? "Monthly" : "Mensal", exact: true })
      .click();
    await expect(page.getByRole("rowheader").filter({ hasText: grocery })).toHaveCount(1);
    await expect(page.getByText(/Original .* alias/)).toHaveCount(0);
    await page
      .getByRole("button", { name: lang === "en" ? "Overview" : "Visão geral", exact: true })
      .click();
    await expect(
      page.locator(".budget-overview-single-category").filter({ hasText: grocery })
    ).toHaveCount(1);
    await expect(
      page.locator(".budget-overview-tree").getByText(grocery, { exact: true })
    ).toHaveCount(1);
    await expect(
      page.locator(".budget-overview-tree").getByText(housing, { exact: true })
    ).toBeVisible();
    await page.reload();
    await waitForBudgetReady(page, lang);
    await expect(page.getByRole("button", { name: grocery, exact: true })).toBeVisible({
      timeout: 30000,
    });
    await page
      .getByRole("button", { name: lang === "en" ? "Overview" : "Visão geral", exact: true })
      .click();
    await expect(
      page.locator(".budget-overview-tree").getByText(grocery, { exact: true })
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth
      )
    ).toBe(true);
    expect(writes).toEqual([]);
    expect(JSON.stringify(cfg)).toBe(original);
  });
}

test.use({ video: { mode: "on", size: { width: 1440, height: 1000 } } });

async function readSaved(page) {
  const response = await page.request.get("/api/config/user-configs");
  expect(response.ok()).toBe(true);
  return response.json();
}

async function seedSyntheticBudget(page) {
  const saved = await readSaved(page);
  expect(saved.retiredKeys).toContain(CURRENT);
  expect(saved.configs).not.toHaveProperty(CURRENT);
  expect(saved.budgetPreview.status).toBe("ready");
  const initial = saved.configs[BUDGET];
  expect(initial._budgetDataset.id).toBe(saved.budgetPreview.datasetId);
  await page.goto("/");
  const config = await page.evaluate(async (current) => {
    const { migrateBudgetSchema, validateBudgetConfig } =
      await import("/src/features/budget/schema.js");
    const { applyBudgetMountMigration } = await import("/src/features/budget/useBudgetConfig.js");
    const stamp = new Date().toISOString();
    const groups = (year) => [
      {
        id: `catalog-income-${year}`,
        name: "Synthetic income",
        type: "income",
        updatedAt: stamp,
        categories: [
          {
            id: `catalog-salary-${year}`,
            name: "Salary sources",
            updatedAt: stamp,
            items: [
              { id: `catalog-salary-item-${year}`, name: "Synthetic salary", updatedAt: stamp },
            ],
          },
        ],
      },
      {
        id: `catalog-expense-${year}`,
        name: "Synthetic expenses",
        type: "expense",
        updatedAt: stamp,
        categories: [
          {
            id: `catalog-food-${year}`,
            name: "Food sources",
            updatedAt: stamp,
            items: [
              { id: `catalog-food-item-${year}`, name: "Synthetic groceries", updatedAt: stamp },
            ],
          },
        ],
      },
    ];
    const fixtures = migrateBudgetSchema({
      years: {
        2018: {
          type: "dynamic",
          groups: groups(2018),
          incarnationId: `catalog-dynamic-${stamp}`,
          incarnationCreatedAt: stamp,
          months: {
            1: {
              transactions: [],
              manualEntries: { "Synthetic salary": 1000, "Synthetic groceries": -100 },
            },
          },
        },
        2019: {
          type: "static",
          groups: groups(2019),
          incarnationId: `catalog-static-${stamp}`,
          incarnationCreatedAt: stamp,
          values: {
            "Synthetic salary": Array.from({ length: 12 }, (_, month) => (month === 0 ? 1000 : 0)),
            "Synthetic groceries": Array.from({ length: 12 }, (_, month) =>
              month === 0 ? -100 : 0
            ),
          },
        },
      },
    });
    const next = applyBudgetMountMigration({
      ...current,
      years: { ...current.years, ...fixtures.years },
    });
    delete next._meta;
    next._mergeMeta ||= { topLevel: {}, years: {} };
    for (const year of [2018, 2019]) next._mergeMeta.years[year] = { __year: stamp };
    const issues = validateBudgetConfig(next);
    if (issues.length) throw new Error(JSON.stringify(issues));
    return next;
  }, initial);
  const committed = await saveBudgetFixture(
    page,
    saved.namespaceId,
    config,
    "synthetic-catalog-budget"
  );
  expect(committed.configs[BUDGET]._budgetDataset).toEqual(initial._budgetDataset);
  for (const [year, value] of Object.entries(initial.years)) {
    if (!["2018", "2019"].includes(year))
      expect(committed.configs[BUDGET].years[year]).toEqual(value);
  }
  await page.addInitScript(() => {
    globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", JSON.stringify(2018));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedMonth", JSON.stringify(1));
  });
  await page.goto("/");
  await waitForBudgetReady(page);
  return (await readSaved(page)).configs[BUDGET];
}

async function rename(page, before, after, layoutDefinitionId) {
  await page.getByRole("button", { name: before, exact: true }).click();
  const editor = page.getByRole("textbox", { name: `Rename ${before}`, exact: true });
  await editor.fill(after);
  await editor.press("Enter");
  await expect(page.getByRole("button", { name: after, exact: true })).toBeVisible();
  await searchLibrary(page, after);
  await expect(page.getByRole("checkbox", { name: after, exact: true })).toBeChecked();
  await searchLibrary(page, before);
  if (layoutDefinitionId) {
    await expect(page.getByRole("checkbox", { name: before, exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "+ Group", exact: true }).click();
    const picker = page.getByRole("region", { name: "Add group", exact: true });
    await expect(
      picker.getByRole("option", { name: `${before} (Default)`, exact: true })
    ).toHaveAttribute("value", layoutDefinitionId);
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  } else {
    await expect(page.getByRole("checkbox", { name: before, exact: true })).toHaveCount(0);
    await assertUnusedCustomInManager(page, before);
  }
  await searchLibrary(page, "");
}

async function searchLibrary(page, query) {
  await page.getByRole("textbox", { name: "Search library", exact: true }).fill(query);
}

async function assertUnusedCustomInManager(page, name) {
  await page.getByRole("button", { name: "Manage custom library", exact: true }).click();
  await searchLibrary(page, name);
  await expect(
    page.getByRole("button", { name: `Delete ${name} from library`, exact: true })
  ).toBeVisible();
  await expect(page.getByRole("checkbox", { name, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Back to 2018", exact: true }).click();
}

function libraryChoice(page, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return page.getByRole("checkbox", {
    name: new RegExp(`^${escaped}(?: \\(Default(?: · [^)]*)?\\))?$`),
  });
}

async function unchangedBudgetEdits(page, lang) {
  const labels =
    lang === "en"
      ? ["Variable essentials", "Food sources", "Synthetic groceries", "Groceries"]
      : ["Essenciais variáveis", "Food sources", "Synthetic groceries", "Supermercado"];
  for (const label of labels) {
    for (const action of ["Tab", "Enter", "Escape"]) {
      await page.getByRole("button", { name: label, exact: true }).click();
      const input = page.getByRole("textbox", {
        name: `${lang === "en" ? "Rename" : "Renomear"} ${label}`,
        exact: true,
      });
      await expect(input).toHaveValue(label);
      if (action === "Escape") await input.fill("Abandoned Budget name");
      await input.press(action);
      await expect(page.getByRole("button", { name: label, exact: true })).toBeVisible();
      await expect(
        page.getByText(lang === "en" ? "Unsaved changes" : "Alterações não salvas", { exact: true })
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: lang === "en" ? "Save" : "Salvar", exact: true })
      ).toHaveCount(0);
    }
  }
}

async function chooseDestination(form, name) {
  const destination = form.getByRole("combobox", { name: "Add to", exact: true });
  const option = destination.getByRole("option").filter({ hasText: name });
  await expect(option).toHaveCount(1);
  await destination.selectOption(await option.getAttribute("value"));
}

async function create(page, kind, name, type, parentName) {
  await page.getByRole("button", { name: `+ ${kind}`, exact: true }).click();
  const form = page.getByRole("region", { name: `Add ${kind.toLowerCase()}`, exact: true });
  await form.getByRole("button", { name: "Create custom", exact: true }).click();
  const input = form.getByRole("textbox", { name: "Custom name", exact: true });
  await input.fill(name);
  await input.press("Tab");
  await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  if (type) await form.getByRole("combobox", { name: "Financial type" }).selectOption(type);
  if (parentName) await chooseDestination(form, parentName);
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
}

async function addExisting(page, kind, definitionId, parentName) {
  await page.getByRole("button", { name: `+ ${kind}`, exact: true }).click();
  const form = page.getByRole("region", { name: `Add ${kind.toLowerCase()}`, exact: true });
  await form.getByRole("combobox", { name: "Category", exact: true }).selectOption(definitionId);
  if (parentName) await chooseDestination(form, parentName);
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form).toHaveCount(0);
}

async function deleteRow(page, name) {
  const row = page
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name, exact: true }) });
  await row.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
  const confirmation = page.getByRole("group", { name: `Delete ${name}`, exact: true });
  await expect(confirmation.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await confirmation.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
}

async function deleteDefinition(page, name) {
  await searchLibrary(page, name);
  await page.getByRole("button", { name: `Delete ${name} from library`, exact: true }).click();
  const prompt = page.getByRole("group", {
    name: `Delete ${name} from the library?`,
    exact: true,
  });
  await expect(prompt.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await expect(
    prompt.getByRole("button", { name: "Delete from library", exact: true })
  ).toHaveCount(0);
  await prompt.getByRole("button", { name: "Review affected rows", exact: true }).click();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  await prompt.getByRole("button", { name: "Delete from library", exact: true }).click();
  await expect(
    page.getByRole("button", { name: `Delete ${name} from library`, exact: true })
  ).toHaveCount(0);
  await searchLibrary(page, "");
}

async function deleteYearUses(page, name, year, custom = false) {
  await searchLibrary(page, name);
  const choice = libraryChoice(page, name);
  await choice.click();
  await expect(choice).toBeChecked();
  const prompt = page.getByRole("group", { name: `Remove ${name} from ${year}?`, exact: true });
  await prompt.getByRole("button", { name: "Delete", exact: true }).click();
  if (custom) await expect(choice).toHaveCount(0);
  else await expect(choice).not.toBeChecked();
  await searchLibrary(page, "");
}

async function saveBudget(page) {
  const response = page.waitForResponse(
    (res) => res.url().endsWith("/api/config/budget-preview") && res.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect((await response).ok()).toBe(true);
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
}

test("sole canonical Budget preserves identity and financial records through CRUD, imports, navigation and recovery", async ({
  page,
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const retiredWrites = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (
      request.url().endsWith("/api/config/user-configs") &&
      request.postDataJSON()?.configs?.[CURRENT]
    )
      retiredWrites.push(request.postDataJSON());
  });
  const created = await seedSyntheticBudget(page);
  const assertCanonicalAuthority = async () => {
    const saved = await readSaved(page);
    expect(saved.retiredKeys).toContain(CURRENT);
    expect(saved.configs).not.toHaveProperty(CURRENT);
    expect(saved.configs[BUDGET]._budgetDataset).toEqual(created._budgetDataset);
    for (const [year, value] of Object.entries(created.years)) {
      if (!["2018", "2019"].includes(year))
        expect(saved.configs[BUDGET].years[year]).toEqual(value);
    }
    expect(retiredWrites).toEqual([]);
  };
  await expect(page.getByRole("table", { name: "Budget for 2018, amounts in EUR" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Structure", exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Search library", exact: true })).toBeVisible();
  expect(created._budgetDataset.kind).toBe("catalog-preview");
  expect(created.years[2018].months[1].manualEntries).toEqual({
    "Synthetic salary": 1000,
    "Synthetic groceries": -100,
  });
  expect(created.years[2019].values["Synthetic groceries"][0]).toBe(-100);
  await assertCanonicalAuthority();
  await expect(page.getByRole("button", { name: /^Groups \(/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Items \(/ })).toHaveCount(0);
  await searchLibrary(page, "Electricity");
  await expect(page.getByRole("group", { name: "Home", exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Utilities", exact: true })).toHaveCount(1);
  await expect(
    page.getByRole("checkbox", { name: "Utilities", exact: true })
  ).toHaveAccessibleDescription("Default");
  await expect(page.getByRole("checkbox", { name: "Electricity", exact: true })).toHaveCount(0);
  await searchLibrary(page, "Electronics");
  await expect(libraryChoice(page, "Electronics")).not.toBeChecked();
  await expect(libraryChoice(page, "Electronics")).toHaveAccessibleDescription("Default");
  await expect(page.getByRole("button", { name: "Electronics", exact: true })).toHaveCount(0);
  await searchLibrary(page, "");

  for (const type of ["income", "expense", "discretionary"]) {
    const prefix = `Synthetic ${type} custom`;
    await create(page, "Group", `${prefix} group`, type);
    const classificationLabel = `Group type: ${prefix} group`;
    await page.getByRole("button", { name: classificationLabel, exact: true }).click();
    const classification = page.getByRole("combobox", {
      name: classificationLabel,
      exact: true,
    });
    await expect(classification).toBeFocused();
    await expect(classification).toHaveValue(type);
    await classification.press("Escape");
    await rename(page, `${prefix} group`, `${prefix} group renamed`);
    await create(page, "Category", `${prefix} category`, undefined, `${prefix} group renamed`);
    await rename(page, `${prefix} category`, `${prefix} category renamed`);
    await create(page, "Item", `${prefix} item`, undefined, `${prefix} category renamed`);
    await rename(page, `${prefix} item`, `${prefix} item renamed`);
    await deleteRow(page, `${prefix} item renamed`);
    await deleteRow(page, `${prefix} category renamed`);
    await deleteRow(page, `${prefix} group renamed`);
    await searchLibrary(page, `${prefix} group`);
    await expect(page.getByRole("checkbox", { name: `${prefix} group`, exact: true })).toHaveCount(
      0
    );
    await assertUnusedCustomInManager(page, `${prefix} group`);
    await searchLibrary(page, `${prefix} category`);
    await expect(
      page.getByRole("checkbox", { name: `${prefix} category`, exact: true })
    ).toHaveCount(0);
    await assertUnusedCustomInManager(page, `${prefix} category`);
    await searchLibrary(page, "");
  }

  await addExisting(page, "Group", "builtin:group:variable_essentials");
  await expect(
    page.getByRole("button", { name: "Variable essentials", exact: true })
  ).toBeVisible();
  await searchLibrary(page, "Groceries");
  await libraryChoice(page, "Groceries").click();
  const add = page.getByRole("region", { name: "Add category", exact: true });
  await chooseDestination(add, "Variable essentials");
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: "Groceries", exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("group", { name: "Everyday living", exact: true })
      .getByRole("button", { name: "Delete Groceries from library", exact: true })
  ).toHaveCount(0);
  await searchLibrary(page, "");

  for (let index = 0; index < 2; index += 1)
    await addExisting(page, "Category", "builtin:category:leisure.travel", "Variable essentials");
  await expect(page.getByRole("button", { name: "Travel", exact: true })).toHaveCount(2);
  await searchLibrary(page, "Travel");
  await expect(libraryChoice(page, "Travel")).toHaveCount(1);
  await expect(libraryChoice(page, "Travel")).toHaveAccessibleDescription("Default");
  await page.getByText("Show in table", { exact: true }).click();
  await expect(
    page.getByRole("button", { name: /^Variable essentials \/ Travel · Location [12]$/ })
  ).toHaveCount(2);
  await deleteYearUses(page, "Travel", 2018);
  await expect(page.getByRole("button", { name: "Travel", exact: true })).toHaveCount(0);
  for (let index = 0; index < 2; index += 1)
    await addExisting(page, "Category", "builtin:category:leisure.travel", "Variable essentials");
  await expect(page.getByRole("button", { name: "Travel", exact: true })).toHaveCount(2);

  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  const manual = page.getByRole("textbox", { name: "Manual amount for Groceries", exact: true });
  await manual.fill("-42.50");
  await manual.press("Tab");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload CSV", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "synthetic-catalog-n26.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
        "2018-01-06,Synthetic catalog market,Synthetic Budget debit,-23.45",
        "2018-01-06,Synthetic catalog employer,Synthetic Budget credit,100.50",
      ].join("\n")
    ),
  });
  const review = page.getByRole("dialog", {
    name: "Review imported transactions",
    exact: true,
  });
  const marketTag = review.getByRole("combobox", { name: "Tag for Synthetic catalog market" });
  const groceryAlias = await marketTag
    .getByRole("option", { name: "Groceries", exact: true })
    .getAttribute("value");
  expect(groceryAlias).toBeTruthy();
  await marketTag.selectOption({ label: "Groceries" });
  await review
    .getByRole("combobox", { name: "Tag for Synthetic catalog employer" })
    .selectOption("Synthetic salary");
  await review.getByRole("button", { name: "Apply 2 additions", exact: true }).click();
  const debitRow = page
    .getByRole("row")
    .filter({ has: page.locator('input[value="Synthetic catalog market"]') });
  await debitRow
    .getByRole("textbox", { name: "Note", exact: true })
    .fill("Synthetic receipt checked");
  await debitRow.getByRole("textbox", { name: "Note", exact: true }).press("Tab");
  await debitRow
    .getByRole("button", { name: "Edit transaction: Synthetic catalog market", exact: true })
    .click();
  const correction = page.locator(".budget-import-editor");
  await correction
    .getByRole("textbox", { name: "Budget amount (EUR)", exact: true })
    .fill("-21.25");
  await correction.getByRole("button", { name: "Apply to draft", exact: true }).click();
  await saveBudget(page);
  const savedAfterImport = (await readSaved(page)).configs[BUDGET];
  const stored = savedAfterImport.years[2018].months[1];
  const untouchedStaticYear = savedAfterImport.years[2019];
  expect(stored.manualEntries[groceryAlias]).toBe(-42.5);
  expect(stored.transactions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        payee: "Synthetic catalog market",
        amount: -21.25,
        tag: groceryAlias,
        note: "Synthetic receipt checked",
        importSource: expect.objectContaining({ amount: -23.45 }),
      }),
      expect.objectContaining({
        payee: "Synthetic catalog employer",
        amount: 100.5,
        tag: "Synthetic salary",
      }),
    ])
  );
  await assertCanonicalAuthority();

  await page.getByRole("button", { name: "Yearly", exact: true }).click();
  await unchangedBudgetEdits(page, "en");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await unchangedBudgetEdits(page, "pt-BR");
  await page.getByRole("button", { name: "PT", exact: true }).click();
  await page.getByRole("button", { name: "EN", exact: true }).click();
  const totalRow = page
    .getByRole("row")
    .filter({ has: page.getByText("Total Expenses", { exact: true }) });
  const originalTotal = await totalRow.textContent();
  await deleteYearUses(page, "Groceries", 2018);
  await deleteDefinition(page, "Synthetic expenses");
  await expect(page.getByRole("button", { name: "Groceries", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Synthetic expenses", exact: true })).toHaveCount(
    0
  );
  expect(await totalRow.textContent()).not.toBe(originalTotal);
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Manual amount for Groceries", exact: true })
  ).toHaveCount(0);
  await expect(page.locator('input[value="Synthetic catalog market"]')).toHaveCount(0);
  await expect(page.locator('input[value="Synthetic catalog employer"]')).toBeVisible();
  expect((await readSaved(page)).configs[BUDGET].years[2018].months[1]).toEqual(stored);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.locator('input[value="Synthetic catalog market"]')).toBeVisible();
  await expect(page.locator('input[value="Synthetic receipt checked"]')).toBeVisible();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(page.getByRole("heading", { name: "All years", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Variable essentials/ })).toBeVisible();
  const overview = page.locator(".budget-overview");
  await overview.getByRole("button", { name: "Chart All selected (2)", exact: true }).click();
  await overview.getByRole("checkbox", { name: "Income", exact: true }).uncheck();
  await expect(
    overview.getByRole("button", { name: "Chart Net spending", exact: true })
  ).toBeVisible();
  await overview.getByRole("checkbox", { name: "Select all", exact: true }).check();
  await page.keyboard.press("Escape");
  await overview.getByRole("combobox", { name: "Measure", exact: true }).selectOption("median");
  await expect(
    overview.getByText("Recorded monthly summaries · nonzero months only", { exact: true })
  ).toBeVisible();
  await overview.getByRole("combobox", { name: "Measure", exact: true }).selectOption("total");
  const columns = overview.locator(".budget-overview-column-picker");
  await columns.getByRole("button", { name: /^Columns \(/ }).click();
  await columns.getByRole("checkbox", { name: "Balance", exact: true }).uncheck();
  await expect(
    overview.getByRole("columnheader", { name: "Balance · Total", exact: true })
  ).toHaveCount(0);
  await columns.getByRole("button", { name: "Reset columns", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  expect((await readSaved(page)).configs[BUDGET].years[2018].months[1]).toEqual(stored);
  await assertCanonicalAuthority();

  await page.getByRole("button", { name: "Yearly", exact: true }).click();
  await rename(page, "Synthetic income", "Discard this Budget edit");
  await page.getByRole("button", { name: "NET WORTH", exact: true }).click();
  await expect(page.getByRole("button", { name: "BUDGET", exact: true })).not.toHaveAttribute(
    "aria-current",
    "page"
  );
  await waitForBudgetReady(page);
  await expect(
    page.getByRole("button", { name: "Discard this Budget edit", exact: true })
  ).toBeVisible();
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
  expect((await readSaved(page)).configs[BUDGET].years[2018]).toEqual(savedAfterImport.years[2018]);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByRole("button", { name: "Synthetic income", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Synthetic expenses", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Groceries", exact: true })).toBeVisible();
  expect(await totalRow.textContent()).toBe(originalTotal);
  await rename(
    page,
    "Variable essentials",
    "Household essentials",
    "builtin:group:variable_essentials"
  );
  expect(await totalRow.textContent()).toBe(originalTotal);
  await saveBudget(page);
  expect((await readSaved(page)).configs[BUDGET].years[2018].months[1]).toEqual(stored);
  await page.getByRole("button", { name: "NET WORTH", exact: true }).click();
  await waitForBudgetReady(page);
  await expect(
    page.getByRole("button", { name: "Household essentials", exact: true })
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await assertCanonicalAuthority();
  await deleteYearUses(page, "Synthetic expenses", 2018, true);
  await saveBudget(page);
  const yearLocalDeletion = (await readSaved(page)).configs[BUDGET];
  expect(yearLocalDeletion.years[2019]).toEqual(untouchedStaticYear);
  expect(yearLocalDeletion.years[2018].months[1].manualEntries).not.toHaveProperty(
    "Synthetic groceries"
  );
  expect(yearLocalDeletion.years[2018].months[1].transactions).toEqual(stored.transactions);
  expect(yearLocalDeletion.years[2019].values["Synthetic groceries"][0]).toBe(-100);
  await page.getByRole("button", { name: "Next year", exact: true }).click();
  await expect(page.getByRole("table", { name: "Budget for 2019, amounts in EUR" })).toBeVisible();
  await searchLibrary(page, "Synthetic expenses");
  await expect(
    page.getByRole("checkbox", { name: "Synthetic expenses", exact: true })
  ).toBeChecked();
  await searchLibrary(page, "Groceries");
  await expect(libraryChoice(page, "Groceries")).not.toBeChecked();
  await searchLibrary(page, "Synthetic expense custom item");
  const sharedItem = page.getByRole("checkbox", {
    name: "Synthetic expense custom item",
    exact: true,
  });
  await expect(sharedItem).toHaveCount(0);
  const sharedDefinitionId = (await readSaved(page)).configs[
    BUDGET
  ].catalogLibrary.definitions.find((entry) => entry.name === "Synthetic expense custom item").id;
  await addExisting(page, "Item", sharedDefinitionId, "Food sources");
  await expect(sharedItem).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Synthetic expense custom item", exact: true })
  ).toBeVisible();
  await searchLibrary(page, "");
  await addExisting(page, "Group", sharedDefinitionId);
  await expect(
    page.getByRole("button", { name: "Synthetic expense custom item", exact: true })
  ).toHaveCount(2);
  const reusedGroup = page.getByRole("row").filter({
    has: page.getByRole("button", {
      name: "Group type: Synthetic expense custom item",
      exact: true,
    }),
  });
  await reusedGroup
    .getByRole("button", { name: "Delete Synthetic expense custom item", exact: true })
    .click();
  await page
    .getByRole("group", { name: "Delete Synthetic expense custom item", exact: true })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Synthetic expense custom item", exact: true })
  ).toHaveCount(1);
  await page
    .getByRole("button", { name: "Edit Synthetic groceries, January", exact: true })
    .click();
  const amount = page.getByRole("textbox", {
    name: "Edit Synthetic groceries, January",
    exact: true,
  });
  await amount.fill("135");
  await amount.press("Enter");
  await saveBudget(page);
  const savedAfterStaticEdit = (await readSaved(page)).configs[BUDGET];
  expect(savedAfterStaticEdit.years[2018]).toEqual(yearLocalDeletion.years[2018]);
  expect(savedAfterStaticEdit.years[2019].values["Synthetic groceries"][0]).toBe(-135);

  await page.evaluate(() => globalThis.localStorage.clear());
  await page.reload();
  await waitForBudgetReady(page);
  await expect(page.getByRole("combobox", { name: "Structure", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  await expect(page.locator('input[value="Synthetic catalog market"]')).toBeVisible();
  await expect(page.locator('input[value="Synthetic receipt checked"]')).toBeVisible();
  expect((await readSaved(page)).configs[BUDGET]._budgetDataset.id).toBe(created._budgetDataset.id);
  await assertCanonicalAuthority();

  await page.getByRole("button", { name: "Yearly", exact: true }).click();
  await deleteRow(page, "Groceries");
  await saveBudget(page);
  const deleted = (await readSaved(page)).configs[BUDGET];
  expect(deleted.years[2018].months[1].manualEntries).not.toHaveProperty(groceryAlias);
  expect(deleted.years[2018].months[1].transactions).toEqual([
    stored.transactions.find((entry) => entry.payee === "Synthetic catalog employer"),
  ]);
  expect(deleted.years[2019].values["Synthetic groceries"][0]).toBe(-135);
  expect(deleted.years[2019]).toEqual(savedAfterStaticEdit.years[2019]);
  await page.evaluate(() => globalThis.localStorage.clear());
  await page.reload();
  await waitForBudgetReady(page);
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  await expect(page.locator('input[value="Synthetic catalog market"]')).toHaveCount(0);
  await expect(page.locator('input[value="Synthetic catalog employer"]')).toBeVisible();
  const recoveredAfterDeletion = (await readSaved(page)).configs[BUDGET];
  expect(recoveredAfterDeletion.years[2018].months[1]).toEqual(deleted.years[2018].months[1]);
  expect(recoveredAfterDeletion.years[2019]).toEqual(savedAfterStaticEdit.years[2019]);
  await assertCanonicalAuthority();
});
