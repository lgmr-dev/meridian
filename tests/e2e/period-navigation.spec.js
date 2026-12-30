import { expect, test } from "@playwright/test";
import process from "node:process";
import { holdingsFixture } from "../fixtures/networth-holdings.js";
import { routeBudgetAuthority } from "./budgetAuthority.js";
import { waitForAppReady } from "./appReady.js";

test.beforeEach(async ({ context }) => {
  if (!process.env.BUDGET_INTER_FONT_PATH) return;
  await context.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({
      contentType: "text/css",
      body: "@font-face { font-family: Inter; font-weight: 100 900; src: url('/synthetic-inter.woff2') format('woff2'); }",
    })
  );
  await context.route("**/synthetic-inter.woff2", (route) =>
    route.fulfill({
      contentType: "font/woff2",
      path: process.env.BUDGET_INTER_FONT_PATH,
    })
  );
});

async function waitForOptionalFont(page) {
  if (!process.env.BUDGET_INTER_FONT_PATH) return;
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const faces = await globalThis.document.fonts.load("14px Inter");
        return faces.some((face) => face.family === "Inter" && face.status === "loaded");
      })
    )
    .toBe(true);
}

async function expectAvailability(previous, next, position) {
  for (const [button, disabled] of [
    [previous, position === "first"],
    [next, position === "last"],
  ]) {
    if (disabled) await expect(button).toBeDisabled();
    else await expect(button).toBeEnabled();
    await expect(button).toHaveCSS("opacity", disabled ? "0.5" : "1");
    await expect(button).toHaveCSS("color", disabled ? "rgb(170, 164, 188)" : "rgb(234, 154, 151)");
    await expect(button.locator("svg")).toHaveCSS(
      "stroke",
      disabled ? "rgb(170, 164, 188)" : "rgb(234, 154, 151)"
    );
  }
}

