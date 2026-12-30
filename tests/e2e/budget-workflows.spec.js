import { expect, test } from "@playwright/test";
import { Buffer } from "node:buffer";
import process from "node:process";
import { URL } from "node:url";
import { readFileSync } from "node:fs";
import { waitForAppReady } from "./appReady.js";
import { BUDGET_KEY, routeBudgetAuthority, saveBudgetFixture } from "./budgetAuthority.js";
import { migrateBudgetSchema } from "../../src/features/budget/schema.js";

async function financialSyncProbe(context, page) {
  const namespaceId = `dir:v1:${"f".repeat(64)}`;
  const authority = await routeBudgetAuthority(
    context,
    {
      schemaVersion: 2,
      baseCurrency: "EUR",
      years: {},
    },
    namespaceId
  );
  let held = false;
  const waiting = [];
  await context.route("**/api/config/budget-preview", async (route) => {
    if (held) await new Promise((resolve) => waiting.push(resolve));
    await route.fallback();
  });
  await context.addInitScript(() => {
    globalThis.holdBudgetStorageEvents = false;
    const delayed = [];
    globalThis.addEventListener(
      "storage",
      (event) => {
        if (!globalThis.holdBudgetStorageEvents || event.key !== "meridian:budget-catalog-preview")
          return;
        event.stopImmediatePropagation();
        delayed.push({ key: event.key, newValue: event.newValue });
      },
      true
    );
    globalThis.releaseBudgetStorageEvents = () => {
      globalThis.holdBudgetStorageEvents = false;
      for (const event of delayed.splice(0))
        globalThis.dispatchEvent(new globalThis.StorageEvent("storage", event));
    };
  });
  await page.goto("/tests/e2e/fixtures/budget-sync-probe.html?transaction=a");
  await expect(page.getByLabel("Sync state")).toHaveText("ready");
  await page.getByRole("button", { name: "Initialize financial Budget", exact: true }).click();
  await page.getByRole("button", { name: "Flush", exact: true }).click();
  await expect.poll(() => authority.saved.years[2026]?.months[1]?.transactions).toEqual([]);
  await expect(page.getByLabel("Budget draft")).toHaveText("saved");
  return {
    ids: () => authority.saved.years[2026].months[1].transactions.map((tx) => tx.id).sort(),
    hold: () => {
      held = true;
    },
    waiting: () => waiting.length,
    release: () => {
      held = false;
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
}

test("disjoint financial saves survive delayed native storage delivery and both tabs closing", async ({
  context,
  page,
}) => {
  const backend = await financialSyncProbe(context, page);
  const second = await context.newPage();
  await second.goto("/tests/e2e/fixtures/budget-sync-probe.html?transaction=b");
  await expect(second.getByLabel("Sync state")).toHaveText("ready");
  for (const target of [page, second]) {
    await target.evaluate(() => {
      globalThis.holdBudgetStorageEvents = true;
    });
    await target.getByRole("button", { name: "Add transaction", exact: true }).click();
  }
  for (const target of [page, second])
    await target.getByRole("button", { name: "Save Budget", exact: true }).click();
  await expect
    .poll(() =>
      second.evaluate(() => {
        const saved = JSON.parse(
          globalThis.localStorage.getItem("meridian:budget-catalog-preview")
        );
        return saved.years[2026].months[1].transactions.map((tx) => tx.id).sort();
      })
    )
    .toEqual(["a", "b"]);
  for (const target of [page, second])
    await target.evaluate(() => globalThis.releaseBudgetStorageEvents());
  await second.getByRole("button", { name: "Flush", exact: true }).click();
  await expect.poll(backend.ids).toEqual(["a", "b"]);
  await page.close();
  await second.close();
  const reloaded = await context.newPage();
  await reloaded.goto("/tests/e2e/fixtures/budget-sync-probe.html");
  await expect(reloaded.getByLabel("Sync state")).toHaveText("ready");
  await expect(reloaded.getByLabel("Transaction IDs")).toHaveText("a,b");
});

test("an earlier save acknowledgement preserves a newer unsaved transaction without publishing it", async ({
  context,
  page,
}) => {
  const backend = await financialSyncProbe(context, page);
  backend.hold();
  await page.getByRole("button", { name: "Add transaction", exact: true }).click();
  await page.getByRole("button", { name: "Save Budget", exact: true }).click();
  await page.getByRole("button", { name: "Flush", exact: true }).click();
  await expect.poll(backend.waiting).toBe(1);
  await page.evaluate(() => {
    const url = new URL(globalThis.location.href);
    url.searchParams.set("transaction", "b");
    globalThis.history.replaceState(null, "", url);
  });
  await page.getByRole("button", { name: "Add transaction", exact: true }).click();
  await expect(page.getByLabel("Transaction IDs")).toHaveText("a,b");
  await expect(page.getByLabel("Budget draft")).toHaveText("unsaved");
  backend.release();
  await expect.poll(backend.ids).toEqual(["a"]);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const queue = JSON.parse(globalThis.localStorage.getItem("meridian:pendingSync"));
        return Boolean(queue?.configs?.["meridian:budget-catalog-preview"]);
      })
    )
    .toBe(false);
  await expect(page.getByLabel("Transaction IDs")).toHaveText("a,b");
  await expect(page.getByLabel("Budget draft")).toHaveText("unsaved");
  await page.getByRole("button", { name: "Save Budget", exact: true }).click();
  await page.getByRole("button", { name: "Flush", exact: true }).click();
  await expect.poll(backend.ids).toEqual(["a", "b"]);
});

