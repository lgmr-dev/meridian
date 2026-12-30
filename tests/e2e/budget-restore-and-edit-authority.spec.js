import { expect, test } from "@playwright/test";
import { Buffer } from "node:buffer";
import { waitForAppReady } from "./appReady.js";
import { BUDGET_KEY, routeBudgetAuthority, saveBudgetFixture } from "./budgetAuthority.js";

function legacyBudget() {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    years: {
      2026: {
        type: "dynamic",
        groups: [
          {
            name: "Income",
            type: "income",
            categories: [{ name: "Work", items: [{ name: "Salary" }] }],
          },
        ],
        months: {
          1: { transactions: [], imports: [], manualEntries: { Salary: 100 } },
          2: { transactions: [], imports: [], manualEntries: { Salary: 200 } },
        },
      },
    },
  };
}

async function selectBudget(context, view = "monthly") {
  await context.addInitScript((mode) => {
    globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
    globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify(mode));
    globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", "2026");
    globalThis.localStorage.setItem("meridian:budget:layout:selectedMonth", "1");
  }, view);
}

async function isolatedNetwork(context, initial) {
  const namespaceId = `dir:v1:${"b".repeat(64)}`;
  const authority = await routeBudgetAuthority(context, initial, namespaceId);
  return () => authority.saved;
}

test("cancels a focused transaction amount when a peer restores its year", async ({
  context,
  page,
}) => {
  const raw = legacyBudget();
  raw.years[2026].months[1].transactions = [
    { id: "shared-tx", date: "2026-01-06", amount: 100, currency: "EUR", tag: "Salary" },
  ];
  const saved = await isolatedNetwork(context, raw);
  await selectBudget(context);
  await page.goto("/");
  await waitForAppReady(page);
  const peer = await context.newPage();
  await peer.goto("/");
  await waitForAppReady(peer);
  const amount = page.getByRole("textbox", { name: "Amount", exact: true });
  await amount.fill("125");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  const backup = globalThis.structuredClone(raw);
  backup.years[2026].months[1].transactions[0].amount = 200;
  const chooser = peer.waitForEvent("filechooser");
  await peer.getByRole("button", { name: "Import JSON", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "synthetic-peer-restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect.poll(() => saved().years[2026].months[1].transactions[0].amount).toBe(200);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(globalThis.localStorage.getItem("meridian:budget-catalog-preview"))
            ?.replacementId
      )
    )
    .toBe(saved().replacementId);
  await expect(amount).toBeFocused();
  await amount.press("Tab");
  await expect(amount).toHaveValue("200");
  await expect(
    page.getByRole("status").filter({ hasText: "A pending Budget action" })
  ).toContainText("A pending Budget action was canceled because its target changed elsewhere.");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  expect(saved().years[2026].months[1].transactions[0].amount).toBe(200);

  await amount.fill("250");
  await amount.press("Tab");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved().years[2026].months[1].transactions[0].amount).toBe(250);
  await page.reload();
  await waitForAppReady(page);
  await expect(page.getByRole("textbox", { name: "Amount", exact: true })).toHaveValue("250");
});

