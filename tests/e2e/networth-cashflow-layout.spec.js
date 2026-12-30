import { expect, test } from "@playwright/test";

const netWorthFixture = {
  schemaVersion: 1,
  baseCurrency: "EUR",
  displayCurrencies: ["EUR"],
  availableTags: [],
  availableAssetClasses: [],
  groupTagWeights: {},
  rebalanceThreshold: 5,
  snapshots: [
    {
      id: "cashflow-layout-open",
      date: "2026-02-28",
      accounts: [],
      cashflows: [],
    },
    {
      id: "cashflow-layout-close",
      date: "2026-03-31",
      accounts: ["Alexandra", "Benjamin", "Charlotte", "Dominic"].map((person, index) => ({
        id: `cashflow-layout-account-${index}`,
        name: `Synthetic account ${index + 1}`,
        person,
        category: "Synthetic",
        mode: "manual",
        baseCurrency: "EUR",
        manualBalances: { EUR: 0 },
        EUR: 0,
        assetClasses: [],
      })),
      cashflows: [
        {
          id: "cashflow-layout-entry",
          date: "2026-03-15",
          amount: 1234,
          currency: "EUR",
          owner: "Alexandra",
          note: "Synthetic fixture",
        },
      ],
    },
  ],
};

test("confirms a cashflow period correction without saving or changing its date", async ({
  page,
}) => {
  const fixture = JSON.parse(JSON.stringify(netWorthFixture));
  const [flow] = fixture.snapshots[1].cashflows.splice(0, 1);
  fixture.snapshots.push({
    id: "cashflow-repair-source",
    date: "2026-04-30",
    accounts: [],
    cashflows: [flow],
  });
  await page.route("**/api/config/user-configs", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      return route.fulfill({
        json: {
          namespaceId: body.namespaceId,
          saved: Object.keys(body.configs),
          configs: body.configs,
        },
      });
    }
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.configs["meridian:networth"] = fixture;
    await route.fulfill({ response, json: body });
  });
  await page.addInitScript(() => {
    localStorage.setItem("meridian:activeTab", JSON.stringify("networth"));
    localStorage.setItem("meridian:lang", JSON.stringify("en"));
  });
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const region = page.getByRole("region", { name: "Cashflows outside their snapshot period" });
    await expect(region).toBeVisible({ timeout: 30_000 });
    await region.getByRole("button", { name: "Review period correction" }).click();
    await expect(region.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    const controlLayout = await region.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [...element.querySelectorAll("button")].map((button) => {
        const rect = button.getBoundingClientRect();
        return {
          reachable: rect.left >= bounds.left && rect.right <= bounds.right,
          height: rect.height,
        };
      });
    });
    for (const control of controlLayout) {
      expect(control.reachable).toBe(true);
      expect(control.height).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press("Escape");
    await expect(region.getByRole("button", { name: "Review period correction" })).toBeFocused();
    await region.getByRole("button", { name: "Review period correction" }).click();
    await region.getByRole("button", { name: "Move cashflow", exact: true }).click();
    await expect(region.getByRole("status")).toContainText("Cashflow moved in the draft");
    await expect(region.getByRole("button")).toHaveCount(0);
    await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
  }
});