async function seedBudget(
  page,
  {
    groupNames,
    lang = "en",
    theme = "rose-pine",
    sidebarWidth = 240,
    omitEmptyTagIds = false,
    yearType = "dynamic",
    includeDirectItem = false,
    includeWrappedNames = false,
  } = {}
) {
  const response = await page.request.get("/api/config/user-configs");
  expect(response.ok()).toBe(true);
  const { configs, namespaceId } = await response.json();
  const budget = configs["meridian:budget-catalog-preview"];
  const stamp = new Date().toISOString();
  delete budget._meta;
  budget.availableTags = [];
  budget.availableTagIds = {};
  if (omitEmptyTagIds) {
    delete budget.availableTagIds;
    budget.replacementId = `synthetic-empty-vocabulary-${stamp}`;
    budget.replacementCreatedAt = stamp;
  }
  budget.fxRatesByDate["BRL/EUR"] = {
    "2024-01-06": { rate: 0.17, date: "2024-01-06", fetchedAt: stamp, updatedAt: stamp },
  };
  budget.years[2024] = {
    type: "dynamic",
    incarnationId: `budget-workflows-${stamp}`,
    incarnationCreatedAt: stamp,
    groups: globalThis.structuredClone(budget.years[2026].groups),
    months: {
      1: {
        transactions: [
          {
            id: "workflow-2024-groceries",
            date: "2024-01-05",
            bank: "DKB",
            payee: "Synthetic market",
            description: "Weekly shopping",
            amount: -25.5,
            currency: "EUR",
            tag: "Groceries",
            tagItemId: "budget-item-groceries-demo",
            note: "",
            updatedAt: stamp,
          },
        ],
        manualEntries: {},
        manualEntryItemIds: {},
        manualEntryMeta: {},
        imports: [],
        importBatchTombstones: {},
        transactionTombstones: {},
      },
    },
    schemaTombstones: {},
  };
  if (yearType === "static") {
    budget.years[2024] = {
      ...globalThis.structuredClone(budget.years[2026]),
      incarnationId: `budget-workflows-${stamp}`,
      incarnationCreatedAt: stamp,
    };
  }
  if (groupNames) {
    for (const [index, name] of groupNames.entries()) budget.years[2024].groups[index].name = name;
  }
  if (includeDirectItem) {
    budget.years[2024].groups[1].categories.push({
      id: "budget-category-direct-demo",
      name: "Standalone expense",
      updatedAt: stamp,
      items: [{ id: "budget-item-direct-demo", name: "Standalone expense", updatedAt: stamp }],
    });
  }
  if (includeWrappedNames) {
    budget.years[2024].groups[1].categories.push({
      id: "budget-category-wrapped-demo",
      name: "Household services and subscriptions",
      updatedAt: stamp,
      items: [
        {
          id: "budget-item-wrapped-demo",
          name: "Feira & Padaria sintética semanal",
          updatedAt: stamp,
        },
      ],
    });
  }
  budget._mergeMeta ||= { topLevel: {}, years: {} };
  budget._mergeMeta.topLevel.availableTags = stamp;
  budget._mergeMeta.years[2024] = { __year: stamp, months: { 1: stamp } };
  await page.goto("/");
  const validation = await page.evaluate(async (value) => {
    const { validateBudgetConfig } = await import("/src/features/budget/schema.js");
    return validateBudgetConfig(value);
  }, budget);
  expect(validation).toEqual([]);
  const result = await saveBudgetFixture(page, namespaceId, budget, "synthetic-budget-workflows");
  if (omitEmptyTagIds) {
    expect(result.configs["meridian:budget-catalog-preview"]).not.toHaveProperty("availableTagIds");
  }
  await page.addInitScript(
    ({ lang, theme, sidebarWidth }) => {
      globalThis.localStorage.setItem("meridian:lang", JSON.stringify(lang));
      globalThis.localStorage.setItem("meridian:theme", JSON.stringify(theme));
      globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
      globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
      globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", JSON.stringify(2024));
      globalThis.localStorage.setItem("meridian:budget:layout:selectedMonth", JSON.stringify(1));
      globalThis.localStorage.setItem("meridian:sidebarWidth", JSON.stringify(sidebarWidth));
    },
    { lang, theme, sidebarWidth }
  );
  await page.goto("/");
  await waitForAppReady(page);
}

test("same-namespace tabs preserve Budget and unrelated saves across a late acknowledgement and reload", async ({
  context,
  page,
}) => {
  const namespaceId = `dir:v1:${"e".repeat(64)}`;
  let releaseFirst;
  const firstAck = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const pending = [];
  const open = async (target, decimals, first = false) => {
    const authority = await routeBudgetAuthority(
      target,
      {
        schemaVersion: 2,
        baseCurrency: "EUR",
        years: {},
      },
      namespaceId
    );
    await target.route("**/api/config/user-configs", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      expect(route.request().postDataJSON().configs).not.toHaveProperty(BUDGET_KEY);
      await route.abort("failed");
    });
    await target.route("**/api/config/budget-preview", async (route) => {
      const sent = route.request().postDataJSON();
      expect(sent.namespaceId).toBe(namespaceId);
      expect(sent.datasetId).toBe(authority.saved._budgetDataset.id);
      expect(sent.config._budgetDataset).toEqual(authority.saved._budgetDataset);
      pending.push(sent);
      if (first) {
        await firstAck;
        if (!target.isClosed()) await route.fallback();
      } else {
        await route.abort("failed");
      }
    });
    await target.goto(`/tests/e2e/fixtures/budget-sync-probe.html?decimals=${decimals}`);
    await expect(target.getByLabel("Sync state")).toHaveText("ready");
  };
  const queue = (target) =>
    target.evaluate(() => JSON.parse(globalThis.localStorage.getItem("meridian:pendingSync")));
  await open(page, 1, true);
  const second = await context.newPage();
  await open(second, 2);
  await page.getByRole("button", { name: "Edit Budget", exact: true }).click();
  await page.getByRole("button", { name: "Save Budget", exact: true }).click();
  await page.getByRole("button", { name: "Flush", exact: true }).click();
  await expect.poll(() => pending.length).toBe(1);
  await second.getByRole("button", { name: "Edit denomination", exact: true }).click();
  expect((await queue(second)).configs["meridian:budget-catalog-preview"].decimals).toBe(1);
  await second.getByRole("button", { name: "Edit Budget", exact: true }).click();
  await expect(second.getByLabel("Budget decimals")).toHaveText("2");
  await second.getByRole("button", { name: "Save Budget", exact: true }).click();
  await expect
    .poll(async () => (await queue(second)).configs["meridian:budget-catalog-preview"]?.decimals)
    .toBe(2);
  const generation = (await queue(second)).versions["meridian:budget-catalog-preview"];
  const acknowledged = page.waitForResponse((response) => response.request().method() === "POST");
  releaseFirst();
  await acknowledged;
  await page.close();
  expect((await queue(second)).configs["meridian:budget-catalog-preview"].decimals).toBe(2);
  expect((await queue(second)).versions["meridian:budget-catalog-preview"]).toBe(generation);
  expect((await queue(second)).configs["meridian:denomination"]).toBe("BRL");
  await second.close();
  const reloaded = await context.newPage();
  await open(reloaded, 0);
  await expect(reloaded.getByLabel("Budget decimals")).toHaveText("2");
  await expect(reloaded.getByLabel("Denomination")).toHaveText("BRL");
});

const bankFiles = [
  {
    bank: "DKB",
    currency: "EUR",
    csv: [
      "meta",
      "meta",
      "meta",
      "meta",
      '"Buchungsdatum";"Zahlungsempfänger";"Verwendungszweck";"Betrag"',
      '"06.01.24";"Synthetic debit";"CSV test";"-23,45"',
      '"06.01.24";"Synthetic credit";"CSV test";"1.000,50"',
    ].join("\n"),
  },
  {
    bank: "N26",
    currency: "EUR",
    csv: [
      "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
      '2024-01-06,Synthetic debit,"CSV, test",-23.45',
      "2024-01-06,Synthetic credit,CSV test,1000.50",
    ].join("\n"),
  },
  {
    bank: "Amex",
    currency: "EUR",
    csv: [
      "Datum,Beschreibung,Betrag",
      '06/01/2024,Synthetic debit,"23,45"',
      '06/01/2024,Synthetic credit,"-1.000,50"',
    ].join("\n"),
  },
  {
    bank: "C6",
    currency: "BRL",
    csv: [
      "Data Lançamento,Título,Descrição,Entrada,Saída",
      '06/01/2024,Synthetic debit,CSV test,,"23,45"',
      '06/01/2024,Synthetic credit,CSV test,"1.000,50",',
    ].join("\n"),
  },
];