test("cancels import-batch deletion when a peer restores the same batch into a new year incarnation", async ({
  context,
  page,
}) => {
  const raw = legacyBudget();
  raw.years[2026].months[1].transactions = [
    {
      id: "shared-tx",
      date: "2026-01-06",
      amount: 100,
      currency: "EUR",
      tag: "Salary",
      importBatchId: "shared-batch",
    },
  ];
  raw.years[2026].months[1].imports = [
    {
      id: "shared-batch",
      fileName: "synthetic.csv",
      bank: "DKB",
      hash: "synthetic-content:2026-01",
      importedAt: "2001-01-01T00:00:00.000Z",
      txCount: 1,
    },
  ];
  const saved = await isolatedNetwork(context, raw);
  await selectBudget(context);
  await page.goto("/");
  await waitForAppReady(page);
  const peer = await context.newPage();
  await peer.goto("/");
  await waitForAppReady(peer);
  await page.getByRole("button", { name: /^IMPORTS \(1\)/ }).click();
  const remove = page.getByRole("button", {
    name: "Remove import batch synthetic.csv",
    exact: true,
  });
  await remove.click();
  await expect(page.getByRole("button", { name: "No", exact: true })).toBeFocused();

  const backup = globalThis.structuredClone(raw);
  backup.years[2026].months[1].transactions[0].amount = 200;
  const chooser = peer.waitForEvent("filechooser");
  await peer.getByRole("button", { name: "Import JSON", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "synthetic-batch-restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect.poll(() => saved().years[2026].months[1].transactions[0].amount).toBe(200);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(globalThis.localStorage.getItem("meridian:budget-catalog-preview"))
            ?.replacementId
      )
    )
    .toBe(saved().replacementId);
  await expect(page.getByRole("button", { name: "No", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "A pending Budget action" })
  ).toBeVisible();
  expect(saved().years[2026].months[1].transactions[0].amount).toBe(200);

  await remove.click();
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved().years[2026].months[1].imports).toEqual([]);
  expect(saved().years[2026].months[1].transactions).toEqual([]);
  await page.reload();
  await waitForAppReady(page);
  await expect(page.getByRole("textbox", { name: "Amount", exact: true })).toHaveCount(0);
});

for (const clear of [false, true]) {
  test(`keeps a manual ${clear ? "clear" : "edit"} for its captured month after native peer navigation`, async ({
    context,
    page,
  }) => {
    const raw = legacyBudget();
    if (clear) raw.years[2026].months[2].manualEntries = { Salary: 0 };
    const saved = await isolatedNetwork(context, raw);
    await selectBudget(context);
    await page.goto("/");
    await waitForAppReady(page);
    const peer = await context.newPage();
    await peer.goto("/");
    await waitForAppReady(peer);
    const input = page.getByRole("textbox", {
      name: "Manual amount for Work / Salary",
      exact: true,
    });
    await input.fill(clear ? "" : "200");
    const monthName = clear ? "February" : "February — has Budget activity";
    await peer.getByRole("button", { name: monthName, exact: true }).click();
    await expect(page.getByRole("button", { name: monthName, exact: true })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(input).toBeFocused();
    await input.press("Tab");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(() => saved().years[2026].months[1].manualEntries.Salary ?? 0)
      .toBe(clear ? 0 : 200);
    expect(saved().years[2026].months[2].manualEntries.Salary).toBe(clear ? 0 : 200);
  });
}

for (const overflow of [true, false]) {
  test(`monthly expense card ${overflow ? "shows unavailable for overflow" : "retains a genuine zero"}`, async ({
    context,
    page,
  }, testInfo) => {
    const raw = legacyBudget();
    raw.years[2026] = {
      type: "static",
      groups: [
        {
          name: "Expenses",
          type: "expense",
          categories: [{ name: "Living", items: [{ name: "Rent" }] }],
        },
      ],
      values: { Rent: [overflow ? -1e308 : 0, overflow ? -1e308 : 0, ...Array(10).fill(0)] },
    };
    await isolatedNetwork(context, raw);
    await selectBudget(context, "yearly");
    await page.goto("/");
    await waitForAppReady(page);
    const card = page.locator(".budget-summary-card", { hasText: "Monthly Avg Expenses" });
    await expect(card).toContainText(overflow ? "—" : "€0");
    if (overflow) await expect(card).not.toContainText("€0");
    await card.screenshot({ path: testInfo.outputPath("monthly-average.png") });
  });
}

for (const [level, overflow] of [
  ["group", true],
  ["group", false],
  ["category", false],
  ["item", false],
]) {
  test(`${level} tag pie ${overflow ? "withholds an overflowing total" : "renders finite slices"}`, async ({
    context,
    page,
  }, testInfo) => {
    const raw = legacyBudget();
    raw.availableTags = ["Breakdown"];
    raw.years[2026] = {
      type: "static",
      groups: ["First", "Second"].map((name) => ({
        name,
        type: "income",
        tags: level === "group" ? ["Breakdown"] : [],
        categories: [
          {
            name,
            tags: level === "category" ? ["Breakdown"] : [],
            items: [{ name, tags: level === "item" ? ["Breakdown"] : [] }],
          },
        ],
      })),
      values: {
        First: [overflow ? 1e308 : 100, ...Array(11).fill(0)],
        Second: [overflow ? 1e308 : 100, ...Array(11).fill(0)],
      },
    };
    await isolatedNetwork(context, raw);
    await selectBudget(context, "yearly");
    await page.goto("/");
    await waitForAppReady(page);
    await expect(page.getByTestId("budget-yearly-table-scroll")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("overflow-pie.png"), fullPage: true });
    await expect(page.getByRole("img", { name: /^Breakdown breakdown:/ })).toHaveCount(
      overflow ? 0 : 1
    );
    if (!overflow)
      await expect(page.locator(".recharts-pie-label-text").filter({ hasText: "50%" })).toHaveCount(
        2
      );
  });
}