test("keeps every cashflow control reachable across supported widths", async ({
  page,
  request,
}) => {
  const loaded = await request.get("/api/config/user-configs");
  expect(loaded.ok()).toBe(true);
  const { namespaceId } = await loaded.json();
  const saved = await request.post("/api/config/user-configs", {
    data: {
      configs: { "meridian:networth": netWorthFixture },
      namespaceId,
      deviceId: "cashflow-layout-test",
    },
  });
  expect(saved.ok()).toBe(true);
  expect((await saved.json()).saved).toContain("meridian:networth");

  await page.addInitScript(() => {
    localStorage.setItem("meridian:activeTab", JSON.stringify("networth"));
    localStorage.setItem("meridian:lang", JSON.stringify("en"));
    localStorage.setItem("meridian:networth:layout:cashflowExpanded", JSON.stringify(true));
    localStorage.setItem(
      "meridian:networth:layout:viewingSnapshotId",
      JSON.stringify("cashflow-layout-close")
    );
  });

  for (const width of [320, 720, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(page.getByText("Loading...", { exact: true })).toHaveCount(0, {
      timeout: 30_000,
    });

    const region = page.getByRole("region", { name: "Cashflow entries" });
    const card = region.locator("xpath=../..");
    const deleteButton = region.getByRole("button", { name: "Delete entry" });
    const lastOwnerButton = page.getByRole("button", { name: "+ Dominic", exact: true });
    await expect(region).toBeVisible();
    await expect(deleteButton).toBeVisible();
    await expect(lastOwnerButton).toBeVisible();

    const appHeader = page.getByTestId("app-header");
    const navigation = page.getByRole("navigation", { name: "Main navigation" });
    const activeTab = navigation.getByRole("button", { name: "NET WORTH", exact: true });
    const tabMenu = page.getByRole("button", { name: "Visible Tabs" });
    const headerControls = page.getByTestId("app-header-controls");
    await expect(appHeader).toBeVisible();
    await expect(activeTab).toHaveAttribute("aria-current", "page");
    await expect(tabMenu).toBeVisible();
    await expect(headerControls).toBeVisible();

    const headerGeometry = await appHeader.evaluate((header) => {
      const viewportWidth = window.innerWidth;
      const withinViewport = (element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= viewportWidth;
      };
      return {
        controlsReachable: [
          ...header.querySelectorAll('[data-testid="app-header-controls"] > *'),
        ].every(withinViewport),
        documentScrollWidth: document.documentElement.scrollWidth,
        menuReachable: withinViewport(header.querySelector('[data-testid="app-tab-menu"]')),
        viewportWidth,
      };
    });
    expect(headerGeometry.menuReachable, JSON.stringify(headerGeometry)).toBe(true);
    expect(headerGeometry.controlsReachable, JSON.stringify(headerGeometry)).toBe(true);
    expect(headerGeometry.documentScrollWidth, JSON.stringify(headerGeometry)).toBeLessThanOrEqual(
      headerGeometry.viewportWidth
    );

    for (const tab of await navigation.getByRole("button").all()) {
      await tab.focus();
      await expect(tab).toBeFocused();
      const bounds = await tab.boundingBox();
      const navBounds = await navigation.boundingBox();
      expect(bounds).not.toBeNull();
      expect(navBounds).not.toBeNull();
      expect(bounds.x, JSON.stringify({ width, bounds, navBounds })).toBeGreaterThanOrEqual(
        navBounds.x
      );
      expect(
        bounds.x + bounds.width,
        JSON.stringify({ width, bounds, navBounds })
      ).toBeLessThanOrEqual(navBounds.x + navBounds.width);
    }

    const geometry = await region.evaluate((element) => {
      const card = element.parentElement?.parentElement;
      return {
        cardClientWidth: card?.clientWidth,
        cardScrollWidth: card?.scrollWidth,
        clientWidth: element.clientWidth,
        overflowX: getComputedStyle(element).overflowX,
        scrollWidth: element.scrollWidth,
      };
    });
    expect(geometry.cardScrollWidth, JSON.stringify(geometry)).toBeLessThanOrEqual(
      geometry.cardClientWidth
    );
    expect(geometry.overflowX, JSON.stringify(geometry)).toBe("auto");

    if (width <= 500) {
      expect(geometry.scrollWidth, JSON.stringify(geometry)).toBeGreaterThan(geometry.clientWidth);
      await deleteButton.focus();
      await expect(deleteButton).toBeFocused();
      expect(await region.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    } else {
      expect(geometry.scrollWidth, JSON.stringify(geometry)).toBeLessThanOrEqual(
        geometry.clientWidth
      );
    }

    const main = page.locator("main.networth-main");
    const mainOverflow = await main.evaluate(
      (element) => element.scrollWidth - element.clientWidth
    );
    expect(mainOverflow, `main overflow at ${width}`).toBeLessThanOrEqual(0);

    const misalignedHeaders = await page.locator(".networth-account-tree").evaluate((table) => {
      const headers = [...table.querySelectorAll(":scope > thead > tr > th")];
      const row = [...table.querySelectorAll(":scope > tbody > tr")].find(
        (candidate) =>
          candidate.querySelectorAll(":scope > td:not([colspan])").length === headers.length
      );
      const cells = [...row.querySelectorAll(":scope > td")];
      return headers.flatMap((header, index) => {
        const head = header.getBoundingClientRect();
        if (!head.width || !header.textContent.trim()) return [];
        const cell = cells[index].getBoundingClientRect();
        return head.right <= cell.left || head.left >= cell.right ? [header.textContent] : [];
      });
    });
    expect(misalignedHeaders, `account headers at ${width}`).toEqual([]);

    const toggle = page.getByRole("button", { name: /^Cashflows for this period/ });
    await page.keyboard.press("Shift");
    await toggle.focus();
    const focusRing = await toggle.evaluate((element) => {
      const style = getComputedStyle(element);
      const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
      const button = element.getBoundingClientRect();
      const clip = element.parentElement.getBoundingClientRect();
      const border = parseFloat(getComputedStyle(element.parentElement).borderTopWidth);
      return {
        focusVisible: element.matches(":focus-visible"),
        outline: style.outlineStyle,
        inside:
          button.top - ring >= clip.top + border - 0.5 &&
          button.left - ring >= clip.left + border - 0.5 &&
          button.right + ring <= clip.right - border + 0.5,
      };
    });
    expect(focusRing).toEqual({ focusVisible: true, outline: "solid", inside: true });

    const cardBounds = await card.boundingBox();
    const ownerBounds = await lastOwnerButton.boundingBox();
    expect(cardBounds).not.toBeNull();
    expect(ownerBounds).not.toBeNull();
    expect(
      ownerBounds.x,
      JSON.stringify({ width, cardBounds, ownerBounds })
    ).toBeGreaterThanOrEqual(cardBounds.x);
    expect(
      ownerBounds.x + ownerBounds.width,
      JSON.stringify({ width, cardBounds, ownerBounds })
    ).toBeLessThanOrEqual(cardBounds.x + cardBounds.width);
  }
});
