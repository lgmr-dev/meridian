import { expect, test } from "@playwright/test";

const namespaceA = `dir:v1:${"a".repeat(64)}`;
const namespaceB = `dir:v1:${"b".repeat(64)}`;
const pendingKey = "meridian:pendingSync";

async function openSyncProbe(page, namespaceId, tag, acknowledge) {
  await page.route("**/api/config/user-configs", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      await acknowledge?.(body);
      await route.fulfill({
        json: { namespaceId, saved: Object.keys(body.configs), configs: body.configs },
      });
    } else await route.fulfill({ json: { namespaceId, configs: {} } });
  });
  await page.goto(`/tests/e2e/fixtures/networth-sync-probe.html?tag=${tag}`);
  await expect(page.getByLabel("Sync state")).toHaveText("ready");
}

test("namespace transitions preserve both outboxes across old edits, acknowledgements and reload", async ({
  context,
  page: oldPage,
}) => {
  let releaseOld, releaseNew;
  const oldAck = new Promise((resolve) => {
    releaseOld = resolve;
  });
  const newAck = new Promise((resolve) => {
    releaseNew = resolve;
  });
  const oldPosts = [],
    newPosts = [];
  await openSyncProbe(oldPage, namespaceA, "A-draft", async (body) => {
    oldPosts.push(body);
    await oldAck;
  });
  await oldPage.getByRole("button", { name: "Edit synthetic tag" }).click();
  await oldPage.getByRole("button", { name: "Flush synthetic edit" }).click();
  await expect.poll(() => oldPosts.length).toBe(1);
  const newPage = await context.newPage();
  await openSyncProbe(newPage, namespaceB, "B-draft", async (body) => {
    newPosts.push(body);
    await newAck;
  });
  await expect(oldPage.getByLabel("Sync state")).toHaveText("blocked");
  await newPage.getByRole("button", { name: "Edit synthetic tag" }).click();
  await expect
    .poll(() =>
      newPage.evaluate(
        (key) => JSON.parse(localStorage.getItem(key))?.configs["meridian:networth"].availableTags,
        pendingKey
      )
    )
    .toEqual(["B-draft"]);
  const before = await newPage.evaluate((key) => localStorage.getItem(key), pendingKey);
  await oldPage.getByRole("button", { name: "Edit synthetic tag" }).click();
  const oldResponse = oldPage.waitForResponse((response) => response.request().method() === "POST");
  releaseOld();
  await oldResponse;
  await oldPage.close();
  expect(await newPage.evaluate((key) => localStorage.getItem(key), pendingKey)).toBe(before);
  expect(oldPosts.every((post) => post.namespaceId === namespaceA)).toBe(true);
  expect(newPosts.every((post) => post.namespaceId === namespaceB)).toBe(true);
  await newPage.close();
  releaseNew();

  const restoredA = await context.newPage();
  await openSyncProbe(restoredA, namespaceA, "unused");
  await expect(restoredA.getByLabel("Local tag")).toHaveText("A-draft");
  await restoredA.close();
  const restoredB = await context.newPage();
  await openSyncProbe(restoredB, namespaceB, "unused");
  await expect(restoredB.getByLabel("Local tag")).toHaveText("B-draft");
});

function fixture() {
  return {
    schemaVersion: 1,
    baseCurrency: "BRL",
    displayCurrencies: ["EUR", "BRL"],
    availableTags: [],
    availableAssetClasses: [],
    groupTagWeights: {},
    snapshots: [
      {
        id: "synthetic-snapshot",
        date: "2026-01-31",
        label: "31/01/2026",
        cashflows: [],
        fxRates: { "EUR/BRL": { rate: 6, date: "2026-01-30", requestedDate: "2026-01-31" } },
        accounts: [
          {
            id: "synthetic-account",
            person: "A-B",
            category: "C",
            name: "Synthetic account",
            baseCurrency: "EUR",
            EUR: 100,
            BRL: 500,
            tags: [],
            assetClasses: [],
          },
        ],
      },
    ],
  };
}

test("manual value columns agree and delimiter-bearing categories remain editable", async ({
  page,
}) => {
  const data = fixture();
  data.snapshots[0].accounts.push({
    ...data.snapshots[0].accounts[0],
    id: "second",
    person: "A",
    category: "B-C",
  });
  await page.route("**/api/config/user-configs", (route) =>
    route.fulfill({
      json: { namespaceId: namespaceA, configs: { "meridian:networth": data } },
    })
  );
  await page.addInitScript(() => {
    localStorage.setItem("meridian:activeTab", JSON.stringify("networth"));
    localStorage.setItem("meridian:lang", JSON.stringify("en"));
  });
  await page.goto("/");
  const balance = page.getByTestId("account-tree-account-synthetic-account-BRL");
  await expect(balance).toContainText("500");
  await expect(balance.locator("..").locator('[data-testid$="-value"]')).toContainText("500");
  await page
    .getByRole("button", { name: "Category name", exact: true })
    .filter({ hasText: /^C$/ })
    .dblclick();
  const editor = page.getByRole("textbox", { name: "Category name", exact: true });
  await expect(editor).toHaveCount(1);
  await editor.fill("Renamed");
  await editor.press("Enter");
  await expect(
    page
      .getByRole("button", { name: "Category name", exact: true })
      .filter({ hasText: /^Renamed$/ })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Category name", exact: true }).filter({ hasText: /^B-C$/ })
  ).toBeVisible();
});
