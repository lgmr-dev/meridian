import { expect, test } from "@playwright/test";

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

async function openHeader(page, lang = "en") {
  await page.route("**/api/plugins/meridian-provider-sharadar/credentials", (route) =>
    route.fulfill({ json: { configured: true, source: "file" } })
  );
  await page.route("**/api/config/user-configs", (route) => {
    const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
    return route.fulfill({
      json: {
        namespaceId: `dir:v1:${"d".repeat(64)}`,
        configs: body?.configs || {},
        ...(body ? { saved: Object.keys(body.configs) } : {}),
      },
    });
  });
  await page.addInitScript((language) => {
    localStorage.setItem("meridian:activeTab", JSON.stringify("networth"));
    localStorage.setItem("meridian:lang", JSON.stringify(language));
    localStorage.setItem("meridian:dataSource", JSON.stringify("sharadar"));
    localStorage.setItem(
      "meridian:visibleTabs",
      JSON.stringify({
        retirement: true,
        portfolio: true,
        stockselection: true,
        networth: true,
        budget: true,
        tax: true,
      })
    );
  }, lang);
  await page.goto("/");
  await expect(page.getByTitle("Manage API key")).toBeVisible();
  await expect(page.locator(".app-navigation > button")).toHaveCount(6);
  const keepLocal = page.getByRole("button", { name: /^(KEEP LOCAL|MANTER LOCAL)$/ });
  await keepLocal.click();
  await expect(keepLocal).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
}

test("restores main's header layout without scrollbars or overflow", async ({ page }, testInfo) => {
  for (const lang of ["en", "pt-BR"]) {
    await openHeader(page, lang);
    for (const width of [1440, 2048, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const header = page.getByTestId("app-header");
      const sizes = await header.evaluate((element) => ({
        bounds: element.getBoundingClientRect().toJSON(),
        overflow: [...element.querySelectorAll("*"), element].some(
          (el) =>
            el.scrollWidth > el.clientWidth + 1 &&
            ["auto", "scroll"].includes(getComputedStyle(el).overflowX)
        ),
        tabs: [...element.querySelectorAll(".app-navigation > button")].map((button) =>
          button.getBoundingClientRect().toJSON()
        ),
        buttons: [...element.querySelectorAll("button")].map((el) =>
          el.getBoundingClientRect().toJSON()
        ),
      }));
      expect(sizes.overflow).toBe(false);
      if (width > 1400) for (const tab of sizes.tabs) expect(tab.y).toBe(sizes.bounds.y);
      for (const rect of sizes.buttons) {
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.right, JSON.stringify({ lang, width, ...sizes })).toBeLessThanOrEqual(width);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (lang === "en" && width > 1400) expect(sizes.bounds.height).toBeLessThanOrEqual(44);
      if (lang === "en" && [1440, 2048].includes(width))
        await header.screenshot({ path: testInfo.outputPath("desktop-header-" + width + ".png") });
    }
  }
});

test("keeps narrow touch navigation and theme choices reachable", async ({ browser }, testInfo) => {
  const context = await browser.newContext({ baseURL: process.env.E2E_BASE_URL, hasTouch: true });
  const page = await context.newPage();
  try {
    await openHeader(page);
    for (const width of [320, 720, 768, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      for (const button of await page.locator(".app-header button").all()) {
        const rect = await button.boundingBox();
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(width);
      }
      for (const button of await page.locator(".app-header button[aria-pressed]").all()) {
        const rect = await button.boundingBox();
        expect(rect.width).toBeGreaterThanOrEqual(44);
        expect(rect.height).toBeGreaterThanOrEqual(44);
      }
      if (width === 320)
        await page
          .getByTestId("app-header")
          .screenshot({ path: testInfo.outputPath("touch-header.png") });
    }
  } finally {
    await context.close();
  }
});

test("shows the full focus outline of each header control", async ({ page }) => {
  const cutOutlines = (selector, bounds) =>
    page.locator(selector).evaluateAll(
      (buttons, area) =>
        buttons.flatMap((button) => {
          button.focus();
          const { outlineOffset, outlineWidth, outlineStyle } = getComputedStyle(button);
          const reach = parseFloat(outlineOffset) + parseFloat(outlineWidth);
          const rect = button.getBoundingClientRect();
          const shown =
            outlineStyle === "solid" &&
            rect.left - reach >= 0 &&
            rect.right + reach <= innerWidth &&
            rect.top - reach >= 0 &&
            rect.bottom + reach <= (area ? document.querySelector(area).clientHeight : innerHeight);
          return shown ? [] : [button.title || button.textContent];
        }),
      bounds
    );
  for (const lang of ["en", "pt-BR"]) {
    await openHeader(page, lang);
    await page.keyboard.press("Tab");
    for (const width of [390, 500, 768, 930, 1440]) {
      await page.setViewportSize({ width, height: 640 });
      const where = `${lang} at ${width}`;
      expect(await cutOutlines(".app-header button", ".app-header"), where).toEqual([]);
      await page.getByTestId("app-tab-menu").getByRole("button").click();
      await page.keyboard.press("Tab");
      expect(await cutOutlines(".app-tab-menu-item"), `tab menu, ${where}`).toEqual([]);
      await page.keyboard.press("Escape");
    }
  }
});