test("an untouched focused amount does not overwrite a peer's saved edit", async ({
  context,
  page,
}) => {
  const raw = legacyBudget();
  raw.years[2026].months[1].transactions = [
    { id: "shared-tx", date: "2026-01-06", amount: 100, currency: "EUR", tag: "Salary" },
  ];
  const saved = await isolatedNetwork(context, raw);
  await selectBudget(context);
  await page.goto("/");
  await waitForAppReady(page);
  const peer = await context.newPage();
  await peer.goto("/");
  await waitForAppReady(peer);
  const amount = page.getByRole("textbox", { name: "Amount", exact: true });
  await amount.focus();
  const peerAmount = peer.getByRole("textbox", { name: "Amount", exact: true });
  await peerAmount.fill("50");
  await peerAmount.press("Tab");
  await peer.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved().years[2026].months[1].transactions[0].amount).toBe(50);
  await expect(amount).toBeFocused();
  await amount.press("Tab");
  await expect(amount).toHaveValue("50");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
});

test("Clear Month retains immutable identity precedence after a later date move", async ({
  context,
  page,
}) => {
  await selectBudget(context);
  await page.goto("/");
  await waitForAppReady(page);
  const { namespaceId, configs } = await (
    await page.request.get("/api/config/user-configs")
  ).json();
  const read = async () =>
    (await (await page.request.get("/api/config/user-configs")).json()).configs[
      "meridian:budget-catalog-preview"
    ];
  try {
    const raw = legacyBudget();
    raw.years[2026].months[1].manualEntries = {};
    raw.years[2026].months[1].transactions = [
      {
        id: "moving-transaction",
        date: "2026-01-06",
        amount: 125,
        currency: "EUR",
        tag: "Salary",
        created: "2001-01-01T00:00:00.000Z",
        updatedAt: "2001-01-01T00:00:00.000Z",
      },
    ];
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Import JSON", exact: true }).click();
    await (
      await chooser
    ).setFiles({
      name: "synthetic-move.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(raw)),
    });
    await expect
      .poll(async () => (await read()).years[2026]?.months?.[1]?.transactions?.[0]?.id)
      .toBe("moving-transaction");
    await page.getByRole("button", { name: "February — has Budget activity", exact: true }).click();
    await page.getByRole("button", { name: "Clear month", exact: true }).click();
    await page.getByRole("button", { name: "Yes", exact: true }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await read()).years[2026].months[2].clearedAt).toBeTruthy();
    await page.getByRole("button", { name: "January — has Budget activity", exact: true }).click();
    await page.getByLabel("Date", { exact: true }).fill("2026-02-06");
    await page.getByRole("button", { name: "February — has Budget activity", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Amount", exact: true })).toHaveValue("125");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await read()).years[2026].months[1].transactions).toEqual([]);
    expect((await read()).years[2026].months[2].transactions).toEqual([]);
    await page.reload();
    await waitForAppReady(page);
    await page.getByRole("button", { name: "February", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Amount", exact: true })).toHaveCount(0);
  } finally {
    await saveBudgetFixture(
      page,
      namespaceId,
      {
        ...configs[BUDGET_KEY],
        replacementId: globalThis.crypto.randomUUID(),
        replacementCreatedAt: new Date().toISOString(),
      },
      "synthetic-clear-month-cleanup"
    );
  }
});

test("a clean JSON restore survives the actual backend semantic merge", async ({
  context,
  page,
}) => {
  await selectBudget(context);
  await page.goto("/");
  await waitForAppReady(page);
  const response = await page.request.get("/api/config/user-configs");
  const { namespaceId, configs: originalConfigs } = await response.json();
  try {
    const initial = legacyBudget();
    initial.years[2026].groups[0].categories[0].items.push({ name: "Bonus" });
    initial.years[2026].months[1].manualEntries = { Salary: 20, Bonus: 30 };
    initial.years[2026].months[1].imports = [
      { id: "saved-batch", hash: "saved-hash", importedAt: "2002-01-01T00:00:00.000Z" },
    ];
    initial.years[2026].months[1].transactions = ["first", "second"].map((id) => ({
      id,
      date: "2026-01-06",
      amount: 100,
      currency: "EUR",
      tag: "Salary",
      updatedAt: "2002-01-01T00:00:00.000Z",
    }));
    initial.years[2025] = {
      type: "static",
      groups: [
        {
          name: "Expenses",
          type: "expense",
          categories: [{ name: "Living", items: [{ name: "Rent" }, { name: "Food" }] }],
        },
      ],
      values: { Rent: Array(12).fill(-100), Food: Array(12).fill(-10) },
    };
    const prepared = await page.evaluate(async (raw) => {
      const { DEFAULT_BUDGET_CFG, prepareBudgetPersistedBoundary } =
        await import("/src/features/budget/useBudgetConfig.js");
      const value = prepareBudgetPersistedBoundary(raw, { ...DEFAULT_BUDGET_CFG, ...raw });
      value.years[2026].incarnationId = "r53-restore-fixture";
      value.years[2026].incarnationCreatedAt = new Date().toISOString();
      value.replacementId = globalThis.crypto.randomUUID();
      value.replacementCreatedAt = new Date().toISOString();
      const { makeSuppressAutoTagRule } = await import("/src/features/budget/importRules.js");
      value.importRules = [
        makeSuppressAutoTagRule(
          { payee: "Synthetic merchant", bank: "DKB", amount: -10, currency: "EUR" },
          "2002-01-01T00:00:00.000Z"
        ),
      ];
      return value;
    }, initial);
    prepared._budgetDataset = originalConfigs[BUDGET_KEY]._budgetDataset;
    await saveBudgetFixture(page, namespaceId, prepared, "r53-fixture");
    await page.reload();
    await waitForAppReady(page);
    const read = async () =>
      (await (await page.request.get("/api/config/user-configs")).json()).configs[
        "meridian:budget-catalog-preview"
      ];
    const backup = await read();
    const olderBackupForMerge = globalThis.structuredClone(backup);
    expect(backup.years[2026].months[1].transactions).toHaveLength(2);
    const editingPeer = await context.newPage();
    await editingPeer.goto("/");
    await waitForAppReady(editingPeer);
    const priorAmount = editingPeer.getByRole("textbox", { name: "Amount", exact: true }).first();
    await expect(priorAmount).toHaveValue("100");
    await priorAmount.fill("125");
    backup.years[2026].months[1].transactions = [backup.years[2026].months[1].transactions[0]];
    backup.years[2026].months[1].transactions[0].amount = 50;
    backup.years[2026].months[1].transactions[0].updatedAt = "2001-01-01T00:00:00.000Z";
    backup.years[2026].months[1].imports = [];
    backup.years[2026].months[1].manualEntries = { Salary: 5 };
    backup.years[2026].months[1].manualEntryMeta = {
      Salary: { updatedAt: "2001-01-01T00:00:00.000Z" },
    };
    delete backup.years[2026].months[1].manualEntryItemIds.Bonus;
    backup.years[2026].groups[0].categories[0].items =
      backup.years[2026].groups[0].categories[0].items.filter(({ name }) => name === "Salary");
    delete backup.years[2026].months[2];
    backup.years[2025].values = { Rent: Array(12).fill(-50) };
    backup.years[2025].staticValueMeta = { Rent: Array(12).fill("2001-01-01T00:00:00.000Z") };
    delete backup.years[2025].valueItemIds.Food;
    backup.years[2025].groups[0].categories[0].items =
      backup.years[2025].groups[0].categories[0].items.filter(({ name }) => name === "Rent");
    backup.importRules = [];
    const delivery = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().endsWith("/api/config/budget-preview") &&
        request.postDataJSON()?.config?.years?.[2026]?.months?.[1]?.transactions?.[0]?.amount === 50
    );
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Import JSON", exact: true }).click();
    await (
      await chooser
    ).setFiles({
      name: "synthetic-backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    expect(
      (await delivery)
        .postDataJSON()
        .config.years[2026].months[1].transactions.map(({ id, amount }) => ({
          id,
          amount,
        }))
    ).toEqual([{ id: "first", amount: 50 }]);
    await expect
      .poll(async () =>
        (await read()).years[2026].months[1].transactions.map(({ id, amount }) => ({ id, amount }))
      )
      .toEqual([{ id: "first", amount: 50 }]);
    const restored = await read();
    expect(restored.years[2026].months[1].manualEntries).toEqual({ Salary: 5 });
    expect(restored.years[2026].months[1].imports).toEqual([]);
    expect(restored.years[2026].months[2]).toBeUndefined();
    expect(restored.years[2026].groups).toEqual(backup.years[2026].groups);
    expect(restored.years[2025].values).toEqual({ Rent: Array(12).fill(-50) });
    expect(restored.years[2025].groups).toEqual(backup.years[2025].groups);
    expect(restored.importRules).toEqual([]);
    await expect
      .poll(() =>
        editingPeer.evaluate(
          () =>
            JSON.parse(globalThis.localStorage.getItem("meridian:budget-catalog-preview"))
              ?.replacementId
        )
      )
      .toBe(restored.replacementId);
    await expect(priorAmount).toBeFocused();
    await priorAmount.press("Tab");
    await expect(priorAmount).toHaveValue("50");
    await expect(editingPeer.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    expect((await read()).years[2026].months[1].transactions[0].amount).toBe(50);
    await editingPeer.close();
    await page.reload();
    await waitForAppReady(page);
    await expect(page.getByRole("textbox", { name: "Amount", exact: true })).toHaveValue("50");

    const amount = page.getByRole("textbox", { name: "Amount", exact: true });
    await amount.fill("130");
    await amount.press("Tab");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    olderBackupForMerge.years[2026].months[1].transactions.push({
      ...olderBackupForMerge.years[2026].months[1].transactions[0],
      id: "third",
      amount: 170,
    });
    const mergeChooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Import JSON", exact: true }).click();
    await (
      await mergeChooser
    ).setFiles({
      name: "synthetic-merge.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(olderBackupForMerge)),
    });
    await expect
      .poll(
        async () =>
          (await read()).years[2026].months[1].transactions.find(({ id }) => id === "third")?.amount
      )
      .toBe(170);
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await read()).years[2026].months[1].transactions.find(({ id }) => id === "first")?.amount
      )
      .toBe(130);
    expect(
      (await read()).years[2026].months[1].transactions.find(({ id }) => id === "third").amount
    ).toBe(170);
  } finally {
    await saveBudgetFixture(
      page,
      namespaceId,
      {
        ...originalConfigs[BUDGET_KEY],
        replacementId: globalThis.crypto.randomUUID(),
        replacementCreatedAt: new Date().toISOString(),
      },
      "synthetic-restore-cleanup"
    );
  }
});