async function savedTransactions(page) {
  const response = await page.request.get("/api/config/user-configs");
  expect(response.ok()).toBe(true);
  return (await response.json()).configs["meridian:budget-catalog-preview"].years[2024].months[1]
    .transactions;
}

for (const reclassify of [false, true]) {
  test(
    reclassify
      ? "safe legacy savings reclassify automatically before DKB import and survive Save and reload"
      : "legacy savings history survives DKB import, acknowledged Save and reload",
    async ({ page, context }, testInfo) => {
      await seedBudget(page);
      const read = async () => await (await page.request.get("/api/config/user-configs")).json();
      const { configs, namespaceId } = await read();
      const budget = globalThis.structuredClone(configs["meridian:budget-catalog-preview"]);
      const fixture = JSON.parse(
        readFileSync(new URL("../fixtures/budget_legacy_savings.json", import.meta.url), "utf8")
      );
      if (reclassify) fixture.years[2022].values.Contribution[1] = 0;
      delete budget._meta;
      budget.schemaVersion = 1;
      budget.decimals = 2;
      budget._mergeMeta.topLevel.decimals = new Date().toISOString();
      budget.years[2022] = fixture.years[2022];
      const historyStamp = new Date().toISOString();
      budget.years[2022].incarnationId = `synthetic-savings-history-${historyStamp}`;
      budget.years[2022].incarnationCreatedAt = historyStamp;
      await page.close();
      page = await context.newPage();
      await saveBudgetFixture(page, namespaceId, budget, "synthetic-legacy-savings");
      expect((await read()).configs["meridian:budget-catalog-preview"].decimals).toBe(2);
      const history = globalThis.structuredClone(
        (await read()).configs["meridian:budget-catalog-preview"].years[2022]
      );
      expect(history.groups[2].type).toBe(reclassify ? "expense" : "savings");
      expect(history.values).toEqual(fixture.years[2022].values);
      await page.addInitScript(() => {
        globalThis.localStorage.clear();
        globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
        globalThis.localStorage.setItem("meridian:theme", JSON.stringify("moon"));
        globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
        globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
        globalThis.localStorage.setItem(
          "meridian:budget:layout:selectedYear",
          JSON.stringify(2022)
        );
        globalThis.localStorage.setItem("meridian:budget:layout:selectedMonth", JSON.stringify(1));
      });
      await page.goto("/");
      await waitForAppReady(page);
      const scroller = page.getByTestId("budget-yearly-table-scroll");
      const checkHistory = async () => {
        await expect(scroller.getByRole("table")).toHaveAccessibleName(
          "Budget for 2022, amounts in EUR"
        );
        const contribution = scroller
          .getByRole("row")
          .filter({ has: page.getByRole("button", { name: "Contribution", exact: true }) });
        await expect(contribution.locator("td").nth(1)).toHaveText("(100.00)");
        await expect(contribution.locator("td").nth(2)).toHaveText(reclassify ? "0" : "25.00");
        const balance = scroller
          .getByRole("row")
          .filter({ has: page.getByText("Balance", { exact: true }) });
        await expect(balance.locator("td").nth(1)).toHaveText("550.00");
        await expect(balance.locator("td").nth(2)).toHaveText(reclassify ? "775.00" : "800.00");
        await expect(
          page.getByRole("button", { name: "Review group types", exact: true })
        ).toHaveCount(0);
      };
      await checkHistory();
      const type = page.getByRole("button", {
        name: "Group type: Historical savings",
        exact: true,
      });
      await expect(type).toHaveAccessibleDescription(
        reclassify ? /^Expense\./ : /^Savings \(legacy\)\./
      );
      await type.dblclick();
      const editor = page.getByRole("combobox", {
        name: "Group type: Historical savings",
        exact: true,
      });
      await expect(editor).toHaveValue(reclassify ? "expense" : "savings");
      await editor.press("Escape");
      const credit = page.getByRole("button", { name: "Edit Contribution, February", exact: true });
      await credit.click();
      await page
        .getByRole("textbox", { name: "Edit Contribution, February", exact: true })
        .press("Enter");
      await checkHistory();
      await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
      await page.setViewportSize({ width: 1440, height: 1000 });
      await scroller.scrollIntoViewIfNeeded();
      await scroller.evaluate((element) => {
        element.scrollLeft = 0;
      });
      await page.screenshot({ path: testInfo.outputPath("legacy-savings-desktop.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: testInfo.outputPath("legacy-savings-narrow.png") });
      await checkHistory();
      await page.setViewportSize({ width: 1440, height: 1000 });
      const interveningYears = Object.keys(budget.years)
        .map(Number)
        .sort((a, b) => a - b)
        .filter((year) => year > 2022 && year <= 2024);
      for (const year of interveningYears) {
        await page.getByRole("button", { name: "Next year", exact: true }).click();
        await expect(scroller.getByRole("table")).toHaveAccessibleName(
          `Budget for ${year}, amounts in EUR`
        );
      }
      await expect(scroller.getByRole("table")).toHaveAccessibleName(
        "Budget for 2024, amounts in EUR"
      );
      await page.getByRole("button", { name: "Monthly", exact: true }).click();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Upload CSV", exact: true }).click();
      await (
        await chooser
      ).setFiles({
        name: "synthetic-savings-dkb.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(bankFiles[0].csv),
      });
      const dialog = page.getByRole("dialog", { name: "Review imported transactions" });
      await dialog
        .getByRole("combobox", { name: "Tag for Synthetic debit", exact: true })
        .selectOption("Groceries");
      await dialog
        .getByRole("combobox", { name: "Tag for Synthetic credit", exact: true })
        .selectOption("Salary");
      await dialog.getByRole("button", { name: "Apply 2 additions", exact: true }).click();
      expect(await savedTransactions(page)).toHaveLength(1);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(async () => (await savedTransactions(page)).length).toBe(3);
      const saved = (await read()).configs["meridian:budget-catalog-preview"];
      expect(saved.years[2022]).toEqual(history);
      expect(saved.years[2024].months[1].transactions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            payee: "Synthetic debit",
            amount: -23.45,
            currency: "EUR",
            date: "2024-01-06",
            tag: "Groceries",
          }),
          expect.objectContaining({
            payee: "Synthetic credit",
            amount: 1000.5,
            currency: "EUR",
            date: "2024-01-06",
            tag: "Salary",
          }),
        ])
      );
      await page.reload();
      await waitForAppReady(page);
      await checkHistory();
      expect((await read()).configs["meridian:budget-catalog-preview"].years[2022]).toEqual(
        history
      );
    }
  );
}