for (const touch of [false, true]) {
  test.describe(`period navigation (${touch ? "touch" : "desktop"})`, () => {
    test.use({
      viewport: { width: touch ? 390 : 1440, height: 1000 },
      hasTouch: touch,
    });

    test("Net Worth uses compact font-independent arrows and preserves snapshot boundaries", async ({
      context,
      page,
    }, testInfo) => {
      const config = holdingsFixture();
      const template = config.snapshots[0];
      config.snapshots = [1, 2, 3].map((month) => {
        const date = `2026-0${month}-15`;
        return {
          ...structuredClone(template),
          id: `navigation-snapshot-${month}`,
          date,
          label: `15/0${month}/2026`,
          fxRates: { "EUR/USD": { rate: 1.2, date, requestedDate: date } },
        };
      });
      const original = structuredClone(config);
      let stored = config;
      let hydrated = false;
      const writes = [];
      await context.route("**/api/config/user-configs", (route) => {
        const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
        if (body) {
          writes.push(body);
          if (body.configs?.["meridian:networth"]) {
            stored = body.configs["meridian:networth"];
            hydrated = true;
          }
        }
        return route.fulfill({
          json: {
            namespaceId: `dir:v1:${"c".repeat(64)}`,
            configs: body?.configs || { "meridian:networth": stored },
            ...(body ? { saved: Object.keys(body.configs) } : {}),
          },
        });
      });
      await context.addInitScript(() => {
        globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("networth"));
        globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
        globalThis.localStorage.setItem("meridian:theme", JSON.stringify("moon"));
      });
      await page.goto("/");
      await expect(page.locator("main.networth-main")).toBeVisible({ timeout: 30_000 });
      await waitForOptionalFont(page);
      await expect.poll(() => hydrated).toBe(true);
      const cachedState = () =>
        page.evaluate(() => ({
          records: JSON.parse(globalThis.localStorage.getItem("meridian:networth")),
          pending:
            JSON.parse(globalThis.localStorage.getItem("meridian:pendingSync"))?.configs?.[
              "meridian:networth"
            ] ?? null,
        }));
      await expect.poll(async () => (await cachedState()).pending).toBeNull();
      expect(stored).toMatchObject(original);
      const baseline = structuredClone(stored);
      const cachedBaseline = await cachedState();
      writes.length = 0;
      const previous = page.getByRole("button", {
        name: "Previous snapshot",
        exact: true,
      });
      const next = page.getByRole("button", {
        name: "Next snapshot",
        exact: true,
      });
      const navigation = previous.locator("..");
      await expect(navigation.getByText("15/03/2026", { exact: true })).toBeVisible();
      await expect(next).toBeDisabled();
      await expectAvailability(previous, next, "last");
      for (const button of [previous, next]) {
        await expect(button.locator("svg")).toBeVisible();
        await expect(button).toHaveText("");
        const bounds = await button.boundingBox();
        expect(bounds.width).toBeGreaterThanOrEqual(touch ? 44 : 24);
        expect(bounds.height).toBeGreaterThanOrEqual(touch ? 44 : 24);
        expect(bounds.width).toBeLessThanOrEqual(touch ? 44 : 32);
        expect(bounds.height).toBeLessThanOrEqual(touch ? 44 : 32);
      }
      if (touch) await previous.tap();
      else await previous.click();
      await expect(navigation.getByText("15/02/2026", { exact: true })).toBeVisible();
      await expectAvailability(previous, next, "middle");
      await previous.focus();
      await previous.press("Enter");
      await expect(navigation.getByText("15/01/2026", { exact: true })).toBeVisible();
      await expect(previous).toBeDisabled();
      await expectAvailability(previous, next, "first");
      await next.focus();
      await next.press("Space");
      await expect(navigation.getByText("15/02/2026", { exact: true })).toBeVisible();
      await next.press("Enter");
      await expect(navigation.getByText("15/03/2026", { exact: true })).toBeVisible();
      await expect(next).toBeDisabled();
      await previous.focus();
      await expect(previous).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath("snapshot-navigation.png") });
      expect(writes).toEqual([]);
      expect(stored).toEqual(baseline);
      expect(await cachedState()).toEqual(cachedBaseline);
    });

    test("Budget shares availability states without changing saved years", async ({
      context,
      page,
    }, testInfo) => {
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
                groups: [],
                values: {},
              },
            ])
          ),
        },
        `dir:v1:${"d".repeat(64)}`
      );
      const original = structuredClone(authority.saved);
      const writes = [];
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().includes("/api/config/"))
          writes.push(request.url());
      });
      await context.addInitScript(() => {
        globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("budget"));
        globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
        globalThis.localStorage.setItem("meridian:theme", JSON.stringify("moon"));
        globalThis.localStorage.setItem("meridian:budget:layout:view", JSON.stringify("yearly"));
        globalThis.localStorage.setItem("meridian:budget:layout:selectedYear", "2026");
      });
      await page.goto("/");
      await waitForAppReady(page);
      await waitForOptionalFont(page);
      const previous = page.getByRole("button", {
        name: "Previous year",
        exact: true,
      });
      const next = page.getByRole("button", {
        name: "Next year",
        exact: true,
      });
      for (const button of [previous, next]) {
        const bounds = await button.boundingBox();
        expect(bounds.width).toBe(touch ? 44 : 28);
        expect(bounds.height).toBe(touch ? 44 : 28);
      }
      await expectAvailability(previous, next, "last");
      if (touch) await previous.tap();
      else await previous.click();
      await expectAvailability(previous, next, "middle");
      await previous.focus();
      await previous.press("Enter");
      await expectAvailability(previous, next, "first");
      await next.focus();
      await next.press("Space");
      await expectAvailability(previous, next, "middle");
      if (touch) await next.tap();
      else await next.click();
      await expectAvailability(previous, next, "last");
      await next.hover();
      await expectAvailability(previous, next, "last");
      await previous.focus();
      await previous.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(previous).toBeFocused();
      await expect(previous).toHaveCSS("outline-style", "solid");
      await page.screenshot({ path: testInfo.outputPath("year-navigation-touch.png") });
      expect(writes).toEqual([]);
      expect(authority.saved).toEqual(original);
    });

    if (!touch)
      test("Tax shares availability states without changing its analysis", async ({
        context,
        page,
      }, testInfo) => {
        const config = {
          activeId: "navigation-tax",
          analyses: [
            {
              id: "navigation-tax",
              name: "Synthetic navigation",
              csvFiles: [],
              pwcFiles: [],
              kist_rate: 0,
              married: false,
              spekCarryBack: false,
              spekCarryBackCap: "1000000",
              jointSplitScheduleByYear: {},
              noActivityYears: [2022, 2024, 2026],
              pauschbetragAlreadyUsedByYear: {},
              filingContextCompleteByYear: {},
            },
          ],
        };
        const writes = [];
        await context.route("**/api/config/user-configs", (route) => {
          const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
          if (body) writes.push(body);
          return route.fulfill({
            json: {
              namespaceId: `dir:v1:${"e".repeat(64)}`,
              configs: { "meridian:tax": config },
              ...(body ? { saved: Object.keys(body.configs) } : {}),
            },
          });
        });
        await context.route("**/api/plugins", (route) =>
          route.fulfill({
            json: {
              registry: "readable",
              plugins: [
                {
                  id: "meridian-tax-de",
                  family: "tax",
                  binding: { territory: "DE" },
                  version: "1.0.0",
                  contract_version: "1",
                  contract_revision: "r1",
                  state: "ready",
                },
              ],
            },
          })
        );
        const taxAnswers = {
          analysisForm: () => ({
            fields: [],
            defaults: {},
            years: [2022, 2024, 2026],
            normalized_fields: [],
          }),
          discoverAnalyses: (body) => ({
            revision: body.revision,
            write_back: false,
            normalized: {},
            auto: {},
            added: [],
          }),
          listSources: () => ({ sources: [], years: [] }),
          listOverrides: () => ({
            classification_version: "synthetic",
            record_editor: {
              kind: "record_editor",
              id: "classifications",
              title: null,
              fields: [],
              records: [],
              put_operation: "putOverride",
              delete_operation: "deleteOverride",
            },
          }),
        };
        await context.route("**/api/territories/DE/tax/*", (route) => {
          const operation = route.request().url().split("/").pop();
          const answer = taxAnswers[operation];
          return answer
            ? route.fulfill({ json: answer(route.request().postDataJSON()) })
            : route.fulfill({ status: 404, json: { detail: "unknown_operation" } });
        });
        await context.addInitScript(() => {
          globalThis.localStorage.setItem("meridian:activeTab", JSON.stringify("tax"));
          globalThis.localStorage.setItem("meridian:lang", JSON.stringify("en"));
          globalThis.localStorage.setItem("meridian:theme", JSON.stringify("moon"));
        });
        await page.goto("/");
        const previous = page.getByRole("button", {
          name: "Previous tax year",
          exact: true,
        });
        const next = page.getByRole("button", {
          name: "Next tax year",
          exact: true,
        });
        await expect(previous).toBeVisible({ timeout: 30_000 });
        await waitForOptionalFont(page);
        const navigation = previous.locator("..");
        await expect(navigation.getByText("2026", { exact: true })).toBeVisible();
        await expectAvailability(previous, next, "last");
        await previous.click();
        await expect(navigation.getByText("2024", { exact: true })).toBeVisible();
        await expectAvailability(previous, next, "middle");
        await previous.press("Enter");
        await expect(navigation.getByText("2022", { exact: true })).toBeVisible();
        await expectAvailability(previous, next, "first");
        await next.focus();
        await next.press("Space");
        await next.press("Enter");
        await expect(navigation.getByText("2026", { exact: true })).toBeVisible();
        await expectAvailability(previous, next, "last");
        await page.screenshot({ path: testInfo.outputPath("tax-navigation.png") });
        expect(writes).toEqual([]);
        expect(
          await page.evaluate(() => JSON.parse(globalThis.localStorage.getItem("meridian:tax")))
        ).toEqual(config);
      });
  });
}