test("DKB CSV draft survives rejection and corrected reimport of unclassified legacy history", async ({
  page,
}) => {
  await seedBudget(page);
  let saved = (await (await page.request.get("/api/config/user-configs")).json()).configs[
    "meridian:budget-catalog-preview"
  ];
  saved = globalThis.structuredClone(saved);
  for (const year of [2000, 2001]) {
    saved.years[year] = globalThis.structuredClone(saved.years[2026]);
    saved.years[year].groups[1].name = `Historical expenses ${year}`;
  }
  const oldValues = globalThis.structuredClone(saved.years[2000].values);
  const legacy = globalThis.structuredClone(saved);
  legacy.schemaVersion = 1;
  delete legacy._budgetDataset;
  for (const year of [2000, 2001]) legacy.years[year].groups[1].type = "unclassified";
  let writes = 0;
  await page.goto("about:blank");
  await page.addInitScript(() => {
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", JSON.stringify(2024));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedMonth", JSON.stringify(1));
  });
  await routeBudgetAuthority(page, saved, `dir:v1:${"c".repeat(64)}`, (value) => {
    writes++;
    saved = value;
  });
  await page.goto("/");
  await waitForAppReady(page);
  await expect(page.getByRole("button", { name: "Review group types", exact: true })).toHaveCount(
    0
  );
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload CSV", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "synthetic-dkb.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(bankFiles[0].csv),
  });
  const dialog = page.getByRole("dialog", { name: "Review imported transactions" });
  await dialog
    .getByRole("combobox", { name: "Tag for Synthetic debit", exact: true })
    .selectOption("Groceries");
  await dialog
    .getByRole("combobox", { name: "Tag for Synthetic credit", exact: true })
    .selectOption("Salary");
  await dialog.getByRole("button", { name: "Apply 2 additions", exact: true }).click();
  const importHistory = async () => {
    const choose = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Import JSON", exact: true }).click();
    await (
      await choose
    ).setFiles({
      name: "synthetic-legacy-history.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(legacy)),
    });
  };
  const beforeRejectedImport = globalThis.structuredClone(saved);
  await importHistory();
  await expect(page.getByRole("alert").filter({ hasText: "Invalid JSON format" })).toBeVisible();
  expect(saved).toEqual(beforeRejectedImport);
  expect(writes).toBe(0);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  for (const year of [2000, 2001]) legacy.years[year].groups[1].type = "expense";
  await importHistory();
  await expect.poll(() => writes).toBeGreaterThan(0);
  expect(saved.years[2024].months[1].transactions).toHaveLength(1);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved.years[2024].months[1].transactions.length).toBe(3);
  expect(saved.schemaVersion).toBe(2);
  expect(saved.years[2000].values).toEqual(oldValues);
  for (const year of [2000, 2001]) expect(saved.years[year].groups[1].type).toBe("expense");
  expect(saved.years[2024].months[1].transactions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        payee: "Synthetic debit",
        amount: -23.45,
        tag: "Groceries",
        currency: "EUR",
        date: "2024-01-06",
      }),
      expect.objectContaining({
        payee: "Synthetic credit",
        amount: 1000.5,
        tag: "Salary",
        currency: "EUR",
        date: "2024-01-06",
      }),
    ])
  );
  expect(saved.years[2024].months[1].transactions).toHaveLength(3);
  await page.reload();
  await waitForAppReady(page);
  await expect(page.getByRole("button", { name: "Review group types", exact: true })).toHaveCount(
    0
  );
});

test("reimporting a legacy JSON backup with missing transaction ID and currency does not double its amount", async ({
  page,
}) => {
  let legacy = JSON.parse(
    readFileSync(
      new URL("../fixtures/budget_legacy_missing_currency.json", import.meta.url),
      "utf8"
    )
  );
  const stamp = new Date().toISOString();
  const year = legacy.years[2026];
  legacy.years = { 2023: year };
  year.incarnationId = `legacy-json-browser-${stamp}`;
  year.incarnationCreatedAt = stamp;
  year.months[1].transactions[0].date = "2023-01-01";
  legacy._mergeMeta = { topLevel: {}, years: { 2023: { __year: stamp, months: { 1: stamp } } } };
  const current = await page.request.get("/api/config/user-configs");
  const { namespaceId, configs } = await current.json();
  legacy = {
    ...configs[BUDGET_KEY],
    ...legacy,
    years: { ...configs[BUDGET_KEY].years, ...legacy.years },
  };
  delete legacy.schemaVersion;
  delete legacy._budgetDataset;
  legacy._mergeMeta.years = {
    ...configs["meridian:budget-catalog-preview"]._mergeMeta?.years,
    ...legacy._mergeMeta.years,
  };
  const seeded = await saveBudgetFixture(
    page,
    namespaceId,
    migrateBudgetSchema({
      ...legacy,
      _budgetDataset: configs[BUDGET_KEY]._budgetDataset,
    }),
    "synthetic-legacy-json"
  );
  await page.addInitScript(() => {
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", JSON.stringify(2023));
  });
  await page.goto("/");
  await waitForAppReady(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import JSON", exact: true }).click();
  const acknowledgement = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/config/budget-preview") &&
      response.request().method() === "POST"
  );
  await (
    await chooser
  ).setFiles({
    name: "legacy-budget.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(legacy)),
  });
  expect((await acknowledgement).ok()).toBe(true);
  const persisted = await (await page.request.get("/api/config/user-configs")).json();
  const transactions =
    persisted.configs["meridian:budget-catalog-preview"].years[2023].months[1].transactions;
  expect(transactions).toHaveLength(1);
  expect(transactions[0].id).toBe(
    seeded.configs[BUDGET_KEY].years[2023].months[1].transactions[0].id
  );
  expect(transactions[0]).toMatchObject({
    amount: 100,
    currency: "EUR",
    date: "2023-01-01",
    tag: "Salary",
  });
});

for (const { width, lang, theme } of [
  { width: 1280, lang: "en", theme: "moon" },
  { width: 390, lang: "pt-BR", theme: "dawn" },
]) {
  test(`import review aligns varied amounts and keeps controls reachable at ${width}px in ${lang}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await seedBudget(page, { lang, theme });
    await page
      .getByRole("button", { name: lang === "en" ? "Monthly" : "Mensal", exact: true })
      .click();
    const chooser = page.waitForEvent("filechooser");
    await page
      .getByRole("button", { name: lang === "en" ? "Upload CSV" : "Enviar CSV", exact: true })
      .click();
    const csv = [
      ...bankFiles[0].csv.split("\n").slice(0, 5),
      '"06.01.24";"Synthetic market";"Weekly shopping";"-0,12"',
      '"06.01.24";"Large synthetic payment";"CSV test";"123.456.789,12"',
      `"06.01.24";"Long reference";"${"REFERENCE".repeat(20)}";"-2.000,00"`,
      '"06.01.24";"Synthetic refund";"CSV test";"75,00"',
      '"06.01.24";"Synthetic purchase";"CSV test";"-12,00"',
    ].join("\n");
    await (
      await chooser
    ).setFiles({ name: "synthetic-layout.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    const dialog = page.getByRole("dialog", {
      name: lang === "en" ? "Review imported transactions" : "Revisar transações importadas",
    });
    await expect(dialog).toBeVisible();
    const rows = dialog.locator(".budget-import-row");
    await expect(rows).toHaveCount(5);
    const geometry = await rows.evaluateAll((elements) =>
      elements.map((row) => {
        const amount = row.querySelector(".budget-import-amount");
        const controls = row.querySelector(".budget-import-controls");
        const a = amount.getBoundingClientRect();
        const c = controls.getBoundingClientRect();
        return {
          amountRight: a.right,
          amountBottom: a.bottom,
          controlsLeft: c.left,
          controlsTop: c.top,
          fits: row.scrollWidth <= row.clientWidth + 1,
          amountFits: amount.scrollWidth <= amount.clientWidth + 1,
        };
      })
    );
    for (const entry of geometry) {
      expect(entry.fits).toBe(true);
      expect(entry.amountFits).toBe(true);
      expect(Math.abs(entry.amountRight - geometry[0].amountRight)).toBeLessThan(1);
      expect(Math.abs(entry.controlsLeft - geometry[0].controlsLeft)).toBeLessThan(1);
      if (width === 390) expect(entry.amountBottom).toBeLessThanOrEqual(entry.controlsTop);
      else expect(entry.amountRight).toBeLessThanOrEqual(entry.controlsLeft);
    }
    expect(
      await dialog
        .locator(".budget-import-panel")
        .evaluate((panel) => panel.scrollWidth <= panel.clientWidth + 1)
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("import-review.png") });
    const picker = rows.last().getByRole("combobox");
    await picker.selectOption("Groceries");
    await expect(picker).toHaveValue("Groceries");
    await picker.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await savedTransactions(page)).toHaveLength(1);
  });
}

for (const fixture of bankFiles) {
  test(`${fixture.bank} CSV preserves review, signs, dates, save acknowledgement and duplicate replay`, async ({
    page,
  }) => {
    await seedBudget(page);
    await page.getByRole("button", { name: "Monthly", exact: true }).click();
    const file = {
      name: `synthetic-${fixture.bank}.csv`,
      mimeType: "text/csv",
      buffer: Buffer.from(fixture.csv),
    };
    const upload = async () => {
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Upload CSV", exact: true }).click();
      await (await chooser).setFiles(file);
    };
    const dialog = page.getByRole("dialog", { name: "Review imported transactions" });
    await upload();
    await expect(dialog).toBeVisible();
    const lanes = await dialog
      .getByRole("combobox", { name: /^Tag for Synthetic/ })
      .evaluateAll((selects) =>
        selects.map((select) => {
          const controls = select.parentElement;
          const amount = controls.previousElementSibling;
          return {
            left: controls.getBoundingClientRect().left,
            right: amount.getBoundingClientRect().right,
          };
        })
      );
    expect(lanes).toHaveLength(2);
    expect(Math.abs(lanes[0].left - lanes[1].left)).toBeLessThan(1);
    expect(Math.abs(lanes[0].right - lanes[1].right)).toBeLessThan(1);
    expect(await savedTransactions(page)).toHaveLength(1);
    await dialog.getByRole("button", { name: "CANCEL", exact: true }).click();
    expect(await savedTransactions(page)).toHaveLength(1);
    await upload();
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("combobox", { name: "Tag for Synthetic debit", exact: true })
      .selectOption("Groceries");
    await dialog
      .getByRole("combobox", { name: "Tag for Synthetic credit", exact: true })
      .selectOption("Salary");
    await dialog.getByRole("button", { name: "Apply 2 additions", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await savedTransactions(page)).toHaveLength(1);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await savedTransactions(page)).length).toBe(3);
    const imported = (await savedTransactions(page)).filter(
      (tx) => tx.bank === fixture.bank && tx.date === "2024-01-06"
    );
    expect(imported).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          amount: -23.45,
          currency: fixture.currency,
          tag: "Groceries",
          tagItemId: "budget-item-groceries-demo",
        }),
        expect.objectContaining({
          amount: 1000.5,
          currency: fixture.currency,
          tag: "Salary",
          tagItemId: "budget-item-salary-demo",
        }),
      ])
    );
    expect(imported).toHaveLength(2);
    await upload();
    await expect(dialog.getByText(/This file was already imported/)).toBeVisible();
    await expect(
      dialog.getByText("Already in budget — pick tags for rows you missed", { exact: true })
    ).toBeVisible();
    await dialog.getByRole("button", { name: "CANCEL", exact: true }).click();
    expect(await savedTransactions(page)).toHaveLength(3);
  });
}

test("a suppressed CSV duplicate shows its retained category and permits clearing at 390px", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 900 });
  await seedBudget(page);
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  const upload = async () => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Upload CSV", exact: true }).click();
    await (
      await chooser
    ).setFiles({
      name: "synthetic-suppressed-duplicate.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(bankFiles[0].csv),
    });
  };
  const dialog = page.getByRole("dialog", { name: "Review imported transactions" });
  await upload();
  await dialog
    .getByRole("combobox", { name: "Tag for Synthetic debit", exact: true })
    .selectOption("Groceries");
  await dialog
    .getByRole("combobox", { name: "Tag for Synthetic credit", exact: true })
    .selectOption("Salary");
  await dialog.getByRole("button", { name: "Apply 2 additions", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await savedTransactions(page)).length).toBe(3);
  const imported = await savedTransactions(page);
  const debitId = imported.find((tx) => tx.payee === "Synthetic debit").id;
  const creditId = imported.find((tx) => tx.payee === "Synthetic credit").id;
  const savedReviewCount = async () => {
    const response = await page.request.get("/api/config/user-configs");
    return (await response.json()).configs[
      "meridian:budget-catalog-preview"
    ].years[2024].months[1].imports.reduce((total, batch) => total + batch.reviewCount, 0);
  };
  await upload();
  await dialog
    .getByRole("combobox", { name: "Resolve duplicate match for Synthetic credit", exact: true })
    .selectOption(`existing:${creditId}`);
  await dialog
    .getByRole("button", { name: "Remove imported row for Synthetic debit", exact: true })
    .click();
  await dialog.getByRole("button", { name: "Apply 1 updates", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(async () => {
      const response = await page.request.get("/api/config/user-configs");
      return (await response.json()).configs["meridian:budget-catalog-preview"].importRules.some(
        (rule) => rule.action === "suppress_auto_tag" && rule.match.merchant === "SYNTHETIC DEBIT"
      );
    })
    .toBe(true);

  for (const decision of ["keep", "clear"]) {
    await upload();
    await expect(
      dialog.getByText("No suggestion: previously skipped", { exact: true })
    ).toBeVisible();
    const picker = dialog.getByRole("combobox", { name: "Tag for Synthetic debit", exact: true });
    await expect(picker).toHaveValue("");
    await dialog
      .getByRole("combobox", { name: "Resolve duplicate match for Synthetic debit", exact: true })
      .selectOption(`existing:${debitId}`);
    await expect(picker).toHaveValue("Groceries");
    if (decision === "keep") {
      const peer = await page.context().newPage();
      await peer.goto("/");
      await waitForAppReady(peer);
      const peerPicker = peer.getByRole("combobox", {
        name: "Category for Synthetic debit",
        exact: true,
      });
      await peerPicker.selectOption("Rent");
      await peer.getByRole("button", { name: "Save", exact: true }).click();
      await expect
        .poll(async () => (await savedTransactions(peer)).find((tx) => tx.id === debitId).tag)
        .toBe("Rent");
      await expect(picker).toHaveValue("Rent");
      await peerPicker.selectOption("Groceries");
      await peer.getByRole("button", { name: "Save", exact: true }).click();
      await expect
        .poll(async () => (await savedTransactions(peer)).find((tx) => tx.id === debitId).tag)
        .toBe("Groceries");
      await expect(picker).toHaveValue("Groceries");
      await peer.close();
    }
    await dialog
      .getByRole("combobox", {
        name: "Resolve duplicate match for Synthetic credit",
        exact: true,
      })
      .selectOption(`existing:${creditId}`);
    if (decision === "clear") await picker.selectOption("");
    else {
      for (const merchant of ["Synthetic debit", "Synthetic credit"]) {
        const geometry = await dialog
          .getByRole("combobox", { name: `Tag for ${merchant}`, exact: true })
          .evaluate((element) => {
            const controls = element.parentElement;
            const amount = controls.previousElementSibling;
            const amountBounds = amount.getBoundingClientRect();
            const controlsBounds = controls.getBoundingClientRect();
            const selectBounds = [...controls.querySelectorAll("select")].map((select) => {
              const bounds = select.getBoundingClientRect();
              return { left: bounds.left, right: bounds.right };
            });
            return {
              amountBottom: amountBounds.bottom,
              controlsLeft: controlsBounds.left,
              controlsTop: controlsBounds.top,
              controlsRight: controlsBounds.right,
              amountFits: amount.scrollWidth <= amount.clientWidth,
              selectBounds,
            };
          });
        expect(geometry.amountBottom).toBeLessThanOrEqual(geometry.controlsTop);
        expect(geometry.amountFits).toBe(true);
        for (const bounds of geometry.selectBounds) {
          expect(bounds.left).toBeGreaterThanOrEqual(geometry.controlsLeft);
          expect(bounds.right).toBeLessThanOrEqual(geometry.controlsRight + 1);
        }
      }
      await picker.scrollIntoViewIfNeeded();
      const visiblePicker = await picker.boundingBox();
      expect(visiblePicker.x).toBeGreaterThanOrEqual(0);
      expect(visiblePicker.x + visiblePicker.width).toBeLessThanOrEqual(390);
      await page.screenshot({ path: testInfo.outputPath("suppressed-duplicate-keep.png") });
    }
    const beforeReviewCount = await savedReviewCount();
    await dialog.getByRole("button", { name: "Apply 2 updates", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect((await savedTransactions(page)).find((tx) => tx.id === debitId).tag).toBe("Groceries");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(savedReviewCount).toBeGreaterThan(beforeReviewCount);
    await expect
      .poll(async () => (await savedTransactions(page)).find((tx) => tx.id === debitId).tag)
      .toBe(decision === "keep" ? "Groceries" : null);
    const saved = await savedTransactions(page);
    expect(saved).toHaveLength(3);
    expect(saved.find((tx) => tx.id === debitId)).toMatchObject({
      amount: -23.45,
      currency: "EUR",
      date: "2024-01-06",
      tagItemId: decision === "keep" ? "budget-item-groceries-demo" : null,
    });
  }
  await page.reload();
  await waitForAppReady(page);
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "Category for Synthetic debit", exact: true })
  ).toHaveValue("");
  expect((await savedTransactions(page)).find((tx) => tx.id === debitId).tag).toBeNull();
});

test("group types open on click and preserve the saved Budget until Save", async ({ page }) => {
  await seedBudget(page);
  const savedBudget = async () =>
    (await (await page.request.get("/api/config/user-configs")).json()).configs[
      "meridian:budget-catalog-preview"
    ];
  const before = await savedBudget();
  const label = page.getByRole("button", { name: "Group type: Expenses", exact: true });
  const editor = page.getByRole("combobox", { name: "Group type: Expenses", exact: true });
  await expect(label).toHaveAccessibleDescription(/^Expense\./);
  await expect(label).toHaveAccessibleDescription(/financial type/);
  await label.click();
  await expect(editor).toBeFocused();
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
  expect(await savedBudget()).toEqual(before);
  await editor.press("Escape");
  await expect(label).toBeFocused();
  await label.click();
  await page.getByRole("button", { name: "Collapse Expenses", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
  expect(await savedBudget()).toEqual(before);

  await label.click();
  await expect(editor).toBeFocused();
  await editor.press("Tab");
  await expect(editor).toHaveCount(0);
  for (const key of ["Enter", "Space", "F2"]) {
    await label.focus();
    await label.press(key);
    await expect(editor).toBeFocused();
    await editor.selectOption("expense");
    await expect(label).toBeFocused();
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
  }
  await label.click();
  await editor.selectOption("discretionary");
  await expect(label).toHaveAccessibleDescription(/^Discretionary\./);
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
  expect(await savedBudget()).toEqual(before);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(
      async () => (await savedBudget()).years[2024].groups.find((g) => g.name === "Expenses").type
    )
    .toBe("discretionary");
  await page.reload();
  await waitForAppReady(page);
  await expect(label).toHaveAccessibleDescription(/^Discretionary\./);
});

test("an accepted v2 Budget without an empty tag-ID map can add and save its first tag", async ({
  page,
}) => {
  await seedBudget(page, { omitEmptyTagIds: true });
  const field = page.getByRole("textbox", { name: "Add tag", exact: true });
  await field.fill("Essential");
  await field.press("Enter");
  await expect(
    page.getByRole("button", { name: "Remove tag Essential", exact: true })
  ).toBeVisible();
  await expect(field).toHaveValue("");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const read = async () =>
    (await (await page.request.get("/api/config/user-configs")).json()).configs[
      "meridian:budget-catalog-preview"
    ];
  await expect.poll(async () => (await read()).availableTags).toEqual(["Essential"]);
  const tagId = (await read()).availableTagIds.Essential;
  expect(tagId).toEqual(expect.any(String));
  expect(tagId.length).toBeGreaterThan(0);
  await page.reload();
  await waitForAppReady(page);
  await expect(
    page.getByRole("button", { name: "Remove tag Essential", exact: true })
  ).toBeVisible();
  expect((await read()).availableTagIds.Essential).toBe(tagId);
});

test("wrapped yearly labels and rename fields keep their hierarchy through horizontal scrolling", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await seedBudget(page, { sidebarWidth: 500, includeWrappedNames: true });
  const scroller = page.getByTestId("budget-yearly-table-scroll");
  const names = ["Household services and subscriptions", "Feira & Padaria sintética semanal"];
  for (const name of names) {
    const title = scroller.getByRole("button", { name, exact: true });
    const lines = await title.evaluate((button) => {
      const range = globalThis.document.createRange();
      range.selectNodeContents(button);
      return Array.from(range.getClientRects(), (rect) => ({ x: rect.left, y: rect.top }));
    });
    expect(lines.length).toBeGreaterThan(1);
    expect(
      Math.max(...lines.map((line) => line.x)) - Math.min(...lines.map((line) => line.x))
    ).toBeLessThanOrEqual(1);
    const anchor = (await title.boundingBox()).x;
    const parentTitle = scroller.getByRole("button", { name: names[0], exact: true });
    expect(anchor).toBeCloseTo((await parentTitle.boundingBox()).x, 0);
    await title.click();
    const editor = scroller.getByRole("textbox", { name: `Rename ${name}`, exact: true });
    expect((await editor.boundingBox()).x).toBeCloseTo(anchor, 0);
    await editor.press("Escape");
    await scroller.evaluate((element) => {
      element.scrollLeft = 250;
    });
    expect((await title.boundingBox()).x).toBeCloseTo(anchor, 0);
    await scroller.evaluate((element) => {
      element.scrollLeft = 0;
    });
  }
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: testInfo.outputPath("yearly-wrapped-hierarchy.png"),
    fullPage: true,
  });
});

for (const layout of [
  {
    width: 1440,
    sidebarWidth: 240,
    lang: "en",
    theme: "moon",
    names: ["Monthly income", "Gastos Sintéticos"],
    yearTypes: ["dynamic", "static"],
  },
  {
    width: 390,
    sidebarWidth: 240,
    lang: "pt-BR",
    theme: "moon",
    names: ["Entradas mensais", "Gastos Fictícios"],
    yearTypes: ["static"],
  },
]) {
  for (const yearType of layout.yearTypes) {
    test(`${yearType} yearly read-mode rows remain compact at ${layout.width}px with ${layout.sidebarWidth}px sidebar in ${layout.lang}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: layout.width, height: 1000 });
      await seedBudget(page, {
        ...layout,
        groupNames: layout.names,
        yearType,
        includeDirectItem: true,
      });
      const scroller = page.getByTestId("budget-yearly-table-scroll");
      await scroller.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath("yearly-density.png"), fullPage: true });
      const geometry = await scroller
        .locator("tbody tr[data-rfd-draggable-id]")
        .evaluateAll((rows) =>
          rows.map((row) => ({
            id: row.getAttribute("data-rfd-draggable-id"),
            height: row.getBoundingClientRect().height,
            fontSize: globalThis.getComputedStyle(row.querySelector("td")).fontSize,
            titleWeight: row.querySelector("td button[title]")
              ? globalThis.getComputedStyle(row.querySelector("td button[title]")).fontWeight
              : null,
            hasDisclosure: Boolean(row.querySelector("td > div > button[aria-expanded]")),
          }))
        );
      expect(geometry.length).toBeGreaterThanOrEqual(4);
      for (const row of geometry) {
        if (row.id.startsWith("cat::"))
          expect(row.titleWeight).toBe(row.hasDisclosure ? "590" : "400");
        if (row.id.startsWith("item::")) expect(row.titleWeight).toBe("400");
        expect(row.height, JSON.stringify(row)).toBeLessThanOrEqual(27);
        expect(row.fontSize).toBe(row.id.startsWith("group::") ? "13px" : "12px");
      }
      const deleteEdges = await scroller
        .locator("tbody tr[data-rfd-draggable-id] td:last-child > button")
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().right));
      expect(deleteEdges.length).toBeGreaterThanOrEqual(4);
      expect(Math.max(...deleteEdges) - Math.min(...deleteEdges)).toBeLessThanOrEqual(1);
      const titleOffsets = await scroller
        .locator("tbody tr[data-rfd-draggable-id]:not([data-rfd-draggable-id^='pct::'])")
        .evaluateAll((rows) =>
          Object.fromEntries(
            rows.map((row) => {
              const cell = row.querySelector("td");
              const title = cell.querySelector("button[title]");
              return [
                row.getAttribute("data-rfd-draggable-id"),
                title.getBoundingClientRect().left - cell.getBoundingClientRect().left,
              ];
            })
          )
        );
      const groupTitle = titleOffsets["group::budget-group-expenses-demo"];
      const categoryTitle = titleOffsets["cat::budget-category-living-demo"];
      expect(categoryTitle - groupTitle).toBeCloseTo(12, 0);
      expect(titleOffsets["item::budget-item-rent-demo"]).toBeCloseTo(categoryTitle, 0);
      expect(titleOffsets["item::budget-item-groceries-demo"]).toBeCloseTo(categoryTitle, 0);
      expect(titleOffsets["cat::budget-category-direct-demo"]).toBeCloseTo(groupTitle, 0);
      expect(titleOffsets["item::budget-item-salary-demo"]).toBeCloseTo(
        titleOffsets["cat::budget-category-work-demo"],
        0
      );
      if (yearType === "static") {
        const amountAlignment = await scroller
          .locator(
            "tbody tr[data-rfd-draggable-id^='item::'], tbody tr[data-rfd-draggable-id='cat::budget-category-direct-demo']"
          )
          .locator("td:nth-child(2) button")
          .evaluateAll((buttons) =>
            buttons.map((button) => {
              const cell = button.closest("td");
              const range = globalThis.document.createRange();
              range.selectNodeContents(button);
              return {
                align: globalThis.getComputedStyle(button).textAlign,
                edgeGap:
                  cell.getBoundingClientRect().right -
                  parseFloat(globalThis.getComputedStyle(cell).paddingRight) -
                  range.getBoundingClientRect().right,
              };
            })
          );
        expect(amountAlignment.length).toBeGreaterThanOrEqual(4);
        for (const amount of amountAlignment) {
          expect(amount.align).toBe("right");
          expect(Math.abs(amount.edgeGap)).toBeLessThanOrEqual(1);
        }
      }
    });
  }

  test(`group type actions preserve title width at ${layout.width}px with ${layout.sidebarWidth}px sidebar in ${layout.lang}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: layout.width, height: 1000 });
    await seedBudget(page, { ...layout, groupNames: layout.names });
    const scroller = page.getByTestId("budget-yearly-table-scroll");
    await scroller.scrollIntoViewIfNeeded();
    const prefix = layout.lang === "en" ? "Group type" : "Tipo de grupo";
    const labels = layout.names.map((name) =>
      scroller.getByRole("button", { name: `${prefix}: ${name}`, exact: true })
    );
    await expect(scroller.getByRole("combobox", { name: new RegExp(`^${prefix}:`) })).toHaveCount(
      0
    );
    await scroller.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await page.mouse.move(0, 0);
    await expect(labels[0]).toHaveCSS("opacity", "0");
    await labels[0].focus();
    await expect(labels[0]).toHaveCSS("opacity", "1");
    await labels[0].press("Tab");
    await labels[1].hover();
    await expect(labels[1]).toHaveCSS("opacity", "1");
    const geometry = await Promise.all(
      labels.map((label, index) =>
        label.evaluate((element, name) => {
          const label = element.getBoundingClientRect();
          const cellElement = element.closest("td");
          const cell = cellElement.getBoundingClientRect();
          const row = element.closest("tr").getBoundingClientRect();
          const titleCell = element.closest("tr").querySelector('[role="rowheader"]');
          const titleElement = [...titleCell.querySelectorAll("button")].find(
            (button) => button.textContent === name
          );
          const title = titleElement.getBoundingClientRect();
          const textRange = element.ownerDocument.createRange();
          textRange.selectNodeContents(titleElement);
          return {
            left: label.left,
            top: label.top,
            right: label.right,
            height: label.height,
            titleLeft: title.left,
            titleBottom: title.bottom,
            titleHeight: title.height,
            titleRight: title.right,
            titleCellRight: titleCell.getBoundingClientRect().right,
            titleLines: new Set([...textRange.getClientRects()].map((rect) => rect.top)).size,
            cellRight: cell.right,
            rowHeight: row.height,
            rowOffset: label.top - row.top,
            width: label.width,
          };
        }, layout.names[index])
      )
    );
    expect(Math.abs(geometry[0].left - geometry[1].left)).toBeLessThanOrEqual(1);
    for (const box of geometry) {
      expect(box.right).toBeLessThanOrEqual(box.cellRight);
      expect(box.titleRight).toBeLessThanOrEqual(box.titleCellRight);
      expect(box.height).toBeGreaterThanOrEqual(24);
      expect(box.rowHeight).toBeLessThanOrEqual(Math.max(box.titleHeight, box.height) + 2);
      expect(box.width).toBe(24);
      expect(box.titleLines).toBe(1);
    }
    await page.screenshot({ path: testInfo.outputPath("group-types.png"), fullPage: true });
    await labels[1].click();
    const editor = scroller.getByRole("combobox", {
      name: `${prefix}: ${layout.names[1]}`,
      exact: true,
    });
    await expect(editor).toBeFocused();
    const editorBox = await editor.boundingBox();
    const scrollerBox = await scroller.boundingBox();
    expect(editorBox.x).toBeGreaterThanOrEqual(scrollerBox.x);
    expect(editorBox.x + editorBox.width).toBeLessThanOrEqual(scrollerBox.x + scrollerBox.width);
    await page.screenshot({ path: testInfo.outputPath("group-type-editor.png"), fullPage: true });
    await editor.selectOption("discretionary");
    await expect(labels[1]).toHaveAccessibleDescription(
      layout.lang === "en" ? /^Discretionary\./ : /^Discricionária\./
    );
    const changedTypeBox = await labels[1].evaluate((element) => {
      const label = element.getBoundingClientRect();
      const row = element.closest("tr").getBoundingClientRect();
      return {
        left: label.left,
        height: label.height,
        rowOffset: label.top - row.top,
        rowHeight: row.height,
      };
    });
    expect(changedTypeBox.left).toBeCloseTo(geometry[1].left, 0);
    expect(changedTypeBox.rowOffset).toBeCloseTo(geometry[1].rowOffset, 0);
    expect(changedTypeBox.height).toBe(geometry[1].height);
    expect(changedTypeBox.rowHeight).toBe(geometry[1].rowHeight);
    await page.screenshot({
      path: testInfo.outputPath("group-types-discretionary.png"),
      fullPage: true,
    });
  });
}

test("group type actions open on one tap without hover on touch screens", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: process.env.E2E_BASE_URL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await seedBudget(page);
    expect(await page.evaluate(() => globalThis.matchMedia("(pointer: coarse)").matches)).toBe(
      true
    );
    const control = page.getByRole("button", { name: "Group type: Expenses", exact: true });
    await control.scrollIntoViewIfNeeded();
    await expect(control).toHaveCSS("opacity", "1");
    const box = await control.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
    const savedBudget = async () =>
      (await (await page.request.get("/api/config/user-configs")).json()).configs[
        "meridian:budget-catalog-preview"
      ];
    const before = await savedBudget();
    const editor = page.getByRole("combobox", { name: "Group type: Expenses", exact: true });
    await control.tap();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue("expense");
    await editor.press("Escape");
    await expect(control).toBeFocused();
    await expect(page.getByText("Unsaved changes", { exact: true })).toHaveCount(0);
    expect(await savedBudget()).toEqual(before);
  } finally {
    await context.close();
  }
});

test("monthly transaction dates show the full date with the calendar icon beside it at 1280px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await seedBudget(page);
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  const date = page.getByLabel("Date", { exact: true });
  await expect(date).toHaveValue("2024-01-05");
  const fit = await date.evaluate((input) => {
    const cell = input.closest("td");
    const box = input.getBoundingClientRect();
    const assigned = input.style.width;
    input.style.width = "auto";
    const needed = input.getBoundingClientRect().width;
    input.style.width = assigned;
    return {
      shown: box.width,
      right: box.right,
      cellContentRight:
        cell.getBoundingClientRect().right -
        Number.parseFloat(globalThis.getComputedStyle(cell).paddingRight),
      needed,
    };
  });
  expect(fit.right).toBeLessThanOrEqual(fit.cellContentRight + 0.5);
  expect(Math.abs(fit.shown - fit.needed)).toBeLessThanOrEqual(0.5);
});

test("Budget structure and monthly summary stay clear at 390px", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  await seedBudget(page);
  const addGroup = page.getByRole("button", { name: "+ Group", exact: true });
  await addGroup.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("yearly.png"), fullPage: true });
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  const summary = page.getByRole("rowheader", { name: "Groceries", exact: true });
  await summary.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("monthly.png"), fullPage: true });
  const summaryTable = summary.locator("xpath=ancestor::table");
  const box = await summaryTable.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "Yearly", exact: true }).click();
  await expect(page.getByText("#0", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Group type", exact: true })).toHaveCount(0);
  await addGroup.click();
  const form = page.getByRole("region", { name: "Add group", exact: true });
  await form.getByRole("button", { name: "Create custom", exact: true }).click();
  const name = form.getByRole("textbox", { name: "Custom name", exact: true });
  const create = form.getByRole("button", { name: "Add", exact: true });
  await expect(name).toBeFocused();
  await expect(create).toBeDisabled();
  await name.fill("Synthetic reserve");
  await expect(create).toBeEnabled();
  await name.press("Tab");
  const typeHelp = form.getByRole("button", { name: "Information: Financial type", exact: true });
  await expect(typeHelp).toBeFocused();
  await typeHelp.press("Tab");
  const type = form.getByRole("combobox", { name: "Financial type", exact: true });
  await expect(type).toBeFocused();
  await type.selectOption("expense");
  await type.press("Tab");
  await expect(create).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("creation.png"), fullPage: true });
  const createBox = await create.boundingBox();
  expect(createBox.x + createBox.width).toBeLessThanOrEqual(390);
  await create.press("Enter");
  await expect(
    page
      .getByTestId("budget-yearly-table-scroll")
      .getByRole("button", { name: "Synthetic reserve", exact: true })
  ).toBeVisible();
  await expect(addGroup).toBeFocused();
});
